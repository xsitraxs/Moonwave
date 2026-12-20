import assert from "node:assert/strict";
import { test } from "node:test";
import { RENDERER_DEFAULTS, withPrefDefaults, type Prefs } from "./ipc.ts";
import { mergePrefs, sanitizePrefsValue } from "./prefs.ts";

const proxy = (p: Partial<Prefs["proxy"]>) => withPrefDefaults({ proxy: { mode: "system", url: "", username: "", ...p } }).proxy;

test("proxy: a new install starts on auto", () => {
  assert.equal(withPrefDefaults(undefined).proxy.mode, "auto");
});

test("proxy: the old default (system) moves to auto once", () => {
  assert.deepEqual(proxy({ mode: "system" }), { mode: "auto", url: "", username: "", v: 2 });
  // picked again after the move: stays
  assert.equal(proxy({ mode: "system", v: 2 }).mode, "system");
});

test("proxy: other choices stay as they were", () => {
  assert.equal(proxy({ mode: "custom", url: "socks5://127.0.0.1:1080" }).mode, "custom");
  assert.equal(proxy({ mode: "direct" }).mode, "direct");
  assert.equal(proxy({ mode: "builtin" }).mode, "builtin");
});

test("telemetry: a new install starts with both sharing switches off and the question unasked", () => {
  const p = withPrefDefaults(undefined);
  assert.equal(p.countMe, false);
  assert.equal(p.shareListening, false);
  assert.equal(p.telemetryAsked, false);
});

test("telemetry: an install that already ran keeps its choices and is not asked again", () => {
  // the old default was on for both: an upgrading user's saved settings must survive untouched
  const kept = withPrefDefaults({ countMe: true, shareListening: true });
  assert.equal(kept.countMe, true);
  assert.equal(kept.shareListening, true);
  assert.equal(kept.telemetryAsked, true, "an install with settings has already answered");

  // and someone who had turned them off stays off
  const off = withPrefDefaults({ countMe: false, shareListening: false });
  assert.equal(off.countMe, false);
  assert.equal(off.shareListening, false);
  assert.equal(off.telemetryAsked, true);
});

test("telemetry: a new install sees the question once, and the answer stops it", () => {
  // first start: nothing stored yet
  assert.equal(withPrefDefaults(undefined).telemetryAsked, false);
  // after the person answered "not now": the mark is stored and the question is gone
  assert.equal(withPrefDefaults({ telemetryAsked: true }).telemetryAsked, true);
  // they later turned the count on themselves: still not asked again
  assert.equal(withPrefDefaults({ telemetryAsked: true, countMe: true }).telemetryAsked, true);
});

test("discord: the short status names the app unless the user picks the artist or the track", () => {
  assert.equal(withPrefDefaults(undefined).discordStatus, "app");
  // settings saved by a version without the choice get the same default
  assert.equal(withPrefDefaults({ discordPresence: true }).discordStatus, "app");
  assert.equal(withPrefDefaults({ discordStatus: "track" }).discordStatus, "track");
});

test("onboarding: new installs see it; existing installs are not interrupted", () => {
  assert.equal(withPrefDefaults(undefined).onboardingDone, false);
  assert.equal(withPrefDefaults({ language: "ru" }).onboardingDone, true);
  assert.equal(withPrefDefaults({ onboardingDone: false }).onboardingDone, false);
  assert.equal(withPrefDefaults({ onboardingDone: true }).onboardingDone, true);
});

// ---- what the page sends (main/index.ts): a validated, partial prefs patch, merged into what is stored --------------

test("settings: a patch of one nested value keeps the rest of its group", () => {
  // what a theme switch sends; the sanitizer keeps only the keys the patch actually carried
  const patch = sanitizePrefsValue(RENDERER_DEFAULTS.prefs, { look: { bg: "none" } }, "prefs") as Record<string, unknown>;
  assert.deepEqual(patch, { look: { bg: "none" } });
  // and the merge is what keeps the background's blur and opacity the person chose
  const stored = { look: { design: "og", bg: "cover", bgBlur: 20, bgDim: 50 }, crossfade: 4 };
  assert.deepEqual(mergePrefs(stored, patch), { look: { design: "og", bg: "none", bgBlur: 20, bgDim: 50 }, crossfade: 4 });
  assert.deepEqual(stored.look, { design: "og", bg: "cover", bgBlur: 20, bgDim: 50 }, "the stored settings must survive the merge");
});

