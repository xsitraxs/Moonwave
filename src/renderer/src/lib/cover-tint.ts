import { artwork } from "@shared/types";
import { useNav } from "@/state/nav";
import { usePlayer } from "@/state/player";
import { useSettings } from "@/state/settings";

/**
 * The sky takes its colour from the cover of what's playing: the most colourful tone of a small copy of the cover,
 * brought to a fixed lightness so clouds stay soft (never neon, never lost in the dark). It goes to --cloud (the
 * clouds) and --tint (the edge glow) on the root, once per track; grey covers and "off" fall back to the theme's own
 * colours. The far stippled haze only leans a little toward that colour (--haze-shift). The covers come from
 * SoundCloud's CDN, which main serves with CORS, so the pixels can be read.
 *
 * --cloud and --tint only ever coloured the night design's drifting clouds (SkyClouds) and its edge glow, and both are
 * gone since LivingBackdrop took over the backdrop: the studio design, which lib/look.ts always sets, paints its own
 * colours. So neither is set there, and while no .stipple-night is on the page (the placeholder of a cover-less track or
 * playlist — the one thing left that leans toward the cover, through --haze-shift) the cover is not even fetched: no
 * image decode, no canvas readback, nothing on a track change. The tones that are read are remembered (a small LRU), so
 * replaying a track costs nothing.
 */
const SIZE = 24;
/** the hue of the stippled haze in the backdrop (assets/textures/stipple-night.webp) */
const HAZE_HUE = 250;
/** how many covers' tones are remembered: the queue of a session, roughly */
const TONE_LIMIT = 64;
let lastKey: string | null = null;
let job = 0;
/** the tones read so far, by cover URL ([hue, saturation], or null for a grey / dark one) */
const tones = new Map<string, [number, number] | null>();
/** one canvas for every cover: a 24×24 readback, made once instead of on every track change */
let canvas: HTMLCanvasElement | null = null;
let context: CanvasRenderingContext2D | null = null;

function hsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d + (g < b ? 6 : 0)) * 60 : max === g ? ((b - r) / d + 2) * 60 : ((r - g) / d + 4) * 60;
  return [h, s, l];
}

/** The cover's leading colour as [hue, saturation], or null for a grey / dark cover. */
async function coverHue(url: string): Promise<[number, number] | null> {
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.decoding = "async";
  img.src = url;
  await img.decode();
  canvas ??= document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  context ??= canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(img, 0, 0, SIZE, SIZE);
  const px = context.getImageData(0, 0, SIZE, SIZE).data;
  // hues weighted by how colourful and how visible each pixel is (a circular mean, so red at 350° and 10° agree)
  let x = 0;
  let y = 0;
  let weight = 0;
  let sat = 0;
  for (let i = 0; i < px.length; i += 4) {
    const [h, s, l] = hsl(px[i]!, px[i + 1]!, px[i + 2]!);
    const w = s * s * (1 - Math.abs(l - 0.5) * 2);
    x += Math.cos((h * Math.PI) / 180) * w;
    y += Math.sin((h * Math.PI) / 180) * w;
    sat += s * w;
    weight += w;
  }
  if (weight < 8) return null;
  const hue = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  return [hue, sat / weight];
}

/** The same, remembered: a track played again (or a 67×67 copy of a cover already seen) is not decoded again. */
async function rememberedHue(url: string): Promise<[number, number] | null> {
  const hit = tones.get(url);
  if (hit !== undefined) {
    // in use again: the end of the LRU order
    tones.delete(url);
    tones.set(url, hit);
    return hit;
  }
  const tone = await coverHue(url);
  if (tones.size >= TONE_LIMIT) tones.delete(tones.keys().next().value!);
  tones.set(url, tone);
  return tone;
}

function apply(tone: [number, number] | null, sky: boolean, haze: boolean) {
  const root = document.documentElement.style;
  if (!tone || (!sky && !haze)) {
    root.removeProperty("--cloud");
    root.removeProperty("--tint");
    root.removeProperty("--haze-shift");
    return;
  }
  const [h] = tone;
  if (sky) {
    // clamped in OKLCH terms (low chroma, mid lightness): the tint leans toward the cover without turning muddy
    root.setProperty("--cloud", `oklch(0.65 0.07 ${Math.round(h)})`);
    root.setProperty("--tint", `oklch(0.62 0.08 ${Math.round(h)})`);
  } else {
    root.removeProperty("--cloud");
    root.removeProperty("--tint");
  }
  // the stippled far haze only leans toward the cover: a third of the way from its own violet, at most 45°
  if (haze) {
    const toward = ((h - HAZE_HUE + 540) % 360) - 180;
    root.setProperty("--haze-shift", `${Math.round(Math.max(-45, Math.min(45, toward / 3)))}deg`);
  } else root.removeProperty("--haze-shift");
}

async function update() {
  const prefs = useSettings.getState().prefs;
  const on = prefs.coverTint && !prefs.look.neutralBg;
  const { queue, index } = usePlayer.getState();
  const t = queue[index];
  const url = on && t?.artworkUrl ? artwork(t.artworkUrl, "t67x67") : null;
  const root = document.documentElement;
  // the clouds and the edge glow belong to the night design only (the studio one paints its own backdrop); with a low
  // quality setting or a hidden window nothing moves anyway, and no cover is read for them
  const sky = root.dataset.design !== "studio" && !prefs.look.lite && root.dataset.activity !== "hidden";
  // the far stippled haze: only a page that shows a .stipple-night has one (the placeholder of a cover-less item)
  const haze = !!root.querySelector(".stipple-night");
  const stateKey = `${url ?? ""}|${sky ? 1 : 0}|${haze ? 1 : 0}`;
  if (stateKey === lastKey) return;
  lastKey = stateKey;
  const mine = ++job;
  // nothing on this page takes a colour from the cover: no image to fetch, no canvas to read
  if (!url || (!sky && !haze)) return apply(null, sky, haze);
  try {
    const tone = await rememberedHue(url);
    if (mine === job) apply(tone, sky, haze);
  } catch {
    if (mine === job) apply(null, sky, haze);
  }
}

export function initCoverTint() {
  usePlayer.subscribe((s, prev) => s.queue[s.index] !== prev.queue[prev.index] && void update());
  useSettings.subscribe(
    (s, prev) =>
      (s.prefs.coverTint !== prev.prefs.coverTint ||
        s.prefs.look.neutralBg !== prev.prefs.look.neutralBg ||
        s.prefs.look.design !== prev.prefs.look.design ||
        s.prefs.look.lite !== prev.prefs.look.lite) &&
      void update(),
  );
  useNav.subscribe((s, prev) => s.route !== prev.route && requestAnimationFrame(() => void update()));
  void update();
}
