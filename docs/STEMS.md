# Stem separation (stage 4)

Guitar Zero can remove the guitar from a song so you play the guitar part over a guitar-less
backing track. It runs **Demucs `htdemucs_6s`** (Meta AI's Hybrid Transformer Demucs, six stems:
drums, bass, other, vocals, guitar, piano) with **ONNX Runtime Web**, entirely in your browser.
Code: `src/stems/` (API in [CONTRACTS.md](../CONTRACTS.md), "Stage 4").

## The model file

| | |
|---|---|
| File | `htdemucs_6s.onnx` from [`kramp/htdemucs-6s-webgpu-onnx`](https://huggingface.co/kramp/htdemucs-6s-webgpu-onnx) |
| Pinned revision | `0c850a01007f48d94900b21b49a0d0ae1a17239f` |
| URL | https://huggingface.co/kramp/htdemucs-6s-webgpu-onnx/resolve/0c850a01007f48d94900b21b49a0d0ae1a17239f/htdemucs_6s.onnx |
| Size | 284,797,240 bytes (~285 MB), fp32 weights, opset 17, 1,445 nodes |
| SHA-256 | `a3f5050696cda4b2344d465123acb21ee699dad7d0634dba1d282497a04ac86a` (Hugging Face LFS pointer; re-computed by CI) |
| Origin | Constant-folded copy of [`StemSplitio/htdemucs-6s-onnx`](https://huggingface.co/StemSplitio/htdemucs-6s-onnx) (exported with the MIT [`demucs-onnx`](https://pypi.org/project/demucs-onnx/) tool), with the inverse-STFT's `ConstantOfShape` (and the rest of the static shape arithmetic) folded so the onnxruntime-web **WebGPU** backend can run it. Same I/O and numbers as the original. |

**Not shipped with Guitar Zero.** Your browser downloads it from Hugging Face once, after the app
shows the size, source and licence status (`modelInfo.licenceNote`) and you agree. It is kept in
Cache Storage (or IndexedDB) on your device; *Settings* can delete it (`deleteModel()`).

**Licence: unverified.** The Demucs code is MIT. Both Hugging Face repositories are tagged MIT, but
the trained `htdemucs_6s` weights were published by Meta without an explicit licence grant, so the
weights' licence is unverified. The maintainer accepted that risk (2026-11-30). The UI must say so
before the first download.

Why this file rather than the 136 MB `htdemucs_6s_fp16weights.onnx` from StemSplitio: the
StemSplitio graphs (24,800 nodes) keep the PyTorch exporter's shape arithmetic, including the
`ConstantOfShape` / `ScatterND` ops that the WebGPU backend cannot run. The folded copy is the
WebGPU-ready one; the cost is a bigger download (fp32 weights). `shader-f16` is not needed.

## I/O contract

Verified by CI (`scripts/stems/probe.mjs`, `inspect_onnx.py`):

- input `mix`: float32 `[1, 2, 343980]` — 7.8 s of 44.1 kHz stereo, raw samples, planar (L then R)
- output `stems`: float32 `[1, 6, 2, 343980]` — stems in the order **drums, bass, other, vocals, guitar, piano**

STFT and iSTFT (n_fft 4096, hop 1024, Hann, as conv1d / conv-transpose), the spectrogram + time
branches, and Demucs' per-segment normalisation are all **inside** the graph. No JS STFT is needed.

## Pre/post-processing (`src/stems/pipeline.ts`)

1. Input at any rate is resampled to 44.1 kHz (windowed sinc, `src/analysis/resample.ts`); mono is duplicated.
2. Divide by the track's standard deviation (as `demucs.separate` does), multiply the outputs back.
3. Cut into 343,980-sample segments with a quarter-segment overlap (stride 257,985 samples, 5.85 s);
   the last segment is zero-padded. A minute of audio is 10 segments.
4. Overlap-add with complementary linear cross-fades over each overlap, so the weights sum to
   exactly 1 everywhere (an identity model reconstructs the input; no fade at the song's start/end).
5. Accumulate straight into the outputs: all six stems (`separateStems`) or just **backing**
   (everything but guitar) + **guitar** (`separateBacking`, a third of the memory).

The JS pipeline matches the `demucs-onnx` reference implementation to 78–85 dB SDR on every
significant stem (CI `reference_check.py`; the residual is the slightly different cross-fade).

## Backends

The site is not cross-origin isolated (no COOP/COEP: they would break the YouTube embed), so there
is no `SharedArrayBuffer` and ONNX Runtime's WASM backend runs **single-threaded**.

| Device / browser | Backend | Notes |
|---|---|---|
| Desktop Chrome / Edge 113+, Firefox 141+ (Windows), Safari 26 (macOS) with a real GPU | WebGPU | Estimated ~30 s per minute of song on an integrated GPU (`SECONDS_PER_SEGMENT.webgpu = 3`, not yet measured on real hardware) |
| Desktop without usable WebGPU (no adapter, software/fallback adapter), ≥ 4 cores and (if reported) ≥ 8 GB | WASM, 1 thread | ~140–220 s per minute of song measured (14–21 s per segment on a GitHub runner, Node and Chrome alike); UI should warn |
| `deviceMemory` < 4 GB, < 2 cores; or no WebGPU and < 4 cores / < 8 GB | refused | "use Quick scan" |
| iPhone / iPad (any browser, incl. iPadOS posing as a Mac) | refused | WebKit kills tabs that use the ~1.5–2.5 GB the model needs |

`getStemSupport()` decides, with a reason string. If WebGPU session creation fails at run time, the
worker falls back to WASM and reports it through `onStatus`.

**Memory** (peak, rough): model bytes (285 MB, freed after session creation) + ORT weights
(~285 MB) + activations for one segment (~1–1.5 GB on WASM) + input and outputs
(`separateBacking`: 4 × 10.6 MB per minute of stereo audio; `separateStems`: 12 ×).

## Backing encoding (`src/stems/backing.ts`)

`encodeBacking()` produces **Ogg Opus** (WebCodecs `AudioEncoder`, 160 kb/s, 48 kHz; our own
tiny Ogg muxer, `ogg.ts`) when the browser can encode Opus and play Ogg Opus, else **16-bit WAV**
(~10 MB per minute). The Ogg file carries the encoder pre-skip and end trimming, so it decodes to
exactly the song's length and timeline (checked in headless Chrome: 0-sample offset, exact
duration). Peaks above full scale are scaled down, never clipped. Check `blob.type`.

## Tests and CI

- Unit tests (`npx vitest run src/stems`): chunking geometry, cross-fade weights, identity-model
  reconstruction (incl. the real segment size), abort, progress/ETA, model download with Range
  resume / retries / sha256 / Cache Storage → IndexedDB → memory fallback / pruning / delete,
  support heuristics with mocked navigators, backing sum and WAV, Ogg pages / CRC / lacing / granules.
- `.github/workflows/stems-smoke.yml` (push to `claude/stage-4*`, manual): downloads and verifies
  the real model (cached), prints its I/O, then
  - `scripts/stems/smoke.mjs`: synthetic 20 s songs with a known guitar part through the real model
    on onnxruntime-node, using the browser's own pipeline code; gated on the guitar being ≥ 6 dB
    down in the backing and the guitar stem following the true guitar. Also times one segment on
    onnxruntime-web WASM (1 thread) and compares it with native.
  - `scripts/stems/reference_check.py`: compares our stems with the `demucs-onnx` reference.
  - `scripts/stems/browser-smoke.mjs`: the real browser path in headless Chrome (Vite-bundled
    Worker + onnxruntime-web, served without COOP/COEP): WASM (gated) and WebGPU on SwiftShader
    (informative), abort, Ogg Opus encode/decode.
  - `scripts/stems/ogg-roundtrip.mjs`: our Ogg muxer against ffmpeg/libopus.
  - `scripts/stems/build-check.mjs`: the Worker is its own chunk and the ORT `.wasm` is an asset of
    the build (served from the app origin, no CDN).

Smoke results (CI, GitHub `ubuntu-latest`, 20 s):

| Case | Guitar left in backing | Guitar stem envelope corr. | Guitar SDR |
|---|---|---|---|
| Overdriven double-tracked electric rhythm guitar over synthetic band (gated) | **−25.8 dB** | 0.966 | 7.2 dB |
| Electric guitar alone | −68.5 dB | 1.000 | 33.9 dB |
| Clean Karplus-Strong "acoustic" strums over the band (informative) | −1.7 dB | 0.16 | 0.1 dB |

Browser path (headless Chrome on the same runner, real model, no COOP/COEP): WASM separated 10 s
of audio (2 segments) in 29 s including model loading, abort works, the ORT `.wasm` is fetched
from the app origin. The WebGPU backend (on SwiftShader, Chrome's CPU implementation of WebGPU,
as the runner has no GPU) loads and runs the whole graph — about 10 minutes per segment there, so
it is informative only; on one segment its result matches WASM to 65.9 dB SNR.

The model does not recognise the very synthetic plucked-string "acoustic" as a guitar (it goes to
"other"); real acoustic guitars are separated, with lower quality than electric ones.

## Limits

- Speed: WASM is slow (minutes per minute of song); WebGPU speed depends on the GPU.
- The 285 MB download is large; it happens once per device (and again if the browser evicts it).
- `htdemucs_6s` is weaker on piano and "other"; some guitar can bleed into "other" and stay in the backing.