test("settings: one-key patch, applied the way main does it, leaves every other setting as stored", () => {
  const stored = withPrefDefaults({ crossfade: 6, hiddenKeywords: ["intro"], look: { ...RENDERER_DEFAULTS.prefs.look, bg: "cover", bgBlur: 30 } });
  const patch = sanitizePrefsValue(RENDERER_DEFAULTS.prefs, { look: { bgBlur: 55 } }, "prefs") as Record<string, unknown>;
  const next = mergePrefs(stored as unknown as Record<string, unknown>, patch);
  assert.deepEqual(next.look, { ...stored.look, bgBlur: 55 });
  assert.deepEqual(next.hiddenKeywords, ["intro"]);
  assert.equal(next.crossfade, 6);
});

test("settings: a list is replaced whole, never merged item by item", () => {
  const merged = mergePrefs({ hiddenKeywords: ["a", "b"] }, { hiddenKeywords: ["c"] });
  assert.deepEqual(merged.hiddenKeywords, ["c"]);
});

test("settings: a key the store does not have yet is added", () => {
  assert.deepEqual(mergePrefs({ crossfade: 1 }, { look: { bg: "cover" } }), { crossfade: 1, look: { bg: "cover" } });
});

test("settings: an invalid value is dropped and its valid neighbours are kept", () => {
  // bgBlur above 80 and an unknown design are not what the schema says
  assert.deepEqual(sanitizePrefsValue(RENDERER_DEFAULTS.prefs, { look: { bg: "cover", bgBlur: 500, design: "neon" } }, "prefs"), { look: { bg: "cover" } });
});

test("settings: a patch with nothing valid becomes an empty object, so nothing is applied", () => {
  // main drops such a patch entirely instead of writing the defaults over the person's settings
  assert.deepEqual(sanitizePrefsValue(RENDERER_DEFAULTS.prefs, { streamQuality: "medium", crossfade: 99 }, "prefs"), {});
});

test("settings: numbers stay inside their bounds and choices inside their list", () => {
  assert.deepEqual(sanitizePrefsValue(RENDERER_DEFAULTS.prefs, { crossfade: 12 }, "prefs"), { crossfade: 12 });
  assert.deepEqual(sanitizePrefsValue(RENDERER_DEFAULTS.prefs, { crossfade: 12.5 }, "prefs"), {});
  assert.deepEqual(sanitizePrefsValue(RENDERER_DEFAULTS.prefs, { streamQuality: "low" }, "prefs"), { streamQuality: "low" });
  assert.deepEqual(sanitizePrefsValue(RENDERER_DEFAULTS.prefs, { discordStatus: "nope" }, "prefs"), {});
});

test("settings: a blocked artist is stored as an id and a name, nothing else", () => {
  assert.deepEqual(sanitizePrefsValue(RENDERER_DEFAULTS.prefs, { blockedArtists: [{ id: 7, username: "someone", admin: true }] }, "prefs"), { blockedArtists: [{ id: 7, username: "someone" }] });
  assert.deepEqual(sanitizePrefsValue(RENDERER_DEFAULTS.prefs, { blockedArtists: [{ id: -1, username: "someone" }] }, "prefs"), {});
  assert.deepEqual(sanitizePrefsValue(RENDERER_DEFAULTS.prefs, { blockedArtists: [{ id: 7, username: "x".repeat(101) }] }, "prefs"), {});
});

test("settings: the equalizer's ten gains are numbers within their range or nothing", () => {
  const gains = RENDERER_DEFAULTS.prefs.eq.gains;
  assert.deepEqual(sanitizePrefsValue(RENDERER_DEFAULTS.prefs, { eq: { gains } }, "prefs"), { eq: { gains } });
  assert.deepEqual(sanitizePrefsValue(RENDERER_DEFAULTS.prefs, { eq: { gains: [1, 2, 3] } }, "prefs"), { eq: {} });
  assert.deepEqual(sanitizePrefsValue(RENDERER_DEFAULTS.prefs, { eq: { gains: gains.map(() => 40) } }, "prefs"), { eq: {} });
  // and what is left of such a patch changes nothing: the stored equalizer survives a rejected value
  const stored = { eq: { enabled: true, preset: "bass", gains } };
  assert.deepEqual(mergePrefs(stored, { eq: {} }), stored);
});
