import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { loadNativeSync } from "./native-sync.ts";

interface Result {
  reply: { ok: boolean; error?: string; language?: string; alignment?: { confidence: number; coverage: number; lines: { t: number; end: number; text: string; words: { t: number; end: number; text: string }[] }[] } };
  counts: { processor: number; encoder: number; mel: number; timing: number };
}

/** Compare the worker's final alignment while allowing the documented native float32 probability rounding. */
function same(actual: unknown, expected: unknown): void {
  if (typeof actual === "number" && typeof expected === "number") {
    assert.ok(Math.abs(actual - expected) <= 1e-5, `${actual} versus ${expected}`);
  } else if (Array.isArray(actual) && Array.isArray(expected)) {
    assert.equal(actual.length, expected.length);
    actual.forEach((value: unknown, i: number) => same(value, expected[i]));
  } else if (actual && expected && typeof actual === "object" && typeof expected === "object") {
    const a = actual as Record<string, unknown>, e = expected as Record<string, unknown>;
    assert.deepEqual(Object.keys(a).sort(), Object.keys(e).sort());
    for (const key of Object.keys(a)) same(a[key], e[key]);
  } else assert.deepEqual(actual, expected);
}

test("worker uses JS without the addon and the native path preserves its alignment", { timeout: 90_000 }, (t) => {
  const temp = mkdtempSync(join(tmpdir(), "moonwave-worker-native-"));
  try {
    const sourceLoader = resolve(import.meta.dirname, "native-sync.ts");
    // An isolated app layout with no native binary exercises the actual loader's fallback, without moving a binary
    // that other tests may be using. The worker and the real feature extractor still execute in a child process.
    const missingLoader = join(temp, "missing", "app.asar", "out", "main", "native-sync.ts");
    mkdirSync(dirname(missingLoader), { recursive: true });
    cpSync(sourceLoader, missingLoader);
    const worker = pathToFileURL(resolve(import.meta.dirname, "worker.ts")).href;
    const root = resolve(import.meta.dirname, "../../..");

    const run = (loader: string, unsupported: boolean): Result => {
      const wrapper = join(temp, `wrapper-${loader === missingLoader ? "missing" : unsupported ? "unsupported" : "native"}.mjs`);
      const loaderUrl = JSON.stringify(pathToFileURL(loader).href);
      writeFileSync(wrapper, `
        import { loadNativeSync as load, nativeMelConfig } from ${loaderUrl};
        export { nativeMelConfig };
        export function loadNativeSync() {
          const addon = load();
          if (!addon) return null;
          return {
            whisperMelSpectrogram(...args) { globalThis.counts.mel++; return addon.whisperMelSpectrogram(...args); },
            extractWindowTiming(...args) { globalThis.counts.timing++; return addon.extractWindowTiming(...args); },
          };
        }
      `);
      // Only the model/tokenizer are fake; worker.ts, align.ts, the feature extractor and both timing paths are real.
      const script = `
        import { registerHooks } from 'node:module';
        const worker = ${JSON.stringify(worker)}, wrapper = ${JSON.stringify(pathToFileURL(wrapper).href)};
        registerHooks({ resolve(specifier, context, next) {
          if (context.parentURL === worker && specifier === './native-sync') return { url: wrapper, shortCircuit: true };
          if (context.parentURL === worker && (specifier === './align' || specifier === './timing')) return next(specifier + '.ts', context);
          return next(specifier, context);
        }});
        const h = await import('@huggingface/transformers');
        const counts = globalThis.counts = { processor: 0, encoder: 0, mel: 0, timing: 0 };
        const extractor = new h.WhisperFeatureExtractor({ feature_size: 80, sampling_rate: 16000, hop_length: 160, n_fft: 400, n_samples: 480000, nb_max_frames: 3000 });
        if (${unsupported}) extractor.config.sampling_rate = 8000;
        const processor = async (audio) => { counts.processor++; return extractor(audio); };
        processor.feature_extractor = extractor;
        const model = async ({ decoder_input_ids }) => {
          const tokens = decoder_input_ids.dims[1], frames = 250, vocab = 16;
          const attention = Float32Array.from({ length: tokens * frames }, (_, i) => Math.sin((1 + Math.floor(i / frames)) * (i % frames + 1) * 0.01));
          const logits = new Float32Array(tokens * vocab).fill(-2);
          for (let row = 0; row < tokens; row++) logits[row * vocab + 6] = 4.5;
          return { logits: new h.Tensor('float32', logits, [1, tokens, vocab]), 'cross_attentions.0': new h.Tensor('float32', attention, [1, 1, tokens, frames]) };
        };
        model.config = { median_filter_width: 7 };
        model.generation_config = { decoder_start_token_id: 0, lang_to_id: { '<|ru|>': 1, '<|en|>': 2 }, task_to_id: { transcribe: 3 }, no_timestamps_token_id: 4, eos_token_id: 5, alignment_heads: [[0, 0]] };
        model._prepare_encoder_decoder_kwargs_for_generation = async ({ inputs_tensor }) => {
          if (inputs_tensor.dims.join(',') !== '1,80,3000') throw new Error('unexpected feature shape');
          counts.encoder++;
          return { encoder_outputs: new h.Tensor('float32', new Float32Array([1]), [1, 1]) };
        };
        h.WhisperForConditionalGeneration.from_pretrained = async () => model;
        h.AutoProcessor.from_pretrained = async () => processor;
        h.AutoTokenizer.from_pretrained = async () => ({ encode: () => [6] });
        let receive, complete;
        const done = new Promise((resolve) => { complete = resolve; });
        Object.defineProperty(process, 'parentPort', { value: { on(_event, callback) { receive = callback; }, postMessage(message) { complete(message); } } });
        await import(worker);
        const pcm = Float32Array.from({ length: 80000 }, (_, i) => 0.1 * Math.sin(i * 0.03));
        receive({ data: { id: 1, root: '.', model: 'mock', pcm, lines: ['Привет мир'] } });
        const reply = await done;
        console.log(JSON.stringify({ reply, counts }));
      `;
      const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: root, encoding: "utf8", timeout: 40_000 });
      assert.equal(child.status, 0, child.stderr || child.error?.message || "worker test process failed");
      return JSON.parse(child.stdout) as Result;
    };

    const js = run(missingLoader, false);
    assert.ok(js.reply.ok, js.reply.error ?? "JS worker failed");
    assert.equal(js.reply.language, "ru");
    assert.equal(js.reply.alignment?.coverage, 1);
    assert.deepEqual(js.counts, { processor: 1, encoder: 1, mel: 0, timing: 0 });

    if (loadNativeSync()) {
      const native = run(sourceLoader, false);
      assert.ok(native.reply.ok, native.reply.error ?? "native worker failed");
      assert.deepEqual(native.counts, { processor: 0, encoder: 1, mel: 1, timing: 1 });
      same(native.reply.alignment, js.reply.alignment);

      const unsupported = run(sourceLoader, true);
      assert.ok(unsupported.reply.ok, unsupported.reply.error ?? "worker with unsupported mel configuration failed");
      assert.deepEqual(unsupported.counts, { processor: 1, encoder: 1, mel: 0, timing: 1 });
      same(unsupported.reply.alignment, js.reply.alignment);
    } else t.diagnostic("native comparison skipped: optional addon is not built");
  } finally { rmSync(temp, { recursive: true, force: true }); }
});
