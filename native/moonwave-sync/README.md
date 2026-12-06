# Optional lyrics-sync native addon

Moonwave works without this addon or a Rust installation. `worker.ts` loads a matching binary lazily; if it is missing, cannot be loaded, or is for another platform, the worker uses the optimized JavaScript timing and the Transformers.js processor. Mel also stays on JavaScript when the processor is not the verified Whisper 80-bin/16 kHz/400 FFT/160 hop/3,000-frame configuration. Very short attention windows retain the original JavaScript mirror behavior. Invalid native inputs are rejected with an error; a native computation error is not silently swallowed.

## Build and test

From the repository root, with Node.js >= 24 and installed npm dependencies:

```sh
# Optional: Rust >= 1.88 and a working C/C++ linker for the host platform
npm run build:native
cargo test --locked --manifest-path native/moonwave-sync/Cargo.toml

# These also work without Rust or the binary. Native-only tests skip if it is absent.
npm test
npm run typecheck
npm run lint
npm run build
```

`build:native` builds the release profile with the locked crates and creates `native/moonwave-sync/moonwave-sync.<platform>-<arch>.node`. It is host-native and has no postinstall hook. `npm run build`/`npm run dist` do **not** build it automatically: build or supply a compatible binary before local packaging if acceleration is wanted. The CI, build and release workflows build it themselves on every packaging run — `cargo test --locked`, then `npm run build:native`, then a smoke check that loads the binary through `loadNativeSync()` — cache the Cargo registry and `target/` per OS/architecture keyed by `Cargo.lock`, and verify after packaging that the app carries exactly its own platform's binary under `app.asar.unpacked/native/moonwave-sync/`. The generated binary and Cargo `target/` are ignored by git. Platform-specific `files` patterns include `darwin-*`, `win32-*` or `linux-*` addons, respectively, and explicitly exclude the other operating systems' binaries; matching binaries are unpacked beside `app.asar`, and the loader selects `process.platform` and `process.arch`. macOS packaging builds only `darwin-arm64`: lyrics-sync stays disabled on Intel Macs (see `src/main/lyrics-sync/index.ts`). For multi-architecture releases, prepare and test a binary for each target; a target without one uses JavaScript. N-API version 9 avoids a Node/Electron-specific ABI build, but the OS/architecture and native system libraries must still be compatible.

The two synchronous N-API methods borrow the input `Float32Array`/`Uint32Array` views for the duration of the call (including their byte offsets), rather than copying audio, logits, or attention tensors across the boundary. The caller must not mutate those backing buffers concurrently. Alignment combines timing and probabilities in one call. Four lazily created, reusable local Rayon pools (one per 1–4 thread limit; at most ten retained workers in total) are shared by concurrent calls without changing the global pool. Head results are accumulated as f32 in the original head order. Softmax uses an f32 exponential approximation with an f64 denominator and one exact f64 exponential per selected token; tests compare probabilities against JavaScript within 1e-6 (the required limit is 1e-5). The returned arrays contain newly calculated results; if Electron forbids external ArrayBuffers, napi-rs copies the mel output into an Electron-owned buffer.

All attention shapes and indices are still checked. Non-finite attention values are rejected when encountered in the **selected heads and used frame columns**, including skipped prefix token rows because those contribute to the mean. Unlike the former full-tensor scan, non-finite values in unselected heads, unselected layers or unused trailing frame columns are ignored. All logits, including unused prefix/suffix rows, remain subject to finite validation. Mel inputs and filters also reject non-finite values.

`native.test.ts` compares native results to the JavaScript timing and Transformers.js `AutoProcessor` using a small Whisper processor-configuration fixture. `worker-native.test.ts` also exercises the real worker, JavaScript fallback, native path, and unsupported-mel fallback using a deterministic fake model. If the pinned model is locally available, additionally test its processor config with:

```sh
MOONWAVE_WHISPER_MODEL_DIR=/path/to/whisper-base_timestamped node --test src/main/lyrics-sync/native.test.ts
```

## Benchmarks

See [BENCHMARKS.md](BENCHMARKS.md) for measured results, raw samples, and their limitations. Run from the repository root; the benchmark never downloads model files:

```sh
# Mode 1: standalone synthetic audio and tensors, original -> optimized JS -> Rust
for impl in original js rust; do
  node scripts/bench-lyrics-sync.mjs --mode 1 --model base --impl "$impl" --windows 5 --warmup 3 --threads 1
done

# Five measured groups, each really executing ten windows, not a 10x extrapolation
node scripts/bench-lyrics-sync.mjs --mode 1 --model base --impl rust --windows 50 --warmup 3 --group-size 10 --threads 1 --json /tmp/moonwave-bench.json

# With the pinned local timestamped model: mode 1 captures real ONNX tensors once;
# mode 2 includes the actual q8 encoder and decoder on every uncached pass.
export MOONWAVE_WHISPER_MODEL_DIR=/path/to/whisper-base_timestamped
node scripts/bench-lyrics-sync.mjs --mode 1 --model base --model-dir "$MOONWAVE_WHISPER_MODEL_DIR" --impl js --windows 5
node scripts/bench-lyrics-sync.mjs --mode 2 --model base --windows 5 --warmup 3 --threads 4 --impl rust
node scripts/bench-lyrics-sync.mjs --mode 2 --model base --windows 5 --warmup 3 --threads 4 --impl rust --cached
# --cached measures the worker's encoder-cache-hit path separately.
```

Repeat the model commands for `original`, `js`, and `rust`, and use `--windows 50 --group-size 10` for five groups. In mode 2, `--model-dir` overrides `MOONWAVE_WHISPER_MODEL_DIR`; mode 1 remains synthetic unless `--model-dir` is explicitly supplied. The model directory is the folder containing `config.json` and `onnx/`, e.g. Moonwave's `userData/models/onnx-community/whisper-base_timestamped/`. All files must match the sizes and SHA-256 hashes pinned in `src/main/lyrics-sync/model-files.ts`; `--model small` requires the corresponding pinned small model. Audio and decoder tokens are synthetic even when inference uses the real local model. The Rust mode requires the binary to have been built first.

For Rust, the JSON report also includes `probabilityValidation.maxAbsDiff` versus the JS softmax and fails if it exceeds 1e-5. The comparison is outside all timed windows; mode 2 performs one additional untimed model pass to obtain logits, reusing the cached encoder only in `--cached` mode. Neither this pass nor the JS oracle is included in p50/p95 or group timings.
