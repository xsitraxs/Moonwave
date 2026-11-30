import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const tabs = readFileSync(new URL("../src/renderer/src/components/ui/Tabs.tsx", import.meta.url), "utf8");

test("Studio tabs wrap within the available pane instead of compressing translated labels into fixed-height buttons", () => {
  assert.match(tabs, /s-seg[^`]*max-w-full[^`]*flex-wrap/);
  assert.match(tabs, /className=\{`shrink-0 whitespace-nowrap/);
  assert.match(tabs, /aria-selected=\{value === key\}/);
});
