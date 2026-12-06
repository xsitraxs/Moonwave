import { AutoProcessor, AutoTokenizer, env, Tensor, WhisperForConditionalGeneration, type PreTrainedTokenizer, type Processor } from "@huggingface/transformers";
import { availableParallelism, constants, cpus, setPriority } from "node:os";
import { align, heardTimes, languageOf, SAMPLE_RATE, type Model, type WindowResult } from "./align";
import { tokenTimes, type Attention } from "./timing";
import { loadNativeSync, nativeMelConfig, type NativeMelConfig } from "./native-sync";

/**
 * The words-to-song worker (an Electron utility process, started for the job and closed when idle): Whisper (base, or small in the accurate mode) on
 * the CPU, half the cores (one to four), from the files main downloaded. It never writes words, only places the known ones (align.ts):
 * all of them (plain words), or a few to check a source's timing (`times`).
 *
 * It runs below normal OS priority and never uses more than half the machine's threads: a 100% CPU SIMD thread takes
 * the core Chromium's audio thread and the UI need.
 */

try {
  // the OS scheduler then always prefers playback and the page over background alignment
  setPriority(constants.priority.PRIORITY_BELOW_NORMAL);
} catch {
  /* unsupported or restricted (Windows, a sandbox): normal priority then */
}

/** half the machine's cores, at least one and at most four (a dual core runs two, a 4 core two, an 8 core four) */
const threads = Math.max(1, Math.min(4, Math.floor((availableParallelism?.() ?? cpus().length) / 2)));

/** frees a native tensor now rather than whenever V8's finalizer gets to it; safe on anything (or nothing) */
const disposeTensor = (t: unknown) => {
  try {
    (t as { dispose?: () => void } | null | undefined)?.dispose?.();
  } catch {
    /* already disposed */
  }
};

export interface Job {
  id: number;
  /** the folder the model files are in (userData/models) */
  root: string;
  /** which of them (model-files.ts) */
  model: string;
  /** mono, 16 kHz: the first job for a track sends it, a fallback for the same track omits it */
  pcm?: Float32Array;
  /** the track the sound is of (cache key with `source`): a new one drops whatever was kept */
  audioKey?: string;
  /** keep the sound in memory after this job: the `times` check may fall back to placing all the words */
  keepAudio?: boolean;
  lines: string[];
  /** the source's line times: only check them (heardTimes) */
  times?: number[];
}
export type Reply =
  | { id: number; ok: true; alignment?: Awaited<ReturnType<typeof align>>; heard?: Awaited<ReturnType<typeof heardTimes>>; language: string; ms: number; nativeError?: string }
  | { id: number; ok: false; error: string };

interface Whisper {
  model: WhisperForConditionalGeneration;
  processor: Processor;
  tokenizer: PreTrainedTokenizer;
}
let loading: Promise<Whisper> | null = null;

function load(root: string, id: string): Promise<Whisper> {
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = root;
  // memory pools off: the worker is short-lived, and they kept twice the memory it needs
  const session_options = { intraOpNumThreads: threads, interOpNumThreads: 1, enableCpuMemArena: false, enableMemPattern: false };
  return (loading ??= (async () => ({
    model: (await WhisperForConditionalGeneration.from_pretrained(id, { dtype: "q8", device: "cpu", session_options, local_files_only: true })) as WhisperForConditionalGeneration,
    processor: await AutoProcessor.from_pretrained(id, { local_files_only: true }),
    tokenizer: await AutoTokenizer.from_pretrained(id, { local_files_only: true }),
  }))());
}

interface GenerationConfig {
  decoder_start_token_id: number;
  lang_to_id: Record<string, number>;
  task_to_id: Record<string, number>;
  no_timestamps_token_id: number;
  eos_token_id: number | number[];
  alignment_heads: number[][];
}
type Output = Record<string, Tensor> & { logits: Tensor };
type WithEncoder = { _prepare_encoder_decoder_kwargs_for_generation(o: { inputs_tensor: Tensor; model_inputs: Record<string, Tensor>; model_input_name: string; generation_config: unknown }): Promise<{ encoder_outputs: Tensor }> };

/** log-softmax of one row of logits at one token */
function logProb(logits: Float32Array, row: number, vocab: number, token: number) {
  const off = row * vocab;
  let max = -Infinity;
  for (let v = 0; v < vocab; v++) max = Math.max(max, logits[off + v]!);
  let sum = 0;
  for (let v = 0; v < vocab; v++) sum += Math.exp(logits[off + v]! - max);
  return logits[off + token]! - max - Math.log(sum);
}

