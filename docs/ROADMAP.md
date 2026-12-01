# Roadmap

Each stage ships as a working, deployable app. Stage 1 is done; stage 2 is in progress.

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
- [x] Clear third-party / ToS notice in the UI
- [x] Graceful "not supported" path on non-Chromium browsers
- [x] Add-from-YouTube flow: paste link → preview + scan mode → share-prompt guide (with retry help) → scan screen (status chips, coverage, ETA, cancel)
- [x] YouTube songs in the library: thumbnail + badge, no stored audio (never asks to re-pick a file), delete and best scores as usual
- [x] Play mode with the video: original audio from the embed, game clock from `VideoClock` via a `Transport` abstraction, count-in with the video held at 0:00
- [x] Ads / buffering during play freeze the game ("Waiting for YouTube…") and count back in
- [x] Practice speed snapped to YouTube's rates (pitch kept), section loop by seeking, pause menu pauses the video
- [ ] Verified end to end in desktop Chrome with a real video (headless tests use a dev-only mock)

## Stage 3: Mic scoring + calibration

- [x] Microphone input (headphones required) with chord/onset detection
- [x] Latency calibration tutorial
- [x] Score real playing against the chart
- [x] Input abstraction: `TapInput` / `MicInputSource` feeding the play engine (`chordOk` reaches scoring)
- [x] Settings → Input: mode, device, sensitivity with live meter, re-run calibration
- [x] Headphones gate before mic play (once per session)
- [x] Tutorial: headphones → mic → calibration → chord check → generated practice song → done, with "Start here" on first launch
- [ ] Verified with a real guitar and mic in Chrome, Firefox, Safari and iPad Safari (headless tests use Chromium's fake mic, which can't test detection)

## Chord editor + chord sheets (between stages 3 and 4)

- [x] Chord editor: timeline of the base chord track (beat grid, playhead, zoom), audio preview from the stored file
- [x] Edit ops: change chord (picker grid, type-ahead, recent), split, merge, delete, boundary drag/nudge with beat snap, insert "no chord", undo/redo; keyboard, gamepad and touch
- [x] Save rebuilds all levels; keep or clear best scores; "Reset to automatic" (auto chords kept in `chart.autoChords`)
- [x] Song card "Edit chords" (E / Y) and "Paste sheet" (P / X), ✎ Edited / ♫ Sheet badges; pause menu "Fix chords"
- [x] Re-analysis rule: an `ANALYSIS_VERSION` bump never overwrites user-edited chords (`applyReanalysis` in `src/storage/migrate.ts`)
- [x] Chord sheet parser (`src/sheet/parseSheet.ts`): chord-over-lyrics, ChordPro, sections, bar notation, repeats, capo, chord simplification
- [x] Paste screen with live preview, diagrams, warnings, capo and transpose
- [ ] Audio-based sheet alignment replacing the temporary `naiveAlign` (`SheetAligner` interface in `src/sheet/align.ts`)
- [ ] Wire `applyReanalysis` into the version-bump re-analysis when it is added
- [ ] Audio preview for YouTube songs in the editor
- [ ] 7th-chord shapes in the editor's diagrams (with the new chord engine)

## Stage 4: Full scan with stems + synced video

- [x] Weights licence: unverified; the maintainer accepted the risk (2026-11-30). Notice before the first download (size, source, licence status)
- [ ] Demucs `htdemucs_6s` via ONNX Runtime Web (WebGPU, single-threaded WASM fallback) — stems core (`src/stems/**`), separate branch
- [x] Weights loaded at runtime from Hugging Face (a user-visible source), never bundled
- [x] Full scan for audio files: after upload ("Also remove the guitar") and from the song card ("Remove guitar"), with progress, ETA and cancel
- [x] YouTube Full scan (1x): capture + gate + time map at rate 1, chords/beats from the capture, ad gaps silent in the backing; only the backing is stored
- [x] Device check: weak devices get an explanation and Quick scan only
- [x] Backing tracks in their own IndexedDB store; deleted with the song; sizes + "Delete backing tracks" in Settings → Storage
- [x] Muted video synced to the backing (audio = master clock; video seeked when > 50 ms off; stalls > 1 s pause the audio)
- [x] Backing: guitar removed / original toggle (practice bar, pause menu, B)
- [x] Pitch-preserving practice speed for audio files (`<audio>` + `preservesPitch` below 100%)
- [ ] Analyse the guitar stem for a more accurate chart (experiment; charts stay mix-based for now)
- [ ] Stereo tab capture for YouTube full scans (the recorder downmixes to mono)
- [ ] Measure media-element latency per browser on real devices

## Stage 5: Progression and polish

- [x] XP per run (score, accuracy, clean changes, combo, grade, level multiplier, practice factor, first-clear and daily bonuses), levels 1–50 with titles
- [x] 31 data-driven achievements (5 hidden), checked after runs and on app events (`emitProgressEvent`), unlock popups on results and as toasts
- [x] Zero Mode: meter fed by Perfect streaks and clean changes, Z / gamepad Y / tap to trigger, double points for N strums, overdrive highway, sound cues, pop text, results bonus
- [x] Five unlockable highway themes (Midnight Arcade, Deep Sea, Solar Flare, Retro Vector, Aurora) with floor and horizon variations; picker with previews in Profile
- [x] Profile screen: level, title, XP bar, stats, achievements with dates, themes
- [x] Results: XP gained, level-up celebration, new achievements and themes (reduced motion respected)
- [x] Progress record with lossless migration from stage 3, merge-only JSON export / import
- [ ] Mic-mode gesture to trigger Zero Mode (e.g. a loud full chord)
- [ ] Theme picker also reachable from Settings
- [ ] Seed stats from best scores saved before stage 5 (only clears are counted today)
