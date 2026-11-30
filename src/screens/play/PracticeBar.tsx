import { formatTime } from '../../ui/format';
import type { PracticeState } from './engine';

/** Compact practice controls: speed 50–100% and an A/B section loop. */
export function PracticeBar({
  practice,
  onSpeed,
  onA,
  onB,
  onToggleLoop,
  onClear,
}: {
  practice: PracticeState;
  onSpeed: (v: number) => void;
  onA: () => void;
  onB: () => void;
  onToggleLoop: () => void;
  onClear: () => void;
}) {
  const { speed, loop } = practice;
  const pct = Math.round(speed * 100);
  return (
    <div className="gz-practice" onPointerDown={(e) => e.stopPropagation()}>
      <label className="gz-practice__speed">
        <span>
          Speed <strong>{pct}%</strong>
        </span>
        <input
          className="gz-range"
          type="range"
          min={50}
          max={100}
          step={5}
          value={pct}
          tabIndex={-1}
          onChange={(e) => onSpeed(Number(e.target.value) / 100)}
          style={{ ['--fill' as string]: `${(pct - 50) * 2}%` }}
        />
      </label>
      {speed < 1 && <p className="gz-practice__note">Slower speeds also lower the pitch for now — pitch-preserving practice is coming.</p>}
      <div className="gz-practice__loop">
        <button type="button" tabIndex={-1} className="gz-chip" onClick={onA}>
          A {loop.a !== null ? formatTime(loop.a) : '—'}
        </button>
        <button type="button" tabIndex={-1} className="gz-chip" onClick={onB}>
          B {loop.b !== null ? formatTime(loop.b) : '—'}
        </button>
        <button type="button" tabIndex={-1} className={`gz-chip ${loop.on ? 'is-on' : ''}`} onClick={onToggleLoop} disabled={loop.a === null || loop.b === null}>
          Loop {loop.on ? 'on' : 'off'}
        </button>
        <button type="button" tabIndex={-1} className="gz-chip" onClick={onClear}>
          Clear
        </button>
      </div>
      <p className="gz-practice__keys gz-only-keys">[ ] speed · 1 set A · 2 set B · L loop</p>
      {practice.practice && <p className="gz-practice__note">Practice run — best scores aren't saved.</p>}
    </div>
  );
}
