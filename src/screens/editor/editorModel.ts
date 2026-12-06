/**
 * Chord editor state (pure): the base chord track as contiguous blocks, a selection and an
 * undo/redo history. Every edit op is also exported on its own so the timeline can preview a
 * boundary drag without touching history.
 */
import { MIN_BLOCK, NO_CHORD, adjacentBeat, blockAt, blockEnd, beatLength, sameChords, snapToBeat } from '../../chart/track';
import type { ChartSource, ChordEvent, ChordLabel } from '../../types';

export const HISTORY_LIMIT = 200;
/** Boundary nudge when snapping is off (seconds). */
export const FREE_NUDGE = 0.05;

export interface EditorDoc {
  chords: ChordEvent[];
  /** Where the chords came from: untouched analysis, hand edits, or a pasted sheet. */
  origin: ChartSource;
}

export interface EditorState {
  doc: EditorDoc;
  past: EditorDoc[];
  future: EditorDoc[];
  /** Selected block index. */
  selected: number;
  /** Snap grid. */
  beats: number[];
}

export type EditorAction =
  | { type: 'select'; index: number }
  | { type: 'setChord'; index: number; chord: ChordLabel }
  | { type: 'split'; time: number; snap: boolean }
  | { type: 'mergeNext'; index: number }
  | { type: 'delete'; index: number }
  | { type: 'moveBoundary'; index: number; time: number; snap: boolean }
  | { type: 'nudgeBoundary'; index: number; edge: 'start' | 'end'; dir: -1 | 1; snap: boolean }
  | { type: 'insertN'; time: number; snap: boolean }
  | { type: 'replace'; chords: ChordEvent[]; origin: ChartSource }
  | { type: 'undo' }
  | { type: 'redo' };

export function initEditor(chords: ChordEvent[], origin: ChartSource, beats: number[], selected = 0): EditorState {
  return { doc: { chords, origin }, past: [], future: [], selected: clampIndex(selected, chords.length), beats };
}

const clampIndex = (i: number, n: number): number => (n === 0 ? 0 : Math.max(0, Math.min(n - 1, i)));
const r4 = (t: number): number => Math.round(t * 1e4) / 1e4;
const block = (time: number, end: number, chord: ChordLabel): ChordEvent => ({ time: r4(time), duration: r4(end - time), chord });

/* ------------------------------------------ ops ------------------------------------------ */

export function setChord(chords: ChordEvent[], index: number, chord: ChordLabel): ChordEvent[] {
  if (!chords[index] || chords[index].chord === chord) return chords;
  return chords.map((c, i) => (i === index ? { time: c.time, duration: c.duration, chord } : c));
}

/** Split point for `time`: the nearest beat when snapping (if it lands inside the block), else `time`. */
function splitPoint(b: ChordEvent, time: number, beats: number[], snap: boolean): number | null {
  const lo = b.time + MIN_BLOCK;
  const hi = blockEnd(b) - MIN_BLOCK;
  if (snap) {
    const s = snapToBeat(time, beats);
    if (s >= lo && s <= hi) return s;
  }
  return time >= lo && time <= hi ? time : null;
}

/** Split the block under `time`. Returns the new list and the index of the right half (or null if no split). */
export function split(chords: ChordEvent[], time: number, beats: number[], snap: boolean): { chords: ChordEvent[]; index: number } | null {
  const i = blockAt(chords, time);
  if (i < 0) return null;
  const b = chords[i];
  const at = splitPoint(b, time, beats, snap);
  if (at === null) return null;
  const out = [...chords];
  out.splice(i, 1, block(b.time, at, b.chord), block(at, blockEnd(b), b.chord));
  return { chords: out, index: i + 1 };
}

/** Block `index` absorbs the next one (keeping its own chord). */
export function mergeNext(chords: ChordEvent[], index: number): ChordEvent[] {
  if (index < 0 || index >= chords.length - 1) return chords;
  const a = chords[index];
  const b = chords[index + 1];
  const out = [...chords];
  out.splice(index, 2, block(a.time, blockEnd(b), a.chord));
  return out;
}

/** Remove block `index`; the previous block grows over it (the next one when it's the first). A lone block becomes "N". */
export function remove(chords: ChordEvent[], index: number): { chords: ChordEvent[]; index: number } {
  const b = chords[index];
  if (!b) return { chords, index };
  if (chords.length === 1) return { chords: b.chord === NO_CHORD ? chords : [block(b.time, blockEnd(b), NO_CHORD)], index: 0 };
  const out = [...chords];
  if (index > 0) {
    const p = chords[index - 1];
    out.splice(index - 1, 2, block(p.time, blockEnd(b), p.chord));
    return { chords: out, index: index - 1 };
  }
  const n = chords[1];
  out.splice(0, 2, block(b.time, blockEnd(n), n.chord));
  return { chords: out, index: 0 };
}

/**
 * Move the start of block `index` (the boundary with block index-1) to `time`, clamped so both
 * blocks keep at least MIN_BLOCK. With `snap`, lands on the nearest beat inside that range.
 */
