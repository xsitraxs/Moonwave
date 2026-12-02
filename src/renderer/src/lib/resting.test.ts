import test from "node:test";
import assert from "node:assert/strict";
import { REST_AFTER_MS, restingDelay } from "./resting.ts";

test("only the visualizer rests", () => {
  assert.equal(restingDelay("visualizer"), REST_AFTER_MS);
  assert.ok(REST_AFTER_MS >= 3000);
});

test("lyrics, including the empty state, and the queue never auto-fade", () => {
  assert.equal(restingDelay("lyrics"), null);
  assert.equal(restingDelay("queue"), null);
});