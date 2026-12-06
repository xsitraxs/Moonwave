/**
 * When each token is heard, from Whisper's cross-attention — the same steps as transformers.js's
 * `_extract_token_timestamps` (and OpenAI's word timing): the alignment heads' weights normalized per audio frame over
 * the tokens, a median filter along the frames, their mean, and dynamic time warping. That one works on tensors value by
 * value and took half the time of a song's sync; this works on flat arrays. Pure: tested on its own.
 */

/** One decoder layer's cross-attention: [1, heads, tokens, frames] row-major. */
export interface Attention {
  data: Float32Array;
  dims: readonly number[];
}

/** The median of each value's neighbourhood (an odd `width`), mirrored at the edges. */
export function medianFilter(row: Float32Array, width: number, out = new Float32Array(row.length), scratch?: Float32Array): Float32Array {
  const half = width >> 1;
  const last = row.length - 1;
  // The usual Whisper width. A seven-input sorting network pruned to the median; keep the values in
  // locals so filtering a row needs neither a sorted array nor per-element allocations.
  if (width === 7 && row.length >= 4) {
    for (let i = 0; i < row.length; i++) {
      let a = row[i >= 3 ? i - 3 : 3 - i]!;
      let b = row[i >= 2 ? i - 2 : 2 - i]!;
      let c = row[i >= 1 ? i - 1 : 1 - i]!;
      let d = row[i]!;
      let e = row[i + 1 <= last ? i + 1 : 2 * last - i - 1]!;
      let f = row[i + 2 <= last ? i + 2 : 2 * last - i - 2]!;
      let g = row[i + 3 <= last ? i + 3 : 2 * last - i - 3]!;
      // Insertion sort in the original has special NaN behaviour. Keep it for these exceptional windows.
      if (Number.isNaN(a) || Number.isNaN(b) || Number.isNaN(c) || Number.isNaN(d) || Number.isNaN(e) || Number.isNaN(f) || Number.isNaN(g)) {
        scratch ??= new Float32Array(width);
        filterAt(row, i, half, last, scratch, out);
        continue;
      }
      let t: number;
      if (a > g) { t = a; a = g; g = t; }
      if (c > d) { t = c; c = d; d = t; }
      if (e > f) { t = e; e = f; f = t; }
      if (a > c) { t = a; a = c; c = t; }
      if (b > e) { t = b; b = e; e = t; }
      if (d > g) { t = d; d = g; g = t; }
      if (a > b) b = a;
      if (c > f) { t = c; c = f; f = t; }
      if (d > e) { t = d; d = e; e = t; }
      if (b > c) c = b;
      if (e > g) e = g;
      if (c > d) d = c;
      if (e > f) e = f;
      if (d > e) d = e;
      // The final (b,c) and (f,g) comparators of the full sort cannot affect the median, d.
      out[i] = d;
    }
    return out;
  }
  scratch ??= new Float32Array(width);
  for (let i = 0; i < row.length; i++) filterAt(row, i, half, last, scratch, out);
  return out;
}

/** The general insertion-sort path, also preserving the original behaviour for non-finite values and tiny rows. */
function filterAt(row: Float32Array, i: number, half: number, last: number, buf: Float32Array, out: Float32Array): void {
  for (let j = -half; j <= half; j++) {
    let k = i + j;
    if (k < 0) k = -k;
    else if (k > last) k = 2 * last - k;
    const v = row[k]!;
    let at = j + half;
    while (at > 0 && buf[at - 1]! > v) {
      buf[at] = buf[at - 1]!;
      at--;
    }
    buf[at] = v;
  }
  out[i] = buf[half]!;
}

/**
 * The start of every token in seconds, laid out as transformers.js does: `skip` zeros for the prefix tokens it doesn't
 * time, one time per row after them, and the last time again (for the token the rows predict last).
 */
export function tokenTimes(layers: Attention[], heads: number[][], frames: number, skip: number, filterWidth = 7, precision = 0.02): Float32Array {
  const [, , tokens, stride] = layers[0]!.dims as [number, number, number, number];
  const width = Math.min(frames, stride);
  const rows = tokens - skip;
  const matrix = new Float32Array(rows * width);
  const mean = new Float64Array(width);
  const spread = new Float64Array(width);
  const row = new Float32Array(width);
  const filtered = new Float32Array(width);
  let scratch = filterWidth === 7 && width >= 4 ? undefined : new Float32Array(filterWidth);
  for (const [layer, head] of heads) {
    const { data, dims } = layers[layer!]!;
    const layerStride = dims[3]!;
    const base = head! * dims[2]! * layerStride;
    // mean and (population) standard deviation of each frame over all the tokens
    mean.fill(0);
    spread.fill(0);
    for (let r = 0; r < tokens; r++) for (let c = 0; c < width; c++) mean[c]! += data[base + r * layerStride + c]!;
    for (let c = 0; c < width; c++) mean[c]! /= tokens;
    for (let r = 0; r < tokens; r++)
      for (let c = 0; c < width; c++) {
        const d = data[base + r * layerStride + c]! - mean[c]!;
        spread[c]! += d * d;
      }
    for (let c = 0; c < width; c++) {
      const value = Math.sqrt(spread[c]! / tokens);
      spread[c] = value;
      // Constant or non-finite columns can yield NaN; the compatibility insertion path shares one scratch buffer.
      if (!scratch && (value === 0 || !Number.isFinite(value))) scratch = new Float32Array(filterWidth);
    }
    for (let r = skip; r < tokens; r++) {
      const rowBase = base + r * layerStride;
      for (let c = 0; c < width; c++) row[c] = (data[rowBase + c]! - mean[c]!) / spread[c]!;
      medianFilter(row, filterWidth, filtered, scratch);
      const off = (r - skip) * width;
      for (let c = 0; c < width; c++) matrix[off + c]! += filtered[c]!;
    }
  }
  for (let i = 0; i < matrix.length; i++) matrix[i]! /= heads.length;

  // dynamic time warping over the negated weights: the cheapest path from the first token and frame to the last
  const W = width + 1;
  const cost = new Float64Array((rows + 1) * W).fill(Infinity);
  const trace = new Uint8Array((rows + 1) * W);
  cost[0] = 0;
  for (let i = 1; i <= rows; i++)
    for (let j = 1; j <= width; j++) {
      const c0 = cost[(i - 1) * W + j - 1]!;
      const c1 = cost[(i - 1) * W + j]!;
      const c2 = cost[i * W + j - 1]!;
      let c: number;
      let t: number;
      if (c0 < c1 && c0 < c2) { c = c0; t = 0; }
      else if (c1 < c0 && c1 < c2) { c = c1; t = 1; }
      else { c = c2; t = 2; }
      cost[i * W + j] = -matrix[(i - 1) * width + j - 1]! + c;
      trace[i * W + j] = t;
    }
  for (let j = 0; j <= width; j++) trace[j] = 2;
  for (let i = 0; i <= rows; i++) trace[i * W] = 1;
  const text: number[] = [];
  const time: number[] = [];
  for (let i = rows, j = width; i > 0 || j > 0; ) {
    text.push(i - 1);
    time.push(j - 1);
    const t = trace[i * W + j];
    if (t === 0) {
      i--;
      j--;
    } else if (t === 1) i--;
    else j--;
  }
  text.reverse();
  time.reverse();

  const out = new Float32Array(tokens + 1);
  let k = skip;
  for (let i = 0; i < text.length; i++) if (i === 0 || text[i] !== text[i - 1]) out[k++] = time[i]! * precision;
  if (k > skip) out[k] = out[k - 1]!;
  return out;
}
