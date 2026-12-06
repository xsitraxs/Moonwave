import assert from "node:assert/strict";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { AutoProcessor, env, type Processor } from "@huggingface/transformers";
import { loadNativeSync, nativeMelConfig, type NativeSync } from "./native-sync.ts";
import { tokenTimes, type Attention } from "./timing.ts";

const native = loadNativeSync();
const missing = native ? undefined : "optional native addon not built; run node native/moonwave-sync/build.mjs";
let seed = 0xdecafbad;
function random(): number { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 0x100000000; }
function probability(logits: Float32Array, vocab: number, row: number, token: number): number {
  const off = row * vocab;
  let max = -Infinity;
  for (let i = 0; i < vocab; i++) max = Math.max(max, logits[off + i]!);
  let sum = 0;
  for (let i = 0; i < vocab; i++) sum += Math.exp(logits[off + i]! - max);
  return Math.exp(logits[off + token]! - max - Math.log(sum));
}

test("optional addon loader uses only the expected source or bundled root and falls back when absent", () => {
  const temp = mkdtempSync(join(tmpdir(), "moonwave-native-loader-"));
  try {
    const source = resolve(import.meta.dirname, "native-sync.ts");
    const bundled = join(temp, "app.asar", "out", "main", "native-sync.ts");
    const sourceCopy = join(temp, "project", "src", "main", "lyrics-sync", "native-sync.ts");
    for (const path of [bundled, sourceCopy]) { mkdirSync(dirname(path), { recursive: true }); cpSync(source, path); }
    const check = (module: string, expected: boolean) => {
      const script = `import {loadNativeSync} from ${JSON.stringify(pathToFileURL(module).href)}; if (Boolean(loadNativeSync()) !== ${expected}) process.exit(2);`;
      const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
      assert.equal(run.status, 0, run.stderr);
    };
    check(bundled, false);
    check(sourceCopy, false);
    const name = `moonwave-sync.${process.platform}-${process.arch}.node`;
    const packagedBinary = join(temp, "app.asar", "native", "moonwave-sync", name);
    mkdirSync(dirname(packagedBinary), { recursive: true });
    writeFileSync(packagedBinary, "not a native addon");
    check(bundled, false); // An incompatible/corrupt binary also falls back instead of breaking the worker.
    if (native) {
      const binary = resolve(import.meta.dirname, "../../../native/moonwave-sync", name);
      // Never load an unexpected native/ sibling outside app.asar just because the optional addon is missing.
      for (const outside of [join(temp, "native", "moonwave-sync", name), join(temp, "project", "src", "native", "moonwave-sync", name)]) {
        mkdirSync(dirname(outside), { recursive: true });
        cpSync(binary, outside);
      }
      check(bundled, false);
      check(sourceCopy, false);
      for (const to of [join(temp, "app.asar", "native", "moonwave-sync", name), join(temp, "project", "native", "moonwave-sync", name)]) {
        mkdirSync(dirname(to), { recursive: true });
        cpSync(binary, to);
      }
      check(bundled, true);
      check(sourceCopy, true);
    }
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test("unsupported processor settings stay on the JS path", () => {
  const fake = { feature_extractor: { config: { feature_size: 80, sampling_rate: 16000, n_fft: 512, hop_length: 160, n_samples: 480000, nb_max_frames: 3000, mel_filters: [] } } } as unknown as Processor;
  assert.equal(nativeMelConfig(fake), null);
});

test("packaging includes and unpacks the optional native addon on each platform", () => {
  const pkg = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../../package.json"), "utf8")) as { build: { files: string[]; asarUnpack: string[]; mac: { files: string[] }; win: { files: string[] }; linux: { files: string[] } } };
  const pattern = "native/moonwave-sync/*.node";
  assert.ok(pkg.build.asarUnpack.includes(pattern));
  for (const files of [pkg.build.files, pkg.build.mac.files, pkg.build.win.files, pkg.build.linux.files]) assert.ok(files.includes(pattern));
  assert.ok(pkg.build.asarUnpack.includes("node_modules/onnxruntime-node/bin/**"));
});

test("native combined alignment matches optimized JS on randomized tensors and ties", { skip: missing }, () => {
  assert.ok(native);
  let maxProbabilityDiff = 0;
  for (let trial = 0; trial < 100; trial++) {
    const tokens = 5 + Math.floor(random() * 18), stride = 7 + Math.floor(random() * 32);
    const frames = 5 + Math.floor(random() * (stride - 4));
    const skip = Math.floor(random() * 3), width = [1, 3, 5, 7, 9][trial % 5]!, vocab = 37;
    const precision = [0.02, 0.01, 0.05][trial % 3]!;
    const layers: Attention[] = Array.from({ length: 2 }, () => {
      // Attention, logits and tokens are nonzero-offset views into larger buffers, as in the worker.
      const count = 2 * tokens * stride;
      const data = new Float32Array(count + 9).subarray(4, 4 + count);
      // A constant column exercises zero spread / NaN inside the JS algorithm, not invalid input.
      for (let i = 0; i < count; i++) data[i] = trial % 8 === 0 && i % stride === 0 ? 0 : trial % 5 === 0 ? Math.floor(random() * 5) : random() * 2 - 1;
      return { dims: [1, 2, tokens, stride], data };
    });
    const heads = [[0, 0], [0, 1], [1, 1]];
    // Exercise nonzero TypedArray byte offsets too.
    const logitsView = new Float32Array(tokens * vocab + 9);
    const logits = logitsView.subarray(4, 4 + tokens * vocab);
    for (let i = 0; i < logits.length; i++) logits[i] = trial % 9 === 0 ? 1000 : (random() - 0.5) * 30;
    const text = new Uint32Array(tokens - skip + 4).subarray(3, 3 + tokens - skip - 2);
    for (let i = 0; i < text.length; i++) text[i] = Math.floor(random() * vocab);
    const expectedTimes = tokenTimes(layers, heads, frames, skip, width, precision);
    const result: ReturnType<NativeSync["extractWindowTiming"]> = native.extractWindowTiming(layers, heads, frames, skip, width, precision, logits, vocab, text, 1 + trial % 2);
    assert.deepEqual(result.starts, [...expectedTimes.subarray(skip, skip + text.length)], `starts trial ${trial}`);
    assert.equal(result.end, expectedTimes[skip + text.length], `end trial ${trial}`);
    for (let j = 0; j < text.length; j++) {
      const diff = Math.abs(result.probs[j]! - probability(logits, vocab, skip + j, text[j]!));
      maxProbabilityDiff = Math.max(maxProbabilityDiff, diff);
      assert.ok(diff <= 1e-5, `probability trial ${trial}, index ${j}: ${diff}`);
    }
  }
  console.log(`alignment: maximum probability difference = ${maxProbabilityDiff}`);
});

test("native combined alignment also matches a full-size 220-token window", { skip: missing }, () => {
  assert.ok(native);
  const tokens = 225, frames = 1500, vocab = 51865, skip = 3;
  const layers: Attention[] = [{ dims: [1, 2, tokens, frames], data: Float32Array.from({ length: 2 * tokens * frames }, () => random()) }];
  const heads = [[0, 0], [0, 1]];
  const logits = Float32Array.from({ length: tokens * vocab }, () => (random() - 0.5) * 12);
  const text = Uint32Array.from({ length: 220 }, (_, i) => 1000 + i);
  const expected = tokenTimes(layers, heads, frames, skip);
  const result: ReturnType<NativeSync["extractWindowTiming"]> = native.extractWindowTiming(layers, heads, frames, skip, 7, 0.02, logits, vocab, text, 1);
  assert.deepEqual(result.starts, [...expected.subarray(skip, skip + text.length)]);
  assert.equal(result.end, expected[skip + text.length]);
  for (let i = 0; i < text.length; i++) assert.ok(Math.abs(result.probs[i]! - probability(logits, vocab, skip + i, text[i]!)) <= 1e-5);
});

test("native mel matches transformers.js AutoProcessor on silence, noise, sine and short audio", { skip: missing }, async () => {
  assert.ok(native);
  env.allowRemoteModels = false;
  // The fixture omits processor_class only to avoid loading an unrelated tokenizer. AutoProcessor still constructs
  // the same WhisperFeatureExtractor and generated Slaney filter bank as the real base/small processor.
  // Set this variable to a downloaded timestamped model directory to additionally exercise its real configuration.
  const model = process.env.MOONWAVE_WHISPER_MODEL_DIR ?? resolve(import.meta.dirname, "test-fixtures");
  const processor = await AutoProcessor.from_pretrained(model, { local_files_only: true });
  const config = nativeMelConfig(processor);
  assert.ok(config, "expected the verified Whisper 80/400/160/3000 configuration");
  const filters = new Float32Array(config.filters.length + 8).subarray(4, 4 + config.filters.length);
  filters.set(config.filters);
  const offsetPcm = new Float32Array(48030).subarray(13, 48030);
  for (let i = 0; i < offsetPcm.length; i++) offsetPcm[i] = 0.1 * Math.sin((2 * Math.PI * 440 * i) / 16000);
  const cases: [string, Float32Array][] = [
    ["empty", new Float32Array(0)],
    ["silence", new Float32Array(480000)],
    ["white noise", Float32Array.from({ length: 480000 }, () => (random() - 0.5) * 0.2)],
    ["sine", Float32Array.from({ length: 480000 }, (_, i) => 0.1 * Math.sin((2 * Math.PI * 440 * i) / 16000))],
    ["short", Float32Array.from({ length: 48017 }, (_, i) => 0.1 * Math.sin((2 * Math.PI * 440 * i) / 16000))],
    ["short nonzero-offset PCM", offsetPcm],
    ["one sample", new Float32Array([0.5])],
    ["long (truncated)", Float32Array.from({ length: 480777 }, (_, i) => i >= 480000 ? 0.75 : 0.1 * Math.sin((2 * Math.PI * 220 * i) / 16000))],
  ];
  for (const [name, pcm] of cases) {
    const js = (await processor(pcm)).input_features;
    const rust = native.whisperMelSpectrogram(pcm, filters, config.nFft, config.hopLength);
    assert.deepEqual(js.dims, [1, 80, 3000]);
    assert.equal(rust.length, js.data.length);
    let max = 0, sum = 0;
    for (let i = 0; i < rust.length; i++) {
      const diff = Math.abs(rust[i]! - (js.data as Float32Array)[i]!);
      max = Math.max(max, diff);
      sum += diff * diff;
    }
    const rmse = Math.sqrt(sum / rust.length);
    console.log(`${name}: max_abs_diff=${max}, RMSE=${rmse}`);
    assert.ok(max < 1e-4, `${name}: max_abs_diff=${max}`);
    assert.ok(rmse < 1e-5, `${name}: RMSE=${rmse}`);
    js.dispose?.();
  }
});

test("native boundary rejects invalid inputs without a process crash", { skip: missing }, () => {
  assert.ok(native);
  const data = Float32Array.from({ length: 3 * 6 }, (_, i) => i / 10);
  const layers = [{ data, dims: [1, 1, 3, 6] }], heads = [[0, 0]], logits = new Float32Array(3 * 5), tokens = new Uint32Array([1]);
  const call = (l: Attention[] = layers, h = heads, frames = 6, skip = 0, width = 7, ls: Float32Array = logits, vocab = 5, ts: Uint32Array = tokens, threads = 1) =>
    native.extractWindowTiming(l, h, frames, skip, width, 0.02, ls, vocab, ts, threads);
  assert.throws(() => call(layers, heads, 0));
  for (const invalid of [-1, 1.5, NaN, Infinity, -Infinity, 2 ** 32]) {
    assert.throws(() => call(layers, heads, invalid));
    assert.throws(() => call([{ data, dims: [1, 1, 3, invalid] }]));
    assert.throws(() => call(layers, [[0, invalid]]));
    assert.throws(() => native.whisperMelSpectrogram(new Float32Array(4), new Float32Array(80 * 201), invalid, 160));
  }
  assert.throws(() => call(layers, heads, 6, 3));
  assert.throws(() => call(layers, heads, 6, 0, 0));
  assert.throws(() => call(layers, heads, 6, 0, 2));
  assert.throws(() => native.extractWindowTiming(layers, heads, 6, 0, 7, Number.MAX_VALUE, logits, 5, tokens, 1));
  assert.throws(() => native.extractWindowTiming(layers, heads, 6, 0, 7, NaN, logits, 5, tokens, 1));
  assert.throws(() => call(layers, []));
  assert.throws(() => call(layers, [[0, 9]]));
  assert.throws(() => call([{ data, dims: [1, 1, 3, 7] }]));
  assert.throws(() => call(layers, heads, 6, 0, 7, logits, 0));
  assert.throws(() => call(layers, heads, 6, 0, 7, logits, 5, new Uint32Array([5])));
  assert.throws(() => call(layers, heads, 6, 0, 7, logits.subarray(1)));
  assert.throws(() => call(layers, heads, 6, 0, 7, logits, 5, tokens, 0));
  assert.throws(() => call(layers, heads, 6, 0, 7, logits, 5, tokens, 5));
  assert.throws(() => call([{ data: new Float64Array(18) as unknown as Float32Array, dims: [1, 1, 3, 6] }]));
  const nonNumber = "6" as unknown as number;
  assert.throws(() => call(layers, heads, nonNumber));
  assert.throws(() => call([{ data, dims: [1, 1, 3, nonNumber] }]));
  assert.throws(() => call(layers, [[0, nonNumber]]));
  assert.throws(() => native.extractWindowTiming(layers, heads, 6, 0, 7, nonNumber, logits, 5, tokens, 1));
  assert.throws(() => call(layers, heads, 6, 0, 7, Array(15).fill(0) as unknown as Float32Array));
  assert.throws(() => call(layers, heads, 6, 0, 7, logits, 5, [1] as unknown as Uint32Array));
  assert.throws(() => native.whisperMelSpectrogram([0] as unknown as Float32Array, new Float32Array(80 * 201), 400, 160));
  for (const value of [NaN, Infinity, -Infinity]) {
    const badData = data.slice(); badData[0] = value;
    const badLogits = logits.slice(); badLogits[0] = value;
    assert.throws(() => call([{ data: badData, dims: [1, 1, 3, 6] }]));
    assert.throws(() => call(layers, heads, 6, 0, 7, badLogits));
    assert.throws(() => native.whisperMelSpectrogram(new Float32Array([value]), new Float32Array(80 * 201), 400, 160));
    const badFilters = new Float32Array(80 * 201); badFilters[0] = value;
    assert.throws(() => native.whisperMelSpectrogram(new Float32Array(4), badFilters, 400, 160));
  }
  assert.throws(() => native.whisperMelSpectrogram(new Float32Array(4), new Float32Array(1), 400, 160));
});
