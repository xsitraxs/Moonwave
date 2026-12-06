mod mel;
mod timing;

use napi::bindgen_prelude::*;
use napi_derive::napi;
use std::panic::{catch_unwind, AssertUnwindSafe};
use timing::{AlignmentInput, ComputeResult, Layer};

#[napi(object, object_to_js = false)]
pub struct AttentionLayer<'env> {
    pub data: Float32ArraySlice<'env>,
    // JavaScript numbers must be checked before converting to u32 (N-API's u32 coercion truncates/wraps).
    pub dims: Vec<f64>,
}

#[napi(object, object_from_js = false)]
pub struct AlignmentStepOutput {
    pub starts: Vec<f32>,
    pub end: f32,
    pub probs: Vec<f32>,
}

// Validation should prevent panics; this last-resort guard also prevents a Rust unwind crossing the N-API boundary.
fn guarded<T>(f: impl FnOnce() -> ComputeResult<T>) -> Result<T> {
    match catch_unwind(AssertUnwindSafe(f)) {
        Ok(Ok(v)) => Ok(v),
        Ok(Err(e)) => Err(Error::new(Status::InvalidArg, e)),
        Err(_) => Err(Error::from_reason(
            "native synchronization calculation failed",
        )),
    }
}

fn checked_u32(value: f64, name: &str) -> ComputeResult<u32> {
    if value.is_finite() && value >= 0.0 && value <= u32::MAX as f64 && value.fract() == 0.0 {
        Ok(value as u32)
    } else {
        Err(format!("{name} must be a finite u32 integer"))
    }
}

/// Reads the input typed arrays in place for this synchronous call. Callers must not mutate their backing buffers
/// concurrently. `precision` is f64 deliberately: JS multiplies timestamps as doubles before storing Float32Array.
/// Numeric indices arrive as f64 only at the JS boundary so that NaN, negative and fractional inputs are rejected;
/// all dimensions, heads and counts are converted to u32 before computation.
#[napi]
#[allow(clippy::too_many_arguments)]
pub fn extract_window_timing(
    layers: Vec<AttentionLayer<'_>>,
    heads: Vec<Vec<f64>>,
    frames: f64,
    skip: f64,
    filter_width: f64,
    precision: f64,
    logits: Float32ArraySlice<'_>,
    vocab: f64,
    text_tokens: Uint32ArraySlice<'_>,
    threads: f64,
) -> Result<AlignmentStepOutput> {
    guarded(|| {
        let dims = layers
            .iter()
            .map(|l| {
                l.dims
                    .iter()
                    .map(|&d| checked_u32(d, "attention dimension"))
                    .collect::<ComputeResult<Vec<_>>>()
            })
            .collect::<ComputeResult<Vec<_>>>()?;
        let heads = heads
            .iter()
            .map(|h| {
                h.iter()
                    .map(|&i| checked_u32(i, "head index"))
                    .collect::<ComputeResult<Vec<_>>>()
            })
            .collect::<ComputeResult<Vec<_>>>()?;
        let views: Vec<_> = layers
            .iter()
            .zip(&dims)
            .map(|(l, d)| Layer {
                data: l.data.as_ref(),
                dims: d,
            })
            .collect();
        let result = timing::extract(&AlignmentInput {
            layers: &views,
            heads: &heads,
            frames: checked_u32(frames, "frames")?,
            skip: checked_u32(skip, "skip")?,
            filter_width: checked_u32(filter_width, "filter width")?,
            precision,
            logits: logits.as_ref(),
            vocab: checked_u32(vocab, "vocab")?,
            text: text_tokens.as_ref(),
            threads: checked_u32(threads, "threads")?,
        })?;
        Ok(AlignmentStepOutput {
            starts: result.starts,
            end: result.end,
            probs: result.probs,
        })
    })
}

#[napi]
pub fn whisper_mel_spectrogram(
    pcm: Float32ArraySlice<'_>,
    mel_filters: Float32ArraySlice<'_>,
    n_fft: f64,
    hop_length: f64,
) -> Result<Float32Array> {
    guarded(|| {
        mel::whisper_mel_spectrogram(
            pcm.as_ref(),
            mel_filters.as_ref(),
            checked_u32(n_fft, "n_fft")?,
            checked_u32(hop_length, "hop_length")?,
        )
        .map(Float32Array::new)
    })
}

#[cfg(test)]
mod tests;
