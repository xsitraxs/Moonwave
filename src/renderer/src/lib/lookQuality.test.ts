import assert from "node:assert/strict";
import { test } from "node:test";
import type { Look } from "@shared/ipc";
import { shownLookForGraphics, softwareGraphics } from "./lookQuality.ts";

const look = { bg: "liquid", lite: false } as Look;
const hardware = { gpuCompositing: "enabled", webgl: "enabled" };

test("software graphics force lite and replace the liquid canvas with the cover", () => {
  assert.equal(softwareGraphics({ gpuCompositing: "disabled", webgl: "enabled" }), true);
  assert.equal(softwareGraphics({ gpuCompositing: "enabled", webgl: "disabled" }), true);
  const shown = shownLookForGraphics(look, false, { gpuCompositing: "disabled", webgl: "enabled" });
  assert.equal(shown.lite, true);
  assert.equal(shown.bg, "cover");
  assert.equal(look.lite, false);
  assert.equal(look.bg, "liquid");
});

test("hardware keeps the selected look; memory saver still opts into lite", () => {
  assert.equal(softwareGraphics({ gpuCompositing: "enabled, hardware accelerated", webgl: "enabled (GPU)" }), false);
  assert.equal(shownLookForGraphics(look, false, hardware), look);
  const shown = shownLookForGraphics(look, true, hardware);
  assert.equal(shown.lite, true);
  assert.equal(shown.bg, "cover");
});
