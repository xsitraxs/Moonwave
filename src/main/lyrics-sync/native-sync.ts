import { createRequire } from "node:module";
import { basename, dirname, resolve } from "node:path";
import type { Processor } from "@huggingface/transformers";
import type { Attention } from "./timing";

export interface NativeSync {
  extractWindowTiming(layers: Attention[], heads: number[][], frames: number, skip: number, filterWidth: number, precision: number, logits: Float32Array, vocab: number, textTokens: Uint32Array, threads: number): { starts: number[]; end: number; probs: number[] };
  whisperMelSpectrogram(pcm: Float32Array, melFilters: Float32Array, nFft: number, hopLength: number): Float32Array;
}

let cached: NativeSync | null | undefined;
/** Optional and lazy. A missing/wrong-platform binary must not prevent contributors from running the JS worker. */
export function loadNativeSync(): NativeSync | null {
  if (cached !== undefined) return cached;
  cached = null;
  const require = createRequire(import.meta.url);
  const file = `moonwave-sync.${process.platform}-${process.arch}.node`;
  // Source tests run in src/main/lyrics-sync; the bundled worker lives in out/main. Choose the one expected root
  // instead of searching both: in a packaged app the other candidate would be *outside* app.asar.
  const here = import.meta.dirname;
  const fromSource = basename(here) === "lyrics-sync" && basename(dirname(here)) === "main" && basename(dirname(dirname(here))) === "src";
  const path = resolve(here, fromSource ? "../../../native/moonwave-sync" : "../../native/moonwave-sync", file);
  try {
    const addon = require(path) as Partial<NativeSync>;
    if (typeof addon.extractWindowTiming === "function" && typeof addon.whisperMelSpectrogram === "function") return (cached = addon as NativeSync);
  } catch {
    // No binary, unsupported ABI/platform or no Rust toolchain: keep the pure-JS implementation.
  }
  return cached;
}

interface WhisperFeatures {
  feature_size?: number;
  sampling_rate?: number;
  n_fft?: number;
  hop_length?: number;
  n_samples?: number;
  nb_max_frames?: number;
  mel_filters?: unknown;
}
export interface NativeMelConfig { filters: Float32Array; nFft: number; hopLength: number }

/** Use native mel only for the exact Whisper configuration that was verified against AutoProcessor. */
export function nativeMelConfig(processor: Processor): NativeMelConfig | null {
  const config = processor.feature_extractor?.config as WhisperFeatures | undefined;
  if (!config || config.feature_size !== 80 || config.sampling_rate !== 16000 || config.n_fft !== 400 || config.hop_length !== 160 || config.n_samples !== 480000 || config.nb_max_frames !== 3000) return null;
  const filters: unknown = config.mel_filters;
  if (!Array.isArray(filters) || filters.length !== 80 || filters.some((row: unknown) => !Array.isArray(row) || row.length !== 201 || row.some((x: unknown) => typeof x !== "number" || !Number.isFinite(x)))) return null;
  // Transformers.js usually *generates* this bank if preprocessor_config.json does not contain it.
  return { filters: Float32Array.from((filters as number[][]).flat()), nFft: config.n_fft, hopLength: config.hop_length };
}
