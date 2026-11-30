import type { Judgement } from '../../types';

const TEXT: Record<Judgement, string> = { perfect: 'PERFECT', good: 'GOOD', miss: 'MISS' };

export function JudgementPop({ pop }: { pop: { j: Judgement; id: number } | null }) {
  if (!pop) return null;
  return (
    <div key={pop.id} className={`gz-pop gz-pop--${pop.j}`} aria-hidden="true">
      {TEXT[pop.j]}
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
