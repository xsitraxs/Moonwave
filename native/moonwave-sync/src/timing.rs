use rayon::prelude::*;
use rayon::ThreadPool;
use std::sync::OnceLock;

pub(crate) type ComputeResult<T> = std::result::Result<T, String>;

pub(crate) struct Layer<'a> {
    pub data: &'a [f32],
    pub dims: &'a [u32],
}

pub(crate) struct Alignment {
    pub starts: Vec<f32>,
    pub end: f32,
    pub probs: Vec<f32>,
}

fn filled<T: Clone>(len: usize, value: T) -> ComputeResult<Vec<T>> {
    let mut v = Vec::new();
    v.try_reserve_exact(len)
        .map_err(|_| "allocation failed".to_string())?;
    v.resize(len, value);
    Ok(v)
}

// These are local pools, not Rayon's global pool. Across all possible thread counts at most ten
// worker threads are retained, and concurrent calls with the same limit share the same pool.
static POOLS: [OnceLock<ComputeResult<ThreadPool>>; 4] = [const { OnceLock::new() }; 4];

pub(crate) fn pool_for(threads: u32) -> ComputeResult<&'static ThreadPool> {
    if !(1..=4).contains(&threads) {
        return Err("threads must be in 1..=4".into());
    }
    POOLS[threads as usize - 1]
        .get_or_init(|| {
            rayon::ThreadPoolBuilder::new()
                .num_threads(threads as usize)
                .thread_name(move |i| format!("moonwave-sync-{threads}-{i}"))
                .build()
                .map_err(|e| format!("cannot create local thread pool: {e}"))
        })
        .as_ref()
        .map_err(Clone::clone)
}

// A seven-element sorting network pruned to its median. There are no data-dependent swaps:
// min/max can be compiled to branchless operations. NaNs must be handled by insertion sort below.
#[inline(always)]
fn median7(values: &[f32]) -> f32 {
    let [mut a, mut b, mut c, mut d, mut e, mut f, mut g] = [
        values[0], values[1], values[2], values[3], values[4], values[5], values[6],
    ];
    macro_rules! cs {
        ($x:ident, $y:ident) => {{
            let lo = $x.min($y);
            let hi = $x.max($y);
            $x = lo;
            $y = hi;
        }};
    }
    cs!(a, g);
    cs!(c, d);
    cs!(e, f);
    cs!(a, c);
    cs!(b, e);
    cs!(d, g);
    b = b.max(a);
    cs!(c, f);
    cs!(d, e);
    c = c.max(b);
    e = e.min(g);
    d = d.max(c);
    e = e.min(f);
    d.min(e)
}

#[inline]
fn median7_edge(row: &[f32], i: usize) -> f32 {
    let last = row.len() - 1;
    let left = |distance: usize| i.abs_diff(distance);
    let right = |distance: usize| {
        let pos = i + distance;
        if pos > last {
            2 * last - pos
        } else {
            pos
        }
    };
    median7(&[
        row[left(3)],
        row[left(2)],
        row[left(1)],
        row[i],
        row[right(1)],
        row[right(2)],
        row[right(3)],
    ])
}

// Matches timing.ts, including its strictly-greater insertion sort for NaNs and single reflection.
// The caller checks half < row.len() so every reflected index is valid.
pub(crate) fn median_filter(row: &[f32], width: usize, out: &mut [f32], scratch: &mut [f32]) {
    if width == 7 && row.len() >= 4 && !row.iter().any(|v| v.is_nan()) {
        let n = row.len();
        let left_end = n.min(3);
        for (i, dst) in out[..left_end].iter_mut().enumerate() {
            *dst = median7_edge(row, i);
        }
        // Contiguous windows have no boundary checks or per-window NaN scans.
        if n >= 7 {
            for (dst, window) in out[3..n - 3].iter_mut().zip(row.windows(7)) {
                *dst = median7(window);
            }
        }
        for (i, dst) in out.iter_mut().enumerate().skip(left_end.max(n - 3)) {
            *dst = median7_edge(row, i);
        }
        return;
    }

    // Constant attention columns produce NaN z-scores. A single NaN anywhere in a row selects
    // this compatible insertion path for the whole row, including its reflected edges.
    let half = width / 2;
    let last = row.len() - 1;
    for (i, dst) in out.iter_mut().enumerate() {
        for j in 0..width {
            let pos = i as isize + j as isize - half as isize;
            let k = if pos < 0 {
                -pos
            } else if pos > last as isize {
                2 * last as isize - pos
            } else {
                pos
            } as usize;
            let v = row[k];
            let mut at = j;
            while at > 0 && scratch[at - 1] > v {
                scratch[at] = scratch[at - 1];
                at -= 1;
            }
            scratch[at] = v;
        }
        *dst = scratch[half];
    }
}

