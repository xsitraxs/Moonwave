import assert from "node:assert/strict";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { Worker } from "node:worker_threads";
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

test("electron-builder selects and unpacks matching platform addons without including other platforms", () => {
  const pkg = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../../package.json"), "utf8")) as { build: { files: string[]; asarUnpack: string[]; mac: { files: string[] }; win: { files: string[] }; linux: { files: string[] } } };
  const require = createRequire(import.meta.url);
  // Use electron-builder's actual matcher: global and platform `files` are additive, not overrides.
  const { getFileMatchers } = require("app-builder-lib/out/fileMatcher.js") as typeof import("app-builder-lib/out/fileMatcher.js");
  const temp = mkdtempSync(join(tmpdir(), "moonwave-native-packaging-"));
  try {
    const files = ["moonwave-sync.darwin-arm64.node", "moonwave-sync.darwin-x64.node", "moonwave-sync.win32-x64.node", "moonwave-sync.win32-arm64.node", "moonwave-sync.linux-x64.node", "moonwave-sync.linux-arm64.node", "unrelated.node"];
    const dir = join(temp, "native", "moonwave-sync");
    mkdirSync(dir, { recursive: true });
    for (const name of files) writeFileSync(join(dir, name), "fixture");
    for (const [platform, prefix] of [["mac", "darwin"], ["win", "win32"], ["linux", "linux"]] as const) {
      const options = { defaultSrc: temp, globalOutDir: join(temp, "dist"), macroExpander: (s: string) => s, customBuildOptions: pkg.build[platform] };
      const include = getFileMatchers(pkg.build, "files", join(temp, "app"), options)?.[0]?.createFilter();
      const unpack = getFileMatchers(pkg.build, "asarUnpack", join(temp, "app"), options)?.[0]?.createFilter();
      assert.ok(include);
      assert.ok(unpack);
      for (const parent of [join(temp, "native"), dir]) assert.ok(include(parent, statSync(parent)), `${platform}: traverse ${parent}`);
      for (const name of files) {
        const path = join(dir, name), shouldInclude = name.startsWith(`moonwave-sync.${prefix}-`);
        assert.equal(include(path, statSync(path)), shouldInclude, `${platform}: ${name}`);
        if (shouldInclude) assert.ok(unpack(path, statSync(path)), `${platform}: unpack ${name}`);
      }
    }
    // Like the onnxruntime-node exclusions next to them, the foreign-OS exclusions must be explicit: if a global
    // files pattern ever matched native/**, another OS's addon must still never enter this platform's installer.
    for (const [platform, foreign] of [["mac", ["win32", "linux"]], ["win", ["darwin", "linux"]], ["linux", ["win32", "darwin"]]] as const) {
      for (const os of foreign) {
        assert.ok(pkg.build[platform].files.includes(`!native/moonwave-sync/*${os}*.node`), `${platform}: missing "!native/moonwave-sync/*${os}*.node" in build.${platform}.files`);
      }
    }
    assert.ok(pkg.build.asarUnpack.includes("node_modules/onnxruntime-node/bin/**"));
  } finally { rmSync(temp, { recursive: true, force: true }); }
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
    const result: ReturnType<NativeSync["extractWindowTiming"]> = native.extractWindowTiming(layers, heads, frames, skip, width, precision, logits, vocab, text, 1 + trial % 4);
    assert.deepEqual(result.starts, [...expectedTimes.subarray(skip, skip + text.length)], `starts trial ${trial}`);
    assert.equal(result.end, expectedTimes[skip + text.length], `end trial ${trial}`);
    for (let j = 0; j < text.length; j++) {
      const diff = Math.abs(result.probs[j]! - probability(logits, vocab, skip + j, text[j]!));
      maxProbabilityDiff = Math.max(maxProbabilityDiff, diff);
      assert.ok(diff <= 1e-6, `probability trial ${trial}, index ${j}: ${diff}`);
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
  let maxProbabilityDiff = 0;
  for (let i = 0; i < text.length; i++) {
    const diff = Math.abs(result.probs[i]! - probability(logits, vocab, skip + i, text[i]!));
    maxProbabilityDiff = Math.max(maxProbabilityDiff, diff);
    assert.ok(diff <= 1e-6, `full window probability ${i}: ${diff}`);
  }
  console.log(`full-size alignment: maximum probability difference = ${maxProbabilityDiff}`);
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

test("fast softmax stays within 1e-6 of JS for adversarial and full-vocabulary logits", { skip: missing }, () => {
  assert.ok(native);
  const tokens = 8, frames = 8, skip = 1;
  const data = Float32Array.from({ length: tokens * frames }, (_, i) => ((i * 17) % 19) / 7);
  const layers = [{ data, dims: [1, 1, tokens, frames] }], heads = [[0, 0]];
  let maxProbabilityDiff = 0;
  let worst = "";
  for (const vocab of [2, 37, 51865]) {
    const text = Uint32Array.from({ length: 6 }, (_, i) => i % Math.min(3, vocab));
    for (const scenario of ["equal", "balanced", "shifted", "extremes", "varied"]) {
      const logits = new Float32Array(tokens * vocab);
      for (let row = 0; row < tokens; row++) {
        const view = logits.subarray(row * vocab, (row + 1) * vocab);
        if (scenario === "balanced") {
          view.fill(-80); view[0] = 0; view[1] = -0.3465736; if (vocab > 2) view[2] = -1.3862944;
        } else if (scenario === "shifted") {
          view.fill(999960); view[0] = 1_000_000; view[1] = 999999.625; if (vocab > 2) view[2] = 999998.625;
        } else if (scenario === "extremes") {
          view.fill(-3.4028234663852886e38); view[0] = 3.4028234663852886e38; view[1] = 0;
        } else if (scenario === "varied") {
          for (let i = 0; i < vocab; i++) view[i] = -((i * 37 + row * 13) % 201) / 17;
          view[0] = -0.001; view[1] = -0.35;
        }
      }
      const result = native.extractWindowTiming(layers, heads, frames, skip, 7, 0.02, logits, vocab, text, 4);
      for (let i = 0; i < text.length; i++) {
        const expected = probability(logits, vocab, skip + i, text[i]!);
        const diff = Math.abs(result.probs[i]! - expected);
        if (diff > maxProbabilityDiff) { maxProbabilityDiff = diff; worst = `${scenario}, vocab=${vocab}, token=${i}`; }
        assert.ok(result.probs[i]! >= 0 && result.probs[i]! <= 1);
        assert.ok(diff <= 1e-6, `${scenario}, vocab=${vocab}, token=${i}: ${diff}`);
      }
    }
  }
  // Sweep the concentrated two-class case densely, where a small denominator error matters most.
  const sweepTokens = 8192, sweepFrames = 4;
  const sweepData = Float32Array.from({ length: sweepTokens * sweepFrames }, (_, i) => (Math.floor(i / sweepFrames) % 19) + i % sweepFrames);
  const sweepLogits = new Float32Array(sweepTokens * 2);
  const sweepText = new Uint32Array(sweepTokens);
  for (let i = 0; i < sweepTokens; i++) {
    sweepLogits[2 * i] = 0;
    sweepLogits[2 * i + 1] = -8 * i / (sweepTokens - 1);
    sweepText[i] = i % 2;
  }
  const sweep = native.extractWindowTiming([{ data: sweepData, dims: [1, 1, sweepTokens, sweepFrames] }], heads, sweepFrames, 0, 7, 0.02, sweepLogits, 2, sweepText, 4);
  for (let i = 0; i < sweepTokens; i++) {
    const diff = Math.abs(sweep.probs[i]! - probability(sweepLogits, 2, i, sweepText[i]!));
    if (diff > maxProbabilityDiff) { maxProbabilityDiff = diff; worst = `two-class sweep, row=${i}`; }
    assert.ok(diff <= 1e-6, `${worst}: ${diff}`);
  }
  console.log(`adversarial softmax: maximum probability difference = ${maxProbabilityDiff} (${worst})`);
});

test("head order and results do not depend on thread count or repeated calls", { skip: missing }, () => {
  assert.ok(native);
  const tokens = 22, stride = 32, frames = 29, vocab = 71, skip = 2;
  const layers: Attention[] = Array.from({ length: 2 }, (_, layer) => ({
    dims: [1, 3, tokens, stride],
    data: Float32Array.from({ length: 3 * tokens * stride }, (_, i) => ((i * 113 + Math.floor(i / 7) + layer * 23) % 997 - 498) / 100),
  }));
  const heads = [[1, 2], [0, 0], [1, 1], [0, 1], [1, 0], [0, 2], [1, 2], [0, 0], [1, 0]];
  const logits = Float32Array.from({ length: tokens * vocab }, (_, i) => ((i * 31) % 103 - 51) / 7);
  const text = Uint32Array.from({ length: 17 }, (_, i) => i * 3 % vocab);
  const expectedTimes = tokenTimes(layers, heads, frames, skip);
  const baseline = native.extractWindowTiming(layers, heads, frames, skip, 7, 0.02, logits, vocab, text, 1);
  assert.deepEqual(baseline.starts, [...expectedTimes.subarray(skip, skip + text.length)]);
  assert.equal(baseline.end, expectedTimes[skip + text.length]);
  for (let repeat = 0; repeat < 3; repeat++) for (let threads = 1; threads <= 4; threads++) {
    const result: ReturnType<NativeSync["extractWindowTiming"]> = native.extractWindowTiming(layers, heads, frames, skip, 7, 0.02, logits, vocab, text, threads);
    assert.deepEqual(result, baseline, `repeat=${repeat}, threads=${threads}`);
  }
});

test("validation ignores unused attention slices but still checks every logit row", { skip: missing }, () => {
  assert.ok(native);
  const dims = [1, 2, 4, 8];
  const data = Float32Array.from({ length: 64 }, (_, i) => (i * 7) % 23);
  const other = new Float32Array(64).fill(NaN);
  const logits = new Float32Array(20), tokens = new Uint32Array([1]), heads = [[0, 0]];
  data[6] = NaN; data[7] = -Infinity; data[32] = Infinity;
  const layers = [{ data, dims }, { data: other, dims }];
  const call = (attention: Attention[], values: Float32Array) => native.extractWindowTiming(attention, heads, 6, 1, 7, 0.02, values, 5, tokens, 4);
  assert.doesNotThrow(() => call(layers, logits));
  for (const index of [0, 5, 8, 13, 16, 21, 24, 29]) {
    const bad = data.slice(); bad[index] = NaN;
    assert.throws(() => call([{ data: bad, dims }], logits), `attention index ${index}`);
  }
  // Prefix and suffix rows are not used for probabilities, but remain part of logit validation.
  for (const index of [0, 4, 5, 9, 10, 14, 15, 19]) {
    const bad = logits.slice(); bad[index] = Infinity;
    assert.throws(() => call(layers, bad), `logit index ${index}`);
  }
});

test("concurrent Node workers safely reuse bounded native pools", { skip: missing, timeout: 30_000 }, async () => {
  const binary = resolve(import.meta.dirname, "../../../native/moonwave-sync", `moonwave-sync.${process.platform}-${process.arch}.node`);
  const source = `
    const { parentPort, workerData } = require('node:worker_threads');
    const native = require(workerData);
    const tokens = 19, stride = 31, vocab = 37;
    const data = Float32Array.from({ length: 3 * tokens * stride }, (_, i) => ((i * 113 + Math.floor(i / 5)) % 997 - 498) / 100);
    const layers = [{ data, dims: [1, 3, tokens, stride] }];
    const heads = [[0, 2], [0, 0], [0, 1], [0, 2], [0, 0]];
    const logits = Float32Array.from({ length: tokens * vocab }, (_, i) => ((i * 31) % 103 - 51) / 7);
    const text = Uint32Array.from({ length: 15 }, (_, i) => i * 7 % vocab);
    const results = [];
    for (let n = 0; n < 8; n++) results.push(native.extractWindowTiming(layers, heads, 29, 2, 7, 0.02, logits, vocab, text, n % 4 + 1));
    parentPort.postMessage(results);
  `;
  const jobs = Array.from({ length: 8 }, () => new Promise<ReturnType<NativeSync["extractWindowTiming"]>[]>((resolveJob, reject) => {
    const worker = new Worker(source, { eval: true, workerData: binary });
    let result: ReturnType<NativeSync["extractWindowTiming"]>[] | undefined;
    worker.on("message", (message: ReturnType<NativeSync["extractWindowTiming"]>[]) => { result = message; });
    worker.on("error", reject);
    worker.on("exit", (code) => code === 0 && result ? resolveJob(result) : reject(new Error(`native test worker exited ${code}`)));
  }));
  const results = await Promise.all(jobs);
  const first = results[0]![0]!;
  for (const workerResults of results) for (const result of workerResults) assert.deepEqual(result, first);
});
