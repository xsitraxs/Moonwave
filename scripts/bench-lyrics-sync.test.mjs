import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "..");
const script = resolve(root, "scripts/bench-lyrics-sync.mjs");
const run = (...args) => {
  const env = { ...process.env };
  delete env.MOONWAVE_WHISPER_MODEL_DIR;
  return spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8", timeout: 60_000, env });
};

test("synthetic benchmark reports paired stages and genuinely measured groups", { timeout: 75_000 }, () => {
  const temp = mkdtempSync(join(tmpdir(), "moonwave-benchmark-"));
  try {
    const json = join(temp, "result.json");
    const child = run("--mode", "1", "--model", "base", "--impl", "js", "--windows", "2", "--warmup", "0", "--threads", "1", "--group-size", "2", "--json", json);
    assert.equal(child.status, 0, child.stderr || child.error?.message);
    const result = JSON.parse(readFileSync(json, "utf8"));
    assert.equal(result.workload, "synthetic-tensors");
    assert.equal(result.mode, 1);
    assert.equal(result.summary.encoder, undefined);
    assert.equal(result.summary.decoder, undefined);
    assert.equal(result.groups.size, 2);
    assert.equal(result.groups.samples.length, 1);
    const { processor, tokenTimes, logProb, alignmentCombined, totalWindow } = result.summary;
    assert.equal(processor.samples.length, 2);
    assert.equal(totalWindow.samples.length, 2);
    for (let i = 0; i < 2; i++) assert.ok(Math.abs(alignmentCombined.samples[i] - tokenTimes.samples[i] - logProb.samples[i]) < 1e-9);
    assert.ok(result.groups.samples[0] >= totalWindow.samples[0] + totalWindow.samples[1]);
    assert.equal(totalWindow.p95, Math.max(...totalWindow.samples));
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test("model benchmark separates tensor capture, uncached inference and cache hits", { timeout: 90_000 }, () => {
  const temp = mkdtempSync(join(tmpdir(), "moonwave-benchmark-mock-"));
  try {
    const modelDir = join(temp, "model");
    mkdirSync(modelDir);
    const config = "{}";
    writeFileSync(join(modelDir, "config.json"), config);
    // Replace only the model/manifest imports in this test: this exercises benchmark control flow, not real ONNX.
    const manifest = join(temp, "manifest.mjs");
    const checksum = createHash("sha256").update(config).digest("hex");
    writeFileSync(manifest, `export const MODELS = { base: { files: [{ path: 'config.json', size: 2, sha256: '${checksum}' }] } };`);
    const mock = join(temp, "transformers.mjs");
    writeFileSync(mock, `
      import { writeFileSync } from 'node:fs';
      const counts = { processor: 0, encoder: 0, decoder: 0 };
      export const env = {};
      export class Tensor { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; } dispose() {} }
      export class WhisperFeatureExtractor {}
      const processor = async () => { counts.processor++; return { input_features: new Tensor('float32', new Float32Array(80 * 3000), [1, 80, 3000]) }; };
      processor.feature_extractor = { config: { feature_size: 80, sampling_rate: 16000, n_fft: 400, hop_length: 160, n_samples: 480000, nb_max_frames: 3000, mel_filters: Array.from({ length: 80 }, () => Array(201).fill(0)) } };
      export class AutoProcessor { static async from_pretrained() { return processor; } }
      const model = async ({ encoder_outputs, decoder_input_ids }) => {
        if (!encoder_outputs) throw new Error('missing encoder output');
        counts.decoder++;
        const tokens = decoder_input_ids.dims[1], frames = 1500, vocab = 1220;
        const data = Float32Array.from({ length: tokens * frames }, (_, i) => ((i * 31) % 97) / 97);
        return { logits: new Tensor('float32', new Float32Array(tokens * vocab), [1, tokens, vocab]), 'cross_attentions.0': new Tensor('float32', data, [1, 1, tokens, frames]) };
      };
      model.config = { model_type: 'whisper', d_model: 512, median_filter_width: 7 };
      model.generation_config = { decoder_start_token_id: 1, lang_to_id: { '<|en|>': 2 }, task_to_id: { transcribe: 3 }, no_timestamps_token_id: 4, eos_token_id: 5, alignment_heads: [[0, 0]] };
      model._prepare_encoder_decoder_kwargs_for_generation = async ({ inputs_tensor }) => {
        if (inputs_tensor.dims.join(',') !== '1,80,3000') throw new Error('wrong feature dimensions');
        counts.encoder++;
        return { encoder_outputs: new Tensor('float32', new Float32Array([1]), [1, 1]) };
      };
      model.dispose = async () => writeFileSync(process.env.MOONWAVE_BENCH_TEST_COUNTS, JSON.stringify(counts));
      export class WhisperForConditionalGeneration { static async from_pretrained() { return model; } }
    `);
    const hook = join(temp, "hook.mjs");
    writeFileSync(hook, `
      import { registerHooks } from 'node:module';
      const bench = ${JSON.stringify(pathToFileURL(script).href)};
      registerHooks({ resolve(specifier, context, next) {
        if (context.parentURL === bench && specifier === '@huggingface/transformers') return { url: ${JSON.stringify(pathToFileURL(mock).href)}, shortCircuit: true };
        if (context.parentURL === bench && specifier === '../src/main/lyrics-sync/model-files.ts') return { url: ${JSON.stringify(pathToFileURL(manifest).href)}, shortCircuit: true };
        return next(specifier, context);
      }});
    `);
    const cases = [
      ["1", false, { processor: 3, encoder: 1, decoder: 1 }, false, "js"],
      ["2", false, { processor: 2, encoder: 2, decoder: 2 }, false, "js"],
      ["2", true, { processor: 1, encoder: 1, decoder: 2 }, false, "js"],
      ["2", false, { processor: 2, encoder: 2, decoder: 2 }, true, "js"],
      ["2", true, { processor: 1, encoder: 1, decoder: 2 }, true, "js"],
    ];
    const addon = resolve(root, `native/moonwave-sync/moonwave-sync.${process.platform}-${process.arch}.node`);
    let usableNative = false;
    try {
      const module = createRequire(import.meta.url)(addon);
      usableNative = typeof module.extractWindowTiming === "function" && typeof module.whisperMelSpectrogram === "function";
    } catch { /* The addon is optional, including when it has an unsupported ABI. */ }
    if (usableNative) cases.push(
      ["1", false, { processor: 1, encoder: 1, decoder: 1 }, false, "rust"],
      ["2", false, { processor: 0, encoder: 3, decoder: 3 }, true, "rust"],
      ["2", true, { processor: 0, encoder: 1, decoder: 3 }, true, "rust"],
    );
    for (const [mode, cached, expected, fromEnv, impl] of cases) {
      const json = join(temp, `result-${mode}-${cached}-${fromEnv}-${impl}.json`), counts = join(temp, `counts-${mode}-${cached}-${fromEnv}-${impl}.json`);
      const args = ["--import", pathToFileURL(hook).href, script, "--mode", mode, "--model", "base", "--impl", impl, "--windows", "2", "--warmup", "0", "--threads", "1", "--group-size", "2", "--json", json];
      if (!fromEnv) args.push("--model-dir", modelDir);
      if (cached) args.push("--cached");
      // An explicit --model-dir must take precedence over an invalid environment path.
      const env = { ...process.env, MOONWAVE_BENCH_TEST_COUNTS: counts, MOONWAVE_WHISPER_MODEL_DIR: fromEnv ? modelDir : join(temp, "does-not-exist") };
      const child = spawnSync(process.execPath, args, { cwd: root, encoding: "utf8", timeout: 25_000, env });
      assert.equal(child.status, 0, child.stderr || child.error?.message);
      assert.deepEqual(JSON.parse(readFileSync(counts, "utf8")), expected);
      const result = JSON.parse(readFileSync(json, "utf8"));
      assert.equal(result.workload, "real-model/synthetic-audio-and-tokens");
      assert.equal(result.modelDir, modelDir);
      if (impl === "rust") {
        assert.equal(result.probabilityValidation.tokens, 220);
        assert.ok(result.probabilityValidation.maxAbsDiff <= 1e-5);
      } else assert.equal(result.probabilityValidation, null);
      assert.equal(result.groups.samples.length, 1);
      assert.equal(result.summary.totalWindow.samples.length, 2);
      assert.equal(Boolean(result.summary.encoder), mode === "2" && !cached);
      assert.equal(Boolean(result.summary.processor), !cached);
      assert.equal(Boolean(result.summary.decoder), mode === "2");
    }
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test("real-model benchmark fails rather than silently substituting synthetic tensors", { timeout: 75_000 }, () => {
  const noModel = run("--mode", "2", "--model", "base", "--impl", "js", "--windows", "1");
  assert.notEqual(noModel.status, 0);
  assert.match(noModel.stderr, /--model-dir/);
  const temp = mkdtempSync(join(tmpdir(), "moonwave-bad-model-"));
  try {
    writeFileSync(join(temp, "config.json"), "{}");
    const badModel = run("--mode", "1", "--model", "base", "--model-dir", temp, "--impl", "js", "--windows", "1");
    assert.notEqual(badModel.status, 0);
    assert.match(badModel.stderr, /wrong-sized config\.json/);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});
