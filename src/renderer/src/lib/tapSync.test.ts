import assert from "node:assert/strict";
import { test } from "node:test";
import { addTapMark, tapSyncAction, undoTapPosition } from "./tapSync.ts";

test("TapSync owns Space/Enter, Backspace and Escape, but doesn't intercept unrelated keys or modifiers", () => {
  assert.equal(tapSyncAction("Space"), "tap");
  assert.equal(tapSyncAction("Enter"), "tap");
  assert.equal(tapSyncAction("Backspace"), "undo");
  assert.equal(tapSyncAction("Escape"), "cancel");
  assert.equal(tapSyncAction("ArrowRight"), null);
  assert.equal(tapSyncAction("Space", { modified: true }), null);
});

test("a dialog, prevented event or composing input wins before TapSync; held keys don't add marks or leave repeatedly", () => {
  for (const key of ["Enter", "Space", "Backspace", "Escape"]) {
    assert.equal(tapSyncAction(key, { blocked: true }), null);
    assert.equal(tapSyncAction(key, { repeat: true }), "consume");
  }
});

test("focused buttons retain Enter/Space activation; Backspace and Escape still work in timing mode", () => {
  assert.equal(tapSyncAction("Enter", { nativeControl: true }), null);
  assert.equal(tapSyncAction("Space", { nativeControl: true }), null);
  assert.equal(tapSyncAction("Space", { nativeControl: true, repeat: true }), "consume");
  assert.equal(tapSyncAction("Backspace", { nativeControl: true }), "undo");
  assert.equal(tapSyncAction("Escape", { nativeControl: true }), "cancel");
  assert.equal(tapSyncAction("Backspace", { nativeControl: true, editable: true }), null);
});

test("marks compensate tap latency, stay ordered and stop when all lines have marks", () => {
  assert.deepEqual(addTapMark([], 0.1, 3), [0]);
  assert.deepEqual(addTapMark([], 5, 3), [4.85]);
  const prior = [3, 4];
  assert.deepEqual(addTapMark(prior, 2, 3), [3, 4, 4]);
  assert.deepEqual(prior, [3, 4]);
  assert.equal(addTapMark(prior, 10, 2), prior);
});

test("Backspace seeks three seconds before the removed mark without crossing the previous mark", () => {
  assert.equal(undoTapPosition([]), null);
  assert.equal(undoTapPosition([2]), 0);
  assert.equal(undoTapPosition([10]), 7);
  assert.equal(undoTapPosition([9, 10]), 9);
  assert.equal(undoTapPosition([5, 10]), 7);
});
