import test from "node:test";
import assert from "node:assert/strict";
import type { Lyrics } from "./types.ts";
import { hasLyricsWords, lyricsEmptyActions, lyricsPhase } from "./lyricsState.ts";

const base = { id: 1, artist: "a", title: "t", synced: null, plain: null, instrumental: false, source: "lrclib" } as const;
const synced = [{ t: 1, text: "line" }];

test("loading wins while the first request is in flight", () => {
  assert.equal(lyricsPhase(null, true, false), "loading");
  assert.equal(lyricsPhase(null, true, true), "loading");
});

test("loaded words are ready even if a later refresh reports an error", () => {
  const l: Lyrics = { ...base, synced };
  assert.equal(lyricsPhase(l, false, true), "ready");
  assert.equal(lyricsPhase({ ...base, plain: "words" }, false, false), "ready");
});

test("no words: error, instrumental and plain empty are distinct", () => {
  assert.equal(lyricsPhase(null, false, true), "error");
  assert.equal(lyricsPhase({ ...base, instrumental: true }, false, false), "instrumental");
  assert.equal(lyricsPhase(null, false, false), "empty");
  assert.equal(lyricsPhase({ ...base, plain: "   " }, false, false), "empty");
});

test("hasLyricsWords ignores blank plain text but accepts synced lines", () => {
  assert.equal(hasLyricsWords({ ...base, plain: "  \n " }), false);
  assert.equal(hasLyricsWords({ ...base, synced }), true);
  assert.equal(hasLyricsWords(null), false);
});

test("loaded words win over an instrumental mark and over a stale error", () => {
  const l: Lyrics = { ...base, synced, instrumental: true };
  assert.equal(lyricsPhase(l, false, false), "ready");
  assert.equal(lyricsPhase(l, false, true), "ready");
  const plain: Lyrics = { ...base, plain: "words", instrumental: true };
  assert.equal(lyricsPhase(plain, false, true), "ready");
  assert.equal(hasLyricsWords({ ...base, instrumental: true }), false);
});

test("every dead-end phase keeps its way out", () => {
  // a failed load: try again, then the two manual ways
  assert.deepEqual(lyricsEmptyActions("error"), ["retry", "search", "own"]);
  // an instrumental (possibly mislabelled): the search stays one click away, next to the own text
  assert.deepEqual(lyricsEmptyActions("instrumental"), ["search", "own"]);
  // nothing found: the same two, the search first
  assert.deepEqual(lyricsEmptyActions("empty"), ["search", "own"]);
});