fn filtered_head(
    layer: &Layer<'_>,
    head: usize,
    tokens: usize,
    skip: usize,
    width: usize,
    filter_width: usize,
    cells: usize,
) -> ComputeResult<Vec<f32>> {
    let stride = layer.dims[3] as usize;
    let base = head * tokens * stride;
    let data = &layer.data[base..base + tokens * stride];
    let mut mean = filled(width, 0.0f64)?;
    let mut spread = filled(width, 0.0f64)?;
    let mut row = filled(width, 0.0f32)?;
    let mut scratch = filled(filter_width, 0.0f32)?;
    let mut filtered = filled(cells, 0.0f32)?;

    // This is already inside the per-head parallel pass. Only selected heads and the frame
    // columns actually used are read; all token rows, including skipped prefix rows, affect mean.
    for input in data.chunks_exact(stride) {
        for (sum, &value) in mean.iter_mut().zip(&input[..width]) {
            if !value.is_finite() {
                return Err("non-finite value in selected attention".into());
            }
            *sum += value as f64;
        }
    }
    for value in &mut mean {
        *value /= tokens as f64;
    }
    for input in data.chunks_exact(stride) {
        for ((variance, &value), &average) in spread.iter_mut().zip(&input[..width]).zip(&mean) {
            let delta = value as f64 - average;
            *variance += delta * delta;
        }
    }
    for value in &mut spread {
        *value = (*value / tokens as f64).sqrt();
    }
    for (input, output) in data
        .chunks_exact(stride)
        .skip(skip)
        .zip(filtered.chunks_exact_mut(width))
    {
        for (((dst, &value), &average), &deviation) in
            row.iter_mut().zip(&input[..width]).zip(&mean).zip(&spread)
        {
            *dst = ((value as f64 - average) / deviation) as f32;
        }
        median_filter(&row, filter_width, output, &mut scratch);
    }
    Ok(filtered)
}

