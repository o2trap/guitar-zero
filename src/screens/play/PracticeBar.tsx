import type { PlayTrack } from '../../types';
import { formatTime } from '../../ui/format';
import type { PracticeState } from './engine';
import { formatRate } from './rates';

/**
 * Compact practice controls: speed 50–100%, an A/B section loop and (stage 4,
 * songs with a backing track) Backing: guitar removed / original. File songs
 * take any 5% step (slider); YouTube only offers a few rates, so those are
 * buttons showing the real rate.
 */
export function PracticeBar({
  practice,
  onSpeed,
  onA,
  onB,
  onToggleLoop,
  onClear,
  onTrack,
}: {
  practice: PracticeState;
  onSpeed: (v: number) => void;
  onA: () => void;
  onB: () => void;
  onToggleLoop: () => void;
  onClear: () => void;
  onTrack?: (t: PlayTrack) => void;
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
          <p className="gz-practice__note">{rates && !practice.track ? 'YouTube keeps' : 'Slower speeds keep'} the original pitch.</p>
        ) : (
          <p className="gz-practice__note">This browser can't keep the pitch at slower speeds, so it drops a little.</p>
        ))}
      {practice.track && onTrack && (
        <div className="gz-practice__track" role="radiogroup" aria-label="Backing">
          <span>Backing</span>
          {(['backing', 'original'] as const).map((t) => (
            <button key={t} type="button" role="radio" aria-checked={practice.track === t} tabIndex={-1} className={`gz-chip ${practice.track === t ? 'is-on' : ''}`} onClick={() => onTrack(t)}>
              {t === 'backing' ? 'Guitar removed' : 'Original'}
            </button>
          ))}
        </div>
      )}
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
      <p className="gz-practice__keys gz-only-keys">[ ] speed · 1 set A · 2 set B · L loop{practice.track ? ' · B backing' : ''}</p>
      {practice.practice && <p className="gz-practice__note">Practice run — best scores aren't saved.</p>}
    </div>
  );
}
