# Module contracts (internal, stage 1)

Owner of each folder writes ONLY in that folder. Shared types live in `src/types.ts` (do not edit without coordination).

| Module | Exports |
|---|---|
| `src/analysis/client.ts` | `analyzeAudio(input, onProgress?, {signal?}): Promise<Chart>` (Web Worker; `Chart.levels` always filled) (runs in Web Worker) |
| `src/analysis/difficulty.ts` | `buildLevel(chords: ChordEvent[], beat: BeatInfo, duration: number, d: Difficulty): LevelChart`; `buildAllLevels(chords, beat, duration): Record<Difficulty, LevelChart>` (called by analyzer; `Chart.levels` always filled) |
| `src/audio/decode.ts` | `decodeFile(file: File \| Blob): Promise<AudioBuffer>`; `hashFile(file: Blob): Promise<string>` |
| `src/audio/sfx.ts` | `sfx.play(name: 'click'\|'select'\|'back'\|'hit'\|'perfect'\|'miss'\|'count'\|'go'\|'combo', volume?)` synthesised with Web Audio, `sfx.setVolume(v)` |
| `src/game/scoring.ts` | `new ScoreKeeper(strums, difficulty)`, `.register(MatchResult \| Judgement)` → points/combo/multiplier/callouts, `.summary()`; `windowsFor(d)`, `judge`, `judgeStrum`, `gradeFor`, `starsFor` |
| `src/game/inputMatcher.ts` | `new InputMatcher(strums, windows)`, `.hit(songTime, chordOk?)`, `.tick(songTime)` → misses |
| `src/game/clock.ts` | `class SongClock` — song time from AudioContext time + playbackRate |
| `src/game/chordColors.ts` | `chordFamilyColor(chord, colorBlind): string` (hex) |
| `src/game/chordShapes.ts` | `chordShape(chord): ChordShape \| null` for diagram rendering |
| `src/game/Highway3D.ts` | `class Highway3D { constructor(canvas, opts); setLevel(level); update(songTime, beatPhase); markJudged(strumIndex, j, change); flash(j); setCombo(n, mult); setOverdrive(on); shake(i); resize(); dispose() }` |
| `src/storage/db.ts` | `listSongs()`, `getSong(id)`, `putSong(rec)`, `deleteSong(id)`, `saveBest(id, d, score)`, `loadSettings()`, `saveSettings(s)` |

## Stage 2 — YouTube quick scan (2x)

Rule: never download or fetch YouTube audio. Audio comes only from capturing OUR OWN tab via `getDisplayMedia`.
All chart times are SONG time derived from `player.getCurrentTime()`, never wall-clock.

| Module | Exports |
|---|---|
| `src/youtube/videoId.ts` | `parseVideoId(input: string): string \| null` (watch, youtu.be, shorts, embed, music.youtube, bare 11-char id) |
| `src/youtube/support.ts` | `getTabCaptureSupport(): { supported: boolean; reason?: string }` (Chromium desktop + getDisplayMedia + AudioWorklet; false on iOS/Android/Firefox/Safari) |
| `src/youtube/ytApi.ts` | `loadYouTubeApi(): Promise<YT>`; `createPlayer(el: HTMLElement, videoId, opts): Promise<YtPlayer>`; `YtPlayer` wraps `getCurrentTime()`, `getPlayerState()`, `setPlaybackRate(r)`, `getAvailablePlaybackRates()`, `playVideo()`, `pauseVideo()`, `seekTo(t)`, `mute()/unMute()`, `getDuration()`, `getVideoTitle()`, `onStateChange(cb)`, `destroy()` |
| `src/youtube/capture.ts` | `startTabCapture(): Promise<TabCapture>` — getDisplayMedia({video, audio:{suppressLocalAudioPlayback}, preferCurrentTab, selfBrowserSurface:'include'}); validates this-tab + audio track; `TabCapture { stream, audioTrack, stop(), onEnded(cb) }`; typed errors `CaptureError{code: 'denied'\|'no-audio'\|'wrong-surface'\|'unsupported'}` |
| `src/youtube/timeMap.ts` | Pure. `class CaptureTimeline` — append captured PCM blocks with the song-time anchor sampled when each block arrives; drops blocks when gated; builds `{ samples: Float32Array, sampleRate, map: TimeMap }`. `TimeMap.toSongTime(captureSeconds)`; piecewise-linear segments; splits on seeks/discontinuities |
| `src/youtube/gate.ts` | Pure. `class PlaybackGate` — decides accept/drop per block from player state + whether `getCurrentTime()` advances at ~playbackRate vs AudioContext time (catches ads/buffering/stalls). Exposes `status: 'playing'\|'buffering'\|'ad-or-stalled'\|'paused'\|'ended'` |
| `src/youtube/quickScan.ts` | `runQuickScan(player: YtPlayer, capture: TabCapture, onProgress: (p: ScanProgress) => void, signal?): Promise<Chart>` — plays from 0 at 2x, records via AudioWorklet, gates, maps, analyses (via `analyzeAudio` + time mapping), builds levels in song time. `ScanProgress { phase: 'capturing'\|'paused-ad'\|'buffering'\|'analysing'\|'done'; songTime; duration; coverage: number /*0..1 of song captured*/ }` |
| `src/youtube/videoClock.ts` | `class VideoClock` — smooth song time for PLAY mode from `player.getCurrentTime()` (interpolated with performance.now() between samples, re-anchored on drift > 50 ms / seek / rate change / pause) |

