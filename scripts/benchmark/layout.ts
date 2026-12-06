/**
 * Dataset layout discovery (pure): which Zenodo files / archive members hold the audio and the chord
 * annotations, how they pair up, and a fixed seeded subset. Every "not found" error lists what WAS
 * found so a changed layout can be fixed from the CI log.
 */
import type { ZenodoFile } from './zenodo';

export const AUDIO_EXT_RE = /\.(flac|wav|mp3|ogg|opus|m4a|aiff?)$/i;
export const ANNOTATION_EXT_RE = /\.(arff|lab|txt|csv|tsv|jams|json)$/i;

export const basename = (p: string) => p.replace(/\/+$/, '').split('/').pop() ?? p;
const stem = (p: string) => basename(p).replace(/\.[^.]+$/, '');
const isJunk = (p: string) => p.endsWith('/') || p.includes('__MACOSX/') || basename(p).startsWith('._');

function listFiles(files: readonly ZenodoFile[]): string {
  return files.map((f) => `  - ${f.key} (${f.size} bytes)`).join('\n') || '  (no files)';
}

function pickFile(files: readonly ZenodoFile[], patterns: readonly RegExp[], what: string, recordId: string): ZenodoFile {
  for (const re of patterns) {
    const hits = files.filter((f) => re.test(f.key));
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) {
      throw new Error(`${what}: ${hits.length} files match ${re} in Zenodo record ${recordId} (${hits.map((h) => h.key).join(', ')}); expected one. Files:\n${listFiles(files)}`);
    }
  }
  throw new Error(`${what}: no file matching ${patterns.join(' or ')} in Zenodo record ${recordId}. Files found:\n${listFiles(files)}`);
}

// ---------------------------------------------------------------------------------------------
// GuitarSet
// ---------------------------------------------------------------------------------------------

export type GuitarSetAudio = 'mic' | 'mix';

export function pickGuitarSetArchives(files: readonly ZenodoFile[], audio: GuitarSetAudio, recordId: string): { annotations: ZenodoFile; audio: ZenodoFile } {
  return {
    annotations: pickFile(files, [/^annotations?\.zip$/i, /annot[^/]*\.zip$/i], 'GuitarSet annotations', recordId),
    audio:
      audio === 'mic'
        ? pickFile(files, [/^audio_mono-mic\.zip$/i, /mono[-_ ]?mic[^/]*\.zip$/i], 'GuitarSet mono-mic audio', recordId)
        : pickFile(files, [/^audio_mono-pickup_mix\.zip$/i, /pickup[-_ ]?mix[^/]*\.zip$/i], 'GuitarSet mono pickup-mix audio', recordId),
  };
}

/** "audio_mono-mic/00_BN1-129-Eb_comp_mic.wav" / "annotation/00_BN1-129-Eb_comp.jams" -> "00_BN1-129-Eb_comp". */
export function guitarSetTrackId(path: string): string {
  return stem(path).replace(/_(mic|mix|hex|hex_cln|debleeded)$/i, '');
}

export interface Pair<T = string> {
  id: string;
  audio: T;
  annotation: T;
}

function samples(paths: readonly string[], n = 8): string {
  return paths.length ? paths.slice(0, n).join(', ') + (paths.length > n ? `, ... (${paths.length} total)` : '') : '(none)';
}

/** Pair GuitarSet JAMS files with audio of the same take, keeping only `_comp` (comping) takes. */
export function matchGuitarSet(annotationPaths: readonly string[], audioPaths: readonly string[]): Pair[] {
  const jams = annotationPaths.filter((p) => !isJunk(p) && /\.jams$/i.test(p));
  const audio = audioPaths.filter((p) => !isJunk(p) && AUDIO_EXT_RE.test(p));
  const audioById = new Map(audio.map((p) => [guitarSetTrackId(p), p]));
  const pairs: Pair[] = [];
  for (const a of jams) {
    const id = guitarSetTrackId(a);
    if (!/_comp$/i.test(id)) continue;
    const au = audioById.get(id);
    if (au) pairs.push({ id, audio: au, annotation: a });
  }
  if (!pairs.length) {
    throw new Error(
      'GuitarSet layout: no "<player>_<style><n>-<tempo>-<key>_comp" take has both a .jams annotation and audio.\n' +
        `  .jams files (${jams.length}): ${samples(jams)}\n  audio files (${audio.length}): ${samples(audio)}`,
    );
  }
  return pairs.sort((x, y) => x.id.localeCompare(y.id));
}

// ---------------------------------------------------------------------------------------------
// AAM (and other "numbered tracks" datasets)
// ---------------------------------------------------------------------------------------------

export interface Candidate {
  /** Path of the member inside its archive, or the Zenodo file key for loose files. */
  path: string;
  /** Zenodo file key it lives in. */
  source: string;
}

/** Track number in "0001_mix.flac", "mixes/0042.flac", "0042/chords.arff" (basename first, then parent folder). */
export function trackIdOf(path: string): string | null {
  const parts = path.split('/').filter(Boolean);
  for (const part of [parts[parts.length - 1], parts[parts.length - 2]]) {
    const m = part ? /(?:^|\D)(\d{3,6})(?:\D|$)/.exec(part) : null;
    if (m) return String(Number(m[1])).padStart(4, '0');
  }
  return null;
}

