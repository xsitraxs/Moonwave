use super::{
    mel,
    timing::{self, AlignmentInput, Layer},
};
use proptest::prelude::*;

#[test]
fn median_filter_matches_sorted_neighbourhoods() {
    let row = [5.0, 1.0, -2.0, 7.0, 4.0, 4.0, 3.0, 9.0, 0.0];
    for width in [1, 3, 5, 7, 9] {
        let mut out = vec![0.0; row.len()];
        timing::median_filter(&row, width, &mut out, &mut vec![0.0; width]);
        for (i, &result) in out.iter().enumerate() {
            let mut neighbours: Vec<f32> = (0..width)
                .map(|j| {
                    let k = i as isize + j as isize - (width / 2) as isize;
                    let last = row.len() as isize - 1;
                    row[if k < 0 {
                        -k
                    } else if k > last {
                        2 * last - k
                    } else {
                        k
                    } as usize]
                })
                .collect();
            neighbours.sort_by(f32::total_cmp);
            assert_eq!(result, neighbours[width / 2]);
        }
    }
    // Exhaustively verify the sorting network by the zero-one principle.
    for mask in 0u32..128 {
        let row: Vec<f32> = (0..7).map(|i| ((mask >> i) & 1) as f32).collect();
        let mut out = vec![0.0; 7];
        timing::median_filter(&row, 7, &mut out, &mut [0.0; 7]);
        assert_eq!(out[3], if mask.count_ones() >= 4 { 1.0 } else { 0.0 });
    }
}

#[test]
fn token_times_matches_known_js_result() {
    let values = [5., 4., 3., 2., 1., 1., 2., 5., 2., 1., 1., 1., 1., 3., 5.];
    let layers = [Layer {
        data: &values,
        dims: &[1, 1, 3, 5],
    }];
    let result = timing::token_times(&layers, &[vec![0, 0]], 5, 0, 1, 0.02).unwrap();
    assert_eq!(result, vec![0., 0.02, 0.06, 0.06]);
}

#[test]
fn log_prob_is_stable_and_probabilities_are_known() {
    let logits = [0., 0., 0., 1000., 1001., 1002.];
    let result = timing::log_prob(&logits, 3, &[0, 2], 0, 2, 2).unwrap();
    assert!((result[0] - 1. / 3.).abs() < 1e-7);
    assert!((result[1] - 0.66524094).abs() < 1e-7);
}

#[test]
fn whisper_mel_spectrogram_silence_and_constant_signal() {
    let zeros = vec![0.0; 80 * 3];
    let silent = mel::whisper_mel_spectrogram(&[], &zeros, 4, 1).unwrap();
    assert_eq!(silent.len(), 80 * 3000);
    assert!(silent.iter().all(|&x| x == -1.5));
    let mut filters = zeros;
    filters[0] = 1.0;
    let signal = mel::whisper_mel_spectrogram(&vec![1.0; 3000], &filters, 4, 1).unwrap();
    let expected = ((4.0f64.log10() + 4.0) / 4.0) as f32;
    assert!((signal[0] - expected).abs() < 1e-6);
    assert!((signal[2999] - expected).abs() < 1e-6);
    let floor = ((4.0f64.log10() - 8.0 + 4.0) / 4.0) as f32;
    assert!((signal[3000] - floor).abs() < 1e-6);
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(128))]
    #[test]
    fn starts_are_monotonic_and_probabilities_are_bounded(
        (tokens, frames, values, logits, selected) in (2usize..12, 4usize..25).prop_flat_map(|(t, f)| (
            Just(t), Just(f), prop::collection::vec(-6.0f32..6.0, t * f),
            prop::collection::vec(-50.0f32..50.0, t * 12), prop::collection::vec(0u32..12, t - 1)
        ))
    ) {
        let dims = [1, 1, tokens as u32, frames as u32];
        let layers = [Layer { data: &values, dims: &dims }];
        let heads = [vec![0, 0]];
        let input = AlignmentInput { layers: &layers, heads: &heads, frames: frames as u32, skip: 0, filter_width: 7, precision: 0.02, logits: &logits, vocab: 12, text: &selected, threads: 2 };
        let result = timing::extract(&input).unwrap();
        prop_assert!(result.starts.windows(2).all(|w| w[0] <= w[1]));
        prop_assert!(result.starts.last().is_none_or(|&last| last <= result.end));
        prop_assert!(result.probs.iter().all(|p| p.is_finite() && *p >= 0.0 && *p <= 1.0));
    }

    #[test]
    fn log_prob_is_invariant_to_a_constant_shift(values in prop::collection::vec(-100i16..100, 2..80), shift in -500i16..500, selected in 0usize..80) {
        let base: Vec<f32> = values.iter().map(|&v| v as f32).collect();
        let shifted: Vec<f32> = values.iter().map(|&v| (v as i32 + shift as i32) as f32).collect();
        let token = (selected % base.len()) as u32;
        let a = timing::log_prob(&base, base.len() as u32, &[token], 0, 1, 1).unwrap();
        let b = timing::log_prob(&shifted, base.len() as u32, &[token], 0, 1, 2).unwrap();
        prop_assert!((a[0] - b[0]).abs() <= 1e-7);
    }

    #[test]
    fn rejects_nonfinite_and_invalid_dimensions_without_panicking(which in 0u8..3, bad in prop_oneof![Just(f32::NAN), Just(f32::INFINITY), Just(f32::NEG_INFINITY)]) {
        let mut values = vec![0.0f32; 2 * 4];
        let mut logits = vec![0.0f32; 2 * 3];
        if which == 0 { values[0] = bad; } else if which == 1 { logits[0] = bad; }
        let dims = if which == 2 { [1, 1, 2, 5] } else { [1, 1, 2, 4] };
        let layers = [Layer { data: &values, dims: &dims }];
        let heads = [vec![0, 0]];
        let input = AlignmentInput { layers: &layers, heads: &heads, frames: 4, skip: 0, filter_width: 7, precision: 0.02, logits: &logits, vocab: 3, text: &[1], threads: 1 };
        let result = std::panic::catch_unwind(|| timing::extract(&input));
        prop_assert!(result.is_ok());
        prop_assert!(result.unwrap().is_err());
        let mel_result = std::panic::catch_unwind(|| mel::whisper_mel_spectrogram(&[bad], &vec![0.0; 80 * 3], 4, 1));
        prop_assert!(mel_result.is_ok());
        prop_assert!(mel_result.unwrap().is_err());
        let mut filters = vec![0.0; 80 * 3];
        filters[which as usize] = bad;
        let filter_result = std::panic::catch_unwind(|| mel::whisper_mel_spectrogram(&[0.0], &filters, 4, 1));
        prop_assert!(filter_result.is_ok());
        prop_assert!(filter_result.unwrap().is_err());
    }

    #[test]
    fn rejects_random_invalid_shapes_and_indices(case in 0u8..8, extra in 1u32..1000) {
        let values = [0.0f32; 8];
        let dims = if case == 0 { [1, 1, 2, 4 + extra] } else { [1, 1, 2, 4] };
        let layers = [Layer { data: &values, dims: &dims }];
        let heads = if case == 1 { vec![vec![extra, 0]] } else if case == 2 { vec![vec![0, extra]] } else if case == 3 { vec![] } else { vec![vec![0, 0]] };
        let logits = [0.0f32; 6];
        let text = [if case == 4 { 3 + extra } else { 1 }];
        let input = AlignmentInput { layers: &layers, heads: &heads, frames: if case == 5 { 0 } else { 4 }, skip: if case == 6 { 2 + extra } else { 0 }, filter_width: if case == 7 { extra * 2 } else { 7 }, precision: 0.02, logits: &logits, vocab: 3, text: &text, threads: 1 };
        let result = std::panic::catch_unwind(|| timing::extract(&input));
        prop_assert!(result.is_ok());
        prop_assert!(result.unwrap().is_err());
    }
}

