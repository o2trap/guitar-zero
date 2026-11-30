/**
 * Tutorial flow (pure reducer). Mic players get every step; tap players skip
 * the mic check and the chord check. "Only" runs one step and finishes
 * (Settings → Re-run calibration).
 */
import type { InputMode, Settings } from '../../types';

export type StepId = 'welcome' | 'mic' | 'calibrate' | 'chords' | 'practice' | 'done';

export const MIC_STEPS: readonly StepId[] = ['welcome', 'mic', 'calibrate', 'chords', 'practice', 'done'];
export const TAP_STEPS: readonly StepId[] = ['welcome', 'calibrate', 'practice', 'done'];

export const STEP_LABELS: Record<StepId, string> = {
  welcome: 'Headphones',
  mic: 'Microphone',
  calibrate: 'Calibration',
  chords: 'Chord check',
  practice: 'Practice song',
  done: 'Done',
};

export interface TutorialState {
  mode: InputMode;
  steps: readonly StepId[];
  index: number;
  /** Single-step run: finishing that step finishes the tutorial. */
  only: boolean;
  finished: boolean;
}

export type TutorialAction =
  | { type: 'next' }
  | { type: 'back' }
  /** Leave the current step without completing it (same as next, kept apart for clarity / analytics-free logs). */
  | { type: 'skip' }
  | { type: 'setMode'; mode: InputMode }
  | { type: 'goto'; step: StepId };

export function stepsFor(mode: InputMode): readonly StepId[] {
  return mode === 'mic' ? MIC_STEPS : TAP_STEPS;
}

export function initialTutorial(opts: { mode: InputMode; startAt?: StepId; only?: boolean }): TutorialState {
  const only = !!opts.only && !!opts.startAt;
  if (only) return { mode: opts.mode, steps: [opts.startAt!], index: 0, only, finished: false };
  const steps = stepsFor(opts.mode);
  const i = opts.startAt ? steps.indexOf(opts.startAt) : 0;
  return { mode: opts.mode, steps, index: Math.max(0, i), only: false, finished: false };
}

export function currentStep(s: TutorialState): StepId {
  return s.steps[Math.min(s.index, s.steps.length - 1)];
}

/** Where the step sits in the ORDER of the full flow, used to map a step onto another mode's list. */
const ORDER: readonly StepId[] = MIC_STEPS;

export function tutorialReducer(s: TutorialState, a: TutorialAction): TutorialState {
  if (s.finished) return s;
  switch (a.type) {
    case 'next':
    case 'skip':
      if (s.index >= s.steps.length - 1) return { ...s, finished: true };
      return { ...s, index: s.index + 1 };
    case 'back':
      return s.index > 0 ? { ...s, index: s.index - 1 } : s;
    case 'goto': {
      const i = s.steps.indexOf(a.step);
      return i >= 0 ? { ...s, index: i } : s;
    }
    case 'setMode': {
      if (a.mode === s.mode) return s;
      if (s.only) return { ...s, mode: a.mode };
      const steps = stepsFor(a.mode);
      const cur = ORDER.indexOf(currentStep(s));
      // Stay on the same step if the new flow has it, else move to the next one it has.
      let i = steps.findIndex((st) => ORDER.indexOf(st) >= cur);
      if (i < 0) i = steps.length - 1;
      return { ...s, mode: a.mode, steps, index: i };
    }
  }
}

/** Settings patch for switching input mode: the calibration was for the other input, so it no longer counts. */
export function inputModePatch(prev: Pick<Settings, 'inputMode'>, mode: InputMode): Partial<Settings> {
  return prev.inputMode === mode ? {} : { inputMode: mode, calibrated: false };
}
