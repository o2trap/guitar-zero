import { AdjustRow } from '../../ui/AdjustRow';
import { useMenuNav } from '../../ui/useMenuNav';
import type { PracticeState } from './engine';
import { formatRate, stepRate } from './rates';

/** Resume / Restart / Speed / Loop / [Fix chords] / Quit. Escape or B resumes. */
export function PauseMenu({
  practice,
  title,
  onResume,
  onRestart,
  onQuit,
  onSpeed,
  onToggleLoop,
  onFixChords,
}: {
  practice: PracticeState;
  title: string;
  onResume: () => void;
  onRestart: () => void;
  onQuit: () => void;
  onSpeed: (v: number) => void;
  onToggleLoop: () => void;
  /** Open the chord editor at the current song time (omitted: no such item, e.g. the tutorial). */
  onFixChords?: () => void;
}) {
  const hasLoop = practice.loop.a !== null && practice.loop.b !== null;
  const actions = [onResume, onRestart, () => undefined, onToggleLoop, ...(onFixChords ? [onFixChords] : []), onQuit];
  const nav = useMenuNav({
    count: actions.length,
    isDisabled: (i) => i === 3 && !hasLoop,
    onSelect: (i) => actions[i](),
    onAdjust: (i, d) => {
      if (i === 2) onSpeed(stepRate(practice.speed, d, practice.rates));
      if (i === 3) onToggleLoop();
    },
    onBack: onResume,
  });
  return (
    <div className="gz-modal gz-pause" role="dialog" aria-modal="true" aria-label="Paused">
      <div className="gz-modal__panel">
        <h2 className="gz-modal__title">Paused</h2>
        <p className="gz-muted gz-pause__song">{title}</p>
        <div className="gz-menu gz-menu--compact">
          <button className="gz-item" {...nav.itemProps(0)}>
            <span className="gz-item__label">Resume</span>
          </button>
          <button className="gz-item" {...nav.itemProps(1)}>
            <span className="gz-item__label">Restart</span>
          </button>
          <AdjustRow label="Speed" valueText={formatRate(practice.speed)} navProps={nav.itemProps(2)} onAdjust={(d) => onSpeed(stepRate(practice.speed, d, practice.rates))} />
          <button className="gz-item" {...nav.itemProps(3)}>
            <span className="gz-item__label">Section loop: {hasLoop ? (practice.loop.on ? 'On' : 'Off') : 'set A/B while playing'}</span>
          </button>
          {onFixChords && (
            <button className="gz-item" {...nav.itemProps(4)}>
              <span className="gz-item__label">Fix chords</span>
              <span className="gz-item__sub">Opens the editor at this spot · the song restarts after</span>
            </button>
          )}
          <button className="gz-item gz-item--secondary" {...nav.itemProps(actions.length - 1)}>
            <span className="gz-item__label">Quit to song select</span>
          </button>
        </div>
      </div>
    </div>
  );
}
