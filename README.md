# Guitar Zero

A free, open-source guitar-learning rhythm game that runs entirely in your browser. Load a song (an audio file, or a YouTube video playing in the page), Guitar Zero works out the chords and the beat on your device, and you play along on a 3D note highway.

- **Free and open source** under [AGPL-3.0-or-later](LICENSE).
- **No backend.** A static site; all audio analysis happens client-side.
- **Private.** Your audio never leaves your device.

## Features by stage

| Stage | What you get | Status |
|---|---|---|
| 1 | File upload → chord chart → 3D highway, plus title, menu and results screens | **In progress** |
| 2 | YouTube embed + tab-capture "quick scan" at 2x speed | **In progress** |
| 3 | Microphone scoring + calibration tutorial | **In progress** |
| 4 | Full scan with stem separation (Demucs `htdemucs_6s` via ONNX Runtime Web) + synced muted video + pitch-preserving practice speed | **In progress** |
| 5 | Progression, achievements, Zero Mode, themes | **In progress** |

Details and checklists: [docs/ROADMAP.md](docs/ROADMAP.md).

## Screenshots

| Title | Song select | Play |
|---|---|---|
| ![Title screen](docs/screenshots/title.png) | ![Song select](docs/screenshots/song-select.png) | ![Play screen](docs/screenshots/play.png) |

| Add from YouTube | Share-prompt guide | Quick scan (2x) | Playing with the video |
|---|---|---|---|
| ![YouTube preview and scan mode](docs/screenshots/youtube-add.png) | ![Share-prompt guide](docs/screenshots/youtube-share-guide.png) | ![Quick scan in progress](docs/screenshots/youtube-scan.png) | ![Play mode with the YouTube video](docs/screenshots/play-youtube.png) |

