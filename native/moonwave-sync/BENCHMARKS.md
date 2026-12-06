# Lyrics-sync measurements

## Conditions and scope

Measured on 2026-12-06, Linux x86-64, Intel Xeon @ 2.60 GHz, 2 available logical CPUs, Node v26.13.0 and Rust 1.88.0 release addon, with one thread. The original implementation is the checked-in `681c5ba` fixture, not an estimate. The three implementations were run sequentially in separate processes with three warm-ups each. Raw per-stage samples are in [benchmarks/synthetic-2026-12-06.json](benchmarks/synthetic-2026-12-06.json).

**These are synthetic mode-1 component measurements, not real-model or end-to-end alignment timings.** The local timestamped Whisper ONNX model was unavailable in this environment, and it could not be downloaded. The benchmark used fixed synthetic 30-second PCM, 225-token/1,500-frame base-like attention, 220 selected tokens, 51,865 logits per row, and eight synthetic selected heads. It reused the same input on every pass. The processor is the Transformers.js Whisper feature extractor for JavaScript and the native mel routine for Rust. Neither ONNX stage ran. No IPC, model loading, language detection or full `align` run is included. These are Node timings: Electron may copy the native mel result when external ArrayBuffers are disabled.

## Mode 1: five measured windows

Times are milliseconds, **p50 / p95**. Speedups are the ratio of the corresponding percentiles (original ÷ JS and JS ÷ Rust); below 1 means slower. Nearest-rank p95 over only five samples is the maximum and is not a reliable tail-latency estimate.

| Stage | Original p50 / p95 | Optimized JS p50 / p95 | Rust p50 / p95 | Original → JS | JS → Rust |
|---|---:|---:|---:|---:|---:|
| Processor / native mel | 156.451 / 162.362 | 162.119 / 181.882 | 10.735 / 10.891 | 0.965× / 0.893× | 15.101× / 16.700× |
| ONNX encoder | — | — | — | — | — |
| ONNX decoder | — | — | — | — | — |
| tokenTimes | 331.729 / 336.471 | 160.979 / 175.731 | included below | 2.061× / 1.915× | — |
| logProb | 157.614 / 160.292 | 164.238 / 167.576 | included below | 0.960× / 0.957× | — |
| tokenTimes + logProb | 491.375 / 493.914 | 325.820 / 341.224 | 144.719 / 147.197 | 1.508× / 1.447× | 2.251× / 2.318× |
| Total measured window | 646.713 / 649.766 | 487.993 / 523.193 | 155.651 / 157.968 | 1.325× / 1.242× | 3.135× / 3.312× |

The JavaScript combined values are percentiles of each window's **paired** tokenTimes + logProb samples, not the sum of separately computed percentiles. Rust intentionally performs both in one FFI call; separate Rust tokenTimes and logProb costs were not instrumented or inferred. The total is the directly measured elapsed window, including small wrapper/disposal overhead, not the sum of displayed percentiles. Original → Rust total speedup is 4.155× / 4.113×.

## Mode 1: actual groups of ten

A separate run measured 50 consecutive passes, grouped into five actual ten-pass elapsed intervals. This is not an extrapolation from the five-window run; the same synthetic input was used in each pass.

| Ten-window group | Original p50 / p95 | Optimized JS p50 / p95 | Rust p50 / p95 | Original → JS | JS → Rust |
|---|---:|---:|---:|---:|---:|
| Total, ms | 6481.848 / 6528.608 | 4749.165 / 4817.133 | 1570.857 / 1684.349 | 1.365× / 1.355× | 3.023× / 2.860× |

Original → Rust group speedup is 4.126× / 3.876×. Five group samples have the same p95 limitation as above.

## Real-model mode 1 and mode 2

**Not measured:** no local copy of the pinned timestamped base model was available. Consequently there are no real cross-attention/logit measurements, ONNX encoder/decoder numbers, cache-hit timings, or real-model per-window/ten-window speedups to report. The commands in the README run these separately when the model is available; mode 1 captures ONNX tensors before the timed loop, mode 2 measures q8 encoder and decoder too, and `--cached` measures a cache hit separately. Even with a model, the benchmark uses synthetic audio/tokens and is not a whole-song latency test.

## Correctness and packaging checks

- Original versus optimized JS: exhaustive 7-bit median patterns and randomized rows/attention, including ties, short rows and NaNs, with tolerance ≤1e-6.
- JS versus Rust: 100 randomized cases plus a 220-token window; starts/end matched exactly in these runs and maximum observed probability difference was 2.623e-8 (limit 1e-5).
- Native mel versus Transformers.js `AutoProcessor` with the checked-in Whisper feature-extractor fixture: empty/silence max/RMSE 0/0; noise 5.960e-8/1.140e-8; sine 1.192e-7/3.219e-10; short input (including a nonzero-offset view) 1.192e-7/5.835e-10; one sample 1.192e-7/2.433e-10; long/truncated input 1.192e-7/7.300e-9. Limits: max <1e-4 and RMSE <1e-5. The real downloaded model configuration was unavailable for this check.
- A worker integration test used the real processor and alignment code with a deterministic fake model: missing-addon JS fallback, native timing/mel, and unsupported-mel fallback produced matching alignments within 1e-5. A separate mocked-model test covers benchmark tensor capture, uncached passes, and cache hits. Neither replaces a real-model integration run.
- Rust 1.88: 10 Cargo tests passed, including randomized properties for alignment, mel, invalid dimensions and non-finite values. With the addon, the full suites passed 518/518 on both Node 26.13 and Node 24.23. On Node 26 without it, 514 passed and four native-only tests skipped; the targeted Node 24 fallback tests also passed (10 passed, four skipped). Typecheck, lint and `npm run build` passed on both Node versions.
- `electron-builder --dir` was exercised with and without the addon using a **mock Electron distribution and disabled afterPack hook**, because the real Electron runtime download was unavailable here. The actual generated ASAR metadata marked the addon unpacked, the unpacked Linux binary loaded in Node, and the no-addon package omitted it. A real packaged Electron launch and fuses were **not** tested; the mock packaging test is not an application smoke test.
