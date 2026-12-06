#!/usr/bin/env node
/**
 * Reproducible lyrics-sync benchmark; never downloads model files.
 *   node scripts/bench-lyrics-sync.mjs --mode 1 --impl original|js|rust --windows 5
 *   node scripts/bench-lyrics-sync.mjs --mode 1 --model-dir /path/to/whisper-base_timestamped --impl js
 *   node scripts/bench-lyrics-sync.mjs --mode 2 --model-dir /path/to/whisper-base_timestamped --impl rust
 * Mode 1 measures JS/native components with synthetic tensors; with --model-dir it instead captures real ONNX outputs.
 * Mode 2 measures the actual q8 CPU encoder and decoder too. --cached models a worker's heard.get(key) cache hit.
 * --windows 50 --group-size 10 gives five ACTUAL ten-window samples; no fabricated ten-window extrapolation.
 * p95 uses nearest rank; five samples are not a reliable estimate of long-run tail latency.
 */
import { availableParallelism, cpus } from "node:os";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { AutoProcessor, env, Tensor, WhisperFeatureExtractor, WhisperForConditionalGeneration } from "@huggingface/transformers";
import { MODELS } from "../src/main/lyrics-sync/model-files.ts";

const { values } = parseArgs({ options: {
  mode: { type: "string", default: "1" }, impl: { type: "string", default: "js" },
  model: { type: "string", default: "base" }, "model-dir": { type: "string" },
  windows: { type: "string", default: "5" }, warmup: { type: "string", default: "3" },
  threads: { type: "string" }, json: { type: "string" },
  cached: { type: "boolean", default: false }, "group-size": { type: "string", default: "0" },
} });
const windows = Number(values.windows), warmup = Number(values.warmup), groupSize = Number(values["group-size"]);
const threads = values.threads === undefined ? Math.max(1, Math.min(4, Math.floor((availableParallelism?.() ?? cpus().length) / 2))) : Number(values.threads);
if (!["1", "2"].includes(values.mode) || !["original", "js", "rust"].includes(values.impl) || !["base", "small"].includes(values.model) || !Number.isInteger(windows) || windows < 1 || !Number.isInteger(warmup) || warmup < 0 || !Number.isInteger(groupSize) || groupSize < 0 || (groupSize && windows % groupSize !== 0) || !Number.isInteger(threads) || threads < 1 || threads > 4 || (values.cached && values.mode !== "2")) {
  throw new Error("Invalid options: --mode 1|2 --impl original|js|rust --model base|small --windows N --warmup N --group-size N --threads 1..4 [--cached for mode 2]");
}
if ((values.mode === "2" || values["model-dir"]) && (!values["model-dir"] || !existsSync(resolve(values["model-dir"], "config.json")))) {
  throw new Error("--model-dir must point to the local timestamped model directory containing config.json and ONNX files; it is required for mode 2");
}
const { tokenTimes } = await import(values.impl === "original" ? "../src/main/lyrics-sync/test-fixtures/timing-original.ts" : "../src/main/lyrics-sync/timing.ts");
const require = createRequire(import.meta.url);
const nativePath = resolve(`native/moonwave-sync/moonwave-sync.${process.platform}-${process.arch}.node`);
const native = values.impl === "rust" ? require(nativePath) : null;

