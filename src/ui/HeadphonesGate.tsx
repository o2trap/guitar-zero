import { Dialog } from './Dialog';

/** Neon headphones glyph (inline SVG, no assets). */
export function HeadphonesIcon({ className = '' }: { className?: string }) {
  return (
    <svg className={`gz-headphones ${className}`} viewBox="0 0 64 64" aria-hidden="true">
      <path d="M10 38v-6a22 22 0 0 1 44 0v6" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
      <rect x="6" y="36" width="12" height="20" rx="5" fill="none" stroke="currentColor" strokeWidth="4" />
      <rect x="46" y="36" width="12" height="20" rx="5" fill="none" stroke="currentColor" strokeWidth="4" />
    </svg>
  );
}

/** Why mic mode needs headphones — shared by the gate dialog and the tutorial. */
export function HeadphonesWhy() {
  return (
    <p className="gz-muted gz-small">
      Through speakers, the mic hears the backing track as well as you, and can't tell your strums from the recording: chords and timing get scored
      wrong. With headphones it only hears your guitar.
    </p>
  );
}

/**
 * Asked before mic play once per app session (Settings.headphonesConfirmed is
 * never restored from storage).
 */
export function HeadphonesGate({ onConfirm, onTap, onBack }: { onConfirm: () => void; onTap?: () => void; onBack: () => void }) {
  return (
    <Dialog
      title="Put on headphones"
      onClose={onBack}
      actions={[
        { label: "I'm wearing them", onSelect: onConfirm },
        ...(onTap ? [{ label: 'Play with tap', variant: 'ghost' as const, onSelect: onTap }] : []),
      ]}
    >
      <div className="gz-gate">
        <HeadphonesIcon />
        <p className="gz-gate__lead">The game hears your guitar, not the song.</p>
      </div>
      <HeadphonesWhy />
    </Dialog>
  );
}
