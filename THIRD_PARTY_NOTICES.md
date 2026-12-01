# Third-party notices

Guitar Zero is licensed under AGPL-3.0-or-later (see [LICENSE](LICENSE)). It includes or relies on the third-party software and services below. Full licence texts ship with each package in `node_modules/<package>/LICENSE`.

Checked against `node_modules/*/package.json` and LICENSE files. Run `npm run licenses` for the current machine-checked list.

## Runtime dependencies (bundled)

| Package | Version | Licence | Copyright / author | URL |
|---|---|---|---|---|
| react | 18.3.1 | MIT | Facebook, Inc. and its affiliates | https://github.com/facebook/react |
| react-dom | 18.3.1 | MIT | Facebook, Inc. and its affiliates | https://github.com/facebook/react |
| three | 0.170.0 | MIT | three.js authors | https://github.com/mrdoob/three.js |
| essentia.js | 0.1.3 | AGPL-3.0 | Music Technology Group, Universitat Pompeu Fabra | https://github.com/MTG/essentia.js |
| idb | 8.0.4 | ISC | Jake Archibald | https://github.com/jakearchibald/idb |
| @fontsource/orbitron | 5.3.0 | OFL-1.1 (font) | The Orbitron Project Authors | https://github.com/theleagueof/orbitron |
| @fontsource/exo-2 | 5.3.0 | OFL-1.1 (font) | The Exo 2 Project Authors | https://github.com/googlefonts/Exo-2.0 |
| onnxruntime-web | 1.31.1 | MIT | Microsoft Corporation | https://github.com/microsoft/onnxruntime |

### Transitive runtime dependencies

