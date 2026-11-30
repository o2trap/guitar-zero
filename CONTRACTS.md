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
