import { describe, expect, it } from 'vitest';
import type { ChordEvent } from '../../types';
import { HISTORY_LIMIT, canRedo, canUndo, editorReducer, initEditor, insertNoChord, moveBoundary, nudgeBoundary, type EditorState } from './editorModel';

const ev = (time: number, duration: number, chord: string): ChordEvent => ({ time, duration, chord });
const BEATS = Array.from({ length: 41 }, (_, i) => i * 0.5); // 120 bpm, 0..20 s
const track = () => [ev(0, 4, 'C'), ev(4, 4, 'G'), ev(8, 4, 'Am'), ev(12, 8, 'F')];
const start = (): EditorState => initEditor(track(), 'auto', BEATS);
const chordsOf = (s: EditorState) => s.doc.chords.map((c) => `${c.chord}@${c.time}+${c.duration}`);

describe('editor reducer', () => {
  it('changes a chord and marks the doc as user-edited', () => {
    const s = editorReducer(start(), { type: 'setChord', index: 1, chord: 'Em7' });
    expect(s.doc.chords[1].chord).toBe('Em7');
    expect(s.doc.origin).toBe('user');
    expect(canUndo(s)).toBe(true);
  });

  it('no-op edits do not create history', () => {
    const s = editorReducer(start(), { type: 'setChord', index: 0, chord: 'C' });
    expect(canUndo(s)).toBe(false);
    expect(s.doc.origin).toBe('auto');
  });

  it('splits at the playhead, snapping to the nearest beat', () => {
    const s = editorReducer(start(), { type: 'split', time: 5.1, snap: true });
    expect(chordsOf(s)).toEqual(['C@0+4', 'G@4+1', 'G@5+3', 'Am@8+4', 'F@12+8']);
    expect(s.selected).toBe(2);
    const free = editorReducer(start(), { type: 'split', time: 5.1, snap: false });
    expect(free.doc.chords[1].duration).toBeCloseTo(1.1);
  });

  it('does not split at a block edge', () => {
    const s = editorReducer(start(), { type: 'split', time: 4.01, snap: true });
    expect(canUndo(s)).toBe(false);
  });

  it('merges with the next block (keeping its own chord)', () => {
    const s = editorReducer(start(), { type: 'mergeNext', index: 1 });
    expect(chordsOf(s)).toEqual(['C@0+4', 'G@4+8', 'F@12+8']);
    // The last block has nothing to merge with.
    expect(editorReducer(s, { type: 'mergeNext', index: 2 }).past).toHaveLength(s.past.length);
  });

  it('delete is absorbed by the previous neighbour, or the next one for the first block', () => {
    const s = editorReducer(start(), { type: 'delete', index: 2 });
    expect(chordsOf(s)).toEqual(['C@0+4', 'G@4+8', 'F@12+8']);
    expect(s.selected).toBe(1);
    const first = editorReducer(start(), { type: 'delete', index: 0 });
    expect(chordsOf(first)).toEqual(['G@0+8', 'Am@8+4', 'F@12+8']);
    const lone = editorReducer(initEditor([ev(0, 3, 'D')], 'auto', BEATS), { type: 'delete', index: 0 });
    expect(chordsOf(lone)).toEqual(['N@0+3']);
  });

  it('moves a boundary, snapping to beats unless free, clamped to neighbours', () => {
    expect(chordsOf(editorReducer(start(), { type: 'moveBoundary', index: 1, time: 3.3, snap: true }))).toEqual(['C@0+3.5', 'G@3.5+4.5', 'Am@8+4', 'F@12+8']);
    expect(editorReducer(start(), { type: 'moveBoundary', index: 1, time: 3.3, snap: false }).doc.chords[1].time).toBeCloseTo(3.3);
    const clamped = moveBoundary(track(), 1, 100, BEATS, false);
    expect(clamped[1].time).toBeCloseTo(7.95);
    expect(clamped[1].duration).toBeCloseTo(0.05);
    expect(moveBoundary(track(), 0, 2, BEATS, true)).toEqual(track()); // first block has no start boundary
  });

  it('nudges a boundary by a beat (snap) or 50 ms (free)', () => {
    expect(nudgeBoundary(track(), 1, 'start', 1, BEATS, true)[1].time).toBe(4.5);
    expect(nudgeBoundary(track(), 1, 'end', -1, BEATS, true)[2].time).toBe(7.5);
    expect(nudgeBoundary(track(), 1, 'start', -1, BEATS, false)[1].time).toBeCloseTo(3.95);
    expect(nudgeBoundary(track(), 3, 'end', 1, BEATS, true)).toEqual(track()); // last block has no end boundary
  });

  it('inserts a one-beat no-chord block', () => {
    const r = insertNoChord(track(), 9.1, BEATS, true)!;
    expect(r.chords.map((c) => `${c.chord}@${c.time}+${c.duration}`)).toEqual(['C@0+4', 'G@4+4', 'Am@8+1', 'N@9+0.5', 'Am@9.5+2.5', 'F@12+8']);
    expect(r.index).toBe(3);
    const atStart = insertNoChord(track(), 4, BEATS, true)!;
    expect(atStart.chords[1]).toEqual(ev(4, 0.5, 'N'));
    expect(insertNoChord(atStart.chords, 4.2, BEATS, true)).toBeNull(); // already N
  });

  it('undo / redo walk the history and restore the origin', () => {
    let s = start();
    s = editorReducer(s, { type: 'setChord', index: 0, chord: 'D' });
    s = editorReducer(s, { type: 'split', time: 2, snap: true });
    expect(s.doc.chords).toHaveLength(5);
    s = editorReducer(s, { type: 'undo' });
    expect(s.doc.chords).toHaveLength(4);
    expect(canRedo(s)).toBe(true);
    s = editorReducer(s, { type: 'undo' });
    expect(s.doc).toEqual({ chords: track(), origin: 'auto' });
    expect(canUndo(s)).toBe(false);
    expect(editorReducer(s, { type: 'undo' })).toBe(s);
    s = editorReducer(s, { type: 'redo' });
    expect(s.doc.chords[0].chord).toBe('D');
    // A new edit clears the redo stack.
    s = editorReducer(s, { type: 'setChord', index: 1, chord: 'E' });
    expect(canRedo(s)).toBe(false);
  });

  it('replace (reset to automatic / sheet) is one undoable step with an explicit origin', () => {
    let s = editorReducer(start(), { type: 'replace', chords: [ev(0, 20, 'E')], origin: 'sheet' });
    expect(s.doc.origin).toBe('sheet');
    s = editorReducer(s, { type: 'setChord', index: 0, chord: 'A' });
    expect(s.doc.origin).toBe('sheet'); // tweaking sheet chords keeps them "from the sheet"
    s = editorReducer(s, { type: 'replace', chords: track(), origin: 'auto' });
    expect(s.doc.origin).toBe('auto');
    s = editorReducer(editorReducer(s, { type: 'undo' }), { type: 'undo' });
    expect(s.doc.origin).toBe('sheet');
  });

  it('caps the history', () => {
    let s = start();
    for (let i = 0; i < HISTORY_LIMIT + 20; i++) s = editorReducer(s, { type: 'setChord', index: 0, chord: i % 2 ? 'C' : 'D' });
    expect(s.past).toHaveLength(HISTORY_LIMIT);
  });

  it('keeps the selection in range', () => {
    let s = editorReducer(start(), { type: 'select', index: 99 });
    expect(s.selected).toBe(3);
    s = editorReducer(s, { type: 'delete', index: 3 });
    expect(s.selected).toBe(2);
  });
});
