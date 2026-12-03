import assert from "node:assert/strict";
import { test } from "node:test";
import { carouselFades } from "./carousel.ts";

/** A row of 2000 px showing 1000 px at a time: 1000 px of travel. */
const row = (scrollLeft: number, clientWidth = 1000, scrollWidth = 2000) => ({ scrollLeft, clientWidth, scrollWidth });

test("at the start only the right edge hides cards", () => {
  assert.deepEqual(carouselFades(row(0)), { left: false, right: true });
});

test("scrolled right the left edge fades, even at the very end where the right edge no longer does", () => {
  assert.deepEqual(carouselFades(row(300)), { left: true, right: true });
  assert.deepEqual(carouselFades(row(1000)), { left: true, right: false });
});

test("a row that fits has no fades at all", () => {
  assert.deepEqual(carouselFades(row(0, 1000, 1000)), { left: false, right: false });
  assert.deepEqual(carouselFades(row(0, 1200, 1000)), { left: false, right: false }, "content narrower than the row");
});

test("a few pixels of rounding do not switch a fade on", () => {
  assert.deepEqual(carouselFades(row(3)), { left: false, right: true });
  assert.deepEqual(carouselFades(row(997)), { left: true, right: false });
  assert.deepEqual(carouselFades(row(5)), { left: true, right: true });
});

test("an elastic overscroll past either end keeps the other edge's state", () => {
  assert.deepEqual(carouselFades(row(-40)), { left: false, right: true });
  assert.deepEqual(carouselFades(row(1040)), { left: true, right: false });
});
