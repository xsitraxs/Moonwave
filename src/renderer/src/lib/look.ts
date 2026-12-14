import { artwork, type Track } from "@shared/types";
import type { Look, Prefs } from "@shared/ipc";
import { usePlayer } from "@/state/player";
import { useSettings } from "@/state/settings";
import { applyThemeCss } from "./themeCss";
import { shownLookForGraphics, softwareGraphics, type GraphicsStatus } from "./lookQuality";

/**
 * The studio design's look: <html data-design> picks the stylesheet (styles/studio.css), the knobs go to CSS
 * variables on the root (only when they change — never per frame), and the palette is read from the playing cover —
 * or from your own background when one is chosen. The palette is five colours for the living background and one
 * accent for the interface: the most vivid colour of the picture, kept quiet (never neon) and bright enough to read
 * on dark glass.
 */
export type RGB = [number, number, number];
export interface Palette {
  accent: RGB;
  /** 0..1 floats, for the shader */
  field: RGB[];
}

const DEFAULT: Palette = { accent: [178, 160, 230], field: [[0.16, 0.12, 0.26], [0.3, 0.22, 0.5], [0.12, 0.1, 0.2], [0.24, 0.18, 0.36], [0.08, 0.07, 0.12]] };
let current: Palette = DEFAULT;
const listeners = new Set<(p: Palette) => void>();

export const palette = () => current;
export function onPalette(fn: (p: Palette) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export const bgUrl = (file: string) => `scbg://file/${encodeURIComponent(file)}`;

function hsl([r, g, b]: RGB): RGB {
  r /= 255;
  g /= 255;
  b /= 255;
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const l = (mx + mn) / 2;
  if (mx === mn) return [0, 0, l];
  const d = mx - mn;
  const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  const h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}
function rgb([h, s, l]: RGB): RGB {
  if (!s) return [l * 255, l * 255, l * 255];
  const f = (p: number, q: number, t: number) => {
    t = (t + 1) % 1;
    return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [f(p, q, h + 1 / 3) * 255, f(p, q, h) * 255, f(p, q, h - 1 / 3) * 255];
}

/** one reused 40×40 canvas for reading palettes — creating a canvas per track change was pure allocation churn */
let paletteCanvas: HTMLCanvasElement | null = null;
let paletteCtx: CanvasRenderingContext2D | null = null;
function paletteContext(): CanvasRenderingContext2D {
  if (!paletteCtx) {
    paletteCanvas = document.createElement("canvas");
    paletteCanvas.width = paletteCanvas.height = 40;
    paletteCtx = paletteCanvas.getContext("2d", { willReadFrequently: true });
  }
  return paletteCtx!;
}

/**
 * k-means on a 40×40 copy (farthest-point seeds, 8 rounds): the biggest groups fill the field, the most vivid one
 * leads. The clustering runs over the raw RGBA bytes with flat typed-array accumulators — no per-pixel arrays and
 * no per-pixel closures — with the same seeding, tie-breaking and rounds as before, so palettes are identical.
 */
export function paletteOf(source: CanvasImageSource): Palette {
  const S = 40;
  const g = paletteContext();
  g.drawImage(source, 0, 0, S, S);
  const d = g.getImageData(0, 0, S, S).data;
  // six centres, flat r/g/b triples; seeded by farthest-point sampling from the first pixel
  const centres = new Float64Array(18);
  centres[0] = d[0]!;
  centres[1] = d[1]!;
  centres[2] = d[2]!;
  for (let c = 1; c < 6; c++) {
    let best = 0;
    let far = -1;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i]!;
      const gr = d[i + 1]!;
      const b = d[i + 2]!;
      let m = Infinity;
      for (let j = 0; j < c; j++) {
        const dr = r - centres[j * 3]!;
        const dg = gr - centres[j * 3 + 1]!;
        const db = b - centres[j * 3 + 2]!;
        const v = dr * dr + dg * dg + db * db;
        if (v < m) m = v;
      }
      if (m > far) {
        far = m;
        best = i;
      }
    }
    centres[c * 3] = d[best]!;
    centres[c * 3 + 1] = d[best + 1]!;
    centres[c * 3 + 2] = d[best + 2]!;
  }
  const sums = new Float64Array(18);
  const counts = new Int32Array(6);
  for (let round = 0; round < 8; round++) {
    sums.fill(0);
    counts.fill(0);
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i]!;
      const gr = d[i + 1]!;
      const b = d[i + 2]!;
      let k = 0;
      let near = Infinity;
      for (let j = 0; j < 6; j++) {
        const dr = r - centres[j * 3]!;
        const dg = gr - centres[j * 3 + 1]!;
        const db = b - centres[j * 3 + 2]!;
        const v = dr * dr + dg * dg + db * db;
        if (v < near) {
          near = v;
          k = j;
        }
      }
      sums[k * 3]! += r;
      sums[k * 3 + 1]! += gr;
      sums[k * 3 + 2]! += b;
      counts[k]!++;
    }
    for (let j = 0; j < 6; j++) {
      if (!counts[j]) continue;
      centres[j * 3] = sums[j * 3]! / counts[j]!;
      centres[j * 3 + 1] = sums[j * 3 + 1]! / counts[j]!;
      centres[j * 3 + 2] = sums[j * 3 + 2]! / counts[j]!;
    }
  }
  const groups = Array.from({ length: 6 }, (_, j) => {
    const c: RGB = [centres[j * 3]!, centres[j * 3 + 1]!, centres[j * 3 + 2]!];
    return { c, n: counts[j]!, h: hsl(c) };
  })
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n);
  const score = (x: (typeof groups)[number]) => x.h[1] * Math.sqrt(x.n) * (1 - Math.abs(x.h[2] - 0.5));
  const vivid = [...groups].sort((a, b) => score(b) - score(a))[0]!;
  const [hue, sat] = vivid.h;
  // grey or nearly black pictures keep the default violet accent. Saturation and lightness are clamped so the
  // background never turns muddy olive or neon: the accent stays quiet, the field stays dark and muted.
  const accent = sat < 0.12 ? DEFAULT.accent : rgb([hue, Math.min(0.5, Math.max(0.35, sat)), 0.66]);
  const baseHue = sat < 0.12 ? 0.72 : hue;
  const baseSat = sat < 0.12 ? 0.3 : Math.min(0.4, Math.max(0.2, sat * 0.7));
  const field = groups.map(({ h: [hh, ss, ll] }, idx) => {
    const tinted = ss < 0.14;
    const fh = tinted ? (baseHue + idx * 0.04) % 1 : hh;
    const fs = tinted ? baseSat * (0.55 + (idx % 3) * 0.1) : Math.min(0.42, ss * 0.75);
    const fl = Math.min(0.32, Math.max(0.16, ll * 0.75));
    return rgb([fh, fs, fl]);
  });
  while (field.length < 5) field.push(rgb([(baseHue + field.length * 0.06) % 1, baseSat * 0.65, 0.22]));
  return { accent, field: field.slice(0, 5).map((c) => c.map((v) => v / 255) as RGB) };
}

