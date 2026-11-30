import type { Judgement } from '../../types';
import type { ChangeCallout, StrumCallout } from './gameBridge';

export interface Pop {
  j: Judgement;
  strum: StrumCallout;
  change: ChangeCallout | null;
  id: number;
}

const CHANGE_CLASS: Record<ChangeCallout, string> = { 'CLEAN CHANGE!': 'clean', 'WRONG CHORD': 'wrong', 'MISSED CHANGE': 'missed' };

/** Strum judgement, plus the chord-change result when the strum was a change. */
export function JudgementPop({ pop }: { pop: Pop | null }) {
  if (!pop) return null;
  return (
    <div key={pop.id} className="gz-pop" aria-hidden="true">
      <span className={`gz-pop__strum gz-pop--${pop.j}`}>{pop.strum}</span>
      {pop.change && <span className={`gz-pop__change gz-pop__change--${CHANGE_CLASS[pop.change]}`}>{pop.change}</span>}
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

/** Big "ZERO MODE!" pop text when Zero Mode starts (`id` > 0 and changing per activation). */
export function ZeroPop({ id }: { id: number }) {
  if (!id) return null;
  return (
    <div key={id} className="gz-zeropop" role="status">
      <span className="gz-zeropop__text">ZERO MODE!</span>
      <span className="gz-zeropop__sub">Double points</span>
    </div>
  );
}