/** What a listing contains, for "layout not recognised" errors. */
export function describeListing(cands: readonly Candidate[]): string {
  const byExt = new Map<string, number>();
  for (const c of cands) {
    const ext = (/\.([a-z0-9]+)$/i.exec(c.path)?.[1] ?? '(none)').toLowerCase();
    byExt.set(ext, (byExt.get(ext) ?? 0) + 1);
  }
  const bySource = new Map<string, number>();
  for (const c of cands) bySource.set(c.source, (bySource.get(c.source) ?? 0) + 1);
  const pick = (re: RegExp) => samples(cands.filter((c) => re.test(c.path)).map((c) => `${c.source}:${c.path}`), 10);
  return [
    `  ${cands.length} files; by extension: ${[...byExt].map(([k, v]) => `${k}=${v}`).join(', ')}`,
    `  by source: ${[...bySource].map(([k, v]) => `${k}=${v}`).join(', ')}`,
    `  names containing "chord": ${pick(/chord/i)}`,
    `  names containing "mix": ${pick(/mix/i)}`,
    `  first entries: ${samples(cands.map((c) => `${c.source}:${c.path}`), 20)}`,
  ].join('\n');
}

const shortestFirst = (a: Candidate, b: Candidate) => basename(a.path).length - basename(b.path).length || a.path.localeCompare(b.path);

/** Archives the chord benchmark never needs (MIDI, per-instrument stems). */
export const UNNEEDED_ARCHIVE_RE = /midi|multitrack|stems?(?![a-z])/i;
/** Archives with documentation worth listing in the log (README, vocabularies...). */
export const INFO_ARCHIVE_RE = /info|readme|doc/i;

/** "AAM/0001_beatinfo.arff" -> "#_beatinfo.arff": the per-track file kind, track number masked. */
export function fileKind(path: string): string {
  return basename(path).replace(/\d{3,6}/, '#');
}

export interface TrackFiles {
  id: string;
  audio: Candidate;
  /** Every annotation-type file of the track; names containing "chord" first. */
  annotations: Candidate[];
}

/**
 * Pair each track's full mix with its annotation files. Mix: audio whose name contains "mix" (or,
 * if there is none at all, audio named by the bare track number). Annotations: every file with an
 * annotation extension and the same track number; which one holds the chords is decided later
 * from the file contents (ARFF headers), because AAM keeps chords inside beat/segment tables.
 */
export function matchNumberedTracks(cands: readonly Candidate[], datasetName = 'AAM'): TrackFiles[] {
  const clean = cands.filter((c) => !isJunk(c.path));
  let mixes = clean.filter((c) => AUDIO_EXT_RE.test(c.path) && /mix/i.test(basename(c.path)));
  if (!mixes.length) mixes = clean.filter((c) => AUDIO_EXT_RE.test(c.path) && /^\d{3,6}$/.test(stem(c.path)));
  const annotations = clean.filter((c) => ANNOTATION_EXT_RE.test(c.path) && trackIdOf(c.path));
  const mixById = new Map<string, Candidate>();
  for (const c of [...mixes].sort(shortestFirst)) {
    const id = trackIdOf(c.path);
    if (id && !mixById.has(id)) mixById.set(id, c);
  }
  const annById = new Map<string, Candidate[]>();
  for (const c of annotations) {
    const id = trackIdOf(c.path)!;
    if (!annById.has(id)) annById.set(id, []);
    annById.get(id)!.push(c);
  }
  const tracks: TrackFiles[] = [];
  for (const [id, mix] of mixById) {
    const anns = annById.get(id);
    if (!anns) continue;
    anns.sort((a, b) => Number(/chord/i.test(b.path)) - Number(/chord/i.test(a.path)) || a.path.localeCompare(b.path));
    tracks.push({ id, audio: mix, annotations: anns });
  }
  if (!tracks.length) {
    throw new Error(
      `${datasetName} layout: found ${mixes.length} mix audio files (${mixById.size} track ids) and ${annotations.length} numbered annotation files ` +
        `(${annById.size} track ids) but no track has both.\n${describeListing(clean)}`,
    );
  }
  return tracks.sort((x, y) => x.id.localeCompare(y.id));
}

// ---------------------------------------------------------------------------------------------
// Seeded subset
// ---------------------------------------------------------------------------------------------

/** mulberry32: tiny deterministic PRNG. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A fixed subset: sort, shuffle with the seed, take `n` (all when n <= 0 or n >= length), return
 * sorted. Same input + seed + n -> same subset on every machine.
 */
export function seededSample<T>(items: readonly T[], n: number, seed: number, key: (t: T) => string): T[] {
  const sorted = [...items].sort((a, b) => key(a).localeCompare(key(b)));
  if (n <= 0 || n >= sorted.length) return sorted;
  const rnd = mulberry32(seed);
  for (let i = sorted.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [sorted[i], sorted[j]] = [sorted[j], sorted[i]];
  }
  return sorted.slice(0, n).sort((a, b) => key(a).localeCompare(key(b)));
}
