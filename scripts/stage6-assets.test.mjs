// Source-level regressions for the start-up/asset work (stage 6): the bundled display font, the design attribute from
// the first byte, the SVG filter trees that are no longer mounted, and the cover tint that no longer reads a cover the
// studio design cannot use. These are decisions in markup/CSS, so the checks are on the sources.
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { test } from "node:test";

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

const fonts = read("src/renderer/src/styles/fonts.css");
const html = read("src/renderer/index.html");
const app = read("src/renderer/src/App.tsx");
const coverTint = read("src/renderer/src/lib/cover-tint.ts");
/** The body of the first CSS rule whose selector is `selector`. */
const rule = (css, selector) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return css.match(new RegExp(`${escaped}\\s*\\{[\\s\\S]*?\\n\\}`))?.[0] ?? "";
};

test("the display font ships as the small woff2 and never blocks a title", () => {
  const face = rule(fonts, "@font-face");
  assert.match(face, /font-family: "Midnight Creepy"/);
  assert.match(face, /url\("\.\.\/\.\.\/\.\.\/\.\.\/assets\/fonts\/midnight-creepy\.woff2"\) format\("woff2"\)/, "the 43 KB woff2, not the 224 KB OTF");
  assert.doesNotMatch(fonts, /midnight-creepy\.otf/, "the OTF is not referenced anywhere");
  assert.match(face, /font-display: swap;/, "a title is shown at once, in the fallback until the font is there");
  assert.doesNotMatch(face, /font-display: block/);
  // both files are on disk; the one used is the small one
  const woff2 = new URL("assets/fonts/midnight-creepy.woff2", root);
  assert.ok(existsSync(woff2), "the woff2 is committed");
  assert.ok(statSync(woff2).size < 60_000, `the woff2 is ${statSync(woff2).size} bytes`);
  // the Workshop's own themes name these families (shared/themeCss.ts): they must keep shipping
  for (const family of ["@fontsource/space-grotesk", "@fontsource/special-elite", "@fontsource/pt-mono", "@fontsource/onest", "@fontsource/rubik-wet-paint"]) {
    assert.ok(fonts.includes(family), `${family} stays imported, so an offline theme never loses its font`);
  }
});

test("the design attribute is on <html> from the first byte", () => {
  assert.match(html, /<html lang="en" data-design="studio">/, "no frame ever renders without the studio design");
  assert.doesNotMatch(html, /<html lang="en">/, "the old attribute-less tag is gone");
  // the night design's rules all hang off this attribute, so no legacy selector matches on the way to first paint
  const studio = read("src/renderer/src/styles/studio.css");
  assert.ok(studio.includes('html[data-design="studio"]'), "the studio stylesheet scopes itself to it too");
});

test("the legacy SVG filter trees are not mounted", () => {
  assert.doesNotMatch(app, /<SvgDefs\s*\/>/, "no filters in the live DOM");
  assert.doesNotMatch(app, /from "@\/components\/deco\/SvgDefs"/, "and nothing imports them for it either");
  // the file stays for the night design's markup, but no other component mounts it
  assert.ok(existsSync(new URL("src/renderer/src/components/deco/SvgDefs.tsx", root)), "the component file is kept");
  // the backdrop (LivingBackdrop replaced SkyClouds in Studio 2.0) does not mount them either
  assert.doesNotMatch(read("src/renderer/src/components/deco/LivingBackdrop.tsx"), /SvgDefs/, "the backdrop mounts no filters");
});

test("the cover tint reads a cover only where a colour is used, and only once per cover", () => {
  // the studio design paints its own backdrop: no clouds, no edge glow — and those were what --cloud/--tint coloured
  assert.match(coverTint, /const sky = root\.dataset\.design !== "studio" && !prefs\.look\.lite && root\.dataset\.activity !== "hidden"/);
  // …and the far haze is only on a page that shows its stipple placeholder
  assert.match(coverTint, /const haze = !!root\.querySelector\("\.stipple-night"\)/);
  assert.match(coverTint, /if \(!url \|\| \(!sky && !haze\)\) return apply\(null, sky, haze\)/, "nothing to colour: no image, no canvas");
  // one canvas and one context for the whole session, and the tones remembered
  assert.match(coverTint, /canvas \?\?= document\.createElement\("canvas"\)/, "the canvas is made once");
  assert.match(coverTint, /context \?\?= canvas\.getContext\("2d", \{ willReadFrequently: true \}\)/, "…and read with the right hints");
  assert.match(coverTint, /const TONE_LIMIT = 64/, "a small LRU of covers");
  assert.match(coverTint, /async function rememberedHue/, "a cover played again is not decoded again");
  // the setting still decides, and both of its switches are followed
  assert.match(coverTint, /prefs\.coverTint && !prefs\.look\.neutralBg/);
  assert.match(coverTint, /export function initCoverTint\(\)/);
});

test("the studio stylesheet still turns the night design's filter decorations off", () => {
  const studio = read("src/renderer/src/styles/studio.css");
  assert.match(studio, /filter: none;/, "the studio design overrides the filters the defs were for");
  const themeCss = read("src/shared/themeCss.ts");
  assert.match(themeCss, /url\(/, "a Workshop theme still may not name a filter (url()… is refused)");
});
