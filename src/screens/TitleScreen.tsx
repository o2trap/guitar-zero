import { useEffect, useRef } from 'react';
import { sfx, unlockAudio } from '../audio/sfx';
import { subscribePad } from '../ui/gamepad';
import { Logo } from '../ui/Logo';

const IGNORED = new Set(['Shift', 'Control', 'Alt', 'Meta', 'Tab', 'CapsLock']);

/** Animated logo + pulsing PRESS START (any key, tap/click or gamepad button). */
export function TitleScreen({ onStart }: { onStart: () => void }) {
  const started = useRef(false);
  const onStartRef = useRef(onStart);
  onStartRef.current = onStart;

  useEffect(() => {
    const go = () => {
      if (started.current) return;
      started.current = true;
      unlockAudio();
      sfx.play('go');
      onStartRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (IGNORED.has(e.key) || e.repeat) return;
      e.preventDefault();
      go();
    };
    // `click` (not pointerdown) so the tap can't fall through to the next screen.
    window.addEventListener('keydown', onKey);
    window.addEventListener('click', go);
    const unsub = subscribePad((i) => {
      if (i === 'any') go();
    });
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('click', go);
      unsub();
    };
  }, []);

  return (
    <main className="gz-screen gz-title">
      <div className="gz-title__logo">
        <Logo size="hero" />
        <p className="gz-title__tag">Learn guitar chords from your own songs</p>
      </div>
      <p className="gz-title__start" aria-live="polite">
        <span className="gz-only-pointer">Tap to start</span>
        <span className="gz-only-keys">Press start</span>
      </p>
      <p className="gz-title__foot">Free &amp; open source · runs entirely in your browser</p>
    </main>
  );
}
