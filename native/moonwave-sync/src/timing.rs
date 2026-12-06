use rayon::prelude::*;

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

// Matches timing.ts, including its strictly-greater comparisons and single reflection at the edges.
// The caller checks half < row.len() so every reflected index is valid.
pub(crate) fn median_filter(row: &[f32], width: usize, out: &mut [f32], scratch: &mut [f32]) {
    let half = width / 2;
    let last = row.len() - 1;
    for (i, dst) in out.iter_mut().enumerate() {
        if width == 7 {
            let mut a = row[if i >= 3 { i - 3 } else { 3 - i }];
            let mut b = row[if i >= 2 { i - 2 } else { 2 - i }];
            let mut c = row[if i >= 1 { i - 1 } else { 1 - i }];
            let mut d = row[i];
            let mut e = row[if i + 1 <= last {
                i + 1
            } else {
                2 * last - i - 1
            }];
            let mut f = row[if i + 2 <= last {
                i + 2
            } else {
                2 * last - i - 2
            }];
            let mut g = row[if i + 3 <= last {
                i + 3
            } else {
                2 * last - i - 3
            }];
            if ![a, b, c, d, e, f, g].iter().any(|v| v.is_nan()) {
                // A seven-element sorting network, with the final (f,g) comparator omitted: it cannot affect d.
                macro_rules! cs {
                    ($x:ident, $y:ident) => {
                        if $x > $y {
                            std::mem::swap(&mut $x, &mut $y);
                        }
                    };
                }
                cs!(a, g);
                cs!(c, d);
                cs!(e, f);
                cs!(a, c);
                cs!(b, e);
                cs!(d, g);
                cs!(a, b);
                cs!(c, f);
                cs!(d, e);
                cs!(b, c);
                cs!(e, g);
                cs!(c, d);
                cs!(e, f);
                cs!(b, c);
                cs!(d, e);
                *dst = d;
                continue;
            }
        }
        // In a constant attention column the original z-score is NaN. Insertion sort preserves its ordering there;
        // the fast sorting network is only used for non-NaN values so this exceptional case stays JS-compatible.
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

/// Time every row using the original Float32Array rounding points and DTW tie-breaking.
pub(crate) fn token_times(
    layers: &[Layer<'_>],
    heads: &[Vec<u32>],
    frames: u32,
    skip: u32,
    filter_width: u32,
    precision: f64,
) -> ComputeResult<Vec<f32>> {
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
        if size != layer.data.len() || layer.data.iter().any(|v| !v.is_finite()) {
            return Err("attention length mismatch or non-finite value".into());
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
    let mut mean = filled(width, 0.0f64)?;
    let mut spread = filled(width, 0.0f64)?;
    let mut row = filled(width, 0.0f32)?;
    let mut filtered = filled(width, 0.0f32)?;
    let mut scratch = filled(filter_width, 0.0f32)?;
    for head in heads {
        let layer = &layers[head[0] as usize];
        let stride = layer.dims[3] as usize;
        let base = head[1] as usize * tokens * stride;
        mean.fill(0.0);
        spread.fill(0.0);
        for r in 0..tokens {
            let off = base + r * stride;
            for c in 0..width {
                mean[c] += layer.data[off + c] as f64;
            }
        }
        for v in &mut mean {
            *v /= tokens as f64;
        }
        for r in 0..tokens {
            let off = base + r * stride;
            for c in 0..width {
                let d = layer.data[off + c] as f64 - mean[c];
                spread[c] += d * d;
            }
        }
        for v in &mut spread {
            *v = (*v / tokens as f64).sqrt();
        }
        for r in skip..tokens {
            let off = base + r * stride;
            for c in 0..width {
                row[c] = ((layer.data[off + c] as f64 - mean[c]) / spread[c]) as f32;
            }
            median_filter(&row, filter_width, &mut filtered, &mut scratch);
            let off = (r - skip) * width;
            for c in 0..width {
                matrix[off + c] += filtered[c];
            }
        }
    }
    for v in &mut matrix {
        *v = (*v as f64 / heads.len() as f64) as f32;
    }

    let w = width + 1;
    let cost_len = (rows + 1).checked_mul(w).ok_or("DTW size overflow")?;
    let mut cost = filled(cost_len, f64::INFINITY)?;
    let mut trace = filled(cost_len, 0u8)?;
    cost[0] = 0.0;
    for i in 1..=rows {
        for j in 1..=width {
            let c0 = cost[(i - 1) * w + j - 1];
            let c1 = cost[(i - 1) * w + j];
            let c2 = cost[i * w + j - 1];
            let (best, direction) = if c0 < c1 && c0 < c2 {
                (c0, 0)
            } else if c1 < c0 && c1 < c2 {
                (c1, 1)
            } else {
                (c2, 2)
            };
            cost[i * w + j] = -(matrix[(i - 1) * width + j - 1] as f64) + best;
            trace[i * w + j] = direction;
        }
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
    let mut previous = None;
    for &(text, time) in path.iter().rev() {
        if previous != Some(text) {
            if k < times.len() {
                times[k] = (time as f64 * precision) as f32;
            }
            k += 1;
            previous = Some(text);
        }
    }
    if k > skip && k < times.len() {
        times[k] = times[k - 1];
    }
    Ok(times)
}

pub(crate) fn log_prob(
    logits: &[f32],
    vocab: u32,
    text: &[u32],
    skip: u32,
    tokens: usize,
    threads: u32,
) -> ComputeResult<Vec<f32>> {
    if vocab == 0 || threads == 0 || threads > 4 {
        return Err("vocab must be nonzero and threads must be in 1..=4".into());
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
    if text.iter().any(|&t| t as usize >= vocab) || logits.iter().any(|v| !v.is_finite()) {
        return Err("token outside vocabulary or non-finite logit".into());
    }
    // Local, bounded pool: never initialize Rayon’s global pool or compete with Chromium for all cores.
    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(threads as usize)
        .build()
        .map_err(|e| format!("cannot create local thread pool: {e}"))?;
    Ok(pool.install(|| {
        text.par_iter()
            .enumerate()
            .map(|(j, &token)| {
                let off = (skip + j) * vocab;
                let row = &logits[off..off + vocab];
                let mut max = f64::NEG_INFINITY;
                for &v in row {
                    max = max.max(v as f64);
                }
                let mut sum = 0.0f64;
                for &v in row {
                    sum += (v as f64 - max).exp();
                }
                (row[token as usize] as f64 - max - sum.ln()).exp() as f32
            })
            .collect()
    }))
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
    // Validate logits before the costly attention pass too; log_prob checks again before starting any threads.
    let tokens = input
        .layers
        .first()
        .and_then(|l| l.dims.get(2))
        .copied()
        .unwrap_or(0) as usize;
    let skip = input.skip as usize;
    let vocab = input.vocab as usize;
    if vocab == 0
        || input.threads == 0
        || input.threads > 4
        || skip >= tokens
        || skip
            .checked_add(input.text.len())
            .filter(|&n| n <= tokens)
            .is_none()
        || tokens.checked_mul(vocab) != Some(input.logits.len())
        || input.text.iter().any(|&t| t as usize >= vocab)
        || input.logits.iter().any(|v| !v.is_finite())
    {
        return Err("invalid logits, token index, text length, skip or thread count".into());
    }
    let times = token_times(
        input.layers,
        input.heads,
        input.frames,
        input.skip,
        input.filter_width,
        input.precision,
    )?;
    let probs = log_prob(
        input.logits,
        input.vocab,
        input.text,
        input.skip,
        tokens,
        input.threads,
    )?;
    Ok(Alignment {
        starts: times[skip..skip + input.text.len()].to_vec(),
        end: times[skip + input.text.len()],
        probs,
    })
}