| Package | Version | Licence | Pulled in by | URL |
|---|---|---|---|---|
| scheduler | 0.23.2 | MIT | react-dom | https://github.com/facebook/react |
| loose-envify | 1.4.0 | MIT | react | https://github.com/zertosh/loose-envify |
| js-tokens | 4.0.0 | MIT | loose-envify | https://github.com/lydell/js-tokens |
| node-wav | 0.0.2 | MIT (per package.json; no LICENSE file shipped) | essentia.js (Node entry point only) | https://github.com/andreasgal/node-wav |
| tslib (inlined) | n/a | Apache-2.0 | embedded in essentia.js dist files | https://github.com/microsoft/tslib |
| onnxruntime-common | 1.31.1 | MIT | onnxruntime-web | https://github.com/microsoft/onnxruntime |
| flatbuffers | 25.9.23 | Apache-2.0 | onnxruntime-web | https://github.com/google/flatbuffers |
| guid-typescript | 1.0.9 | ISC | onnxruntime-web | https://github.com/NicolasDeveloper/guid-typescript |
| long | 5.3.2 | Apache-2.0 | onnxruntime-web | https://github.com/dcodeIO/long.js |
| platform | 1.3.6 | MIT | onnxruntime-web | https://github.com/bestiejs/platform.js |
| protobufjs (+ @protobufjs/*) | 7.6.6 | BSD-3-Clause | onnxruntime-web | https://github.com/protobufjs/protobuf.js |

`onnxruntime-web` ships its WebAssembly runtime (`ort-wasm-simd-threaded.jsep.wasm`, ~29 MB), which the build copies into `dist/assets/` and serves from the app's own origin. It is only fetched when the user runs stem separation.

### Fonts

- **Orbitron**: designed by Matt McInerney for The League of Moveable Type. Copyright 2018 The Orbitron Project Authors. SIL Open Font License 1.1.
- **Exo 2**: designed by Natanael Gama. Copyright 2013 The Exo 2 Project Authors. SIL Open Font License 1.1.

The font LICENSE files credit "The Orbitron Project Authors" and "The Exo 2 Project Authors"; the designer names come from the upstream projects. Fonts are distributed unmodified, under their own licence (OFL-1.1), not the AGPL.

## Development dependencies

Build and test tooling (Vite, TypeScript, ESLint, Vitest, jsdom, etc.) is not shipped in `dist/`. Licences are permissive (MIT, ISC, Apache-2.0, BSD, BlueOak-1.0.0, Python-2.0, CC0-1.0, CC-BY-3.0/4.0, MIT-0) and checked by `npm run licenses`.

## Sound effects

All sound effects (clicks, hits, misses, countdown, combo) are synthesised at runtime with the Web Audio API by code in `src/audio/sfx.ts`. They are original to this project. No audio samples are included. You may use the generated sounds under the project licence or, at your option, CC0-1.0.

## Test fixtures

Audio used in tests is synthesised at test time (oscillators, generated chords and click tracks). No recordings are committed. Any future non-synthesised fixture must be self-made or CC-licensed and listed here with attribution.

## Benchmark datasets (used only by the CI benchmark, not shipped)

The real-audio chord benchmark (`scripts/benchmark/`, `.github/workflows/benchmark.yml`, see [docs/BENCHMARK.md](docs/BENCHMARK.md)) downloads these datasets from Zenodo at run time to measure the analyser. They are not committed, bundled or distributed with Guitar Zero, and the app never fetches them. The benchmark checks each record's licence through the Zenodo API before using it. Reports (job summary, JSON artifact) credit the dataset and may include reference chord labels derived from it, under the same licence.

| Dataset | Licence | Creators / citation | Source |
|---|---|---|---|
| GuitarSet | CC BY 4.0 | Q. Xi, R. M. Bittner, J. Pauwels, X. Ye, J. P. Bello, "GuitarSet: A Dataset for Guitar Transcription", ISMIR 2018 | https://zenodo.org/records/3371780 |
| AAM: Artificial Audio Multitracks | CC BY 4.0 | F. Ostermann, I. Vatolkin, M. Ebeling, "AAM: a dataset of Artificial Audio Multitracks for diverse music information retrieval tasks", EURASIP J. Audio, Speech, and Music Processing, 2023 | https://zenodo.org/records/5794629 |

The tiny JAMS and Zenodo-record files in `scripts/benchmark/fixtures/` are hand-written test fixtures, not dataset content.

## Third-party services (not bundled)

| Service | Used for | Terms |
|---|---|---|
| YouTube IFrame Player API (Google) | Stage 2: embedding a YouTube video the user chooses (preview, quick scan, play mode) | A service, not bundled: the API script is loaded from `www.youtube.com` at runtime and the player from `www.youtube-nocookie.com`. [YouTube API ToS](https://developers.google.com/youtube/terms/api-services-terms-of-service), [Google Terms](https://policies.google.com/terms), [Google Privacy Policy](https://policies.google.com/privacy) |
| YouTube video thumbnails (`i.ytimg.com`) | Song-card artwork for YouTube songs | Shown as a plain `<img>` loaded from Google's servers; not fetched, copied or stored by Guitar Zero. Thumbnails belong to their owners. |

Guitar Zero never downloads or fetches YouTube audio or video. The quick scan analyses the audio of the user's own tab, captured with `getDisplayMedia` after the user explicitly shares it; only the resulting chord chart is stored.

## Downloaded at run time by the user's browser (not shipped)

| Component | Licence | Status |
|---|---|---|
| Demucs `htdemucs_6s` pretrained weights (Meta AI), ONNX conversion `htdemucs_6s.onnx` (~285 MB) | **Unverified**: the Demucs code is MIT and the Hugging Face repositories are tagged MIT, but Meta published the trained weights without an explicit licence grant | **Not shipped.** Not in this repository or in `dist/`. Downloaded by the user's browser, after an in-app notice (size, source, licence status), from https://huggingface.co/kramp/htdemucs-6s-webgpu-onnx (revision `0c850a01007f48d94900b21b49a0d0ae1a17239f`; a constant-folded copy of https://huggingface.co/StemSplitio/htdemucs-6s-onnx), and stored only on the user's device. Licence of the weights unverified; the maintainer accepted the risk (2026-11-30). |
| Demucs (code, architecture) | MIT | Not included as code: only the exported model graph above is used. https://github.com/facebookresearch/demucs |

Used only by CI (`.github/workflows/stems-smoke.yml`), never shipped: `onnxruntime-node` (MIT, installed without saving), `puppeteer-core` (Apache-2.0, installed without saving), and the Python `demucs-onnx` (MIT) reference implementation.
