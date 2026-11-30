import assert from "node:assert/strict";
import { test } from "node:test";
import { availabilityState } from "./availability.ts";

const base = { alternate: false, substitute: true, unplayable: false, preview: false, none: false, failed: false };

test("protection explanation distinguishes found, absent, disabled and pending replacement", () => {
  assert.equal(availabilityState({ ...base, alternate: true }), "alternate");
  assert.equal(availabilityState({ ...base, substitute: false, unplayable: true }), "off");
  assert.equal(availabilityState({ ...base, none: true, unplayable: true }), "unavailable");
  assert.equal(availabilityState(base), "replaceProtected");
});

test("preview explanation never claims no replacement was found when replacement was disabled or search failed", () => {
  assert.equal(availabilityState({ ...base, preview: true, alternate: true }), "alternate");
  assert.equal(availabilityState({ ...base, preview: true, substitute: false }), "off");
  assert.equal(availabilityState({ ...base, preview: true, none: true }), "previewOnly");
  assert.equal(availabilityState({ ...base, preview: true, none: true, failed: true }), "replacePreview");
  assert.equal(availabilityState({ ...base, preview: true }), "replacePreview");
});
