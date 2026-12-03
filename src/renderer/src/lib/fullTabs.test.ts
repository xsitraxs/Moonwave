import test from "node:test";
import assert from "node:assert/strict";
import { fullTabShortcut, type FullTabShortcutCtx } from "./fullTabs.ts";

const open = { ...base(), fullOpen: true };

function base(): FullTabShortcutCtx {
  return { fullOpen: false, typing: false, overlay: false, modified: false, repeat: false, defaultPrevented: false };
}

test("1 / 2 / 3 pick the full screen tabs in order", () => {
  assert.equal(fullTabShortcut("1", open), "lyrics");
  assert.equal(fullTabShortcut("2", open), "queue");
  assert.equal(fullTabShortcut("3", open), "visualizer");
});

test("other keys never switch tabs", () => {
  for (const k of ["0", "4", "!", "a", "Space", "Enter", "Escape", "ArrowLeft", ""]) assert.equal(fullTabShortcut(k, open), null);
});

test("ignored when the full screen player is closed", () => {
  assert.equal(fullTabShortcut("2", base()), null);
});

test("ignored while the user types in a field", () => {
  assert.equal(fullTabShortcut("1", { ...open, typing: true }), null);
});

test("ignored while a dialog, the lyrics search, TapSync, the palette or the help is on top", () => {
  assert.equal(fullTabShortcut("2", { ...open, overlay: true }), null);
});

test("ignored with modifiers, key repeat and already-handled events", () => {
  assert.equal(fullTabShortcut("3", { ...open, modified: true }), null);
  assert.equal(fullTabShortcut("3", { ...open, repeat: true }), null);
  assert.equal(fullTabShortcut("3", { ...open, defaultPrevented: true }), null);
});

test("the decision is pure: the same context gives the same answer", () => {
  const ctx = { ...open };
  assert.equal(fullTabShortcut("1", ctx), fullTabShortcut("1", ctx));
  assert.deepEqual(ctx, { ...open });
});