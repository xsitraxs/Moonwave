use crate::timing::ComputeResult;
use realfft::RealFftPlanner;

const MEL_BINS: usize = 80;
const FRAMES: usize = 3000;

/// WhisperFeatureExtractor 4.3.1: pad/truncate the waveform *before* reflected STFT padding,
/// then drop the last centered frame. FFT arithmetic is f64 like transformers.js; power, mel
/// products and log values have the same f32 storage points as the JS/ONNX implementation.
pub(crate) fn whisper_mel_spectrogram(
    pcm: &[f32],
    filters: &[f32],
    n_fft: u32,
    hop_length: u32,
) -> ComputeResult<Vec<f32>> {
    let n_fft = n_fft as usize;
    let hop = hop_length as usize;
    if n_fft < 2 || n_fft % 2 != 0 || n_fft > 16_384 || hop == 0 || hop > 16_000 {
        return Err("n_fft must be even in 2..=16384 and hop_length in 1..=16000".into());
    }
    let bins = n_fft / 2 + 1;
    let samples = FRAMES.checked_mul(hop).ok_or("audio size overflow")?;
    if n_fft / 2 >= samples || filters.len() != MEL_BINS * bins {
        return Err("invalid mel filter dimensions or FFT padding".into());
    }
    if pcm.iter().any(|v| !v.is_finite()) || filters.iter().any(|v| !v.is_finite()) {
        return Err("non-finite PCM or mel filter".into());
    }
    let spectrum_len = bins
        .checked_mul(FRAMES)
        .ok_or("spectrogram size overflow")?;
    let mut magnitudes = Vec::new();
    magnitudes
        .try_reserve_exact(spectrum_len)
        .map_err(|_| "allocation failed")?;
    magnitudes.resize(spectrum_len, 0.0f32);
    let mut planner = RealFftPlanner::<f64>::new();
    let fft = planner.plan_fft_forward(n_fft);
    let mut fft_in = fft.make_input_vec();
    let mut fft_out = fft.make_output_vec();
    let mut scratch = fft.make_scratch_vec();
    let hann: Vec<f64> = (0..n_fft)
        .map(|i| 0.5 - 0.5 * ((i as f64) * (2.0 * std::f64::consts::PI / n_fft as f64)).cos())
        .collect();
    let last = samples - 1;
    let used = pcm.len().min(samples);
    for frame in 0..FRAMES {
        let start = frame * hop;
        for j in 0..n_fft {
            let pos = start as isize + j as isize - (n_fft / 2) as isize;
            let pos = if pos < 0 {
                -pos
            } else if pos > last as isize {
                2 * last as isize - pos
            } else {
                pos
            } as usize;
            // The feature extractor pads to 30s first, so the reflection is of the padded waveform, not short PCM.
            let sample = if pos < used { pcm[pos] as f64 } else { 0.0 };
            fft_in[j] = sample * hann[j];
        }
        fft.process_with_scratch(&mut fft_in, &mut fft_out, &mut scratch)
            .map_err(|e| format!("FFT failed: {e}"))?;
        for bin in 0..bins {
            let value =
                (fft_out[bin].re * fft_out[bin].re + fft_out[bin].im * fft_out[bin].im) as f32;
            if !value.is_finite() {
                return Err("PCM produces non-finite FFT power".into());
            }
            magnitudes[bin * FRAMES + frame] = value;
        }
    }
    let mut out = vec![0.0f32; MEL_BINS * FRAMES];
    let mut max = f32::NEG_INFINITY;
    for mel in 0..MEL_BINS {
        let filter = &filters[mel * bins..(mel + 1) * bins];
        // Slaney filters are triangular. Preserve zero entries inside their support and handle dense filters too.
        let first = filter.iter().position(|&x| x != 0.0).unwrap_or(bins);
        let end = filter
            .iter()
            .rposition(|&x| x != 0.0)
            .map_or(first, |i| i + 1);
        for frame in 0..FRAMES {
            let mut sum = 0.0f32;
            for bin in first..end {
                sum += filter[bin] * magnitudes[bin * FRAMES + frame];
            }
            if !sum.is_finite() {
                return Err("non-finite mel power".into());
            }
            // ONNX matmul writes f32, then JS clamps and stores f32 before applying log10.
            let clamped = if (sum as f64) < 1e-10 { 1e-10f32 } else { sum };
            let log = (clamped as f64).log10() as f32;
            max = max.max(log);
            out[mel * FRAMES + frame] = log;
        }
    }
    let threshold = max as f64 - 8.0;
    for x in &mut out {
        *x = (((*x as f64).max(threshold) + 4.0) / 4.0) as f32;
    }
    Ok(out)
}
