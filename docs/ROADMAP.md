# Roadmap

Each stage ships as a working, deployable app. Stage 1 is in progress.

## Stage 1: File upload → chord chart → 3D highway (in progress)

- [ ] Upload an audio file and decode it in the browser
- [ ] Essentia.js analysis in a Web Worker (HPCP → ChordsDetection, RhythmExtractor2013)
- [ ] Difficulty levels (easy / medium / hard) derived from the chart
- [ ] Three.js note highway driven by the Web Audio song clock
- [ ] Keyboard / tap input with timing judgements, combo and score
- [ ] Title, menu (song library) and results screens
- [ ] Synthesised sound effects
- [ ] IndexedDB storage for songs, charts, best scores and settings
- [ ] Open-source scaffolding: licence, docs, CI, licence check, Vercel config

## Stage 2: YouTube embed + quick scan

- [ ] Embed a user-chosen YouTube video via the IFrame Player API
- [ ] Tab capture (`getDisplayMedia` with `preferCurrentTab`, `suppressLocalAudioPlayback`) on Chromium desktop
- [ ] Quick scan at 2x playback, mapped back to song time
- [ ] Clear third-party / ToS notice in the UI
- [ ] Graceful "not supported" path on non-Chromium browsers

## Stage 3: Mic scoring + calibration

- [ ] Microphone input (headphones required) with chord/onset detection
- [ ] Latency calibration tutorial
- [ ] Score real playing against the chart

## Stage 4: Full scan with stems + synced video

- [ ] Resolve the `htdemucs_6s` weights licence before shipping anything
- [ ] Demucs `htdemucs_6s` via ONNX Runtime Web (WebGPU, single-threaded WASM fallback)
- [ ] Analyse the guitar stem for a more accurate chart
- [ ] Muted video synced to separated audio
- [ ] Weights loaded only from a user-visible source

## Stage 5: Progression and polish

- [ ] Progression and unlocks
- [ ] Achievements
- [ ] Zero Mode
- [ ] Themes
