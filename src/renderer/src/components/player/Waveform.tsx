import { useCallback, useEffect, useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";
import type { Track } from "@shared/types";
import { useWaveform } from "@/api/queries";
import { bufferedEnd, currentTime } from "@/audio/engine";
import { useT } from "@/i18n";
import { getActivity, subscribeActivity } from "@/lib/activity";
import { duration as fmt } from "@/lib/format";
import { accentRgbNow, onPalette } from "@/lib/look";
import { player, usePlayer, usePosition } from "@/state/player";
import { useRoom } from "@/state/room";
import { useSettings } from "@/state/settings";

const FRAME_MS = 1000 / 30; // never more than 30 redraws a second

/** Deterministic noise, so a track's bars wobble the same way on every redraw. */
function rand(seed: number) {
  let s = seed % 2147483647 || 1;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

/** No waveform from SoundCloud: a calm made-up one, so the seek bar still reads as one. */
function placeholder(id: number) {
  const r = rand(id);
  return Array.from({ length: 400 }, (_, i) => 0.25 + 0.2 * Math.sin(i / 9) * Math.sin(i / 31) + r() * 0.12);
}

function cssColor(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "#f2dc1a";
}

interface Style {
  color: string;
  alpha: number;
  /** soft halo around the bars (the played part glows a little) */
  halo: string | null;
}

/**
 * Bars mirrored around the middle line, with clear gaps; the ends wobble very slightly so they look drawn rather than
 * printed. Painted once per size/track into an offscreen canvas.
 */
function paintBars(ctx: CanvasRenderingContext2D, peaks: number[], w: number, h: number, dpr: number, style: Style, seed: number, bar: number, gap: number) {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = style.color;
  ctx.globalAlpha = style.alpha;
  if (style.halo) {
    ctx.shadowColor = style.halo;
    ctx.shadowBlur = 5 * dpr;
  }
  const step = (bar + gap) * dpr;
  const count = Math.max(1, Math.floor(w / step));
  const mid = h / 2;
  const half = h / 2 - 3 * dpr; // room for the halo
  const r = rand(seed);
  const bars: number[] = [];
  for (let i = 0; i < count; i++) {
    const from = Math.floor((i / count) * peaks.length);
    const to = Math.max(from + 1, Math.floor(((i + 1) / count) * peaks.length));
    let peak = 0;
    for (let k = from; k < to; k++) peak = Math.max(peak, peaks[k] ?? 0);
    bars.push(peak);
  }
  // loud masters sit near the top everywhere: stretch the track's own range (quiet 5% … loudest) so its shape shows
  const sorted = [...bars].sort((a, b) => a - b);
  const lo = sorted[Math.floor(sorted.length * 0.05)] ?? 0;
  const hi = sorted[sorted.length - 1] ?? 1;
  const span = Math.max(0.05, hi - lo);
  for (let i = 0; i < count; i++) {
    const level = Math.max(0, Math.min(1, ((bars[i] ?? 0) - lo) / span));
    const amp = Math.max(1.5 * dpr, (0.12 + 0.88 * Math.pow(level, 1.6)) * half);
    const x = i * step;
    const bw = bar * dpr;
    const up = amp + (r() - 0.5) * 0.9 * dpr;
    const down = amp + (r() - 0.5) * 0.9 * dpr;
    ctx.beginPath();
    ctx.roundRect(x, mid - up, bw, up + down, Math.min(bw / 2, 1.2 * dpr));
    ctx.fill();
  }
  ctx.shadowBlur = 0;
  ctx.shadowColor = "transparent";
  ctx.globalAlpha = 1;
}

/**
 * Seek bar drawn from the track's waveform_url: played part in --glow with a soft halo, the rest a muted violet, a thin
 * glowing playhead line, the time under the pointer on hover. Cheap by design: both colourings are painted once into offscreen
 * canvases; a frame only stacks them and is drawn only when the playhead moves by a device pixel, at most 30 times
 * a second, only while visible — nothing at all while the window is hidden.
 */
/** `white`: the full screen's colour choice (Spectrum → White) paints the played part white instead of the accent */
export default function Waveform({ track, height = 44, big = false, white = false }: { track: Track; height?: number; big?: boolean; white?: boolean }) {
  const t = useT();
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hoverLineRef = useRef<HTMLDivElement>(null);
  const hoverTipRef = useRef<HTMLDivElement>(null);
  const rectRef = useRef<DOMRect | null>(null);
  const { data } = useWaveform(track.waveformUrl);
  const durationS = usePlayer((s) => s.duration) || track.durationMs / 1000;
  const status = usePlayer((s) => s.status);
  const playing = status === "playing" || status === "loading";
  const drag = useRef<number | null>(null);
  const pendingSeekRef = useRef<{ time: number; at: number; until: number } | null>(null);
  const kick = useRef<() => void>(() => {});
  const lastAriaSec = useRef(-1);
  // read by the drawing loop without restarting it
  const live = useRef({ playing, loading: status === "loading", durationS });
  useLayoutEffect(() => {
    live.current = { playing, loading: status === "loading", durationS };
  }, [playing, status, durationS]);

  const syncAria = useCallback((pos: number, force = false) => {
    const el = wrapRef.current;
    if (!el) return;
    const sec = Math.max(0, Math.round(pos));
    if (!force && sec === lastAriaSec.current) return;
    lastAriaSec.current = sec;
    const total = live.current.durationS;
    el.setAttribute("aria-valuenow", String(sec));
    el.setAttribute("aria-valuetext", `${fmt(sec * 1000)} / ${fmt(total * 1000)}`);
  }, []);

  useLayoutEffect(() => {
    syncAria(usePosition.getState().position, true);
  }, [durationS, syncAria]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    drag.current = null;
    pendingSeekRef.current = null;
    rectRef.current = wrap.getBoundingClientRect();
    const ctx = canvas.getContext("2d")!;
    const peaks = data ?? placeholder(track.id);
    const played = document.createElement("canvas");
    const rest = document.createElement("canvas");
    const buffered = document.createElement("canvas");
    let dpr = 1;
    let w = 0;
    let h = 0;
    let lastX = -1;
    let lastFrame = 0;
    let raf = 0;
    let timer = 0;
    let visible = true;
    let dirty = true;
    let glow = "";
    let playheadColor = "";
    let playheadHalo = "";
    let studio = false;

    const paint = () => {
      dpr = window.devicePixelRatio || 1;
      w = Math.max(1, Math.round(wrap.clientWidth * dpr));
      h = Math.max(1, Math.round(height * dpr));
      canvas.width = played.width = rest.width = buffered.width = w;
      canvas.height = played.height = rest.height = buffered.height = h;
      const bar = big ? 3.5 : 2;
      const gap = big ? 2.5 : 2;
      // the studio design: the accent from the cover and grey bars ahead; the night: yellow and violet
      studio = document.documentElement.dataset.design === "studio";
      // --accent itself is still easing to the new colour when a palette arrives; its plain rgb copy is not
      const accentRgb = white ? "255, 255, 255" : studio ? accentRgbNow() : "242, 220, 26";
      glow = white || studio ? `rgb(${accentRgb})` : cssColor("--glow");
      playheadColor = studio ? "#ffffff" : glow;
      playheadHalo = studio ? "rgba(255, 255, 255, 0.22)" : `rgba(${accentRgb}, 0.28)`;
      paintBars(played.getContext("2d")!, peaks, w, h, dpr, { color: glow, alpha: 1, halo: `rgba(${accentRgb}, ${white ? 0.25 : studio ? 0.35 : 0.45})` }, track.id, bar, gap);
      // unplayed bars are a quiet bed, not a barcode: the played part and the white playhead carry the position
      paintBars(rest.getContext("2d")!, peaks, w, h, dpr, { color: studio ? "#8e8e98" : "#6b55c8", alpha: studio ? 0.18 : 0.55, halo: null }, track.id, bar, gap);
      paintBars(buffered.getContext("2d")!, peaks, w, h, dpr, { color: studio ? "#b8b8c2" : "#9987dc", alpha: studio ? 0.34 : 0.72, halo: null }, track.id, bar, gap);
      dirty = true;
    };

    let lastBufX = -1;
    const frame = (now: number) => {
      raf = 0;
      const { playing: moving, loading, durationS: total } = live.current;
      if (now - lastFrame >= FRAME_MS || dirty) {
        let time: number;
        if (drag.current !== null) {
          time = drag.current;
        } else {
          const ct = currentTime();
          const pending = pendingSeekRef.current;
          if (pending) {
            if (loading) pending.until = Math.max(pending.until, now + 1500);
            const expected = moving && !loading ? pending.time + Math.max(0, now - pending.at) / 1000 : pending.time;
            if (Math.abs(ct - expected) < 0.4 || (!loading && now >= pending.until)) {
              pendingSeekRef.current = null;
              time = loading && ct === 0 ? usePosition.getState().position : ct;
            } else {
              time = pending.time;
            }
          } else {
            time = loading && ct === 0 ? usePosition.getState().position : ct;
          }
        }
        const x = Math.round(total > 0 ? (Math.min(time, total) / total) * w : 0);
        const buf = bufferedEnd();
        const bufX = total > 0 && buf > 0 ? Math.round((Math.min(buf, total) / total) * w) : 0;
        if (x !== lastX || bufX !== lastBufX || dirty) {
          lastX = x;
          lastBufX = bufX;
          lastFrame = now;
          dirty = false;
          ctx.clearRect(0, 0, w, h);
          ctx.drawImage(rest, 0, 0);
          // Show buffering on the waveform bars themselves, without a rectangular overlay.
          if (bufX > x) ctx.drawImage(buffered, x, 0, bufX - x, h, x, 0, bufX - x, h);
          if (x > 0) ctx.drawImage(played, 0, 0, x, h, 0, 0, x, h);
          if (x > 0) {
            // playhead: a soft semi-transparent halo + bright 2 px line across the whole height (no per-frame shadowBlur).
            ctx.fillStyle = playheadHalo;
            ctx.fillRect(x - 3 * dpr, 0, 6 * dpr, h);
            ctx.fillStyle = playheadColor;
            ctx.fillRect(x - dpr, 0, 2 * dpr, h);
          }
        }
      }
      // dragging: every frame; pending seek: check smoothly until settled; playing: wake when moved by ~1 px
      if (drag.current !== null) schedule();
      else if (pendingSeekRef.current !== null) later(FRAME_MS);
      else if (moving) later(total > 0 ? Math.max(FRAME_MS, (total * 1000) / w) : 250);
    };

    const later = (ms: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = 0;
        schedule();
      }, ms);
    };

    const schedule = () => {
      if (raf || !visible || getActivity() === "hidden") return;
      raf = requestAnimationFrame(frame);
    };
    kick.current = () => {
      dirty = true;
      window.clearTimeout(timer);
      schedule();
    };

    paint();
    schedule();

    const ro = new ResizeObserver(() => {
      rectRef.current = wrap.getBoundingClientRect();
      paint();
      schedule();
    });
    ro.observe(wrap);
    const io = new IntersectionObserver(([e]) => {
      visible = !!e?.isIntersecting;
      if (visible) kick.current();
    });
    io.observe(wrap);
    const offActivity = subscribeActivity(() => kick.current());
    // a new cover brings a new accent
    const offPalette = onPalette(() => {
      paint();
      kick.current();
    });
    // another design: other colours
    const offDesign = useSettings.subscribe((s, prev) => {
      if (s.prefs.look.design === prev.prefs.look.design) return;
      paint();
      kick.current();
    });

    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
      ro.disconnect();
      io.disconnect();
      offActivity();
      offPalette();
      offDesign();
    };
  }, [data, track.id, height, big, white]);

  // play/pause or a new duration: redraw (and keep going while playing)
  useEffect(() => kick.current(), [playing, durationS]);

  // imperative ARIA updates (<= 1x/s on integer second changes) and seek/paused redraws without React re-renders
  useEffect(() => {
    return usePosition.subscribe((s, prev) => {
      if (drag.current === null && pendingSeekRef.current === null) syncAria(s.position);
      if (!live.current.playing || Math.abs(s.position - prev.position) > 0.75) kick.current();
    });
  }, [syncAria]);

  const showHover = (xPx: number, seconds: number) => {
    const line = hoverLineRef.current;
    const tip = hoverTipRef.current;
    if (line) {
      line.style.transform = `translateX(${xPx}px)`;
      line.style.opacity = "1";
    }
    if (tip) {
      tip.style.transform = `translateX(${xPx}px) translateX(-50%)`;
      const label = fmt(seconds * 1000);
      if (tip.textContent !== label) tip.textContent = label;
      tip.style.opacity = "1";
    }
  };

  const hideHover = () => {
    if (hoverLineRef.current) hoverLineRef.current.style.opacity = "0";
    if (hoverTipRef.current) hoverTipRef.current.style.opacity = "0";
  };

  const pointerAt = (clientX: number) => {
    const r = rectRef.current ?? (rectRef.current = wrapRef.current!.getBoundingClientRect());
    const width = Math.max(1, r.width);
    const ratio = Math.max(0, Math.min(1, (clientX - r.left) / width));
    return { xPx: ratio * width, time: ratio * live.current.durationS };
  };

  const onPointerEnter = (e: PointerEvent<HTMLDivElement>) => {
    rectRef.current = e.currentTarget.getBoundingClientRect();
    const { xPx, time } = pointerAt(e.clientX);
    showHover(xPx, time);
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    rectRef.current = e.currentTarget.getBoundingClientRect();
    e.currentTarget.setPointerCapture(e.pointerId);
    pendingSeekRef.current = null;
    const { xPx, time } = pointerAt(e.clientX);
    drag.current = time;
    showHover(xPx, time);
    kick.current();
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const { xPx, time } = pointerAt(e.clientX);
    showHover(xPx, time);
    if (drag.current !== null) {
      drag.current = time;
      kick.current();
    }
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current === null) return;
    const { xPx, time } = pointerAt(e.clientX);
    drag.current = null;
    const { room, me } = useRoom.getState();
    if (!room || room.host === me) {
      const now = performance.now();
      pendingSeekRef.current = { time, at: now, until: now + 2000 };
      syncAria(time, true);
    }
    player.seek(time);
    const r = rectRef.current;
    if (r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
      showHover(xPx, time);
    } else {
      hideHover();
    }
    kick.current();
  };
  // the gesture was cancelled (window lost focus, a system gesture, the pointer left the window):
  // the seek never happened — stop pretending it did
  const onPointerCancel = () => {
    const wasDragging = drag.current !== null;
    drag.current = null;
    hideHover();
    if (wasDragging) kick.current();
  };
  const onLostPointerCapture = () => {
    if (drag.current !== null) onPointerCancel();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      e.stopPropagation();
      const delta = e.key === "ArrowLeft" ? -5 : 5;
      const { room, me } = useRoom.getState();
      if (!room || room.host === me) {
        const now = performance.now();
        const base = pendingSeekRef.current?.time ?? (live.current.loading && currentTime() === 0 ? usePosition.getState().position : currentTime());
        const target = Math.min(live.current.durationS, Math.max(0, base + delta));
        pendingSeekRef.current = { time: target, at: now, until: now + 2000 };
        syncAria(target, true);
        player.seek(target);
      } else {
        player.seekBy(delta);
      }
      kick.current();
    }
  };

  return (
    <div
      ref={wrapRef}
      role="slider"
      tabIndex={0}
      aria-label={t.seek}
      title={`${t.seek} · ← / → · ${t.hkSeek}`}
      aria-description={t.hkSeek}
      aria-valuemin={0}
      aria-valuemax={Math.max(1, Math.round(durationS))}
      className="group relative w-full cursor-pointer touch-none rounded-sm"
      style={{ height }}
      onPointerEnter={onPointerEnter}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={onLostPointerCapture}
      onPointerLeave={() => {
        if (drag.current === null) hideHover();
      }}
      onKeyDown={onKey}
    >
      <canvas ref={canvasRef} className="block h-full w-full" />
      <div ref={hoverLineRef} aria-hidden="true" className="pointer-events-none absolute left-0 top-0 h-full w-px bg-text/50 opacity-0 will-change-transform" />
      <div ref={hoverTipRef} aria-hidden="true" className="float-card paper-fill pointer-events-none absolute -top-7 left-0 rounded px-1.5 py-0.5 font-type text-xs text-text opacity-0 shadow will-change-transform" />
    </div>
  );
}
