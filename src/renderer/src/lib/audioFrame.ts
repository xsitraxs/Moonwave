import { analyser, setReactive } from "@/audio/engine";

/**
 * The one shared read of the sound, per 30-fps frame.
 *
 * Every visualizer that follows the music (the reactive sky, the cover ring, the halo, the bottom spectrum) used to
 * call `analyser()` and copy the FFT bins itself, every frame, and re-sum the same 48 log-spaced bands. Now the
 * first consumer to ask in a frame does the single `getByteFrequencyData` read and the single band computation;
 * the rest of that frame's callers get the stamped result. Consumers hold a slot (`acquireAudioConsumer`) while
 * they are actually drawing, and the engine's reactive tap runs exactly while at least one slot is held — so the
 * spectrum visualizers have a tap even when the reactive background is off, and nothing observes the audio when
 * nobody is looking.
 */
export interface AudioFrame {
  node: AnalyserNode;
  /** the raw FFT bins of this frame (shared — do not hold past the frame) */
  bins: Uint8Array<ArrayBuffer>;
  /** the 48 log-spaced bands of this frame (shared — do not hold past the frame) */
  bands: Float32Array;
}

export const AUDIO_BANDS = 48;

const consumers = new Set<object>();
let buf: Uint8Array<ArrayBuffer> | null = null;
const bands = new Float32Array(AUDIO_BANDS);
let peak = 0;
let stamp = Number.NaN;
let cached: AudioFrame | null = null;

function resetShared() {
  bands.fill(0);
  peak = 0;
  stamp = Number.NaN;
  cached = null;
}

/**
 * Hold a claim on the audio while a visualizer is drawing. The reactive tap in the engine runs while any claim is
 * held, and stops (with the shared bands reset) when the last one goes. The returned release is idempotent.
 */
export function acquireAudioConsumer(): () => void {
  const token = {};
  consumers.add(token);
  setReactive(true);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    consumers.delete(token);
    if (consumers.size === 0) {
      setReactive(false);
      resetShared();
    }
  };
}

/** the loudest band lately, per output array: quiet tracks are lifted so the lines still move */
const peaks = new WeakMap<Float32Array, number>();

/** cached [a, b] bin boundaries keyed by (sampleRate, fftSize, out.length) */
const binCache = new Map<string, Int32Array>();

function getBinBounds(sampleRate: number, fftSize: number, count: number): Int32Array {
  const key = `${sampleRate}:${fftSize}:${count}`;
  let bounds = binCache.get(key);
  if (!bounds) {
    if (binCache.size > 16) binCache.clear();
    bounds = new Int32Array(count * 2);
    const hz = sampleRate / fftSize;
    const maxBin = Math.max(1, (fftSize >> 1) - 1);
    for (let i = 0; i < count; i++) {
      const lo = 40 * Math.pow(14000 / 40, i / count);
      const hi = 40 * Math.pow(14000 / 40, (i + 1) / count);
      const a = Math.max(1, Math.floor(lo / hz));
      const b = Math.max(a, Math.min(maxBin, Math.ceil(hi / hz)));
      bounds[i * 2] = a;
      bounds[i * 2 + 1] = b;
    }
    binCache.set(key, bounds);
  }
  return bounds;
}

/** sum the bins into the log-spaced bands (40 Hz – 14 kHz), auto-gained against the recent peak; returns the new peak */
function computeBands(node: AnalyserNode, bins: Uint8Array<ArrayBuffer>, out: Float32Array, prevPeak: number): number {
  let loudest = 0;
  for (let j = 0; j < bins.length; j++) if (bins[j]! > loudest) loudest = bins[j]!;
  // falls slowly (~10 s to halve at 30 fps), rises at once; never lifts near-silence more than 4×
  const nextPeak = Math.max(prevPeak * 0.998, loudest / 255, 0.25);
  const gain = 0.9 / nextPeak;
  const bounds = getBinBounds(node.context.sampleRate, node.fftSize, out.length);
  const lastBin = bins.length - 1;
  for (let i = 0; i < out.length; i++) {
    const a = Math.min(lastBin, bounds[i * 2]!);
    const b = Math.max(a, Math.min(lastBin, bounds[i * 2 + 1]!));
    let sum = 0;
    for (let j = a; j <= b; j++) sum += bins[j]!;
    const v = Math.min(1, (sum / (b - a + 1) / 255) * gain);
    // quick up, slower down
    out[i] = v > out[i]! ? v : out[i]! + (v - out[i]!) * 0.25;
  }
  return nextPeak;
}

/** the spectrum in BANDS log-spaced bands (40 Hz – 14 kHz), each 0..1, relative to the recent loudest (auto gain) */
export function spectrum(node: AnalyserNode, buf: Uint8Array<ArrayBuffer>, out: Float32Array) {
  node.getByteFrequencyData(buf);
  peaks.set(out, computeBands(node, buf, out, peaks.get(out) ?? 0));
}

/**
 * This frame's shared read: at most one `analyser()` + `getByteFrequencyData` + band computation per 30-fps tick
 * (stamped by the tick's timestamp), however many visualizers ask. Null when there is no analyser to listen to —
 * the shared bands are reset then, so nothing keeps showing a stale shape.
 */
export function getAudioFrame(now: number): AudioFrame | null {
  if (stamp === now) return cached;
  stamp = now;
  const node = analyser();
  if (!node) {
    cached = null;
    bands.fill(0);
    peak = 0;
    return null;
  }
  if (!buf || buf.length !== node.frequencyBinCount) buf = new Uint8Array(node.frequencyBinCount);
  node.getByteFrequencyData(buf);
  peak = computeBands(node, buf, bands, peak);
  cached = { node, bins: buf, bands };
  return cached;
}
