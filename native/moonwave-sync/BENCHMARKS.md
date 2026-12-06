# Lyrics-sync measurements

## Timing optimization after `e5a4669` (2026-12-06)

Before/after were measured sequentially on the **same** Linux x86-64 sandbox (Intel Xeon @ 2.60 GHz, 2 available vCPU, Node 26.13.0, Rust 1.88.0 release addon). Both use synthetic Mode 1: eight selected base-like heads, 225 tokens, 1,500 frames and 51,865 logits, with three warmups. The processor/mel stage is included in `totalWindow`; **neither encoder nor decoder runs**. Cargo dependencies were supplied via temporary GitHub tag/vendor mirrors because this environment could not download the crates CDN. Raw samples, including a one-thread control, are in [timing-optimization-2026-12-06.json](benchmarks/timing-optimization-2026-12-06.json).

| Synthetic Mode 1, 4 threads | Before p50 / p95 (ms) | After p50 / p95 (ms) | Before ÷ after |
|---|---:|---:|---:|
| alignmentCombined, 5 windows | 103.333 / 144.285 | 62.825 / 65.371 | 1.645× / 2.207× |
| totalWindow, 5 windows | 114.193 / 155.160 | 74.019 / 76.536 | 1.543× / 2.027× |
| alignmentCombined, 20 windows | 102.392 / 121.108 | 63.780 / 71.019 | 1.605× / 1.705× |
| totalWindow, 20 windows | 113.233 / 131.627 | 74.385 / 83.800 | 1.522× / 1.571× |

Nearest-rank p95 with five samples is their maximum, not a reliable tail estimate; the independent 20-window run is included as a supplemental check, not as a substitute for the requested five windows. An additional untimed Rust/JS probability comparison on the synthetic benchmark logits observed a maximum absolute difference of **1.839e-11** across 220 tokens. These synthetic measurements cannot establish an end-to-end Mode 2 speedup.

### Requested real-model Mode 2

The exact `onnx-community/whisper-base_timestamped` model and revision pinned in `model-files.ts` were unavailable here. Both uncached and `--cached` commands fail before inference without a valid model directory; **no after timings or real-model probability error were measured**. The user-provided baseline was recorded on a different machine (AMD Ryzen 7 2700):

| Mode 2, 4 threads, user-provided Ryzen baseline | alignmentCombined before p50 / p95 | alignmentCombined after p50 / p95 | totalWindow before / after p50 / p95 |
|---|---:|---:|---:|
| Uncached | 119.78 / — ms | — | — / — |
| Cached | 111.76 / — ms | — | — / — |

P95 and `totalWindow` were not supplied for that baseline. The Xeon synthetic timings above must not be compared with those Ryzen Mode 2 numbers. To complete the requested comparison, run the README commands on the same machine and pinned model, once with the `e5a4669` addon and once with the optimized addon. The updated benchmark reports the maximum Rust/JS probability difference from one additional **untimed** model pass. If using the older `e5a4669` benchmark script itself, pass `--model-dir` explicitly; its environment-variable fallback and probability check were added in this follow-up.

### Follow-up correctness and packaging

- The selected attention heads/used frame columns are validated while computing their means; skipped token rows still contribute. Previously a NaN in any unused head/layer or unused trailing column was rejected; it is now intentionally ignored. All logit rows still reject non-finite values during their parallel maximum search.
- Debug and release Rust tests each passed 16/16, covering the degree-5 exponential, 300 randomized full-matrix-versus-two-row DTW cases with ties/NaNs, median edges and NaNs, f32 head summation order, all four cached pool sizes, and simultaneous calls. Node tests compare randomized/full-size/adversarial probabilities with JavaScript at 1e-6, including an 8,192-row concentrated-probability sweep, and exercise concurrent Node workers. The largest observed probability difference across those tests was **7.639e-8** (synthetic/adversarial data, not real-model logits).
- The full Node suite passed 522/522 on both Node 24.23 and 26.13, including the worker test, with `MOONWAVE_WHISPER_MODEL_DIR` pointing to a different local Whisper package whose `preprocessor_config.json` matched the pinned base processor configuration (the committed test fixture is a minimal copy of those values, not the pinned file itself). Its model weights/configuration are not the pinned timestamped model; this checks the real processor configuration, not real-model inference. On Node 26 without the addon, 514 passed and eight native-only tests skipped. Typecheck, lint and application build passed.
- Linux `electron-builder --dir` with a mock Electron distribution and disabled afterPack hook produced real ASAR metadata: the matching Linux addon was unpacked and loadable in Node; macOS/Windows placeholders and an unrelated `.node` were excluded. With no Linux addon, none was packaged. The tests additionally use electron-builder's actual merged file matchers for macOS, Windows and Linux. A real Electron launch, platform binaries and fuses were not tested.

## Earlier measurements at `e5a4669`

The sections below describe the prior implementation and checks, before the timing changes above.

### Conditions and scope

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
