import assert from "node:assert/strict";
import { test } from "node:test";
import { ChoiceUndo, confirmLyricsChoice, lyricsDurationMismatch, lyricsEscape, lyricsPreview } from "./lyricsChoice.ts";

test("duration warning: unknown, non-finite and near lengths don't warn; threshold is 10s or 5%", () => {
  for (const value of [0, -1, NaN, Infinity]) {
    assert.equal(lyricsDurationMismatch(value, 180_000), false);
    assert.equal(lyricsDurationMismatch(180_000, value), false);
  }
  assert.equal(lyricsDurationMismatch(180_000, 190_000), false);
  assert.equal(lyricsDurationMismatch(180_000, 190_001), true);
  assert.equal(lyricsDurationMismatch(600_000, 630_000), false);
  assert.equal(lyricsDurationMismatch(600_000, 630_001), true);
  assert.equal(lyricsDurationMismatch(600_000, 569_999), true);
});

test("Escape first returns to current lyrics, then leaves the player, including from a search input", () => {
  let searching = true;
  assert.equal(lyricsEscape(searching, false), "search");
  searching = false;
  assert.equal(lyricsEscape(searching, false), "player");
  assert.equal(lyricsEscape(true, true), null, "dialog or prevented event wins");
  assert.equal(lyricsEscape(false, true), null);
});

test("preview uses search text, strips LRC tags, skips empty lines and bounds the payload", () => {
  assert.equal(lyricsPreview(null, "[ar:Artist]\n[00:01.00] First\n\n[00:02.00] Second"), "First\nSecond");
  assert.equal(lyricsPreview("Plain", "[00:01]Timed"), "Plain");
  assert.equal(lyricsPreview(null, null), "");
  const lines = lyricsPreview(Array(20).fill("x".repeat(500)).join("\n"), null).split("\n");
  assert.equal(lines.length, 5);
  assert.ok(lines.every((line) => line.length === 240));
});

test("confirmation does not publish until successful, then keeps the chosen result", async () => {
  let displayed = "old";
  let resolve!: (value: string) => void;
  let undone = false;
  const pending = confirmLyricsChoice(() => new Promise<string>((r) => { resolve = r; }), () => true, async () => { undone = true; });
  assert.equal(displayed, "old", "preview/ongoing pick must not replace current words");
  resolve("new");
  const result = await pending;
  if (result.accepted) displayed = result.lyrics;
  assert.equal(displayed, "new");
  assert.equal(undone, false);
});

test("cancel during confirmation rolls back a late response and leaves current lyrics intact", async () => {
  let wanted = true;
  let resolve!: (value: string) => void;
  let persisted = "old";
  const pending = confirmLyricsChoice(() => new Promise<string>((r) => { resolve = r; }), () => wanted, async () => { persisted = "old"; });
  assert.equal(persisted, "old");
  wanted = false;
  persisted = "candidate";
  assert.equal(persisted, "candidate");
  resolve("candidate");
  assert.deepEqual(await pending, { accepted: false });
  assert.equal(persisted, "old");
});

test("failed selection retains the old lyrics and is retryable; failed rollback is surfaced", async () => {
  await assert.rejects(confirmLyricsChoice(async () => { throw new Error("offline"); }, () => true, async () => assert.fail()), /offline/);
  assert.deepEqual(await confirmLyricsChoice(async () => "new", () => true, async () => assert.fail()), { accepted: true, lyrics: "new" });
  await assert.rejects(confirmLyricsChoice(async () => "new", () => false, async () => { throw new Error("undo failed"); }), /undo failed/);
});

test("Undo restores own words and prior saved preference once, guards stale choices and separates tracks", () => {
  const undo = new ChoiceUndo<{ lyrics: string | null; own?: string; pick?: number }>();
  const own = { lyrics: "own timed words", own: "[00:01]own timed words" };
  undo.save(1, 20, own);
  undo.save(2, 30, { lyrics: "prior external", pick: 10 });
  assert.equal(undo.take(1, 19), undefined, "old toast cannot undo another pick");
  assert.deepEqual(undo.take(1, 20), own);
  assert.equal(undo.take(1, 20), undefined, "single use");
  assert.deepEqual(undo.take(2, 30), { lyrics: "prior external", pick: 10 });
  undo.save(1, 40, { lyrics: null });
  undo.clear(1);
  assert.equal(undo.take(1, 40), undefined, "editing own words invalidates previous Undo");
  undo.save(1, 50, { lyrics: null });
  undo.save(1, 60, { lyrics: "newer" });
  assert.equal(undo.take(1, 50), undefined);
  assert.deepEqual(undo.take(1, 60), { lyrics: "newer" });
});
