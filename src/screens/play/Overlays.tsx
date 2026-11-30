import type { Judgement } from '../../types';
import type { ChangeResult } from './gameBridge';

const TEXT: Record<Judgement, string> = { perfect: 'PERFECT', good: 'GOOD', miss: 'MISS' };
const CHANGE_TEXT: Record<ChangeResult, string> = { clean: 'CLEAN CHANGE!', wrong: 'WRONG CHORD', missed: 'MISSED CHANGE' };

export interface Pop {
  j: Judgement;
  change?: ChangeResult;
  id: number;
}

/** Strum judgement, plus the chord-change result when the strum was a change. */
export function JudgementPop({ pop }: { pop: Pop | null }) {
  if (!pop) return null;
  return (
    <div key={pop.id} className="gz-pop" aria-hidden="true">
      <span className={`gz-pop__strum gz-pop--${pop.j}`}>{TEXT[pop.j]}</span>
      {pop.change && <span className={`gz-pop__change gz-pop__change--${pop.change}`}>{CHANGE_TEXT[pop.change]}</span>}
    </div>
  );
}

export function Countdown({ value }: { value: 3 | 2 | 1 | 0 | null }) {
  if (value === null) return null;
  return (
    <div key={value} className={`gz-countdown ${value === 0 ? 'gz-countdown--go' : ''}`} role="status">
      {value === 0 ? 'GO!' : value}
    </div>
  );
}