## Stage 3 — Mic scoring + calibration tutorial

| Module | Exports |
|---|---|
| `src/mic/chroma.ts` | Pure. `computeChroma(frame: Float32Array, sampleRate): Float32Array(12)` (FFT magnitude → pitch classes, 80 Hz–2 kHz, harmonic weighting, normalised) |
| `src/mic/chordMatch.ts` | Pure. `matchChord(chroma, expected?: ChordLabel): { best: ChordLabel; bestScore: number; expectedScore?: number; chordOk?: boolean; confidence: number }` — templates for all 24 maj/min triads (+ "N" for noise/silence). `chordOk` true when expected is the best or within a margin of it and above an absolute threshold; tunable per difficulty via `opts` |
| `src/mic/onset.ts` | Pure. `class OnsetDetector` — spectral-flux strum onset detection with adaptive threshold + refractory period; `push(frame, frameTime): Onset \| null` where `Onset { time /* AudioContext seconds */, strength }` |
| `src/mic/mic-worklet.ts` | AudioWorkletProcessor forwarding mono frames (with frame index) from the mic |
| `src/mic/micInput.ts` | `startMic(opts?: { deviceId? }): Promise<MicInput>` — getUserMedia({audio:{echoCancellation:false, noiseSuppression:false, autoGainControl:false}}); `MicInput { ctx, level(): number /*RMS 0..1*/, onStrum(cb: (s: Strum) => void): () => void, setExpectedChordProvider(fn: (ctxTime) => ChordLabel \| null), stop() }`, `Strum { ctxTime, strength, chord: ChordLabel, chordOk?: boolean, confidence }` — chroma taken from a ~120–200 ms window after the onset; `MicError{code:'denied'\|'no-device'\|'insecure'\|'unsupported'\|'failed'}` |
| `src/mic/calibration.ts` | Pure. `estimateLatency(clickTimes: number[], onsetTimes: number[]): { offsetMs: number; jitterMs: number; matched: number; ok: boolean }` (nearest-click matching, outlier rejection, median) |
| `src/mic/guitarSynth.ts` | Test/tutorial helper. Karplus-Strong strummed guitar chord from `chordShape()` → Float32Array; used by tests and the tutorial demo song |
| `src/screens/play/input.ts` | `interface InputSource { start(); stop(); onStrum(cb: (songTime: number, chordOk?: boolean) => void) }` — `TapInput` (existing keys/touch/gamepad) and `MicInputSource` (maps ctxTime → song time via the transport/clock, applies latency offset) |

## Chord editor + chord sheets

`Chart` gains optional `edited`, `source: 'auto' | 'user' | 'sheet'`, `autoChords` (the analysis output, kept once edited) and `editedAt`.

| Module | Exports |
|---|---|
| `src/chart/track.ts` | Pure. `toTrack(chords, duration)` (contiguous blocks over [0, duration], gaps → "N"), `beatGrid(beat, duration)`, `snapToBeat`, `adjacentBeat`, `blockAt`, `mergeSame`, `sameChords` |
| `src/chart/edit.ts` | `applyChordEdit(rec, chords, origin, { keepScores })` → record with rebuilt levels, `autoChords` kept, `edited`/`source` set (saving the automatic chords again = not edited); `automaticChords(chart)`, `hasBestScores(rec)` |
| `src/storage/migrate.ts` | `applyReanalysis(rec, freshChart)` — **a re-analysis never overwrites an edited chart**: only `autoChords` + `version` change; `needsReanalysis(chart, version)`; `migrateChartEditFields(chart)` |
| `src/sheet/chordToken.ts` | Pure. `parseChordToken(text)` (chord grammar → root/quality/bass + nearest vocab quality `'' \| 'm' \| '7' \| 'maj7' \| 'm7'`), `toVocabLabel`, `transposeLabel`, `vocabLabel` |
| `src/sheet/parseSheet.ts` | Pure. `parseSheet(text, { capo?, transpose? }): ParsedSheet` — `{ sections: { name, chords: { written, sounding, label, beats? }[], repeat, ref? }[], sequence, capo, detectedCapo, transpose, title?, warnings }` |
| `src/sheet/align.ts` | `interface SheetAligner { align(sheet, chart): Promise<ChordEvent[]> }`; `naiveAlign` (TEMPORARY, beat-grid DP that prefers automatic chord changes); `defaultAligner` (what the UI uses — swap here) |
| `src/screens/editor/editorModel.ts` | Pure. `editorReducer` / `initEditor` (select, setChord, split, mergeNext, delete, moveBoundary, nudgeBoundary, insertN, replace, undo, redo) + each op as a function |

