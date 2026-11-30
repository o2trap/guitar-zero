# Roadmap

Each stage ships as a working, deployable app. Stage 1 is done; stage 2 is next.

## Stage 1: File upload → chord chart → 3D highway (done)

- [x] Upload an audio file and decode it in the browser
- [x] Essentia.js analysis in a Web Worker (HPCP → ChordsDetection, RhythmExtractor2013)
- [x] Beginner / Advanced / Pro levels (chord count + strum rate) built per song
- [x] Three.js note highway driven by the Web Audio song clock
- [x] Keyboard / tap input with timing judgements, combo and score
- [x] Title, menu (song library) and results screens
- [x] Synthesised sound effects
- [x] IndexedDB storage for songs, charts, best scores and settings
- [x] Open-source scaffolding: licence, docs, CI, licence check, Vercel config
- [x] Songs persist on device (IndexedDB + persistent storage), Add to Home Screen, original logo
- [x] Two-track scoring: strum timing + chord changes (chord check arrives with mic in stage 3)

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