/** The pure-JS timing and certainties for one window: the fallback whenever the optional addon is skipped or fails. */
function jsTiming(cross: Attention[], heads: number[][], text: number[], frames: number, base: number, filterWidth: number, logits: Float32Array, vocab: number): WindowResult {
  const times = tokenTimes(cross, heads, frames, base, filterWidth);
  return {
    starts: text.map((_, j) => times[base + j]!),
    end: times[base + text.length]!,
    p: text.map((token, j) => Math.exp(logProb(logits, base + j, vocab, token))),
  };
}

/**
 * Said once per worker: a failed native call is expected to be rare, and the JS path then does the rest of the job.
 * The message also rides on the next reply — the worker's console is not captured by main, and this belongs in the
 * app's log (Settings → Diagnostics → Open logs) rather than nowhere.
 */
let nativeFailure: string | null = null;
let nativeFailureSent = false;
function reportNativeFailure(error: unknown): void {
  const text = (error instanceof Error ? error.message : String(error)).slice(0, 300);
  if (nativeFailure !== null) return;
  nativeFailure = text;
  console.error(`lyrics sync: native addon failed (${text}); using the JavaScript path`);
}
/** The one report for this worker's first failure, or undefined once it has been sent (or nothing failed). */
function takeNativeFailure(): string | undefined {
  if (nativeFailure === null || nativeFailureSent) return undefined;
  nativeFailureSent = true;
  return nativeFailure;
}

/**
 * The processor's own work, on the native path: the mel features for the encoder. Falls back to the JavaScript
 * feature extractor when the addon throws, so an incompatible binary costs speed, never the job.
 */
async function nativeFeatures(w: Whisper, window: Float32Array, mel: NativeMelConfig): Promise<Tensor> {
  try {
    return new Tensor("float32", loadNativeSync()!.whisperMelSpectrogram(window, mel.filters, mel.nFft, mel.hopLength), [1, 80, 3000]);
  } catch (err) {
    reportNativeFailure(err);
    return ((await w.processor(window)) as { input_features: Tensor }).input_features;
  }
}

