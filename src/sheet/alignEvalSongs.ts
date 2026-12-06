/**
 * Test/eval-only: synthetic songs with a song structure (sections played in an order the sheet
 * doesn't spell out, a chorded intro the sheet leaves out) for the sheet-aligner tests, rendered with
 * the realistic band synthesiser in analysis/evalSynth.ts, plus helpers that write chord sheets from
 * a progression. No audio files are used or committed.
 */
import { chordTemplate, emissionLogLik, type Quality } from '../analysis/chordModel';
import type { ChordScores } from '../analysis/essentiaAnalyzer';
import type { EvalCase, EvalSongSpec, EvalVariant } from '../analysis/evalSynth';
import { rng } from '../analysis/testSynth';
import { parseChordToken } from './chordToken';

type Bars = ReadonlyArray<readonly [string, number]>;

const bar = (label: string): [string, number] => [label, 4];
const half = (label: string): [string, number] => [label, 2];

/** Sections of the structured pop song (key of G). */
export const STRUCT_SECTIONS: Record<'Verse' | 'Chorus' | 'Bridge', Bars> = {
  Verse: ['G', 'D', 'Em', 'C', 'G', 'D', 'C', 'D'].map(bar),
  Chorus: ['C', 'D', 'G', 'Em', 'C', 'D', 'G', 'G'].map(bar),
  Bridge: [bar('Em'), bar('C'), half('G'), half('D'), bar('Em'), bar('C'), bar('D')],
};
/** The order the song is played in. */
export const STRUCT_ORDER = ['Verse', 'Chorus', 'Verse', 'Chorus', 'Bridge', 'Chorus'] as const;

export const STRUCT_SONG: EvalSongSpec = {
  id: 'struct-VCVCBC-G',
  progression: STRUCT_ORDER.flatMap((s) => STRUCT_SECTIONS[s]),
  key: { tonic: 7, minor: false },
  bpm: 112,
  repeats: 1,
  style: 'pop',
};

/** Sections of the song with a chorded intro (key of C). */
export const INTRO_SECTIONS: Record<'Intro' | 'Verse' | 'Chorus', Bars> = {
  Intro: ['F', 'G', 'F', 'G'].map(bar),
  Verse: ['C', 'Am', 'F', 'G', 'C', 'Am', 'F', 'G'].map(bar),
  Chorus: ['F', 'G', 'C', 'Am', 'F', 'G', 'C', 'C'].map(bar),
};
export const INTRO_ORDER = ['Intro', 'Verse', 'Chorus', 'Verse', 'Chorus'] as const;

export const INTRO_SONG: EvalSongSpec = {
  id: 'intro-IVCVC-C',
  progression: INTRO_ORDER.flatMap((s) => INTRO_SECTIONS[s]),
  key: { tonic: 0, minor: false },
  bpm: 104,
  repeats: 1,
  style: 'pianoRock',
};

export const ALIGN_VARIANTS: Record<'clean' | 'dense', EvalVariant> = {
  clean: { detuneCents: 0, seed: 1 },
  dense: { detuneCents: -35, seed: 2, tempoFactor: 1.03, mix: 'dense' },
};

export function alignCase(spec: EvalSongSpec, variant: 'clean' | 'dense'): EvalCase {
  return { id: `${spec.id}-${variant}`, spec, variant: ALIGN_VARIANTS[variant] };
}

/** Sheet line for bars: "| G | D | Em | C |" (bar notation: beat hints) or "G D Em C" (plain chord line). */
export function sheetLine(bars: Bars, notation: 'bars' | 'plain'): string {
  if (notation === 'plain') return bars.map(([l]) => l).join(' ');
  let s = '';
  for (let i = 0; i < bars.length; ) {
    const [l, beats] = bars[i];
    if (beats >= 4 || i + 1 >= bars.length) {
      s += `| ${l} `;
      i++;
    } else {
      s += `| ${l} ${bars[i + 1][0]} `;
      i += 2;
    }
  }
  return `${s}|`;
}

/** A sheet with the given sections in order ("[Verse]\nG D Em C\n\n[Chorus]…"). */
export function sheetText(sections: ReadonlyArray<readonly [string, Bars]>, notation: 'bars' | 'plain'): string {
  return sections.map(([name, bars]) => `[${name}]\n${sheetLine(bars, notation)}\n`).join('\n');
}

/** The sheet of an evalSynth song: its progression `passes` times (one section per pass). */
export function progressionSheet(spec: EvalSongSpec, passes: number, notation: 'bars' | 'plain'): string {
  return sheetText(
    Array.from({ length: passes }, (_, i) => [`Verse ${i + 1}`, spec.progression] as const),
    notation,
  );
}

/** Beat length (s) of `synthScores` frames. */
export const SYNTH_BEAT = 0.5;

/**
 * Per-beat chord evidence WITHOUT audio, for fast unit tests: one label per beat ("N" = drums only:
 * low tonal salience, "" = silence), chroma = chord template + uniform noise of level `noise`, scored
 * by the analyser's own emission model.
 */
export function synthScores(labels: string[], { noise = 0.25, seed = 1, offset = 0 } = {}): ChordScores {
  const n = labels.length;
  const rand = rng(seed);
  const treble = new Float32Array(n * 12);
  const bass = new Float32Array(n * 12);
  const silent = new Uint8Array(n);
  const salience = new Float32Array(n).fill(1); // drums-only frames: little tonal energy
  labels.forEach((l, f) => {
    for (let i = 0; i < 12; i++) {
      treble[f * 12 + i] = noise * rand();
      bass[f * 12 + i] = 0.3 * noise * rand();
    }
    if (l === '') {
      silent[f] = 1;
      return;
    }
    if (l === 'N') {
      salience[f] = 0.03;
      return;
    }
    const tok = parseChordToken(l)!;
    const t = chordTemplate(tok.root, tok.vocab as Quality, 0.2);
    for (let i = 0; i < 12; i++) treble[f * 12 + i] += t[i];
    bass[f * 12 + tok.root] += 1;
  });
  const { vocab, logLik } = emissionLogLik({ treble, bass, silent, durations: new Float32Array(n).fill(SYNTH_BEAT), salience });
  const frames = labels.map((_, f) => ({ start: offset + f * SYNTH_BEAT, end: offset + (f + 1) * SYNTH_BEAT }));
  return { frames, vocab, logLik, key: null, timeScale: 1 };
}
