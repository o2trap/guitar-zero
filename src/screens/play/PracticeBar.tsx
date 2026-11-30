import { formatTime } from '../../ui/format';
import type { PracticeState } from './engine';
import { formatRate } from './rates';

/**
 * Compact practice controls: speed 50–100% and an A/B section loop. Web Audio
 * takes any 5% step (slider); YouTube only offers a few rates, so those are
 * buttons showing the real rate.
 */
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
  const { speed, loop, rates } = practice;
  const pct = Math.round(speed * 100);
  return (
    <div className="gz-practice" onPointerDown={(e) => e.stopPropagation()}>
      {rates ? (
        <div className="gz-practice__speed" role="radiogroup" aria-label="Speed">
          <span>
            Speed <strong>{formatRate(speed)}</strong>
          </span>
          <div className="gz-practice__rates">
            {rates.map((r) => (
              <button key={r} type="button" role="radio" aria-checked={r === speed} tabIndex={-1} className={`gz-chip ${r === speed ? 'is-on' : ''}`} onClick={() => onSpeed(r)}>
                {formatRate(r)}
              </button>
            ))}
          </div>
        </div>
      ) : (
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
      )}
      {rates && rates.length <= 1 && <p className="gz-practice__note">This video only plays at normal speed.</p>}
      {speed < 1 &&
        (practice.pitchPreserved ? (
          <p className="gz-practice__note">YouTube keeps the original pitch at slower speeds.</p>
        ) : (
          <p className="gz-practice__note">Slower speeds also lower the pitch for now — pitch-preserving practice is coming.</p>
        ))}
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
