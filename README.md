# Guitar Zero

A free, open-source guitar-learning rhythm game that runs entirely in your browser. Load a song, Guitar Zero works out the chords and the beat on your device, and you play along on a 3D note highway.

- **Free and open source** under [AGPL-3.0-or-later](LICENSE).
- **No backend.** A static site; all audio analysis happens client-side.
- **Private.** Your audio never leaves your device.

## Features by stage

| Stage | What you get | Status |
|---|---|---|
| 1 | File upload → chord chart → 3D highway, plus title, menu and results screens | **In progress** |
| 2 | YouTube embed + tab-capture "quick scan" at 2x speed | Planned |
| 3 | Microphone scoring + calibration tutorial | Planned |
| 4 | Full scan with stem separation (Demucs `htdemucs_6s` via ONNX Runtime Web) + synced muted video | Planned |
| 5 | Progression, achievements, Zero Mode, themes | Planned |

Details and checklists: [docs/ROADMAP.md](docs/ROADMAP.md).

## Screenshots

| Title | Song select | Play |
|---|---|---|
| ![Title screen](docs/screenshots/title.png) | ![Song select](docs/screenshots/song-select.png) | ![Play screen](docs/screenshots/play.png) |

## Levels and scoring

Every analysed song gets three levels, built once and stored with the song:

| Level | Chords | Strumming | Timing window |
|---|---|---|---|
| Beginner | Main chords only, simplified to triads, ~2 bars between changes | One strum per chord change (+1 per bar on long chords) | ±150 / ±300 ms |
| Advanced | Changes shorter than ~1 beat dropped | Beats 1 and 3 | ±90 / ±180 ms |
| Pro | Every detected change | Every beat (8ths below ~100 bpm) | ±50 / ±110 ms |

Scoring has two tracks:
- **Strumming:** each strum is Perfect (100) / Good (50) / Miss on timing.
- **Chord changes:** a change is clean when it's on time *and* the right chord (+150 / +75 bonus). Until mic scoring (stage 3) chords are not checked, only timing.
- Overall accuracy = 60% strumming + 40% changes → grade S/A/B/C and 1–5 stars. Combo multiplier x2/x4/x8 at 10/25/50.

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
   ├─ Web Audio clock             → single source of truth for timing
   └─ IndexedDB (idb)             → songs, charts, best scores, settings
```

- **All times are song time**: seconds from the start of the original recording, derived from the `AudioContext` clock and playback rate, never wall-clock time. See `src/types.ts`.
- Analysis runs off the main thread so the UI stays responsive.
- Sound effects are synthesised with Web Audio. No audio samples ship with the app.
- No cross-origin isolation: we do not send COOP/COEP headers, because they would break the YouTube iframe embed. So multithreaded ONNX Runtime WASM (which needs `crossOriginIsolated`) is not used; stage 4 will use WebGPU or single-threaded WASM.

## Browser support

| Feature | Chrome / Edge (desktop) | Firefox (desktop) | Safari (macOS) | iPad Safari | Notes |
|---|---|---|---|---|---|
| File upload + play (stage 1) | Yes | Yes | Yes | Yes | |
| YouTube tab capture (stage 2) | Yes (also Opera) | No | No | No | Needs `preferCurrentTab` and `suppressLocalAudioPlayback`, which only Chromium supports |
| WebGPU stem separation (stage 4) | 113+ | 141+ on Windows | Safari 26 | iPadOS 26 | Falls back to WASM where WebGPU is missing |
| Mic scoring (stage 3) | Yes | Yes | Yes | Yes | **Use headphones**, or the mic hears the backing track |

## YouTube notice

The YouTube embed (stage 2) is a third-party service run by Google. When you use it, [Google's Terms of Service](https://policies.google.com/terms), [Privacy Policy](https://policies.google.com/privacy) and the [YouTube Terms of Service](https://www.youtube.com/t/terms) apply.

YouTube's terms may restrict capturing or separating audio from videos. Guitar Zero never downloads or fetches YouTube audio; tab capture only analyses what your own browser is already playing, with your explicit permission. **You are responsible for the content you choose to analyse.**

## Privacy

Nothing leaves your device. No accounts, no analytics, no server-side processing. Songs, charts and scores are stored in your browser's IndexedDB; clear site data to remove them. The YouTube embed, if you use it, is loaded from Google and is subject to Google's privacy policy.

## Your songs stay on your device

- Nothing is uploaded. Each analysed song (original audio + chord chart) is saved in your browser's IndexedDB.
- Songs persist across visits. The app asks for persistent storage (`navigator.storage.persist()`); if the browser doesn't grant it, it may still clear storage when the disk is nearly full.
- **iPhone / iPad Safari:** add Guitar Zero to your Home Screen (the app ships a web app manifest). Otherwise Safari may clear site data after 7 days without a visit.
- Delete songs any time in **Settings → Storage**.

## Known limitations

- **Chord vocabulary** is major and minor triads only (a limitation of Essentia's `ChordsDetection`). Sevenths, sus and extended chords are reduced to the nearest triad.
- **Demucs weights licence is unclear.** The Demucs code is MIT, but we found no explicit licence grant for the `htdemucs_6s` pretrained weights. Stage 4 will only load weights from a user-visible source once this is resolved; the weights are not in this repository.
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