export function moveBoundary(chords: ChordEvent[], index: number, time: number, beats: number[], snap: boolean): ChordEvent[] {
  if (index <= 0 || index >= chords.length) return chords;
  const prev = chords[index - 1];
  const cur = chords[index];
  const lo = prev.time + MIN_BLOCK;
  const hi = blockEnd(cur) - MIN_BLOCK;
  if (hi < lo) return chords;
  let t = Math.max(lo, Math.min(hi, time));
  if (snap) {
    const s = snapToBeat(time, beats);
    if (s >= lo && s <= hi) t = s;
  }
  if (Math.abs(t - cur.time) < 1e-4) return chords;
  const out = [...chords];
  out[index - 1] = block(prev.time, t, prev.chord);
  out[index] = block(t, blockEnd(cur), cur.chord);
  return out;
}

/** Nudge one edge of block `index` by a beat (snap) or FREE_NUDGE seconds. */
export function nudgeBoundary(chords: ChordEvent[], index: number, edge: 'start' | 'end', dir: -1 | 1, beats: number[], snap: boolean): ChordEvent[] {
  const b = edge === 'start' ? index : index + 1;
  if (b <= 0 || b >= chords.length) return chords;
  const at = chords[b].time;
  const target = snap ? adjacentBeat(at, beats, dir) : at + dir * FREE_NUDGE;
  if (target === null) return chords;
  const lo = chords[b - 1].time + MIN_BLOCK;
  const hi = blockEnd(chords[b]) - MIN_BLOCK;
  if (target < lo || target > hi) return chords;
  return moveBoundary(chords, b, target, beats, false);
}

/**
 * Insert a no-chord block at `time`, one beat long (clipped to the block it lands in). With snap,
 * it starts on the nearest beat. Returns the index of the new "N" block.
 */
export function insertNoChord(chords: ChordEvent[], time: number, beats: number[], snap: boolean): { chords: ChordEvent[]; index: number } | null {
  const i = blockAt(chords, time);
  if (i < 0) return null;
  const b = chords[i];
  if (b.chord === NO_CHORD) return null;
  let start = snap ? snapToBeat(time, beats) : time;
  if (start < b.time || start >= blockEnd(b) - MIN_BLOCK) start = time;
  if (start - b.time < MIN_BLOCK) start = b.time;
  let end = snap ? (adjacentBeat(start, beats, 1) ?? start + beatLength(beats)) : start + beatLength(beats);
  if (blockEnd(b) - end < MIN_BLOCK) end = blockEnd(b);
  if (end - start < MIN_BLOCK) return null;
  const parts: ChordEvent[] = [];
  if (start > b.time) parts.push(block(b.time, start, b.chord));
  parts.push(block(start, end, NO_CHORD));
  if (end < blockEnd(b)) parts.push(block(end, blockEnd(b), b.chord));
  const out = [...chords];
  out.splice(i, 1, ...parts);
  return { chords: out, index: i + (start > b.time ? 1 : 0) };
}

/* ---------------------------------------- reducer ---------------------------------------- */

function commit(s: EditorState, chords: ChordEvent[], selected: number, origin?: ChartSource): EditorState {
  if (sameChords(chords, s.doc.chords) && (origin === undefined || origin === s.doc.origin)) return { ...s, selected: clampIndex(selected, s.doc.chords.length) };
  const nextOrigin = origin ?? (s.doc.origin === 'auto' ? 'user' : s.doc.origin);
  const past = [...s.past, s.doc].slice(-HISTORY_LIMIT);
  return { ...s, doc: { chords, origin: nextOrigin }, past, future: [], selected: clampIndex(selected, chords.length) };
}

export function editorReducer(s: EditorState, a: EditorAction): EditorState {
  const chords = s.doc.chords;
  switch (a.type) {
    case 'select':
      return { ...s, selected: clampIndex(a.index, chords.length) };
    case 'setChord':
      return commit(s, setChord(chords, a.index, a.chord), a.index);
    case 'split': {
      const r = split(chords, a.time, s.beats, a.snap);
      return r ? commit(s, r.chords, r.index) : s;
    }
    case 'mergeNext':
      return commit(s, mergeNext(chords, a.index), a.index);
    case 'delete': {
      const r = remove(chords, a.index);
      return commit(s, r.chords, r.index);
    }
    case 'moveBoundary':
      return commit(s, moveBoundary(chords, a.index, a.time, s.beats, a.snap), s.selected);
    case 'nudgeBoundary':
      return commit(s, nudgeBoundary(chords, a.index, a.edge, a.dir, s.beats, a.snap), s.selected);
    case 'insertN': {
      const r = insertNoChord(chords, a.time, s.beats, a.snap);
      return r ? commit(s, r.chords, r.index) : s;
    }
    case 'replace':
      return commit(s, a.chords, blockAt(a.chords, chords[s.selected]?.time ?? 0), a.origin);
    case 'undo': {
      const prev = s.past[s.past.length - 1];
      if (!prev) return s;
      return { ...s, doc: prev, past: s.past.slice(0, -1), future: [s.doc, ...s.future], selected: clampIndex(s.selected, prev.chords.length) };
    }
    case 'redo': {
      const next = s.future[0];
      if (!next) return s;
      return { ...s, doc: next, past: [...s.past, s.doc], future: s.future.slice(1), selected: clampIndex(s.selected, next.chords.length) };
    }
  }
}

export const canUndo = (s: EditorState): boolean => s.past.length > 0;
export const canRedo = (s: EditorState): boolean => s.future.length > 0;
