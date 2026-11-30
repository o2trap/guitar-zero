import type { Difficulty } from '../types';

export const DIFFICULTIES: Difficulty[] = ['easy', 'medium', 'hard'];

export function DifficultyPicker({ value, onChange }: { value: Difficulty; onChange: (d: Difficulty) => void }) {
  return (
    <div className="gz-diff" role="radiogroup" aria-label="Difficulty">
      {DIFFICULTIES.map((d) => (
        <button
          key={d}
          type="button"
          tabIndex={-1}
          role="radio"
          aria-checked={d === value}
          className={`gz-diff__opt gz-diff__opt--${d} ${d === value ? 'is-on' : ''}`}
          onClick={() => onChange(d)}
        >
          {d}
        </button>
      ))}
      <span className="gz-diff__hint gz-only-keys" aria-hidden="true">
        ↑↓
      </span>
    </div>
  );
}
