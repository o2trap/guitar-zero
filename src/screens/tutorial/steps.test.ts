import { describe, expect, it } from 'vitest';
import { currentStep, initialTutorial, inputModePatch, MIC_STEPS, TAP_STEPS, tutorialReducer, type TutorialAction, type TutorialState } from './steps';

const run = (s: TutorialState, ...actions: TutorialAction[]) => actions.reduce(tutorialReducer, s);

describe('tutorial step reducer', () => {
  it('mic flow walks every step, then finishes', () => {
    let s = initialTutorial({ mode: 'mic' });
    expect(s.steps).toEqual(MIC_STEPS);
    const seen = [currentStep(s)];
    for (let i = 0; i < MIC_STEPS.length - 1; i++) {
      s = tutorialReducer(s, { type: 'next' });
      seen.push(currentStep(s));
    }
    expect(seen).toEqual(['welcome', 'mic', 'calibrate', 'chords', 'practice', 'done']);
    expect(s.finished).toBe(false);
    s = tutorialReducer(s, { type: 'next' });
    expect(s.finished).toBe(true);
    expect(tutorialReducer(s, { type: 'back' })).toBe(s); // finished is final
  });

  it('tap flow skips the mic and chord checks', () => {
    const s = run(initialTutorial({ mode: 'tap' }), { type: 'next' });
    expect(s.steps).toEqual(TAP_STEPS);
    expect(currentStep(s)).toBe('calibrate');
    expect(currentStep(run(s, { type: 'skip' }))).toBe('practice');
  });

  it('switching mode keeps the current step, or moves to the next one the new flow has', () => {
    const atWelcome = initialTutorial({ mode: 'tap' });
    const s1 = run(atWelcome, { type: 'setMode', mode: 'mic' }, { type: 'next' });
    expect(currentStep(s1)).toBe('mic');
    const atMic = run(initialTutorial({ mode: 'mic' }), { type: 'next' });
    const s2 = run(atMic, { type: 'setMode', mode: 'tap' });
    expect(currentStep(s2)).toBe('calibrate');
    expect(s2.mode).toBe('tap');
    const atChords = initialTutorial({ mode: 'mic', startAt: 'chords' });
    expect(currentStep(run(atChords, { type: 'setMode', mode: 'tap' }))).toBe('practice');
    expect(run(atChords, { type: 'setMode', mode: 'mic' })).toBe(atChords);
  });

  it('back stops at the first step; goto jumps to a step in the flow', () => {
    const s = initialTutorial({ mode: 'mic' });
    expect(run(s, { type: 'back' })).toBe(s);
    expect(currentStep(run(s, { type: 'goto', step: 'practice' }))).toBe('practice');
    expect(run(initialTutorial({ mode: 'tap' }), { type: 'goto', step: 'chords' }).index).toBe(0);
  });

  it('startAt resumes mid-flow (results → done); only runs a single step', () => {
    expect(currentStep(initialTutorial({ mode: 'mic', startAt: 'done' }))).toBe('done');
    const only = initialTutorial({ mode: 'mic', startAt: 'calibrate', only: true });
    expect(only.steps).toEqual(['calibrate']);
    expect(run(only, { type: 'next' }).finished).toBe(true);
    expect(run(only, { type: 'setMode', mode: 'tap' }).steps).toEqual(['calibrate']);
    // `only` without a step makes no sense: full flow.
    expect(initialTutorial({ mode: 'tap', only: true }).only).toBe(false);
  });

  it('switching input mode clears the calibration flag', () => {
    expect(inputModePatch({ inputMode: 'tap' }, 'mic')).toEqual({ inputMode: 'mic', calibrated: false });
    expect(inputModePatch({ inputMode: 'mic' }, 'mic')).toEqual({});
  });
});