/// Time every row using the original Float32Array rounding points and DTW tie-breaking.
pub(crate) fn token_times(
    layers: &[Layer<'_>],
    heads: &[Vec<u32>],
    frames: u32,
    skip: u32,
    filter_width: u32,
    precision: f64,
    threads: u32,
) -> ComputeResult<Vec<f32>> {
    let pool = pool_for(threads)?;
    if layers.is_empty()
        || heads.is_empty()
        || frames == 0
        || filter_width == 0
        || filter_width % 2 == 0
        || !precision.is_finite()
        || precision <= 0.0
    {
        return Err("nonempty layers/heads, frames > 0, odd filter width and finite positive precision required".into());
    }
    let dims = layers[0].dims;
    if dims.len() != 4 || dims[0] != 1 || dims[1] == 0 || dims[2] == 0 || dims[3] == 0 {
        return Err(
            "attention dimensions must be [1, heads, tokens, frames] with nonzero dimensions"
                .into(),
        );
    }
    let tokens = dims[2] as usize;
    let skip = skip as usize;
    if skip >= tokens {
        return Err("skip must be smaller than the token count".into());
    }
    let width = (frames as usize).min(dims[3] as usize);
    if (width as f64 * precision) > f32::MAX as f64 {
        return Err("precision is too large for finite f32 timestamps".into());
    }
    let rows = tokens - skip;
    let filter_width = filter_width as usize;
    if filter_width / 2 >= width {
        return Err("filter width is too large for single-reflection padding".into());
    }
    // Bound derived allocations. Real Whisper's maximum (448 x 1500) is far below this.
    let cells = rows
        .checked_mul(width)
        .ok_or("attention matrix size overflow")?;
    if cells > 10_000_000 {
        return Err("attention matrix too large".into());
    }
    for layer in layers {
        let d = layer.dims;
        if d.len() != 4
            || d[0] != 1
            || d[1] == 0
            || d[2] as usize != tokens
            || (d[3] as usize) < width
        {
            return Err("inconsistent attention dimensions".into());
        }
        let size = d
            .iter()
            .try_fold(1usize, |a, &x| a.checked_mul(x as usize))
            .ok_or("attention size overflow")?;
        if size != layer.data.len() {
            return Err("attention length mismatch".into());
        }
    }
    for head in heads {
        if head.len() != 2
            || head[0] as usize >= layers.len()
            || head[1] >= layers[head[0] as usize].dims[1]
        {
            return Err("invalid attention head index".into());
        }
    }

    let mut matrix = filled(cells, 0.0f32)?;
    // Only keep a bounded batch of full head matrices alive. Larger inputs automatically use
    // smaller batches; the temporary head buffers never scale with an unbounded head count.
    let batch_size = (16_000_000 / cells).max(1).min(threads as usize);
    pool.install(|| -> ComputeResult<()> {
        for batch in heads.chunks(batch_size) {
            // Collect the indexed iterator first so its order is the input head order, even
            // when individual jobs finish out of order; unwrap errors only afterwards.
            let results: Vec<ComputeResult<Vec<f32>>> = batch
                .par_iter()
                .map(|head| {
                    filtered_head(
                        &layers[head[0] as usize],
                        head[1] as usize,
                        tokens,
                        skip,
                        width,
                        filter_width,
                        cells,
                    )
                })
                .collect();
            let filtered: Vec<Vec<f32>> = results.into_iter().collect::<ComputeResult<_>>()?;
            accumulate_heads(&mut matrix, &filtered);
        }
        matrix.par_iter_mut().for_each(|value| {
            *value = (*value as f64 / heads.len() as f64) as f32;
        });
        Ok(())
    })?;

    dtw_times(&matrix, rows, width, tokens, skip, precision)
}

// Partition the destination, not the heads: every f32 cell is still added in the original
// heads order, irrespective of the order in which the individual head jobs completed.
pub(crate) fn accumulate_heads(matrix: &mut [f32], heads: &[Vec<f32>]) {
    const CHUNK: usize = 4096;
    matrix
        .par_chunks_mut(CHUNK)
        .enumerate()
        .for_each(|(index, dst)| {
            let start = index * CHUNK;
            let end = start + dst.len();
            for values in heads {
                for (sum, &value) in dst.iter_mut().zip(&values[start..end]) {
                    *sum += value;
                }
            }
        });
}

// Keep only two f64 cost rows; the full direction matrix is still needed for traceback.
// The strict comparisons and their tie fallback must remain exactly as in timing.ts.
pub(crate) fn dtw_times(
    matrix: &[f32],
    rows: usize,
    width: usize,
    tokens: usize,
    skip: usize,
    precision: f64,
) -> ComputeResult<Vec<f32>> {
    let w = width + 1;
    let trace_len = (rows + 1).checked_mul(w).ok_or("DTW size overflow")?;
    let mut previous = filled(w, f64::INFINITY)?;
    let mut current = filled(w, f64::INFINITY)?;
    let mut trace = filled(trace_len, 0u8)?;
    previous[0] = 0.0;
    for (r, input) in matrix.chunks_exact(width).enumerate() {
        current[0] = f64::INFINITY;
        let directions = &mut trace[(r + 1) * w..(r + 2) * w];
        for (column, &weight) in input.iter().enumerate() {
            let j = column + 1;
            let c0 = previous[j - 1];
            let c1 = previous[j];
            let c2 = current[j - 1];
            let (best, direction) = if c0 < c1 && c0 < c2 {
                (c0, 0)
            } else if c1 < c0 && c1 < c2 {
                (c1, 1)
            } else {
                (c2, 2)
            };
            current[j] = -(weight as f64) + best;
            directions[j] = direction;
        }
        std::mem::swap(&mut previous, &mut current);
    }
    for t in &mut trace[..=width] {
        *t = 2;
    }
    for i in 0..=rows {
        trace[i * w] = 1;
    }
    let mut path = Vec::new();
    path.try_reserve_exact(rows + width)
        .map_err(|_| "allocation failed")?;
    let (mut i, mut j) = (rows, width);
    while i > 0 || j > 0 {
        path.push((i as isize - 1, j as isize - 1));
        match trace[i * w + j] {
            0 => {
                i -= 1;
                j -= 1;
            }
            1 => i -= 1,
            _ => j -= 1,
        }
    }
    let mut times = filled(tokens + 1, 0.0f32)?;
    let mut k = skip;
    let mut last_text = None;
    for &(text, time) in path.iter().rev() {
        if last_text != Some(text) {
            if k < times.len() {
                times[k] = (time as f64 * precision) as f32;
            }
            k += 1;
            last_text = Some(text);
        }
    }
    if k > skip && k < times.len() {
        times[k] = times[k - 1];
    }
    Ok(times)
}

// exp(x) for the non-positive f32 differences used by softmax. Reduce to +/- ln(2)/2,
// evaluate a degree-5 Chebyshev fit, and multiply by an exact power of two. Values below
// -80 contribute < 1.81e-35 each, so dropping them cannot affect f32 probabilities at the
// required absolute tolerance. The split ln(2) avoids losing low bits in the reduction.
#[inline(always)]
pub(crate) fn fast_exp_f32(x: f32) -> f32 {
    if x <= -80.0 {
        return 0.0;
    }
    let exponent = (x * std::f32::consts::LOG2_E - 0.5) as i32;
    let n = exponent as f32;
    let reduced = (x - n * 0.693_145_75) - n * 1.428_606_8e-6;
    let polynomial = 1.0
        + reduced
            * (1.0
                + reduced
                    * (0.499_988_7
                        + reduced
                            * (0.166_665_05
                                + reduced * (0.041_917_507 + reduced * 0.008_369_148))));
    let power_of_two = f32::from_bits(((exponent + 127) as u32) << 23);
    polynomial * power_of_two
}

pub(crate) fn log_prob(
    logits: &[f32],
    vocab: u32,
    text: &[u32],
    skip: u32,
    tokens: usize,
    threads: u32,
) -> ComputeResult<Vec<f32>> {
    let pool = pool_for(threads)?;
    if vocab == 0 {
        return Err("vocab must be nonzero".into());
    }
    let vocab = vocab as usize;
    let skip = skip as usize;
    if skip
        .checked_add(text.len())
        .filter(|&n| n <= tokens)
        .is_none()
        || tokens.checked_mul(vocab) != Some(logits.len())
    {
        return Err("logit dimensions or text length mismatch".into());
    }
    if text.iter().any(|&t| t as usize >= vocab) {
        return Err("token outside vocabulary".into());
    }
    let end = skip + text.len();
    let results: Vec<ComputeResult<f32>> = pool.install(|| {
        logits
            .par_chunks_exact(vocab)
            .enumerate()
            .map(|(index, row)| -> ComputeResult<f32> {
                // Validate all rows (also unused prefix/suffix rows) while finding each maximum;
                // this preserves the old rejection behaviour without either standalone scan.
                let mut max = f32::NEG_INFINITY;
                for &value in row {
                    if !value.is_finite() {
                        return Err("non-finite logit".into());
                    }
                    max = max.max(value);
                }
                if index < skip || index >= end {
                    return Ok(0.0);
                }
                let mut sum = 0.0f64;
                for &value in row {
                    sum += fast_exp_f32(value - max) as f64;
                }
                // One accurate exponential per selected token keeps the numerator exact; the
                // millions of denominator exponentials use the f32 approximation above.
                let token = text[index - skip] as usize;
                Ok(((row[token] as f64 - max as f64).exp() / sum) as f32)
            })
            .collect()
    });
    let all_rows: Vec<f32> = results.into_iter().collect::<ComputeResult<_>>()?;
    Ok(all_rows[skip..end].to_vec())
}

pub(crate) struct AlignmentInput<'a> {
    pub layers: &'a [Layer<'a>],
    pub heads: &'a [Vec<u32>],
    pub frames: u32,
    pub skip: u32,
    pub filter_width: u32,
    pub precision: f64,
    pub logits: &'a [f32],
    pub vocab: u32,
    pub text: &'a [u32],
    pub threads: u32,
}

pub(crate) fn extract(input: &AlignmentInput<'_>) -> ComputeResult<Alignment> {
    let tokens = input
        .layers
        .first()
        .and_then(|l| l.dims.get(2))
        .copied()
        .unwrap_or(0) as usize;
    let skip = input.skip as usize;
    if skip >= tokens {
        return Err("skip must be smaller than the token count".into());
    }
    // Compute and validate logits before the more expensive attention pass. log_prob checks
    // their shape and finiteness exactly once, combining the latter with its row maxima.
    let probs = log_prob(
        input.logits,
        input.vocab,
        input.text,
        input.skip,
        tokens,
        input.threads,
    )?;
    let times = token_times(
        input.layers,
        input.heads,
        input.frames,
        input.skip,
        input.filter_width,
        input.precision,
        input.threads,
    )?;
    Ok(Alignment {
        starts: times[skip..skip + input.text.len()].to_vec(),
        end: times[skip + input.text.len()],
        probs,
    })
}