// Exactly the worker's original log-softmax + exp; one output per text token.
function probabilities(logits, vocab, text, skip) {
  return text.map((token, j) => {
    const off = (skip + j) * vocab;
    let max = -Infinity;
    for (let v = 0; v < vocab; v++) max = Math.max(max, logits[off + v]);
    let sum = 0;
    for (let v = 0; v < vocab; v++) sum += Math.exp(logits[off + v] - max);
    return Math.exp(logits[off + token] - max - Math.log(sum));
  });
}
const now = () => performance.now();
const records = [], groups = [];
let groupStart = 0;
function begin(i) {
  if (groupSize && i >= warmup && (i - warmup) % groupSize === 0) groupStart = now();
  return now();
}
function finish(i, record, start) {
  record.totalWindow = now() - start;
  if (i >= warmup) {
    records.push(record);
    if (groupSize && (i - warmup + 1) % groupSize === 0) groups.push(now() - groupStart);
  }
}
function report() {
  const keys = [...new Set(records.flatMap((r) => Object.keys(r)))];
  const quantile = (xs, p) => [...xs].sort((a, b) => a - b)[Math.max(0, Math.ceil(p * xs.length) - 1)];
  const stats = (xs) => ({ p50: quantile(xs, 0.5), p95: quantile(xs, 0.95), samples: xs });
  const summary = Object.fromEntries(keys.map((key) => [key, stats(records.map((r) => r[key]).filter((n) => n !== undefined))]));
  // Derive per-window JS alignment totals from the paired measurements, not by adding unrelated percentiles.
  if (!native) summary.alignmentCombined = stats(records.map((r) => r.tokenTimes + r.logProb));
  const output = { mode: Number(values.mode), workload: values["model-dir"] ? "real-model/synthetic-audio-and-tokens" : "synthetic-tensors", cached: values.cached, impl: values.impl, model: values.model, modelDir: values["model-dir"] ?? null, node: process.version, cpu: cpus()[0]?.model, threads, windows, warmup, units: "ms", summary, groups: groups.length ? { size: groupSize, ...stats(groups) } : null };
  console.log(JSON.stringify(output, null, 2));
  if (values.json) writeFileSync(values.json, JSON.stringify(output, null, 2) + "\n");
}
let rng = 0x12345678;
const random = () => { rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0; return rng / 4294967296; };
const pcm = Float32Array.from({ length: 480000 }, () => (random() - 0.5) * 0.2);
const text = Array.from({ length: 220 }, (_, i) => 1000 + i);
const textTokens = Uint32Array.from(text);
const defaultWidth = 7, precision = 0.02, skip = 3, frames = 1500;

function measureAlignment(layers, heads, width, logits, vocab, record) {
  let t = now();
  if (native) {
    native.extractWindowTiming(layers, heads, frames, skip, width, precision, logits, vocab, textTokens, threads);
    record.alignmentCombined = now() - t;
  } else {
    tokenTimes(layers, heads, frames, skip, width, precision);
    record.tokenTimes = now() - t;
    t = now();
    probabilities(logits, vocab, text, skip);
    record.logProb = now() - t;
  }
}
function featuresConfig(processor) { return processor.feature_extractor?.config ?? processor.config; }
async function preprocess(processor, filters) {
  if (!native) return (await processor(pcm)).input_features;
  const config = featuresConfig(processor);
  return new Tensor("float32", native.whisperMelSpectrogram(pcm, filters, config.n_fft, config.hop_length), [1, 80, 3000]);
}
async function components(processor, layers, heads, width, logits, vocab, filters, record) {
  const t = now();
  const features = await preprocess(processor, filters);
  record.processor = now() - t;
  features.dispose?.();
  measureAlignment(layers, heads, width, logits, vocab, record);
  record.totalMeasured = Object.values(record).reduce((a, b) => a + b, 0);
}
function crossAttentions(output) {
  return Object.keys(output).filter((k) => k.startsWith("cross_attentions")).sort((a, b) => Number(a.split(".")[1]) - Number(b.split(".")[1])).map((k) => ({ data: output[k].data, dims: output[k].dims }));
}
function releaseOutput(output, encoder) { for (const v of Object.values(output)) if (v !== encoder) v.dispose?.(); }