(The YouTube screenshots use a dev-only mock player, not real YouTube; see [Developing the YouTube screens](#developing-the-youtube-screens).)

| Full scan: model notice | Full scan: removing the guitar | Playing over the backing track |
|---|---|---|
| ![Model notice: size, source, licence status](docs/screenshots/stems-notice.png) | ![Full scan progress with ETA](docs/screenshots/stems-progress.png) | ![Play mode: muted video synced to the backing track](docs/screenshots/play-youtube-stems.png) |

(Dev mocks for YouTube and the stem separator: `?mock-youtube&mock-stems`. Nothing is really separated in these shots.)

| Tutorial: headphones | Latency calibration | Chord check | Practice song | Settings → Input |
|---|---|---|---|---|
| ![Tutorial welcome and headphones check](docs/screenshots/tutorial-headphones.png) | ![Metronome calibration](docs/screenshots/tutorial-calibration.png) | ![Chord check: strum G](docs/screenshots/tutorial-chord-check.png) | ![Practice song on the highway](docs/screenshots/tutorial-practice.png) | ![Input settings with mic level meter](docs/screenshots/settings-input.png) |

(Taken in headless Chromium with its fake microphone, which has no guitar: meters sit at zero and nothing is detected. They show the screens, not detection quality.)

| Chord editor | Chord picker | Paste a chord sheet |
|---|---|---|
| ![Chord editor timeline](docs/screenshots/editor.png) | ![Chord picker with type-ahead](docs/screenshots/editor-picker.png) | ![Paste a chord sheet with live preview](docs/screenshots/sheet-paste.png) |

(Made with a synthetic four-chord WAV uploaded through the UI and an invented example sheet.)

| Zero Mode | Results: XP and unlocks | Profile | Highway themes |
|---|---|---|---|
| ![Zero Mode overdrive with the ZERO MODE! pop](docs/screenshots/zero-mode.png) | ![Results with XP gained, level up and new achievements](docs/screenshots/results-xp.png) | ![Profile overview: level, title, XP bar, stats](docs/screenshots/profile.png) | ![Theme picker with locked and unlocked themes](docs/screenshots/themes.png) |

(Run played by a script pressing Space on the chart's strum times over the synthetic WAV; the profile shots use a seeded progress record.)

## Levels and scoring

Every analysed song gets three levels, built once and stored with the song:

| Level | Chords | Strumming | Timing window |
|---|---|---|---|
| Beginner | Main chords only, simplified to triads, ~2 bars between changes | One strum per chord change (+1 per bar on long chords) | ±150 / ±300 ms |
| Advanced | Changes shorter than ~1 beat dropped | Beats 1 and 3 | ±90 / ±180 ms |
| Pro | Every detected change | Every beat (8ths below ~100 bpm) | ±50 / ±110 ms |

Scoring has two tracks:
- **Strumming:** each strum is Perfect (100) / Good (50) / Miss on timing.
- **Chord changes:** a change is clean when it's on time *and* the right chord (+150 / +75 bonus). In **mic mode** the chord is checked by listening to your guitar; a wrong chord caps that strum at Good and misses the change. In **tap mode** chords are not checked, only timing (the results screen says so).
- Overall accuracy = 60% strumming + 40% changes → grade S/A/B/C and 1–5 stars. Combo multiplier x2/x4/x8 at 10/25/50.

## Progression (stage 5)

Everything is stored on this device (IndexedDB, next to your settings). There are no accounts.

**XP and levels.** Every finished song earns XP, shown line by line on the results screen:

| Part | XP |
|---|---|
| Score | 0.6 × √score (10 000 points → 60) |
| Accuracy | 120 × accuracy² |
| Clean chord changes | 2 each, up to 120 |
| Max combo | 0.4 × combo, up to 100 |
| Grade | S +60 · A +30 · B +10 |
| Level multiplier | Beginner ×1 · Advanced ×1.35 · Pro ×1.75 (applied to the lines above) |
| Practice (slower speed, loop, or the tutorial song) | ×0.4, and no first-clear bonus |
| First clear of a song on a level (≥ 50 % accuracy, not practice) | +150 × level multiplier |
| First song of the day | +100 |

Levels go from 1 to 50; reaching level *L* takes `60·(L−1)^1.8 + 140·(L−1)` XP in total (level 2 at 200, 10 at 4 392, 50 at 73 006). Titles change every few levels: *Open Strings*, *Chord Chaser*, *Strum Cadet*, *Barre Raider*, *Groove Engineer*, *Riff Runner*, *Neon Picker*, *Fretboard Phantom*, *Rhythm Machine*, *Highway Legend* and, at 50, *Absolute Zero*.

**Achievements.** 31 of them (5 hidden until earned), checked after each song and after actions such as saving in the chord editor, pasting a chord sheet, adding a song or a YouTube video, calibrating and finishing the tutorial. Examples: first song, 10 / 50 / 100 songs, first S grade, 100 and 500 combo, 10 clean changes in a row, a Pro clear, all three levels of one song, Zero Mode once and 5 times in one song, a song in mic mode, a song at 50 % speed, a 3- and 7-day streak. New ones pop up on the results screen (or as a toast elsewhere). The stage 3 *Tutorial complete* achievement carries over.

**Zero Mode.** The ZERO meter (top right) fills as you play well: Perfect +4 %, Good +2 %, clean chord change +3 %, +5 % every 10 combo and +5 % every 8 Perfects in a row. A miss or a missed change takes 10 % off. When it glows, trigger it with **Z**, gamepad **Y**, or by tapping the meter. For the next 8 strums on Beginner, 12 on Advanced or 16 on Pro, every point (strums and change bonuses) is doubled; misses don't end it early. The highway shifts to the theme's overdrive colours, its edges pulse with the beat and speed lines rush past, with a synthesised cue at the start and the end. With reduced motion the edges glow steadily and there are no speed lines. The results screen shows the *Zero Mode bonus* (the extra points it earned). In mic mode it is triggered the same way; a "strum a big chord to trigger" gesture is not implemented.

**Highway themes.** Pick one in **Profile → Themes** (small previews show each look). Neon, Sunset and Ice are available from the start; the rest unlock:

| Theme | Look | Unlock |
|---|---|---|
| Midnight Arcade | Amber and pink under a striped sun | Level 3 |
| Deep Sea | Teal light over rolling waves | Level 8 |
| Solar Flare | Orange heat and scan lines | *Spotless* (first S grade) |
| Retro Vector | Green wireframe on pure black | Level 15 |
| Aurora | Mint and violet curtains over a dot field | *Seven Nights* (7-day streak) |

Themes only recolour the scene; chord cards keep their chord-family colours (and the colour-blind palette), and every theme keeps a dark track with bright edges.

**Profile.** Main menu → **Profile**: level, title, XP bar, stats (songs played, total strums, best combo, S grades, clean changes, Zero Mode triggers, time played, best streak, favourite song), the achievements grid with the date each was earned, and the theme picker.

**Backup.** Progress lives only in this browser. **Profile → Export progress** saves a JSON file; **Import progress** merges a backup into this device (higher XP and stats win, achievements from both are kept with the earliest date) and never removes anything. When the stage 3 progress record is first upgraded, an untouched copy is kept in IndexedDB as `progress-v1-backup`.

## YouTube quick scan (stage 2)

Add a song from YouTube without downloading anything: Guitar Zero plays the video in its own page and listens to **this tab** while it plays.

1. **Song select → Add from YouTube** (only shown in desktop Chrome / Edge; elsewhere the Add-song card explains why). Paste a link: `youtube.com/watch?v=…`, `youtu.be/…`, Shorts, embed and `music.youtube.com` links all work.
2. Check the video in the embedded player, read the notice and pick **Quick scan (2x)** — or **Full scan (1x)**, which also removes the guitar (see [Full scan](#full-scan-and-backing-tracks-stage-4)).
3. Before Chrome's share prompt opens, a short guide shows what to pick:
   1. Pick **This tab** (Guitar Zero)
   2. Turn on **Also share tab audio**
   3. Click **Share** (newer Chrome versions say **Allow**)

   If something goes wrong you get specific help: the prompt was cancelled or blocked, the tab was shared without its audio, or a window / the whole screen was picked instead of this tab.
4. The video plays at **2x** while the scan listens (Chrome 109+ mutes the tab locally while it's shared; older versions let you hear the 2x audio, and the guide warns you). Status chips show **Capturing / Paused for ad / Buffering / Analysing**, with song coverage and an ETA of about half the song's length. Ads, buffering and pauses are skipped; every chord and beat is mapped back to **song time** from the player's own clock, never wall-clock time. **Cancel**, or Chrome's **Stop sharing** bar, stops the scan and puts the player back.
5. The chart (chords, beats and all three levels) is saved on your device as `yt:<video id>`. No audio is stored. Adding the same video again just jumps to it in your library.

**Playing a YouTube song:** the video plays at 1x with its **original audio** from the embed (or, after a full scan, muted over the guitar-less backing track), shown as a screen above the highway's horizon (a band across the top on narrow portrait screens). The game clock follows the video. The count-in holds the video at 0:00, then starts it. If an ad or buffering stops the video, the game freezes and shows **Waiting for YouTube…**, then counts back in once the video plays again. Practice speed uses YouTube's own speeds between 50% and 100% (usually 50 / 75 / 100%), keeps the pitch, and the HUD shows the speed that's really playing. Section loops seek the video, and the pause menu pauses it. If YouTube reports an error mid-song (video removed, embedding turned off), a dialog explains it and offers Quit.

**Timing accuracy:** the delay between the player and the captured audio is only estimated (about 0.1 s of real time, which is 0.2 s of song time at 2x). If a scanned chart feels consistently early or late, correct it with **Settings → latency offset**.

**Why the video sits where it does:** YouTube requires embedded players to be at least 200×200 px, so the video can't shrink to a tiny corner. On wide screens it's a screen above the highway's horizon (at least 356×200); on narrow portrait screens it's a band across the top with the game below it.

**Needs:** desktop Chrome, Edge or another Chromium browser (Opera, Brave). Firefox, Safari, iOS and Android can't share a tab's audio with the page, so there you can still upload audio files. Embedded videos must allow embedding; private or embed-blocked videos can't be scanned.

### Developing the YouTube screens

Headless browsers can't run the real share prompt or reach YouTube. In `npm run dev`, add `?mock-youtube` to the URL to swap in a fake player, capture and scan (`src/screens/youtube/devMock.ts`). Add `&mock-stems` for a fake stem separator (`src/screens/stems/devStemsMock.ts`: `?mock-stems=weak|fail`, `&mock-stems-hold=0.4` freezes separation at 40%); it works without `mock-youtube` too, for audio files. Options: `?mock-youtube=unsupported|denied|no-audio|wrong-surface|stop-share|no-suppress|embed-blocked`, `&mock-error=12` (player error 12 s into play mode), `&mock-fast=8` (faster scan), `&mock-hold=0.4` (freeze progress at 40%), `&mock-ad=20` (fake ad at 0:20 in play mode). The mock only loads behind `import.meta.env.DEV`, so production builds don't include it.

## Mic mode and the tutorial (stage 3)

Play your real guitar: the game listens through the microphone, finds each strum and checks the chord.

1. **Main menu → Tutorial** (highlighted with *Start here* until you finish it). Steps, with progress dots and *Skip tutorial* at any time:
   1. **Headphones.** Put them on: the game hears your guitar, not the song. Through speakers the mic hears the backing track too and can't tell it from your playing, so strums and chords get scored wrong. Choose *No mic — use tap mode* to play with keys / touch / gamepad instead (the mic and chord steps are skipped).
   2. **Microphone.** Allow the mic when the browser asks, then strum: the live meter should jump past the pink line (the sensitivity gate). The first second says *Stay quiet* while the mic measures the room noise.
   3. **Latency calibration.** 4 clicks to listen, then 16 clicks at 90 BPM with a pulsing ring. Mute the strings and strum on every click (tap players: Space, the pad or gamepad A). The game measures how late your strums arrive and saves it as the latency offset; you see the delay, the spread (jitter) and how many clicks it caught. If it can't lock on, try again.
   4. **Chord check.** G, C, D and Em diagrams, one at a time. Strum the chord; the game shows what it hears. After 3 misses you get tips (tune up, get closer to the mic, press just behind the frets) and can skip that chord.
   5. **Practice song.** *Neon Starter* (G–C–D–Em, 90 BPM, ~46 s) on Beginner through the normal game, scored, then results and the *Tutorial complete* achievement. The backing track (drums, bass, pad and a guide guitar) is generated in your browser; no recorded audio ships with the app.
   6. **Done.** *You're calibrated* → Song select.
2. **Settings → Input:** *Input* (Tap / keys or Microphone), *Microphone* (device picker, listed once the mic is allowed), *Mic sensitivity* with a live level meter (strums quieter than the pink line are ignored), and *Re-run calibration*. Switching input mode marks calibration as not done: the delay of a mic and of a key press differ a lot, and there is one latency offset, so re-run it for the input you use.
3. **Playing in mic mode:** the game asks once per session (every reload) whether you're wearing headphones. A **MIC** chip in the top bar shows the input level and the last chord heard (✓ right / ✗ wrong). The on-screen STRUM button, Space and gamepad A still work as a fallback, but count as taps (timing only, chord not checked).

**How strums are timed.** The mic shares the game's AudioContext, so for audio-file songs a strum's time maps exactly onto the song clock; for YouTube songs it goes through `performance.now()` to the video clock. The calibrated offset is then applied. Strums are reported about 0.2 s after you play (the chord needs that long to be heard), but they are judged at the moment you actually strummed. YouTube timing can sit a few tens of ms off; nudge **Settings → Latency offset** if a video feels consistently early or late.

**Troubleshooting**
- *Meter doesn't move:* pick another device in Settings → Input, raise Mic sensitivity, check the OS input level / that the right input is selected, and move the mic closer.
- *Mic blocked:* Chrome / Edge: icon left of the address bar → Site settings → Microphone → Allow. Firefox: mic icon in the address bar → remove *Blocked*. Safari (Mac): Safari → Settings for this website → Microphone. iPad / iPhone: Settings app → Safari → Microphone, then reload.
- *"Needs a secure page":* the mic only works on `https://` (or `localhost`).
- *Wrong chords:* tune up (an out-of-tune string can turn G into another chord), let all strings ring, strum firmly. The chord vocabulary is major and minor triads.
- *Timing feels off:* re-run calibration with the headphones you play with. Bluetooth headphones add 150 ms or more; wired is much better.

**Browser notes.** Works in current Chrome, Edge, Firefox and Safari, including **iPad Safari over HTTPS**. Echo cancellation, noise suppression and auto-gain are turned **off** so the mic hears your guitar as it is (that's another reason headphones are required). Audio is analysed on your device and thrown away; nothing is recorded or uploaded.

## Full scan and backing tracks (stage 4)

A **full scan** makes a backing track without the guitar, so you play the guitar part yourself over the rest of the band. It runs Demucs **`htdemucs_6s`** (six stems: drums, bass, other, vocals, guitar, piano) on your device with ONNX Runtime Web; the backing is every stem except the guitar.

- **Audio files:** switch on **Also remove the guitar** while a new file is analysed, or press **Remove guitar** (**G**) on a song card. The song is decoded, separated (progress, ETA, cancellable), the backing is encoded and stored. Chords stay mix-based (from the full song), as before.
- **YouTube:** pick **Full scan (1x)** in the scan-mode choice (or **Remove guitar** on a YouTube card). The video plays **once at normal speed** while the tab is captured (same capture, ad/buffering gate and time map as the quick scan, at rate 1); chords and beats come from that capture, then tab sharing stops and the captured audio is separated. Captured audio is laid out on the **song timeline**: anything not captured (ads, buffering, a skipped bit) is **silence** in the backing, at the right song times. **Only the backing is stored, never the captured audio.**
- **Before the first full scan** a notice shows the model's **size**, its **source (Hugging Face)** and its **licence status**: *the model's licence is unverified — the maintainer accepted this risk*. Nothing downloads until you press **Download**; then a progress bar shows the download, and the model stays cached in the browser (**Settings → Storage → Delete the stem separation model** removes it).
- **Weak devices** (little memory, few cores, iOS memory limits) are told why full scan isn't available and get **Quick scan** instead. WebGPU is used where available, otherwise single-threaded WASM (slower).
- A failed or cancelled full scan never touches the song: chart, audio and best scores stay; the card offers **Remove guitar** again.

**Playing with a backing track** (the card shows **♪ Guitar removed**):

- **YouTube:** the embed plays **muted**, as the picture only; our backing track is the sound **and the master clock**. The video follows the audio (details below). If the video stalls for more than a second (buffering, an ad) the backing pauses, the game shows **Waiting for YouTube…** and counts back in when the video plays again.
- **Files:** the backing plays through the same path as the original audio.
- **Backing: guitar removed / original** in the practice bar, the pause menu, the top-bar chip or the **B** key switches to the original audio (the file, or the video's own sound) and back, at the current position. The choice is remembered for the session.

**Practice speed keeps the pitch now** for audio files too: below 100% the song plays through an `<audio>` element with `preservesPitch` (plus the `webkit`/`moz` prefixes); at 100% it stays on Web Audio.

### How the transports work

The play engine reads song time through a small `Transport` interface (`src/screens/play/transport.ts`); stage 4 adds three (`src/screens/play/mediaTransport.ts`):

- **`MediaElementTransport`** — an `HTMLAudioElement` with `preservesPitch = true`, rate 50–100%. `currentTime` only moves in coarse steps, so song time is **interpolated with `performance.now()` × rate** from an anchor; a fresh `currentTime` reading more than **50 ms** away re-anchors, smaller differences are slewed out (≤ 30 ms per second) so the highway never jumps. Output latency is subtracted (the shared `AudioContext`'s `outputLatency + baseLatency`, the same output device). A negative start runs a silent count-in pre-roll on the wall clock; the clock holds at the start point until the element really moves, keeps running past the end (the engine ends the run), and a `waiting` element longer than 300 ms counts as stalled.
- **`DualRateTransport`** (file songs) — **Web Audio `BufferTransport` at 100%** (sample-accurate count-in; the mic shares its `AudioContext`, so strum times map exactly), **`MediaElementTransport` below 100%**, handing over at the current song time. *Decision:* a media element's start-up and clock are only accurate to a frame or two after interpolation, which is fine for slowed-down practice (where scores aren't saved) but not worth losing Web Audio's exact clock at full speed. The same switch changes between original and backing.
- **`SyncedVideoTransport`** (YouTube + backing) — a state machine run every frame:
  - *starting:* after `play(t)` the video is seeked to `t` and played while the audio waits; the clock holds at `t`. Once the video really moves, the audio starts **at the video's position**. A video that hasn't started after 3 s (a pre-roll ad) reports `stalled`.
  - *playing:* the audio is the clock. Every frame: a video that paused by itself is told to play; a video that is frozen or buffering for more than **1 s** pauses the audio (→ *waiting*); otherwise, outside a 0.7 s cooldown after any seek, **|video − audio| > 50 ms seeks the video** to the audio time plus a learned *seek lead* (how late seeks land), so the next landing is on time.
  - *waiting:* audio paused, video left playing so the ad / buffering finishes; `stalled` until the video moves again, then the engine pauses, counts in and plays from the frozen time.
  - Seeks move both (the video aimed ahead by the seek lead); pause pauses both; a rate change is **snapped to the video's own rates and applied to both** (`player.setPlaybackRate()` and the audio's `playbackRate`). The backing ending ends the song.

The stems core (`src/stems/**`: support check, model download/cache, separation worker, backing encode) is loaded lazily through `src/screens/stems/stemsApi.ts`; a build without it shows *Full scan unavailable in this build*. Backing tracks live in their own IndexedDB store (`src/storage/stems.ts`), keyed by song id (file hash or `yt:<id>`); deleting a song deletes its backing, and **Settings → Storage** shows their size with **Delete backing tracks**.

## Fixing chords

Automatic chord detection can't be right on every song, so you can fix the chart yourself. Everything stays on your device.

**Open the editor** from song select (the **✎ Edit chords** button under a song card, key **E**, gamepad **Y**) or from the pause menu (**Fix chords**: the editor opens at the moment you paused; when you leave it, the run restarts with the new chart).

**The timeline** shows the song's chord track as coloured blocks (same colours as the highway), with the beat grid, a playhead and zoom. **Play** previews the song from the playhead using the audio stored with the song (file songs). YouTube songs (and files saved without audio) have no preview yet: the playhead runs silently so you can still follow along.

| Action | Keyboard | Gamepad | Touch / mouse |
|---|---|---|---|
| Select previous / next chord | ← / → | d-pad ← / → | tap a block |
| Move the playhead | Shift+← / → (one beat), Home / End | — | tap the ruler or a block |
| Play / pause | Space | Y | ▶ button |
| Change chord (picker) | Enter or C | A | *Change chord*, double-click a block |
| Split at the playhead | S | X | *Split* |
| Merge with the next chord | M | — | *Merge →* |
| Delete (a neighbour fills the gap) | Delete / Backspace | — | *Delete* |
| Insert a one-beat "no chord" gap | N | — | *No chord* |
| Move the chord's start | , / . (Alt: its end) | LB / RB | drag a block's left edge |
| Snap to beat on/off | G (hold Shift while dragging for free movement) | — | *Snap to beat* |
| Zoom | + / − | d-pad ↑ / ↓ | − / + |
| Undo / redo | Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z (or Ctrl+Y) | LT / RT | ↶ / ↷ |
| Save | Ctrl/Cmd+S | Start | *Save chords* |

The **chord picker** has all 12 roots × major, minor, 7, maj7 and m7, plus *No chord*. Type a name (`F#m7`, `Bb`, `Dsus4`; anything outside the game's chords maps to the nearest one), pick a recent chord (keys 1–8) or one already used in the song.

**Saving** rebuilds all three levels from your chords. If the song has best scores you choose **Keep scores** or **Clear scores**. The automatic chords are kept, so **Reset to automatic** always works (it's undoable, and saving it marks the song as not edited). Edited songs show a **✎ Edited** badge, sheet-based ones a **♫ Sheet** badge. A future analysis upgrade re-analyses songs but never overwrites chords you edited: it only refreshes the automatic copy behind *Reset to automatic*.

### Paste a chord sheet

**Paste sheet** on the song card (key **P**, gamepad **X**) or **Paste chord sheet** in the editor: paste the chords from a chord website into the big text box and the preview shows what was understood, section by section, with chord diagrams and warnings. *Your pasted sheet stays on this device* (it isn't even saved, only the chords you keep).

The parser understands chord-over-lyrics sheets (lyrics, tabs and site clutter are ignored), inline `[C]ChordPro` and `{c: Chorus}` / `{soc}` directives, headers like `[Chorus]`, `Verse 1:`, `Intro: C G Am F`, bar notation `| C . . . | G | Am F |` (with `%` and `||: :||`), repeats (`x2`, `(x4)`, `Chorus x2`, `Repeat chorus`, or a bare `Chorus` header with no chords), and `N.C.`. Flats become sharps. Chords outside the game's vocabulary are simplified and listed in a warning (slash chord → its upper chord, sus/add9/6/aug → major, dim → minor, 9/11/13 → 7, m9 → m7, maj9 → maj7), while the preview keeps the original spelling.

**Capo:** "Capo 2", "capo on 3rd fret", `{capo: 3}`… is detected. Chord sheets show the *shapes*; with a capo the song *sounds* higher, so the game uses the sounding chords (written + capo). Adjust **Capo** and **Transpose** before using the chords if the sheet's key doesn't match the recording.

**Use these chords** lines the sheet up with the recording, then opens the editor so you can check the timing:

- **File songs with stored audio:** the song is analysed once more in the background with per-beat chord evidence (*Listening to the song… 42%*, the first time only: the evidence stays in memory for the session, so changing the capo / transpose and trying again is instant). The aligner (`src/sheet/hmmAlign.ts`) walks through the sheet's chords in order over the beat grid with a hidden semi-Markov model: each chord lasts at least about a beat, bar notation (`| C . . . |`) sets its expected length, a chord can be skipped (at a cost), and music the sheet doesn't cover (a count-in, an intro it leaves out, a break) is absorbed and keeps the automatic chords. Sheets often list each section only once: the **section-aware** mode lets the song jump back to the start of any section at a section boundary, so a sheet with *Verse / Chorus / Bridge* still lines up with *Verse Chorus Verse Chorus Bridge Chorus*; it is used only when it explains the audio clearly better than reading the sheet straight through. Chord boundaries land on beats.
- **Doesn't match?** The alignment is compared with what the analysis hears on its own. If the sheet doesn't seem to fit the recording (wrong song, wrong key, capo mix-up) you're told before anything changes, and every transposition (±1…±11 semitones) is tried: *Moved −2 semitones they fit 98%… — Transpose −2 and use*. You can also **Use anyway**, or go back and fix the sheet.
- **YouTube songs** (no audio is stored) and songs saved without audio fall back to spreading the sheet's chords over the automatic chord changes (`naiveAlign` in `src/sheet/align.ts`). *For exact timing, use Rescan.*

On realistic synthetic band recordings with the true chord sequence pasted as the sheet, the aligned chords are right ~98% of the time on clean mixes and ~95% on dense, detuned mixes (vs ~86% / ~71% for the automatic chords on the same audio); a sheet listing each section once is lined up as well as a fully written one (`npx vitest run src/sheet/hmmAlign` prints the numbers).

## Stem separation (stage 4)

The full scan removes the guitar from a song so you play the guitar part over the rest of the band.
It runs Meta's Demucs `htdemucs_6s` model (6 stems) with ONNX Runtime Web in a Web Worker, on
WebGPU where available, else single-threaded WebAssembly. Weak devices and iPhone/iPad are refused
with a reason ("use Quick scan"). The guitar-less backing is stored on your device as Ogg Opus
(or WAV). Details, speeds and the CI checks: [docs/STEMS.md](docs/STEMS.md).

**The model is not part of Guitar Zero.** On first use, the app shows the size (~285 MB), source and
licence status, and only then does your browser download the weights from
[Hugging Face](https://huggingface.co/kramp/htdemucs-6s-webgpu-onnx) (pinned revision, SHA-256
verified) and keep them on your device. The Demucs code is MIT, but **the trained weights' licence
is unverified** (no explicit grant from Meta); the maintainer has accepted that risk.

## Getting started

Requires Node.js 22 and npm.

```sh
npm ci            # install exact locked dependencies
npm run dev       # start the Vite dev server
npm test          # run unit tests (Vitest)
npm run lint      # ESLint
npm run typecheck # TypeScript, no emit
npm run licenses  # fail on dependency licences not compatible with AGPL-3.0
npm run build     # production build into dist/
```

## Architecture

```
React screens (title, menu, analysis, play, results)
   │
   ├─ Web Worker: Essentia.js (WASM)
   │     HPCP → ChordsDetection   → chord events
   │     RhythmExtractor2013      → BPM + beat grid
   │
   ├─ Three.js highway (WebGL)    → chords scroll towards the strike line
   ├─ Input sources               → TapInput (keys / touch / gamepad) or
   │                                MicInputSource (src/mic: AudioWorklet → onset + chroma → chord check)
   ├─ Transport (song clock)      → Web Audio clock for files (pitch-preserving <audio> below 100%),
   │                                YouTube player + VideoClock for videos,
   │                                backing <audio> as master + muted video following (stage 4)
   ├─ Stems core (lazy chunk)     → Demucs htdemucs_6s via ONNX Runtime Web (WebGPU / WASM)
   ├─ YouTube IFrame embed + tab capture (getDisplayMedia, this tab only)
   │     AudioWorklet recorder → gate (ads/buffering) → time map → same Essentia worker
   ├─ Progression (src/progression) → XP, levels, achievements, theme unlocks;
   │                                  emitProgressEvent({ type: 'editor-saved' }) from any screen
   └─ IndexedDB (idb)             → songs, charts, best scores, settings, progress, backing tracks
```

- **All times are song time**: seconds from the start of the original recording, never wall-clock time. File songs take it from the `AudioContext` clock and playback rate; YouTube songs from the player's `getCurrentTime()`, smoothed by `VideoClock`. The play engine reads it through a small `Transport` interface (`src/screens/play/transport.ts`). See `src/types.ts`.
- Analysis runs off the main thread so the UI stays responsive.
- Sound effects are synthesised with Web Audio. No audio samples ship with the app.
- No cross-origin isolation: we do not send COOP/COEP headers, because they would break the YouTube iframe embed. So multithreaded ONNX Runtime WASM (which needs `crossOriginIsolated`) is not used; stem separation uses WebGPU or single-threaded WASM, with the ORT `.wasm` bundled and served from the app's own origin.

## Browser support

| Feature | Chrome / Edge (desktop) | Firefox (desktop) | Safari (macOS) | iPad Safari | Notes |
|---|---|---|---|---|---|
| File upload + play (stage 1) | Yes | Yes | Yes | Yes | |
| YouTube tab capture (stage 2) | Yes (also Opera) | No | No | No | Needs `preferCurrentTab` and `suppressLocalAudioPlayback`, which only Chromium supports |
| Stem separation (stage 4) | WebGPU 113+ | WebGPU 141+ on Windows, else WASM | WebGPU in Safari 26, else WASM | No (memory limits) | WASM fallback (slow) needs ≥ 4 cores / 8 GB; weak devices are refused |
| Mic scoring (stage 3) | Yes | Yes | Yes | Yes (HTTPS) | **Use headphones**, or the mic hears the backing track. Needs `getUserMedia` + AudioWorklet; echo cancellation off |

## YouTube notice

The YouTube embed (stage 2) is a third-party service run by Google. When you use it, [Google's Terms of Service](https://policies.google.com/terms), [Privacy Policy](https://policies.google.com/privacy) and the [YouTube Terms of Service](https://www.youtube.com/t/terms) apply.

YouTube's terms may restrict capturing or separating audio from videos. Guitar Zero never downloads or fetches YouTube audio; tab capture only analyses what your own browser is already playing, with your explicit permission. **You are responsible for the content you choose to analyse.**

In the app, the add-from-YouTube screen says: *"YouTube is a third-party service; Google's terms and privacy policy apply. Guitar Zero never downloads YouTube audio — it listens to this tab while the video plays."* The player comes from the official IFrame Player API (loaded from `youtube.com`, embedded from `youtube-nocookie.com`). Song cards show the video's thumbnail as a plain image from `i.ytimg.com`; Guitar Zero doesn't fetch or store it.

## Privacy

Nothing leaves your device. No accounts, no analytics, no server-side processing. Songs, charts and scores are stored in your browser's IndexedDB; clear site data to remove them. The YouTube embed and video thumbnails, if you use YouTube songs, are loaded from Google and are subject to Google's privacy policy. Captured tab audio is analysed in memory and thrown away; only the chart is kept — and, after a full scan, the guitar-less backing track made from it (stored on your device only). The stem separation model is downloaded from Hugging Face the first time you run a full scan, after a notice.

## Your songs stay on your device

- Nothing is uploaded. Each analysed song (original audio + chord chart) is saved in your browser's IndexedDB.
- Songs persist across visits. The app asks for persistent storage (`navigator.storage.persist()`); if the browser doesn't grant it, it may still clear storage when the disk is nearly full.
- **iPhone / iPad Safari:** add Guitar Zero to your Home Screen (the app ships a web app manifest). Otherwise Safari may clear site data after 7 days without a visit.
- Delete songs any time in **Settings → Storage**.
- Songs re-analyse automatically when the chord engine improves (in the background, one at a time, paused while you play); your chord edits are kept. Songs without stored audio show *Re-pick file to upgrade chords*, YouTube songs offer **Rescan**, and **Settings → Storage → Re-analyse all songs** runs everything again. See [docs/screenshots/reanalyse.png](docs/screenshots/reanalyse.png).

## Known limitations

- **Chord vocabulary** is major and minor triads only (a limitation of Essentia's `ChordsDetection`). Sevenths, sus and extended chords are reduced to the nearest triad. The chord editor and sheet paste already use 7 / maj7 / m7 labels; their diagrams show the matching triad until the 7th-chord shapes land.
- **Pasted chord sheets aren't aligned to the audio yet**: they're spread over the song's beat grid and need timing fixes in the editor.
- **No audio preview for YouTube songs in the chord editor** (the playhead runs silently).
- **Demucs weights licence is unverified.** The Demucs code is MIT, but we found no explicit licence grant for the `htdemucs_6s` pretrained weights. They are not in this repository or the build: the user's browser downloads them from Hugging Face after a notice, and the maintainer has accepted the risk. See [docs/STEMS.md](docs/STEMS.md).
- **YouTube full scans are mono.** Tab capture is mixed down to mono, so the separator gets the same signal on both channels and the backing is mono. Ads and missed bits are silent in the backing.
- **Pitch-preserving practice speed depends on the browser** (`preservesPitch`); where it's missing, slower speeds lower the pitch a little and the practice bar says so. The tutorial's generated song keeps the old Web Audio path (pitch drops when slowed).
- **No copyrighted audio** is included in the repository. Test fixtures are synthesised at test time.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md). Third-party licences are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Licence

Guitar Zero is licensed under the **GNU Affero General Public License v3.0 or later** ([LICENSE](LICENSE)). We use [Essentia.js](https://mtg.github.io/essentia.js/), which is AGPL-3.0, so the whole app is AGPL too.

In short: you may use, study, modify and share it. If you run a modified version for others, including as a website, you must offer them the source of your version under the same licence.

## Deploy to Vercel

1. Import the repository in Vercel.
2. Framework preset: **Vite**. Build command: `npm run build`. Output directory: `dist`.
3. Deploy. `vercel.json` already sets the SPA rewrite, long-lived caching for `/assets/*` and security headers.

Any static host works: serve `dist/` and rewrite unknown paths to `/index.html`.
