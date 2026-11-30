import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const toast = readFileSync(new URL("../src/renderer/src/components/ui/Toast.tsx", import.meta.url), "utf8");
const studio = readFileSync(new URL("../src/renderer/src/styles/studio.css", import.meta.url), "utf8");

test("Studio toasts have an opaque surface over controls behind them", () => {
  assert.match(toast, /className="[^"]*toast-notice[^"]*"/, "the toast must use its own surface class");
  assert.match(studio, /html\[data-design="studio"\] \.toast-notice\s*\{[^}]*background:\s*var\(--surface-3\);/, "Studio must override translucent paper-fill on the toast");
  assert.match(studio, /--surface-3:\s*#[\da-fA-F]{6};/, "the chosen Studio surface must be opaque");
});

test("Undo toast remains visible and keyboard-accessible in fullscreen", () => {
  const app = readFileSync(new URL("../src/renderer/src/App.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("../src/renderer/src/styles/now-playing.css", import.meta.url), "utf8");
  const main = app.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1];
  assert.ok(main);
  assert.doesNotMatch(main, /<Toast\b/, "fullscreen hides main; actionable toasts must not live there");
  assert.match(app, /<NowPlaying\s*\/>[\s\S]*?<Toast\s*\/>/);
  assert.match(toast, /toast-host/);
  assert.match(css, /\.s-shell\.full-open > :not\(\.now-playing\):not\(\.toast-host\)/);
  assert.match(toast, /aria-live="polite"/);
  assert.match(toast, /onFocusCapture=/);
  assert.match(toast, /onPointerEnter=/);
  assert.doesNotMatch(toast, /tabIndex=\{-1\}/);
});