async function run(w: Whisper, job: Job, pcm: Float32Array) {
  const gc = w.model.generation_config as unknown as GenerationConfig;
  const native = loadNativeSync();
  // The filter bank belongs to the processor, not necessarily its JSON file; flatten it just once per job.
  const mel = native ? nativeMelConfig(w.processor) : null;
  // the encoder's hearing of a window, kept while the job goes on: a window is placed again after a look ahead or when
  // lines are set aside, and only the words change
  const heard = new Map<string, Tensor>();
  /** a tensor of the pass that must stay alive: the hearing another pass will use again */
  const kept = (t: Tensor) => {
    for (const e of heard.values()) if (e === t) return true;
    return false;
  };
  const pass = async (window: Float32Array, ids: number[]) => {
    const key = `${window.byteOffset}:${window.length}`;
    let encoder_outputs = heard.get(key);
    if (!encoder_outputs) {
      const input_features = native && mel ? await nativeFeatures(w, window, mel) : ((await w.processor(window)) as { input_features: Tensor }).input_features;
      try {
        encoder_outputs = (await (w.model as unknown as WithEncoder)._prepare_encoder_decoder_kwargs_for_generation({ inputs_tensor: input_features, model_inputs: { input_features }, model_input_name: "input_features", generation_config: w.model.generation_config })).encoder_outputs;
      } finally {
        // the encoder has read it: its features are ~10 MB of native memory no one needs any more
        disposeTensor(input_features);
      }
      heard.set(key, encoder_outputs);
      if (heard.size > 6) {
        // the window least recently heard: its tensors go now rather than with the finalizer
        const oldest = heard.keys().next().value!;
        disposeTensor(heard.get(oldest));
        heard.delete(oldest);
      }
    }
    const dec = new Tensor("int64", BigInt64Array.from(ids.map(BigInt)), [1, ids.length]);
    try {
      return (await w.model({ encoder_outputs, decoder_input_ids: dec })) as Output;
    } finally {
      disposeTensor(dec);
    }
  };

  try {
    // the language: from the letters of the words when they tell it, else heard at a quarter, the middle and three
    // quarters of the song (one place can be an intro or a hook in another language)
    const fromText = languageOf(job.lines);
    let language = fromText && gc.lang_to_id[`<|${fromText}|>`] !== undefined ? `<|${fromText}|>` : "";
    if (!language) {
      const votes = new Map<string, number>();
      for (const at of [0.25, 0.5, 0.75]) {
        const start = Math.max(0, Math.floor(pcm.length * at) - 15 * SAMPLE_RATE);
        const out = await pass(pcm.subarray(start, start + 30 * SAMPLE_RATE), [gc.decoder_start_token_id]);
        const row = out.logits.data as Float32Array;
        let best = "<|en|>";
        try {
          for (const [token, id] of Object.entries(gc.lang_to_id)) if (row[id]! > row[gc.lang_to_id[best]!]!) best = token;
        } finally {
          // the row is read: the logits (and the rest of the pass's tensors) can go
          for (const v of Object.values(out)) if (!kept(v)) disposeTensor(v);
        }
        votes.set(best, (votes.get(best) ?? 0) + 1);
      }
      language = [...votes].sort((a, b) => b[1] - a[1])[0]![0];
    }

    const prefix = [gc.decoder_start_token_id, gc.lang_to_id[language]!, gc.task_to_id.transcribe!, gc.no_timestamps_token_id];
    const eot = Array.isArray(gc.eos_token_id) ? gc.eos_token_id[0]! : gc.eos_token_id;
    const model: Model = {
      encode: (word) => w.tokenizer.encode(word, { add_special_tokens: false }),
      forward: async (window, text): Promise<WindowResult> => {
        const ids = [...prefix, ...text, eot];
        const out = await pass(window, ids);
        try {
          const cross = Object.keys(out)
            .filter((k) => k.startsWith("cross_attentions"))
            .sort((a, b) => Number(a.split(".")[1]) - Number(b.split(".")[1]))
            .map((k) => ({ data: out[k]!.data as Float32Array, dims: out[k]!.dims }) satisfies Attention);
          // the row of token k (it predicts token k + 1) is where k + 1 is heard: the times of token k are at k - 1
          const frames = Math.floor(window.length / 320);
          const filterWidth = (w.model.config as { median_filter_width?: number }).median_filter_width ?? 7;
          const logits = out.logits.data as Float32Array;
          const vocab = out.logits.dims[2]!;
          const base = prefix.length - 1;
          // For very short windows the original JS mirror behaviour is retained instead of passing invalid padding to Rust.
          if (native && frames > Math.floor(filterWidth / 2)) {
            try {
              const result = native.extractWindowTiming(cross, gc.alignment_heads, frames, base, filterWidth, 0.02, logits, vocab, Uint32Array.from(text), threads);
              return { starts: result.starts, end: result.end, p: result.probs };
            } catch (err) {
              // The addon is optional: a computation error on this machine's build must not fail the job (or the
              // worker) — log it once and place this window on the JavaScript path like a missing binary.
              reportNativeFailure(err);
            }
          }
          return jsTiming(cross, gc.alignment_heads, text, frames, base, filterWidth, logits, vocab);
        } finally {
          // the times and the certainties are plain numbers now: every tensor of the pass goes
          for (const v of Object.values(out)) if (!kept(v)) disposeTensor(v);
        }
      },
    };
    const lang = language.slice(2, -2);
    if (job.times) return { heard: await heardTimes(pcm, job.lines, job.times, model), language: lang };
    return { alignment: await align(pcm, job.lines, model), language: lang };
  } finally {
    // the job is done: the cached hearings are hundreds of MB of native memory
    for (const t of heard.values()) disposeTensor(t);
    heard.clear();
  }
}

/**
 * The sound of the track last worked out here: a `times` check that hears too few lines asks for the whole words
 * placed, and that job then reuses these samples instead of main sending 20–76 MB of audio over IPC a second time.
 * Only kept across a `times` job (`keepAudio`): after a plain placement it is dropped at once.
 */
let lastAudio: { key: string; pcm: Float32Array } | null = null;

process.parentPort.on("message", (e) => {
  const job = e.data as Job;
  const started = Date.now();
  // another track (a new upload for these words, a new sound): nothing kept is of use
  const audioKey = job.audioKey ?? "";
  if (lastAudio && lastAudio.key !== audioKey) lastAudio = null;
  if (job.pcm) lastAudio = { key: audioKey, pcm: job.pcm };
  const pcm = job.pcm ?? lastAudio?.pcm;
  if (!pcm) {
    process.parentPort.postMessage({ id: job.id, ok: false, error: "the sound is no longer in memory" } satisfies Reply);
    return;
  }
  // main starts a fresh worker for the other model: one model per worker
  void load(job.root, job.model)
    .then((w) => run(w, job, pcm))
    .then((r) => process.parentPort.postMessage({ id: job.id, ok: true, ...r, ms: Date.now() - started, nativeError: takeNativeFailure() } satisfies Reply))
    .catch((err: unknown) => process.parentPort.postMessage({ id: job.id, ok: false, error: err instanceof Error ? err.message : String(err) } satisfies Reply))
    // no fallback is coming for anything but a `times` check: the samples can go now
    .finally(() => {
      if (!job.keepAudio) lastAudio = null;
    });
});
