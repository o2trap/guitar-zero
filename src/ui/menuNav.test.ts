import { describe, expect, it } from 'vitest';
import { intentToCommand, keyToIntent, moveIndex, normalizeIndex } from './menuNav';
import { EMPTY_PAD, padEdges, readPad, REPEAT_DELAY, REPEAT_RATE, type RepeatState } from './gamepad';

describe('keyToIntent', () => {
  it('maps arrows, WASD, enter/space, escape', () => {
    expect(keyToIntent('ArrowUp')).toBe('up');
    expect(keyToIntent('w')).toBe('up');
    expect(keyToIntent('S')).toBe('down');
    expect(keyToIntent('a')).toBe('left');
    expect(keyToIntent('ArrowRight')).toBe('right');
    expect(keyToIntent('Enter')).toBe('confirm');
    expect(keyToIntent(' ')).toBe('confirm');
    expect(keyToIntent('Spacebar', 'Space')).toBe('confirm');
    expect(keyToIntent('Escape')).toBe('back');
    expect(keyToIntent('q')).toBeNull();
  });
});

describe('intentToCommand', () => {
  it('moves along the axis and adjusts across it', () => {
    expect(intentToCommand('down', 'vertical')).toEqual({ type: 'move', delta: 1 });
    expect(intentToCommand('left', 'vertical')).toEqual({ type: 'adjust', delta: -1 });
    expect(intentToCommand('right', 'horizontal')).toEqual({ type: 'move', delta: 1 });
    expect(intentToCommand('up', 'horizontal')).toEqual({ type: 'adjust', delta: 1 });
    expect(intentToCommand('confirm', 'vertical')).toEqual({ type: 'select' });
    expect(intentToCommand('back', 'horizontal')).toEqual({ type: 'back' });
  });
});

describe('moveIndex', () => {
  it('wraps or clamps', () => {
    expect(moveIndex(2, 1, { count: 3, wrap: true })).toBe(0);
    expect(moveIndex(0, -1, { count: 3, wrap: true })).toBe(2);
    expect(moveIndex(2, 1, { count: 3, wrap: false })).toBe(2);
  });
  it('skips disabled items', () => {
    const isDisabled = (i: number) => i === 1;
    expect(moveIndex(0, 1, { count: 3, wrap: true, isDisabled })).toBe(2);
    expect(moveIndex(2, -1, { count: 3, wrap: false, isDisabled })).toBe(0);
  });
  it('stays put when everything else is disabled', () => {
    expect(moveIndex(0, 1, { count: 3, wrap: true, isDisabled: (i) => i !== 0 })).toBe(0);
  });
  it('normalizes out-of-range and disabled indices', () => {
    expect(normalizeIndex(9, { count: 3, wrap: true })).toBe(2);
    expect(normalizeIndex(1, { count: 3, wrap: true, isDisabled: (i) => i === 1 })).toBe(2);
    expect(normalizeIndex(0, { count: 0, wrap: true })).toBe(0);
  });
});

describe('gamepad', () => {
  const pad = (pressed: number[], axes = [0, 0]) => ({
    buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.includes(i) })),
    axes,
  });

  it('reads the standard mapping', () => {
    const s = readPad(pad([0, 13], [-0.9, 0]));
    expect(s.confirm).toBe(true);
    expect(s.down).toBe(true);
    expect(s.left).toBe(true);
    expect(s.any).toBe(true);
    expect(readPad(pad([])).any).toBe(false);
  });

  it('emits edges and auto-repeats held directions', () => {
    const rep: RepeatState = { next: {} };
    const down = { ...EMPTY_PAD, down: true, any: true };
    expect(padEdges(EMPTY_PAD, down, 0, rep)).toEqual(['down', 'any']);
    expect(padEdges(down, down, REPEAT_DELAY - 1, rep)).toEqual([]);
    expect(padEdges(down, down, REPEAT_DELAY, rep)).toEqual(['down']);
    expect(padEdges(down, down, REPEAT_DELAY + REPEAT_RATE, rep)).toEqual(['down']);
    expect(padEdges(down, EMPTY_PAD, 2000, rep)).toEqual([]);
    expect(rep.next.down).toBeUndefined();
  });

  it('does not repeat buttons', () => {
    const rep: RepeatState = { next: {} };
    const a = { ...EMPTY_PAD, confirm: true, any: true };
    expect(padEdges(EMPTY_PAD, a, 0, rep)).toEqual(['confirm', 'any']);
    expect(padEdges(a, a, 5000, rep)).toEqual([]);
  });
});
