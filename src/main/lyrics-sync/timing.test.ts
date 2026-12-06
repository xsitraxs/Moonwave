import assert from "node:assert/strict";
import { test } from "node:test";
import { medianFilter, tokenTimes, type Attention } from "./timing.ts";
import { medianFilter as originalMedian, tokenTimes as originalTimes } from "./test-fixtures/timing-original.ts";

let seed = 0x12345678;
function random(): number {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 0x100000000;
}
function same(actual: Float32Array, expected: Float32Array, message: string): void {
  assert.equal(actual.length, expected.length, message);
  for (let i = 0; i < actual.length; i++) {
    const a = actual[i]!;
    const b = expected[i]!;
    assert.ok((Number.isNaN(a) && Number.isNaN(b)) || Math.abs(a - b) <= 1e-6 || Object.is(a, b), `${message}, [${i}]: ${a} vs ${b}`);
  }
}

test("median filter matches the original for all binary 7-input patterns and reuses output", () => {
  // The zero-one principle exercises every ordering of the seven-input sorting network.
  for (let mask = 0; mask < 128; mask++) {
    const row = Float32Array.from({ length: 7 }, (_, i) => (mask >> i) & 1);
    const out = new Float32Array(row.length);
    assert.equal(medianFilter(row, 7, out), out);
    same(out, originalMedian(row, 7), `mask ${mask}`);
  }
});

test("median filter matches the original on randomized rows, ties, short rows and NaNs", () => {
  for (const width of [1, 3, 5, 7, 9, 11]) {
    const scratch = new Float32Array(width);
    for (let length = 1; length <= 40; length++) {
      for (let repeat = 0; repeat < 7; repeat++) {
        const row = Float32Array.from({ length }, () => repeat === 0 ? Math.floor(random() * 4) : (random() - 0.5) * 10);
        if (repeat === 4) row[Math.floor(random() * length)] = NaN;
        if (repeat === 5) row[Math.floor(random() * length)] = Infinity;
        if (repeat === 6) row[Math.floor(random() * length)] = -Infinity;
        const before = row.slice();
        const out = new Float32Array(length);
        same(medianFilter(row, width, out, scratch), originalMedian(row, width), `width ${width}, length ${length}, run ${repeat}`);
        assert.deepEqual(row, before);
      }
    }
  }
});

test("optimized token times match 681c5ba across randomized heads, dimensions, widths and DTW ties", () => {
  for (let trial = 0; trial < 220; trial++) {
    const tokens = 2 + Math.floor(random() * 17);
    const stride = 4 + Math.floor(random() * 35);
    const frames = 1 + Math.floor(random() * (stride + 7));
    const skip = Math.floor(random() * tokens);
    const filterWidth = [1, 3, 5, 7, 9][trial % 5]!;
    const layers: Attention[] = Array.from({ length: 2 }, () => ({
      dims: [1, 3, tokens, stride],
      // Discrete and constant columns exercise ties, zero spread and NaNs as well as random values.
      data: Float32Array.from({ length: 3 * tokens * stride }, (_, i) => trial % 11 === 0 ? 1 : trial % 4 === 0 ? Math.floor(random() * 4) + (i % stride === 0 ? 0 : i / stride) : random()),
    }));
    const heads = [[0, 0], [0, 2], [1, 1]];
    const result = tokenTimes(layers, heads, frames, skip, filterWidth);
    const expected = originalTimes(layers, heads, frames, skip, filterWidth);
    same(result, expected, `trial ${trial}, frames ${frames}, width ${filterWidth}`);
  }
});