function relLuminance([r, g, b]: RGB): number {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

let accentRgb = "";
/**
 * The accent as "r, g, b" for the canvases that draw with it (cover ring, spectrum, the full screen's rays): reading
 * the CSS variable costs a style lookup and those canvases ask every frame, so the value is kept here — `apply` is
 * the only writer of `--accent-rgb`, and it keeps this in step.
 */
export function accentRgbNow(): string {
  if (!accentRgb) accentRgb = getComputedStyle(document.documentElement).getPropertyValue("--accent-rgb").trim() || "200, 180, 240";
  return accentRgb;
}

function apply(p: Palette) {
  current = p;
  const root = document.documentElement.style;
  const [r, g, b] = p.accent.map(Math.round) as RGB;
  root.setProperty("--accent", `rgb(${r} ${g} ${b})`);
  root.setProperty("--accent-rgb", `${r}, ${g}, ${b}`);
  accentRgb = `${r}, ${g}, ${b}`;
  // ensure >= 4.5:1 contrast for icons/labels sitting directly on the accent Play button
  const lum = relLuminance([r, g, b]);
  const onAccent = lum > 0.28 ? "#0b0b0d" : "#f7f7fa";
  root.setProperty("--on-accent", onAccent);
  listeners.forEach((fn) => fn(p));
}

async function fromImage(url: string): Promise<Palette> {
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.decoding = "async";
  img.src = url;
  await img.decode();
  return paletteOf(img);
}

async function fromVideo(url: string): Promise<Palette> {
  const v = document.createElement("video");
  v.crossOrigin = "anonymous";
  v.muted = true;
  v.preload = "auto";
  v.src = url;
  try {
    await new Promise<void>((ok, fail) => {
      v.onloadeddata = () => ok();
      v.onerror = () => fail(new Error("video"));
    });
    return paletteOf(v);
  } finally {
    // let go of the decoded media (and its file handle) at once, instead of leaving it to the GC — the same
    // release useFirstFrame in LivingBackdrop does for its own throwaway <video>
    v.onloadeddata = null;
    v.onerror = null;
    v.removeAttribute("src");
    v.load();
  }
}

/** "#rrggbb" → RGB; null for "" (the accent then comes from the picture) */
function hexRgb(hex: string): RGB | null {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  return m ? [parseInt(m[1]!, 16), parseInt(m[2]!, 16), parseInt(m[3]!, 16)] : null;
}

let source = "";
let job = 0;
async function update() {
  const look = useSettings.getState().prefs.look;
  const t: Track | undefined = usePlayer.getState().queue[usePlayer.getState().index];
  // neutral background: no cover colours at all — the graphite default stays whatever plays
  const picture = look.neutralBg
    ? ""
    : look.bg === "file" && look.bgFile
      ? `${look.bgFileType}:${bgUrl(look.bgFile)}`
      : t?.artworkUrl
        ? `image:${artwork(t.artworkUrl, "t300x300")}`
        : "";
  const next = `${look.accent}|${look.neutralBg ? "neutral" : picture}`;
  if (next === source) return;
  source = next;
  const mine = ++job;
  // a fixed accent (a workshop theme can set one) wins over the picture's; the background still takes its colours
  const fixed = hexRgb(look.accent);
  const done = (p: Palette) => mine === job && apply(fixed ? { ...p, accent: fixed } : p);
  if (!picture) return done(DEFAULT);
  const [kind, ...rest] = picture.split(":");
  const url = rest.join(":");
  try {
    done(kind === "video" ? await fromVideo(url) : await fromImage(url));
  } catch {
    done(DEFAULT);
  }
}

function applyKnobs(look: Look) {
  const html = document.documentElement;
  // the old night design is gone: a theme that still says "og" shows as studio
  html.dataset.design = "studio";
  html.classList.toggle("lite", look.lite);
  html.classList.toggle("thin-glass", look.panelOpacity < 40);
  const root = html.style;
  root.setProperty("--bg-blur", `${look.bgBlur}px`);
  root.setProperty("--veil", String(look.bgDim / 100));
  root.setProperty("--glass-a", String(look.panelOpacity / 100));
  root.setProperty("--pblur", `${look.panelBlur}px`);
  applySurface(look.surface);
}

/**
 * The interface colour: its hue and saturation, kept dark (white text must stay readable on it) — the panels at the
 * picked shade, the window behind them darker still. "" = the graphite of the stylesheet.
 */
function applySurface(hex: string) {
  const root = document.documentElement.style;
  const c = hexRgb(hex);
  if (!c) {
    root.removeProperty("--glass-rgb");
    root.removeProperty("--bg");
    return;
  }
  // the picker already stops at 20% lightness; an older or a theme's colour is kept there too
  const [h, s, l] = hsl(c);
  const panel = rgb([h, s, Math.min(l, 0.2)]).map(Math.round);
  const base = rgb([h, s, Math.min(l, 0.2) * 0.35]).map(Math.round);
  root.setProperty("--glass-rgb", panel.join(", "));
  root.setProperty("--bg", `rgb(${base.join(" ")})`);
}

const saverLooks = new WeakMap<Look, Map<boolean, Look>>();
let graphicsStatus: GraphicsStatus = { gpuCompositing: "enabled", webgl: "enabled" };

/** Main reports the active graphics stack asynchronously; software rendering uses the same safe look as Memory saver. */
export function setGraphicsStatus(graphics: GraphicsStatus) {
  const wasSoftware = softwareGraphics(graphicsStatus);
  const isSoftware = softwareGraphics(graphics);
  graphicsStatus = graphics;
  if (wasSoftware === isSoftware) return;
  const prefs = useSettings.getState().prefs;
  applyKnobs(shownLook(prefs));
  // Publish a fresh prefs snapshot so selectors such as LivingBackdrop recompute shownLook when app:info arrives.
  useSettings.setState((state) => ({ prefs: { ...state.prefs } }));
}

/**
 * The look as shown: Memory saver (Settings → App) draws on the processor, so it keeps the effects light and shows the
 * cover where the liquid background (a canvas redrawn all the time) would be. The same object for the same settings,
 * so it can be selected from the store.
 */
export function shownLook(prefs: Prefs): Look {
  const look = prefs.look;
  const forceLite = prefs.memorySaver || softwareGraphics(graphicsStatus);
  if (!forceLite || (look.lite && look.bg !== "liquid")) return look;
  let cached = saverLooks.get(look);
  if (!cached) saverLooks.set(look, (cached = new Map()));
  let shown = cached.get(forceLite);
  if (!shown) {
    shown = shownLookForGraphics(look, prefs.memorySaver, graphicsStatus);
    cached.set(forceLite, shown);
  }
  return shown;
}

export function initLook() {
  applyKnobs(shownLook(useSettings.getState().prefs));
  // the workshop theme's own sheet: applied where the look changes, and only when the sheet itself is a different one
  // (every knob change makes a new look object, but re-parsing an unchanged sheet on each would be wasted work)
  let css = useSettings.getState().prefs.look.css;
  applyThemeCss(css);
  useSettings.subscribe((s, prev) => {
    if (s.prefs.look === prev.prefs.look && s.prefs.memorySaver === prev.prefs.memorySaver) return;
    applyKnobs(shownLook(s.prefs));
    if (s.prefs.look.css !== css) applyThemeCss((css = s.prefs.look.css));
    void update();
  });
  usePlayer.subscribe((s, prev) => s.queue[s.index] !== prev.queue[prev.index] && void update());
  void update();
}
