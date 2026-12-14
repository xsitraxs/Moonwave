import assert from "node:assert/strict";
import { test } from "node:test";
import { lyricsTime } from "./lyricsOffset.ts";

test("lyrics timing offset moves playback time in both directions and clamps at track start", () => {
  assert.equal(lyricsTime(10, -0.2), 9.8);
  assert.equal(lyricsTime(10, 0.2), 10.2);
  assert.equal(lyricsTime(0.1, -0.2), 0);
});
