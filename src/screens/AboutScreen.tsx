import { Logo } from '../ui/Logo';
import { ScreenShell } from '../ui/ScreenShell';
import { useMenuNav } from '../ui/useMenuNav';

const SOURCE_URL = 'https://github.com/o2trap/guitar-zero';

const CREDITS: [string, string][] = [
  ['React', 'MIT'],
  ['Three.js', 'MIT'],
  ['Essentia.js (audio analysis)', 'AGPL-3.0'],
  ['idb', 'ISC'],
  ['Orbitron typeface — Matt McInerney', 'SIL OFL 1.1'],
  ['Exo 2 typeface — Natanael Gama', 'SIL OFL 1.1'],
  ['Sound effects — synthesised live in your browser', 'Original'],
  ['YouTube embed — Google service, loaded only for YouTube songs', 'Google ToS'],
  ['Logo & art — Guitar Zero contributors', 'AGPL-3.0'],
];

export function AboutScreen({ onBack }: { onBack: () => void }) {
  const nav = useMenuNav({
    count: 2,
    orientation: 'horizontal',
    onSelect: (i) => (i === 0 ? window.open(SOURCE_URL, '_blank', 'noopener') : onBack()),
    onBack,
  });
  return (
    <ScreenShell title="About" onBack={onBack} hint="←→ move · Enter select · Esc back">
      <div className="gz-panel gz-about">
        <Logo size="small" />
        <p>
          Guitar Zero is a free rhythm game that turns <em>your own</em> music into chord charts so you can learn to play along. Everything —
          analysis, storage, playback — happens on your device. Nothing is uploaded.
        </p>
        <p>
          Licensed under the <strong>GNU Affero General Public License v3.0 or later</strong>. You're free to use, study, share and improve it;
          if you run a modified version for others, share your source too.
        </p>
        <h2 className="gz-subheading">Credits</h2>
        <ul className="gz-credits">
          {CREDITS.map(([what, lic]) => (
            <li key={what}>
              <span>{what}</span>
              <span className="gz-credits__lic">{lic}</span>
            </li>
          ))}
        </ul>
        <div className="gz-row">
          <a className="gz-btn" href={SOURCE_URL} target="_blank" rel="noopener noreferrer" {...nav.itemProps(0)} onClick={(e) => e.stopPropagation()}>
            Source code
          </a>
          <button className="gz-btn gz-btn--ghost" {...nav.itemProps(1)}>
            Back
          </button>
        </div>
      </div>
    </ScreenShell>
  );
}
