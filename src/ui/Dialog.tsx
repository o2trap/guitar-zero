import { useId, type ReactNode } from 'react';
import { useMenuNav } from './useMenuNav';

export interface DialogAction {
  label: string;
  onSelect: () => void;
  variant?: 'primary' | 'danger' | 'ghost';
}

/**
 * Neon modal with a navigable row of actions (keyboard / gamepad / pointer).
 * The screen underneath must disable its own menu while this is open.
 */
export function Dialog({
  title,
  children,
  actions,
  onClose,
  initialIndex = 0,
}: {
  title: string;
  children?: ReactNode;
  actions: DialogAction[];
  onClose: () => void;
  initialIndex?: number;
}) {
  const titleId = useId();
  const nav = useMenuNav({
    count: actions.length,
    orientation: 'horizontal',
    initialIndex,
    onSelect: (i) => actions[i].onSelect(),
    onBack: onClose,
  });
  return (
    <div className="gz-modal" role="presentation" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="gz-modal__panel" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <h2 id={titleId} className="gz-modal__title">
          {title}
        </h2>
        <div className="gz-modal__body">{children}</div>
        <div className="gz-modal__actions">
          {actions.map((a, i) => (
            <button key={a.label} className={`gz-btn gz-btn--${a.variant ?? 'primary'}`} {...nav.itemProps(i)}>
              {a.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