## Automatic re-analysis (chord-engine upgrades)

Songs whose `chart.version < ANALYSIS_VERSION` are upgraded through `applyReanalysis` (edited charts keep their chords). Bookkeeping lives in the settings store under the `reanalysis` key — `SongRecord` is unchanged.

| Module | Exports |
|---|---|
| `src/storage/reanalysis.ts` | Pure. `upgradeKind(rec, version)` → `'file' \| 'chart-only' \| 'youtube' \| null`; failure back-off (`recordFailure`, `retryState`, `MAX_ATTEMPTS`, `BACKOFF_MS`); `classifyOutcome` (`'replaced' \| 'same' \| 'auto-only'`); `isOldChartBest(best, entry)`; `estimateSeconds` |
| `src/storage/db.ts` | `commitReanalysis(id, freshChart, { now? })` (re-reads the song in the transaction, applies `applyReanalysis`, updates bookkeeping); `loadReanalysisMeta()`, `updateReanalysisEntry(id, fn)`, `mapReanalysisMeta(fn)` |
| `src/storage/reanalysisQueue.ts` | `class ReanalysisQueue(deps)` — one job at a time; `refresh()`, `prioritize(id)`, `setPaused(reason, on)`, `runNow(id, { audio?, force? })`, `reanalyseAll()`, `plan()`, `shouldOfferUpgrade(rec)`, `skipOffer(id)`, `dismissReview(id)`, `subscribe`/`getSnapshot` (useSyncExternalStore), `onEvent` |
| `src/storage/reanalysisService.ts` | `reanalysisQueue()` — the app's singleton, wired to IndexedDB + `decodeFile` + `analyzeAudio` |

## Stage 4 — Full scan with stems + synced muted-video playback

Decision (maintainer, 2026-11-30): ship stem separation with Demucs **htdemucs_6s** ONNX weights loaded at runtime from Hugging Face (not bundled). The weights' licence is unverified; the maintainer accepted that risk. The UI must show a notice before the first model download (size, source, licence status) and the docs must say so.

| Module | Exports |
|---|---|
| `src/stems/support.ts` | `getStemSupport(): Promise<{ ok: boolean; backend: 'webgpu' \| 'wasm' \| null; reason?: string; estSecondsPerMinute?: number }>` — WebGPU (+ shader-f16 if needed) else WASM; refuses weak devices (deviceMemory < 4, low cores, iOS memory limits) with a reason |
| `src/stems/model.ts` | `ensureModel(onProgress?: (p: { loaded: number; total: number }) => void, signal?): Promise<ModelHandle>` — downloads once, caches (Cache Storage / IndexedDB), verifies size/hash; `modelInfo` { url, bytes, sha256?, source, licenceNote }; `deleteModel()` |
| `src/stems/separate.ts` | `separateStems(input: { left: Float32Array; right: Float32Array; sampleRate: number }, onProgress?: (p: { done: number; total: number; etaSec: number }) => void, signal?): Promise<Stems>` — runs in a Worker (onnxruntime-web), chunked with overlap-add; `Stems = Record<'drums'\|'bass'\|'other'\|'vocals'\|'guitar'\|'piano', {left, right}>` at 44.1 kHz |
| `src/stems/backing.ts` | `makeBacking(stems: Stems): { left; right; sampleRate }` (everything except guitar); `encodeBacking(b): Promise<Blob>` (WebCodecs Opus/AAC if available, else 16-bit WAV); `backingKey(songId)` |
| `src/storage/stems.ts` | `putBacking(songId, blob, meta)`, `getBacking(songId)`, `deleteBacking(songId)`, `listBackings()` — IndexedDB, separate store from songs |
| `src/screens/play/mediaTransport.ts` | `MediaElementTransport` (Transport impl over an HTMLAudioElement with `preservesPitch = true`, used for stems backing AND for file songs at practice speed < 100%), `SyncedVideoTransport` (muted YouTube player as visual, backing audio as master clock; resync video when drift > 50 ms, on seek, pause, rate change) |
