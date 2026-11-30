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
