import type { ReactNode } from 'react';
import { sfx } from '../audio/sfx';

/** Standard screen frame: heading, content, and a controls hint footer. */
export function ScreenShell({
  title,
  children,
  hint = '↑↓ move · Enter select · Esc back',
  className = '',
  onBack,
}: {
  title?: ReactNode;
  children: ReactNode;
  hint?: string;
  className?: string;
  onBack?: () => void;
}) {
  return (
    <main className={`gz-screen ${className}`}>
      {(title || onBack) && (
        <header className="gz-screen__head">
          {onBack && (
            <button className="gz-back" onClick={() => {
                sfx.play('back');
                onBack();
              }}
              aria-label="Back" tabIndex={-1}>
              ‹
            </button>
          )}
          {typeof title === 'string' ? <h1 className="gz-heading">{title}</h1> : title}
        </header>
      )}
      <div className="gz-screen__body">{children}</div>
      {hint && (
        <footer className="gz-hint" aria-hidden="true">
          {hint}
        </footer>
      )}
    </main>
  );
}
