import { useEffect, useRef } from "react";
import { analyser } from "@/audio/engine";
import { getActivity, subscribeActivity } from "@/lib/activity";
import { accentRgbNow } from "@/lib/look";
import { usePlayer } from "@/state/player";

const BANDS = 48;
const LINES = 64;
const WHITE_BUCKETS = [
  "rgba(255,255,255,0.12)",
  "rgba(255,255,255,0.17)",
  "rgba(255,255,255,0.22)",
  "rgba(255,255,255,0.26)",
  "rgba(255,255,255,0.31)",
] as const;

/** a point on a rounded square's outline at 0..1 of the way round, with its outward normal */
export function outlinePoint(u: number, x: number, y: number, w: number, h: number, r: number): [number, number, number, number] {
  const sw = w - 2 * r;
  const sh = h - 2 * r;
  const arc = (Math.PI / 2) * r;
  let d = u * (2 * sw + 2 * sh + 4 * arc);
  if (d <= sw) return [x + r + d, y, 0, -1];
  d -= sw;
  if (d <= arc) {
    const a = -Math.PI / 2 + d / r;
    const cx = Math.cos(a), sy = Math.sin(a);
    return [x + w - r + cx * r, y + r + sy * r, cx, sy];
  }
  d -= arc;
  if (d <= sh) return [x + w, y + r + d, 1, 0];
  d -= sh;
  if (d <= arc) {
    const a = d / r;
    const cx = Math.cos(a), sy = Math.sin(a);
    return [x + w - r + cx * r, y + h - r + sy * r, cx, sy];
  }
  d -= arc;
  if (d <= sw) return [x + w - r - d, y + h, 0, 1];
  d -= sw;
  if (d <= arc) {
    const a = Math.PI / 2 + d / r;
    const cx = Math.cos(a), sy = Math.sin(a);
    return [x + r + cx * r, y + h - r + sy * r, cx, sy];
  }
  d -= arc;
  if (d <= sh) return [x, y + h - r - d, -1, 0];
  d -= sh;
  if (d <= arc) {
    const a = Math.PI + d / r;
    const cx = Math.cos(a), sy = Math.sin(a);
    return [x + r + cx * r, y + r + sy * r, cx, sy];
  }
  return [x + r, y, 0, -1];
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

/** the spectrum in BANDS log-spaced bands (40 Hz – 14 kHz), each 0..1, relative to the recent loudest (auto gain) */
export function spectrum(node: AnalyserNode, buf: Uint8Array<ArrayBuffer>, out: Float32Array) {
  node.getByteFrequencyData(buf);
  let loudest = 0;
  for (let j = 0; j < buf.length; j++) if (buf[j]! > loudest) loudest = buf[j]!;
  // falls slowly (~10 s to halve at 30 fps), rises at once; never lifts near-silence more than 4×
  const peak = Math.max((peaks.get(out) ?? 0) * 0.998, loudest / 255, 0.25);
  peaks.set(out, peak);
  const gain = 0.9 / peak;
  const bounds = getBinBounds(node.context.sampleRate, node.fftSize, out.length);
  const lastBin = buf.length - 1;
  for (let i = 0; i < out.length; i++) {
    const a = Math.min(lastBin, bounds[i * 2]!);
    const b = Math.max(a, Math.min(lastBin, bounds[i * 2 + 1]!));
    let sum = 0;
    for (let j = a; j <= b; j++) sum += buf[j]!;
    const v = Math.min(1, (sum / (b - a + 1) / 255) * gain);
    // quick up, slower down
    out[i] = v > out[i]! ? v : out[i]! + (v - out[i]!) * 0.25;
  }
}

/**
 * Thin spectrum lines standing out of the small cover's outline in the player bar (studio design): the band index
 * is phase-shifted a quarter turn — the bass band (m = 0, the long rays) meets the top centre, the treble (m = 1)
 * the bottom centre — so the envelope mirrors across the cover's vertical axis and the left and right side read the
 * same; the loud ones take the accent. 30 frames a second, only while music plays and the window is in front;
 * otherwise it is cleared.
 */
export default function CoverRing({ size }: { size: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = canvas.current!;
    const g = cv.getContext("2d")!;
    const levels = new Float32Array(BANDS);
    const rayLen = new Float32Array(LINES);
    const rayBucket = new Int8Array(LINES);
    let buf: Uint8Array<ArrayBuffer> | null = null;
    const pad = 22;
    const scale = 2;
    // the track is the cover's outline (radius 7 px, --r2) offset by the 4 px gap: a rounded square grown by
    // that gap has the radius 7 + 4, so every ray starts exactly 4 px from the cover — corners included
    const points: [number, number, number, number][] = Array.from({ length: LINES }, (_, i) =>
      outlinePoint(i / LINES, (pad - 4) * scale, (pad - 4) * scale, (size + 8) * scale, (size + 8) * scale, 11 * scale),
    );
    const rayBand = Uint8Array.from({ length: LINES }, (_, i) => {
      const m = Math.abs(((i / LINES - 0.125) * 2 + 1) % 2 - 1);
      return Math.min(BANDS - 1, Math.floor(m * BANDS * 0.8));
    });

    const draw = () => {
      // no analyser (no chain to listen to): the ring draws its resting look, the music plays on regardless
      const node = analyser();
      if (!node) return;
      buf ??= new Uint8Array(node.frequencyBinCount);
      spectrum(node, buf, levels);
      g.clearRect(0, 0, cv.width, cv.height);
      g.lineWidth = 1.4 * scale;

      let hasAccent = false;
      let bucketMask = 0;
      for (let i = 0; i < LINES; i++) {
        const v = levels[rayBand[i]!]!;
        rayLen[i] = Math.min(9, 1 + v * v * 8) * scale;
        if (v > 0.55) {
          rayBucket[i] = -1;
          hasAccent = true;
        } else {
          const b = Math.min(WHITE_BUCKETS.length - 1, Math.floor((v / 0.55) * WHITE_BUCKETS.length));
          rayBucket[i] = b;
          bucketMask |= 1 << b;
        }
      }

      for (let b = 0; b < WHITE_BUCKETS.length; b++) {
        if (!(bucketMask & (1 << b))) continue;
        g.strokeStyle = WHITE_BUCKETS[b]!;
        g.beginPath();
        for (let i = 0; i < LINES; i++) {
          if (rayBucket[i] !== b) continue;
          const [px, py, nx, ny] = points[i]!;
          const len = rayLen[i]!;
          g.moveTo(px, py);
          g.lineTo(px + nx * len, py + ny * len);
        }
        g.stroke();
      }

      if (hasAccent) {
        g.strokeStyle = `rgba(${accentRgbNow()}, 0.9)`;
        g.beginPath();
        for (let i = 0; i < LINES; i++) {
          if (rayBucket[i] !== -1) continue;
          const [px, py, nx, ny] = points[i]!;
          const len = rayLen[i]!;
          g.moveTo(px, py);
          g.lineTo(px + nx * len, py + ny * len);
        }
        g.stroke();
      }
    };

    let raf = 0;
    let running = false;
    let last = 0;
    const loop = (now: number) => {
      if (!running) {
        raf = 0;
        return;
      }
      if (now - last >= 33) {
        last = now;
        draw();
      }
      raf = window.requestAnimationFrame(loop);
    };
    const sync = () => {
      const run = usePlayer.getState().status === "playing" && getActivity() === "active";
      if (run && !running) {
        running = true;
        raf = window.requestAnimationFrame(loop);
      } else if (!run && running) {
        running = false;
        if (raf) {
          window.cancelAnimationFrame(raf);
          raf = 0;
        }
        levels.fill(0);
        g.clearRect(0, 0, cv.width, cv.height);
      }
    };
    sync();
    const offActivity = subscribeActivity(sync);
    const offPlayer = usePlayer.subscribe((s, prev) => s.status !== prev.status && sync());
    return () => {
      running = false;
      if (raf) window.cancelAnimationFrame(raf);
      offActivity();
      offPlayer();
    };
  }, [size]);
  const box = size + 44;
  return <canvas ref={canvas} width={box * 2} height={box * 2} aria-hidden="true" className="pointer-events-none absolute" style={{ width: box, height: box, left: -22, top: -22 }} />;
}
