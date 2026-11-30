import type { ReactNode } from 'react';
import { useMenuNav } from '../../ui/useMenuNav';
import type { MicStatus } from '../play/micBridge';
import { micErrorHelp, type MicErrorCode } from '../play/micHelp';

export interface StepAction {
  label: string;
  onSelect: () => void;
  variant?: 'primary' | 'ghost' | 'danger';
  disabled?: boolean;
}

/** A step's row of buttons: keyboard / gamepad / pointer via useMenuNav. Esc = `onBack`. */
export function StepActions({ actions, onBack, enabled = true }: { actions: StepAction[]; onBack?: () => void; enabled?: boolean }) {
  const nav = useMenuNav({
    count: actions.length,
    orientation: 'horizontal',
    enabled,
    isDisabled: (i) => !!actions[i]?.disabled,
    onSelect: (i) => actions[i].onSelect(),
    onBack,
  });
  return (
    <div className="gz-row gz-tut__actions">
      {actions.map((a, i) => (
        <button key={a.label} className={`gz-btn ${a.variant && a.variant !== 'primary' ? `gz-btn--${a.variant}` : ''}`} {...nav.itemProps(i)}>
          {a.label}
        </button>
      ))}
    </div>
  );
}

export function StepTitle({ kicker, children }: { kicker?: string; children: ReactNode }) {
  return (
    <header className="gz-tut__title">
      {kicker && <p className="gz-tut__kicker">{kicker}</p>}
      <h2 className="gz-tut__heading">{children}</h2>
    </header>
  );
}

/** "Stay quiet…" while the mic learns the noise floor; "Reconnecting…" after a device drop. */
export function MicStatusNote({ status }: { status: MicStatus | null }) {
  if (status === 'learning') return <p className="gz-tut__quiet gz-pulse" role="status">Stay quiet a moment — measuring the room noise…</p>;
  if (status === 'reconnecting') return <p className="gz-warn" role="status">Mic disconnected — reconnecting…</p>;
  if (status === 'ended') return <p className="gz-warn" role="status">The mic stopped. Check it's plugged in, then try again.</p>;
  return null;
}

/** MicError explanation with how to fix it. */
export function MicErrorHelp({ code }: { code: MicErrorCode }) {
  const help = micErrorHelp(code);
  return (
    <div className="gz-tut__error" role="alert">
      <p className="gz-warn gz-tut__error-title">{help.title}</p>
      <p>{help.body}</p>
      {help.steps.length > 0 && (
        <ul className="gz-help-steps">
          {help.steps.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