let model = null, processor, decoder = null, gc = null, filters = null;
if (values["model-dir"]) {
  const modelDir = resolve(values["model-dir"]);
  // Only compare the revision actually used by Moonwave, never a similarly named model with different weights.
  for (const expected of MODELS[values.model].files) {
    const path = resolve(modelDir, expected.path);
    if (!existsSync(path) || statSync(path).size !== expected.size) throw new Error(`Missing or wrong-sized ${expected.path} for the pinned ${values.model} model`);
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    if (hash.digest("hex") !== expected.sha256) throw new Error(`SHA-256 mismatch for ${expected.path}`);
  }
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  const options = { local_files_only: true };
  processor = await AutoProcessor.from_pretrained(modelDir, options);
  model = await WhisperForConditionalGeneration.from_pretrained(modelDir, { ...options, dtype: "q8", device: "cpu", session_options: { intraOpNumThreads: threads, interOpNumThreads: 1, enableCpuMemArena: false, enableMemPattern: false } });
  const expected = values.model === "base" ? 512 : 768;
  if (model.config.model_type !== "whisper" || model.config.d_model !== expected) throw new Error(`--model ${values.model} does not match the provided Whisper model directory`);
  gc = model.generation_config;
  const eos = Array.isArray(gc.eos_token_id) ? gc.eos_token_id[0] : gc.eos_token_id;
  const prefix = [gc.decoder_start_token_id, gc.lang_to_id["<|en|>"], gc.task_to_id.transcribe, gc.no_timestamps_token_id];
  const ids = [...prefix, ...text, eos];
  decoder = new Tensor("int64", BigInt64Array.from(ids.map(BigInt)), [1, ids.length]);
  if (native) {
    const c = featuresConfig(processor);
    if (c.feature_size !== 80 || c.sampling_rate !== 16000 || c.n_fft !== 400 || c.hop_length !== 160 || c.n_samples !== 480000 || c.nb_max_frames !== 3000 || !Array.isArray(c.mel_filters) || c.mel_filters.length !== 80 || c.mel_filters.some((row) => !Array.isArray(row) || row.length !== 201)) {
      throw new Error("Native mel benchmark requires the worker's verified Whisper 80/400/160/3000 configuration");
    }
    filters = Float32Array.from(c.mel_filters.flat());
  }
} else {
  processor = new WhisperFeatureExtractor({ feature_size: 80, sampling_rate: 16000, hop_length: 160, n_fft: 400, n_samples: 480000, nb_max_frames: 3000 });
  if (native) filters = Float32Array.from(processor.config.mel_filters.flat());
}
async function encode(features) {
  return (await model._prepare_encoder_decoder_kwargs_for_generation({ inputs_tensor: features, model_inputs: { input_features: features }, model_input_name: "input_features", generation_config: gc })).encoder_outputs;
}

if (values.mode === "1") {
  let layers, heads, logits, vocab, capturedOutput, capturedEncoder;
  const width = model?.config.median_filter_width ?? defaultWidth;
  if (model) {
    // One capture outside the measurements; the same live tensors are read on each component pass.
    const features = (await processor(pcm)).input_features;
    capturedEncoder = await encode(features);
    features.dispose?.();
    capturedOutput = await model({ encoder_outputs: capturedEncoder, decoder_input_ids: decoder });
    layers = crossAttentions(capturedOutput);
    heads = gc.alignment_heads;
    vocab = capturedOutput.logits.dims[2];
    logits = capturedOutput.logits.data;
  } else {
    // Whisper base-like dimensions, but synthetic values and an explicit, non-model head list.
    const tokens = 225, headCount = 8;
    vocab = 51865;
    const dims = [1, headCount, tokens, frames];
    layers = Array.from({ length: 6 }, () => ({ data: Float32Array.from({ length: headCount * tokens * frames }, () => random()), dims }));
    heads = [[3, 0], [3, 3], [3, 4], [4, 0], [4, 3], [5, 3], [5, 6], [5, 7]];
    logits = Float32Array.from({ length: tokens * vocab }, () => (random() - 0.5) * 10);
  }
  for (let i = 0; i < warmup + windows; i++) {
    const r = {}, start = begin(i);
    await components(processor, layers, heads, width, logits, vocab, filters, r);
    finish(i, r, start);
  }
  if (capturedOutput) releaseOutput(capturedOutput, capturedEncoder);
  capturedEncoder?.dispose?.();
} else {
  const heard = new Map();
  if (values.cached) {
    const features = await preprocess(processor, filters);
    heard.set("window", await encode(features));
    features.dispose?.();
  }
  for (let i = 0; i < warmup + windows; i++) {
    const r = {}, start = begin(i);
    let encoder = heard.get("window");
    if (!encoder) {
      let t = now();
      const features = await preprocess(processor, filters);
      r.processor = now() - t;
      t = now();
      encoder = await encode(features);
      r.encoder = now() - t;
      features.dispose?.();
    }
    let t = now();
    const output = await model({ encoder_outputs: encoder, decoder_input_ids: decoder });
    r.decoder = now() - t;
    const layers = crossAttentions(output);
    measureAlignment(layers, gc.alignment_heads, model.config.median_filter_width ?? defaultWidth, output.logits.data, output.logits.dims[2], r);
    releaseOutput(output, encoder);
    if (!values.cached) encoder.dispose?.();
    r.totalMeasured = Object.values(r).reduce((a, b) => a + b, 0);
    finish(i, r, start);
  }
  for (const encoder of heard.values()) encoder.dispose?.();
}
decoder?.dispose?.();
if (model) await model.dispose();
report();
