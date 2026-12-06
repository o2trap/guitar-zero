/**
 * The tutorial's practice song, "Neon Starter": G – C – D – Em at 90 bpm, two
 * bars per chord, twice through (~46 s). Hand-authored chords + beat grid; the
 * three playable levels come from the normal level builder (`buildAllLevels`),
 * exactly as for an analysed song. The audio is generated at runtime
 * (demoAudio.ts): nothing copyrighted, nothing shipped.
 */
import { buildAllLevels } from '../../analysis/difficulty';
import type { BeatInfo, Chart, ChordEvent, ChordLabel, SongRecord } from '../../types';

export const DEMO_SONG_ID = 'tutorial:neon-starter';
export const DEMO_TITLE = 'Neon Starter';
export const DEMO_BPM = 90;
export const DEMO_PROGRESSION: readonly ChordLabel[] = ['G', 'C', 'D', 'Em'];
export const DEMO_BEAT = 60 / DEMO_BPM;
export const DEMO_BAR = 4 * DEMO_BEAT;
/** One bar of drums before the first chord (the engine's count-in comes on top). */
export const DEMO_INTRO_BARS = 1;
export const DEMO_BARS_PER_CHORD = 2;
export const DEMO_CYCLES = 2;
/** Let the last chord ring for a beat. */
const TAIL_BEATS = 1;

const round = (x: number) => Math.round(x * 1e6) / 1e6;

export function demoChords(): ChordEvent[] {
  const out: ChordEvent[] = [];
  const n = DEMO_PROGRESSION.length * DEMO_CYCLES;
  for (let i = 0; i < n; i++) {
    out.push({
      time: round((DEMO_INTRO_BARS + i * DEMO_BARS_PER_CHORD) * DEMO_BAR),
      duration: round(DEMO_BARS_PER_CHORD * DEMO_BAR),
      chord: DEMO_PROGRESSION[i % DEMO_PROGRESSION.length],
      strength: 1,
    });
  }
  return out;
}

export function demoDuration(): number {
  const bars = DEMO_INTRO_BARS + DEMO_PROGRESSION.length * DEMO_CYCLES * DEMO_BARS_PER_CHORD;
  return round(bars * DEMO_BAR + TAIL_BEATS * DEMO_BEAT);
}

export function demoBeat(duration = demoDuration()): BeatInfo {
  const beats: number[] = [];
  for (let i = 0; i * DEMO_BEAT < duration - 1e-6; i++) beats.push(round(i * DEMO_BEAT));
  return { bpm: DEMO_BPM, beats, confidence: 1 };
}

export function demoChart(): Chart {
  const duration = demoDuration();
  const chords = demoChords();
  const beat = demoBeat(duration);
  return { chords, beat, duration, levels: buildAllLevels(chords, beat, duration), version: 1 };
}

/** A SongRecord for the play engine. Never stored in the library (no best scores). */
export function demoSongRecord(): SongRecord {
  return {
    id: DEMO_SONG_ID,
    source: 'file',
    title: DEMO_TITLE,
    artist: 'Guitar Zero tutorial',
    chart: demoChart(),
    createdAt: 0,
    best: {},
  };
}

export function isDemoSong(song: Pick<SongRecord, 'id'>): boolean {
  return song.id === DEMO_SONG_ID;
}

// ---------------------------------------------------------------------------
// Arrangement (pure): what the generated backing track plays. Rendered by demoAudio.ts.

const NOTE_INDEX: Record<string, number> = { C: 0, 'C#': 1, D: 2, 'D#': 3, E: 4, F: 5, 'F#': 6, G: 7, 'G#': 8, A: 9, 'A#': 10, B: 11 };

/** Root pitch class and minor flag of a "C" / "F#m" style label; null for "N"/unknown. */
export function parseTriad(chord: ChordLabel): { root: number; minor: boolean } | null {
  const m = /^([A-G]#?)(m?)$/.exec(chord);
  if (!m || NOTE_INDEX[m[1]] === undefined) return null;
  return { root: NOTE_INDEX[m[1]], minor: m[2] === 'm' };
}

export const midiHz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

export interface DemoArrangement {
  drums: { time: number; kind: 'kick' | 'snare' | 'hat'; gain: number }[];
  bass: { time: number; dur: number; freq: number }[];
  pad: { time: number; dur: number; freqs: number[] }[];
  /** Guide guitar: accented on the Beginner strum targets so players hear where to strum. */
  guitar: { time: number; chord: ChordLabel; direction: 'down' | 'up'; velocity: number }[];
}

export function demoArrangement(chart: Chart = demoChart()): DemoArrangement {
  const drums: DemoArrangement['drums'] = [];
  const end = chart.duration - DEMO_BEAT * 0.5;
  chart.beat.beats.forEach((t, i) => {
    if (t >= end) return;
    const inBar = i % 4;
    if (inBar === 0 || inBar === 2) drums.push({ time: t, kind: 'kick', gain: inBar === 0 ? 1 : 0.8 });
    if ((inBar === 1 || inBar === 3) && t >= DEMO_INTRO_BARS * DEMO_BAR - 1e-6) drums.push({ time: t, kind: 'snare', gain: 0.8 });
    drums.push({ time: t, kind: 'hat', gain: 0.5 });
    drums.push({ time: round(t + DEMO_BEAT / 2), kind: 'hat', gain: 0.3 });
  });
  const bass: DemoArrangement['bass'] = [];
  const pad: DemoArrangement['pad'] = [];
  const guitar: DemoArrangement['guitar'] = [];
  const targets = new Set(chart.levels.beginner.strums.map((s) => s.time.toFixed(3)));
  for (const ev of chart.chords) {
    const tri = parseTriad(ev.chord);
    if (!tri) continue;
    const rootBass = 36 + tri.root; // C2..B2
    const fifth = rootBass + 7;
    const beats = Math.round(ev.duration / DEMO_BEAT);
    for (let b = 0; b < beats; b++) {
      const time = round(ev.time + b * DEMO_BEAT);
      bass.push({ time, dur: DEMO_BEAT * 0.85, freq: midiHz(b % 4 === 2 ? fifth : rootBass) });
      if (b % 2 === 0) {
        const accent = targets.has(time.toFixed(3));
        guitar.push({ time, chord: ev.chord, direction: 'down', velocity: accent ? 0.55 : 0.3 });
      } else guitar.push({ time: round(time + DEMO_BEAT / 2), chord: ev.chord, direction: 'up', velocity: 0.2 });
    }
    const r = 60 + tri.root;
    pad.push({ time: ev.time, dur: ev.duration, freqs: [r, r + (tri.minor ? 3 : 4), r + 7].map(midiHz) });
  }
  return { drums, bass, pad, guitar };
}
