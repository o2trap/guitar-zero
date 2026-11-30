# Chord-recognition benchmark (real audio)

`scripts/eval-chords.mjs` measures the analyser on synthetic songs whose chords we know exactly.
That is good for catching regressions, but it says little about real recordings. This benchmark
runs the same analyser (`src/analysis/essentiaAnalyzer.ts`, default engine, the code the app uses)
on two open, annotated datasets and reports how often its chords match the human annotations.

It runs in GitHub Actions (`.github/workflows/benchmark.yml`). It only reports: accuracy never fails
the build unless you set a threshold yourself (see [Gate](#gate)).

## What is measured

For each song: decode with ffmpeg to 44.1 kHz mono WAV, run `analyzeRaw`, turn the chord events
into segments and compare them with the reference annotation using **WCSR** (weighted chord symbol
recall): the share of annotated time on which the estimate is right. This is the standard MIREX
metric, implemented in `src/analysis/evalMetrics.ts` (10 ms sampling, bass notes ignored).

| Metric | Correct when |
|---|---|
| **root** | same root note (or both "no chord") |
| **majmin** | same root and same major/minor triad. 7, maj7, 9… count as major, m7, m9… as minor. dim, aug and sus reference time is left out of the score. |
| **sevenths** | same root and same class out of {maj, min, 7, maj7, m7}. dim, aug, sus and hdim are left out. |

The **headline figure is majmin**. It is the figure published results usually quote, and it is
what a player mostly notices (a G7 shown as G is fine; G shown as Gm is not).

Per dataset the report gives:

- **Songs accurate**: the share of songs whose own majmin WCSR is at least 80 %, 70 % and 50 %.
  This answers "on how many songs would the chart be right?"
- **Duration-weighted WCSR**: total correct time divided by total scored time (MIREX style; long
  songs count more). **Mean** and **median per song** count every song the same.
- **Game-vocabulary majmin**: the same comparison after the reference is reduced the way a pasted
  chord sheet is (`src/sheet/chordToken.ts`: dim → m, sus → major, hdim7 → m7, 9 → 7…), so no
  reference time is left out. This is closer to what the game shows.
- The **10 worst songs**, errors, warnings, runtime (and analysis seconds per minute of audio).

Reference labels are mapped by `scripts/benchmark/harte.ts`. It rewrites Harte syntax (`C:min7/b3`,
`Bb:(1,3,5)`) as a chord symbol and passes it to `toVocabLabel` from chordToken.ts, so the
benchmark reduces chords by the same rules as the chord-sheet feature.

## Datasets

Both are fetched from Zenodo when the benchmark runs. They are **used only by the CI benchmark and
are never committed, bundled or shipped**. The script reads each record's licence from the Zenodo
API every time and refuses to run unless it is CC BY 4.0. The report prints the licence, creators
and DOI under every result.

### GuitarSet

- Zenodo record [3371780](https://zenodo.org/records/3371780), **CC BY 4.0**.
- Q. Xi, R. M. Bittner, J. Pauwels, X. Ye, J. P. Bello, "GuitarSet: A Dataset for Guitar
  Transcription", *ISMIR 2018*.
- Acoustic guitar played by 6 guitarists over 30 lead sheets (Bossa Nova, Funk, Jazz, Rock,
  Singer-Songwriter, at two tempi). Each sheet was recorded twice, as comping and as a solo.
- **Used:** the 180 **comping** takes (`*_comp`), all of them by default, from the **mono
  microphone** recording (`audio_mono-mic.zip`; `--gs-audio mix` uses the pickup mix instead).
  Chords come from `annotation.zip` (JAMS, namespace `chord`).
- Each JAMS file has two chord annotations: the chords written on the **lead sheet** the player
  was given, and the **performed** chords inferred from what was actually played. **The primary
  reference is the performed chords** (`--gs-chords leadsheet` switches). The lead-sheet score is
  always reported as well, as "majmin against leadsheet". The two are told apart by their
  annotation metadata when that says which is which. Otherwise we go by position, following
  GuitarSet's convention (first = lead sheet, second = performed). The log shows which rule was
  used and both annotations of the first file.
- Caveats: the excerpts are short (about 30 s) and played on solo guitar, and the jazz and bossa
  nova takes are full of 7th and extended chords.

### AAM — Artificial Audio Multitracks

- Zenodo record [5794629](https://zenodo.org/records/5794629), **CC BY 4.0**.
- F. Ostermann, I. Vatolkin, M. Ebeling, "AAM: a dataset of Artificial Audio Multitracks for
  diverse music information retrieval tasks", *EURASIP Journal on Audio, Speech, and Music
  Processing*, 2023.
- 3,000 full-band tracks rendered from generated scores, with chord annotations.
- **Used:** a fixed subset of **100 mixes**, drawn with seed 1 from all tracks that have both a mix
  and a chord annotation. The same seed gives the same subset on every machine.
- **Layout** (confirmed from the first CI run): `NNNN-NNNN-annotations-v1.1.0.zip` holds
  `NNNN_beatinfo.arff`, `NNNN_onsets.arff` and `NNNN_segments.arff` for every track, and
  `NNNN-NNNN-audio-mixes.zip` holds `NNNN_mix.flac`. Mixes and annotation files are paired by track
  number. The `*-midis.zip` and `*-audio-multitracks.zip` archives are never read. `info.zip` is
  only listed (member names, plus the first lines of any text files) in the log.
- No file is named after chords, so **the chord source is found from the ARFF headers**: every
  run logs the `@relation`/`@attribute` lines of track 0001's annotation files, then picks the
  file type that has an attribute whose name contains "chord", with a time/onset column. For the
  subset it fetches only that file type. Per-beat rows become segments that run to the next row,
  and repeated labels are merged. Segment rows use their end or duration column. If no file has a
  chord attribute, the run fails and prints every header.
- Big zips are read in place with HTTP Range requests, so only the subset's files are
  downloaded. ARFF, `.lab`, CSV/TSV and JAMS readers live in `scripts/benchmark/annotations.ts`.
- Caveats: the music is synthetic, so the results don't carry over to commercial recordings one-to-one.

## Running it

### In GitHub Actions

The workflow runs:

- on **pull requests** that touch `src/analysis/**`, `scripts/benchmark/**` or the workflow;
- **weekly** (Mondays 03:23 UTC);
- **by hand**: Actions → *Chord benchmark* → *Run workflow*. Inputs: dataset (all / guitarset /
  aam), limit (songs per dataset; empty = default, 0 = all), seed, and `min_majmin`.

Each dataset runs as its own job. The results appear on the run's **Summary** page, and each job
uploads an artifact `chord-benchmark-<dataset>` containing:

- `<dataset>.json`: everything (options, record, per-song scores, timings, warnings);
- `<dataset>.md`: the summary;
- `<dataset>-labs/`: for every song `<id>.ref-<name>.lab` (reference), `<id>.ref-vocab.lab`
  (reference in the game vocabulary) and `<id>.est.lab` (what the analyser found).

Datasets are cached with `actions/cache` under a key built from the Zenodo record id, a hash of its
file list (names, sizes, md5) and the subset options. A first run downloads data from Zenodo. Later
runs only fetch the record JSON. The cache holds only the files used (extracted members and small
archives), not the multi-GB archives.

### Locally

Requirements: Node 22, `npm ci`, ffmpeg on `PATH`. `unzip` is not needed; `tar` only if a record
uses tar archives.

```sh
node scripts/benchmark/run.mjs --dataset guitarset              # all 180 comping takes
node scripts/benchmark/run.mjs --dataset aam --limit 20         # a seeded 20-song subset
node scripts/benchmark/run.mjs --dataset aam --cache-dir /data/bench --jobs 8
node scripts/benchmark/run.mjs --help
```

| Option | Env | Default | |
|---|---|---|---|
| `--dataset` | `BENCH_DATASET` | (required) | `guitarset` or `aam` |
| `--limit N` | `BENCH_LIMIT` | 0 (all) / 100 | songs; 0 = all |
| `--seed N` | `BENCH_SEED` | 1 | subset seed |
| `--jobs N` | `BENCH_JOBS` | min(4, CPUs) | parallel analysis workers |
| `--cache-dir` | `BENCH_CACHE_DIR` | `~/.cache/guitar-zero-bench` | |
| `--out` | `BENCH_OUT` | `bench-results/` | git-ignored |
| `--gs-audio mic\|mix` | | mic | GuitarSet audio |
| `--gs-chords performed\|leadsheet` | | performed | GuitarSet primary reference |
| `--offline` | | | cache only, no network |
| `--prepare-only` | | | fetch + write .lab files, skip analysis |
| `--keep-wav` | | | keep decoded WAVs in `<cache>/<dataset>/wav/` |
| `--plan` | | | print the cache key (CI) |
| `--verbose` | | | all metrics per song |
| | `BENCH_MIN_MAJMIN` | | see [Gate](#gate) |
| | `BENCH_ZENODO_API` | `https://zenodo.org/api` | mirror / local test server |
| | `BENCH_MIN_REQUEST_INTERVAL_MS` | 1000 | spacing between Zenodo requests |
| | `BENCH_KEEP_ARCHIVE_MAX_MB` | 256 | archives up to this size are kept in the cache |
| | `BENCH_FULL_DOWNLOAD_MAX_MB` | 2048 | larger zips are only read with Range requests |
| | `BENCH_SONG_TIMEOUT_S` | 900 | per-song analysis timeout |

To dig into one song, rerun with `--keep-wav` and pass the WAV and a reference `.lab` file to the
synthetic-suite tool, which prints the detected chords:

```sh
node scripts/eval-chords.mjs --verbose --configs new \
  ~/.cache/guitar-zero-bench/guitarset/wav/00_BN1-129-Eb_comp.wav \
  bench-results/guitarset-labs/00_BN1-129-Eb_comp.ref-performed.lab
```

### Feature dump (for offline tuning)

With `BENCH_DUMP_FEATURES=1` (set in the workflow for both datasets) or `--dump-features`, every song's
analyser internals are written to `bench-results/<dataset>-features.json.gz`, and the workflow's last
step prints the file to the job log as base64, wrapped at 4000 characters, between
`=====GZ-FEATURES-BEGIN <dataset>=====` and `=====GZ-FEATURES-END=====`. That makes the data
available wherever job logs can be read (`gh api repos/<owner>/<repo>/actions/jobs/<id>/logs`),
even where artifacts can't be downloaded:

```sh
gh api repos/<owner>/<repo>/actions/jobs/<job id>/logs > job.log
node scripts/benchmark/extract-features.mjs job.log guitarset-features.json
```

Per song the JSON holds: id, GuitarSet metadata (player, style, progression, tempo, key), duration,
tempo and beat times, the decoder frames, treble and bass chroma per frame, the silence flag,
salience and RMS, the HMM emission log-likelihoods (frames × 61, without the key prior), the key,
the Viterbi labels per frame, the final chart, the reference segments (GuitarSet: performed AND
lead sheet) and the song's WCSR. The quantisation is described in the file's `encoding` field.
Chroma is stored as the frame maximum plus 0–255 per bin; log-likelihoods as the frame maximum
plus int16 steps of 0.05 below it. The header carries the dataset's licence, citation and
attribution (CC BY 4.0): keep them with any copy. The data comes from
`analyzeRaw(..., { includeScores: true, includeFeatures: true })`. `includeFeatures` is an opt-in
option, so the app never computes the features.

Size: about 150 bytes of gzip per decoder frame (beat), measured on synthetic audio (real audio
compresses a little worse). That puts GuitarSet (about 90 min of comping) at roughly 2.5–4 MB of
base64 and AAM's 100 mixes at roughly 8–14 MB. `BENCH_DUMP_MAX_MB` (default 14) caps it: songs
are dropped from the end, with a warning, if the dump would be larger.

### Offline tuning

`scripts/benchmark/tune-offline.mjs` re-decodes a feature dump with candidate chord-model options
and prints the benchmark metrics (duration-weighted majmin, % of songs ≥ 80/70/50 %, mean majmin
per style, segment ratio) per split. It decodes with the analyser's own frame decoder
(`src/analysis/frameDecoder.ts`, the code `analyzeRaw` runs after the chroma), so a model change
measured here is the change the app gets. It cannot re-run the front end (chroma, beats, silence
gate): changes there have to be confirmed in CI.

```sh
node scripts/benchmark/tune-offline.mjs guitarset-features.json --check    # reproduce the CI run first
node scripts/benchmark/tune-offline.mjs guitarset-features.json --ablate   # one row per change
node scripts/benchmark/tune-offline.mjs guitarset-features.json --model '{"keyPrior":1}'
node scripts/benchmark/tune-offline.mjs guitarset-features.json --search   # coordinate descent (TRAIN only)
node scripts/benchmark/tune-offline.mjs guitarset-features.json --cv       # leave-one-TRAIN-player-out check of --search
```

- **Split by player**: GuitarSet players 00–02 are TRAIN, 03–05 are TEST
  (`scripts/benchmark/offline.ts`). Choose parameters on TRAIN only; TEST is for reporting.
- `--check` compares the re-decoded frame labels, keys and per-song scores with the dump. Do it
  after every analyser change that could make the two disagree (on the ANALYSIS_VERSION 2 dump:
  99.8 % identical frame labels, 180/180 keys, majmin 72.8 % vs 72.7 % in CI).
- Keep the dump out of the repository (it is CC BY 4.0 data derived from the datasets).

**How ANALYSIS_VERSION 3 was chosen.** `--cv` showed that a free search over all options does not
transfer between guitarists (searching on two training players usually made the third worse), so
only changes that raised the TRAIN score without lowering any single training player by more than
0.3 pt were kept, one at a time: power-chord states reported as major, third-less minor runs
reported as major, weak frames keeping the chord, `m7Penalty` 0.05 and `keyPrior` 2. On the
ANALYSIS_VERSION 2 dump (performed reference):

| | majmin TRAIN | majmin TEST | majmin all | songs ≥ 80 / 70 / 50 % (all) |
|---|---:|---:|---:|---:|
| v2 | 79.3 % | 66.1 % | 72.8 % | 47.2 / 57.8 / 78.3 % |
| v3 | 84.6 % | 67.5 % | 76.2 % | 53.9 / 63.3 / 82.8 % |

Most of the gain is rock and funk taken with power chords (C#5, which the references count as
major, used to come out minor whenever the key estimate was minor). The held-out players comp with
many more 7th and extended chords, and that, not chord fragmentation, is where most of the
remaining TEST error is (root confusions between a 7th chord and the triad it contains).
Synthetic suite (`scripts/eval-chords.mjs`): majmin 90.5 → 90.4 %, sevenths 80.5 → 79.9 %.

### Gate

Leave `BENCH_MIN_MAJMIN` unset and the job only reports. Set it (workflow input `min_majmin`,
repository variable `BENCH_MIN_MAJMIN`, or the env var locally) to `0.6`, `60` or `60%`, and the
job fails when a dataset's duration-weighted majmin WCSR is below that value. Errors always fail
the job: download, checksum, a dataset layout the script doesn't recognise, unreadable
annotations, ffmpeg or analyser failures, or a worker crash or timeout.

### When the CI log shows a failure

The script tries to fail with enough context to fix it from the log alone:

- The **record's files** (name, size, md5) are listed in a collapsible group at the start.
- **Layout not recognised**: the error lists the files it found: counts per extension and per
  archive, names containing "chord" and "mix", and the first entries. For GuitarSet the
  expected names are in `scripts/benchmark/layout.ts` (`pickGuitarSetArchives`,
  `matchGuitarSet`). For AAM, adjust `matchNumberedTracks` / `trackIdOf` /
  `UNNEEDED_ARCHIVE_RE`. The AAM annotation schema (ARFF headers of track 0001) is printed on every
  run; chord columns are chosen in `findArffChordColumns` (`annotations.ts`).
- **Annotations unreadable**: the error shows the ARFF attributes and first row, or the first lines
  of the file. Also printed: the first parsed annotation, how much annotated time could not be
  read, and examples of unreadable labels (parsers: `scripts/benchmark/annotations.ts`).
- **Annotation vs audio length**: per-song warnings, and an error when more than half the songs
  disagree, which usually means wrong time units or wrong file pairing.
- **Downloads** are retried (with backoff, honouring `Retry-After` on HTTP 429), and md5- and
  size-checked. Zip members are CRC-32 checked. If Zenodo stops honouring Range requests, the
  script falls back to a full download when the archive is under `BENCH_FULL_DOWNLOAD_MAX_MB`.
- **Licence changed**: the run stops and prints the licence it found.

## Reading the results honestly

- **State-of-the-art systems score roughly 80–85 % majmin WCSR** on the standard pop datasets
  (Isophonics/Beatles, Billboard, RWC), and high 80s at best on the most studied ones, after
  years of tuning on those very datasets. Human annotators disagree with each other on a
  noticeable share of the time, too: chords are partly a judgement call (passing chords, implied
  harmony, inversions, how long a chord "lasts").
- So **"95 % of songs perfect" is not something any audio-only system achieves.** A realistic
  aim for audio-only analysis is a high share of songs at or above 70–80 % majmin, with
  mistakes clustering in fast changes, ambiguous passages and dense mixes.
- The way to near-perfect charts is the **chord-sheet alignment** feature (`src/sheet/`): the
  player pastes a chord sheet and the analyser only has to place known chords in time, which is a
  much easier problem than recognising them from scratch. This benchmark measures the from-scratch
  case, so it is the lower bound on chart quality.
- The two datasets are small and particular (solo guitar excerpts; synthetic full-band music).
  Treat changes of a point or two as noise unless they repeat. Use the per-song `.lab` files to
  see *why* a song scores badly before tuning anything.
