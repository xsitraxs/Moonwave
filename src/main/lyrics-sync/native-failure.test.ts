import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

interface Result {
  ok: boolean;
  error?: string;
  alignment?: { confidence: number; coverage: number; lines: { t: number; end: number; text: string }[] };
  counts: { processor: number; encoder: number; mel: number; timing: number };
}

/**
 * The addon is optional, and "optional" must survive a binary that loads but then throws: the worker has to finish the
 * job on the JavaScript path instead of failing it. This runs the real worker with a stub `./native-sync` whose calls
 * throw, a fake model/tokenizer and the real feature extractor, align.ts and both timing implementations.
 */
function runWorker(failing: boolean): Result {
  const temp = mkdtempSync(join(tmpdir(), "moonwave-native-failure-"));
  try {
    const worker = pathToFileURL(resolve(import.meta.dirname, "worker.ts")).href;
    const root = resolve(import.meta.dirname, "../../..");
    const wrapper = join(temp, "wrapper.mjs");
    writeFileSync(wrapper, `
      export { nativeMelConfig } from ${JSON.stringify(pathToFileURL(resolve(import.meta.dirname, "native-sync.ts")).href)};
      export function loadNativeSync() {
        if (${!failing}) return null;
        const fail = (fn) => () => { globalThis.counts[fn]++; throw new Error("the native addon failed"); };
        return { whisperMelSpectrogram: fail("mel"), extractWindowTiming: fail("timing") };
      }
    `);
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
      console.log(JSON.stringify({ ...reply, counts }));
    `;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: root, encoding: "utf8", timeout: 40_000 });
    assert.equal(child.status, 0, child.stderr || child.error?.message || "worker test process failed");
    return JSON.parse(child.stdout) as Result;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

test("a native addon that throws falls back to JavaScript instead of failing the job", { timeout: 90_000 }, () => {
  const baseline = runWorker(false);
  assert.ok(baseline.ok, baseline.error ?? "the JavaScript worker failed");
  assert.deepEqual(baseline.counts, { processor: 1, encoder: 1, mel: 0, timing: 0 });

  const failing = runWorker(true);
  // Both native stages were tried and threw; the JavaScript ones then produced the same alignment.
  assert.ok(failing.ok, failing.error ?? "the worker failed instead of falling back");
  assert.deepEqual(failing.counts, { processor: 1, encoder: 1, mel: 1, timing: 1 });
  assert.equal(failing.alignment?.coverage, baseline.alignment?.coverage);
  assert.deepEqual(failing.alignment?.lines.map((l) => [l.t, l.end, l.text]), baseline.alignment?.lines.map((l) => [l.t, l.end, l.text]));
});
