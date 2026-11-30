import type { InstallKind } from './installPrompt';
import { Dialog } from './Dialog';
import { useInstallPrompt } from './useInstallPrompt';
import type { MenuItemProps } from './useMenuNav';

function ShareIcon() {
  return (
    <svg viewBox="0 0 32 32" className="gz-install__icon" aria-hidden="true">
      <rect x="7" y="12" width="18" height="16" rx="3" fill="none" stroke="currentColor" strokeWidth="2.2" />
      <path d="M16 3v16M10.5 8.5L16 3l5.5 5.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function AddIcon() {
  return (
    <svg viewBox="0 0 32 32" className="gz-install__icon" aria-hidden="true">
      <rect x="5" y="5" width="22" height="22" rx="5" fill="none" stroke="currentColor" strokeWidth="2.2" />
      <path d="M16 10v12M10 16h12" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg viewBox="0 0 32 32" className="gz-install__icon" aria-hidden="true">
      <path d="M7 17l6 6L25 9" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Step-by-step help for browsers without a native install prompt. */
export function InstallHelpDialog({ kind, onClose }: { kind: InstallKind; onClose: () => void }) {
  return (
    <Dialog title="Add to Home Screen" actions={[{ label: 'Got it', onSelect: onClose }]} onClose={onClose}>
      {kind === 'ios' ? (
        <ol className="gz-install__steps">
          <li>
            <ShareIcon />
            <span>
              Tap <strong>Share</strong> in Safari's toolbar
            </span>
          </li>
          <li>
            <AddIcon />
            <span>
              Choose <strong>Add to Home Screen</strong>
            </span>
          </li>
          <li>
            <CheckIcon />
            <span>
              Tap <strong>Add</strong> — then launch Guitar Zero from its icon
            </span>
          </li>
        </ol>
      ) : (
        <p>
          Open your browser menu and choose <strong>Install</strong> or <strong>Add to Home Screen</strong>. If you don't see it, your
          browser may not support installing web apps — Guitar Zero still works right here.
        </p>
      )}
      <p className="gz-muted">Installed, the game runs full-screen and your browser is less likely to clear your songs.</p>
    </Dialog>
  );
}

/**
 * "Install app" button. Pass `navProps` to make it an item of a parent menu
 * (the parent's onSelect should call `api.install()`); see MainMenu.
 */
export function InstallButton({ className = 'gz-btn', navProps }: { className?: string; navProps?: MenuItemProps }) {
  const api = useInstallPrompt();
  if (!api.visible) return null;
  return (
    <>
      <button className={className} {...navProps} onClick={navProps ? navProps.onClick : api.install}>
        Install app
      </button>
      {api.helpOpen && <InstallHelpDialog kind={api.kind} onClose={api.closeHelp} />}
    </>
  );
}