proptest! {
    // The fixed 3,000-frame output makes each case larger than the timing properties above.
    #![proptest_config(ProptestConfig::with_cases(24))]
    #[test]
    fn constant_pcm_matches_analytic_mel_power(amplitude in 0.01f32..1.0) {
        // For n_fft=4, a periodic Hann has sum 2, so a constant waveform has DC power 4*a^2.
        let signal = vec![amplitude; 3000];
        let mut filters = vec![0.0; 80 * 3];
        for filter in filters.chunks_exact_mut(3) { filter[0] = 1.0; }
        let features = mel::whisper_mel_spectrogram(&signal, &filters, 4, 1).unwrap();
        let power = (4.0 * (amplitude as f64).powi(2)) as f32;
        let expected = (((power as f64).log10() + 4.0) / 4.0) as f32;
        prop_assert!(features.iter().all(|x| (*x - expected).abs() < 1e-6));
    }
}

#[test]
fn invalid_arguments_are_errors_not_panics() {
    let data = [1.0f32; 8];
    let layers = [Layer {
        data: &data,
        dims: &[1, 1, 2, 4],
    }];
    let valid = [vec![0, 0]];
    let invalid = [vec![0, 1]];
    for (heads, frames, skip, width, precision) in [
        (&valid[..], 0, 0, 7, 0.02),
        (&valid[..], 4, 2, 7, 0.02),
        (&valid[..], 4, 0, 0, 0.02),
        (&valid[..], 4, 0, 2, 0.02),
        (&valid[..], 4, 0, 9, 0.02),
        (&valid[..], 4, 0, 7, f64::NAN),
        (&valid[..], 4, 0, 7, f64::MAX),
        (&[][..], 4, 0, 7, 0.02),
        (&invalid[..], 4, 0, 7, 0.02),
    ] {
        assert!(std::panic::catch_unwind(|| timing::token_times(
            &layers, heads, frames, skip, width, precision
        ))
        .unwrap()
        .is_err());
    }
    for (vocab, token, threads) in [(0, 0, 1), (3, 3, 1), (3, 1, 0), (3, 1, 5)] {
        assert!(std::panic::catch_unwind(|| timing::log_prob(
            &[0.0; 6],
            vocab,
            &[token],
            0,
            2,
            threads
        ))
        .unwrap()
        .is_err());
    }
    assert!(mel::whisper_mel_spectrogram(&[0.0], &[0.0; 10], 400, 160).is_err());
    assert!(mel::whisper_mel_spectrogram(&[0.0], &[], 0, 0).is_err());
}
