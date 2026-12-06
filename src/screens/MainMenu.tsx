import { useMemo } from 'react';
import { InstallHelpDialog } from '../ui/InstallButton';
import { Logo } from '../ui/Logo';
import { ScreenShell } from '../ui/ScreenShell';
import { useInstallPrompt } from '../ui/useInstallPrompt';
import { useMenuNav } from '../ui/useMenuNav';
import { usePlayerProgress } from '../progression/useProgress';
import { levelForXp, titleForLevel } from '../progression/xp';

interface Item {
  key: string;
  label: string;
  sub?: string;
  disabled?: boolean;
  secondary?: boolean;
  /** Pulsing "Start here" badge (first launch: tutorial not done yet). */
  badge?: string;
  action?: () => void;
}

export function MainMenu({
  onPlay,
  onTutorial,
  highlightTutorial = false,
  onSettings,
  onProfile,
  onAbout,
  onBack,
}: {
  onPlay: () => void;
  onTutorial: () => void;
  highlightTutorial?: boolean;
  onSettings: () => void;
  /** Stage 5: player profile (level, achievements, themes). */
  onProfile?: () => void;
  onAbout: () => void;
  onBack: () => void;
}) {
  const install = useInstallPrompt();
  const progress = usePlayerProgress();
  const level = progress ? levelForXp(progress.xp) : null;
  const profileSub = level !== null ? `Level ${level} · ${titleForLevel(level)}` : 'Level, achievements, themes';
  const items = useMemo<Item[]>(() => {
    const list: Item[] = [
      { key: 'play', label: 'Play', sub: 'Pick a song from your device', action: onPlay },
      {
        key: 'tutorial',
        label: 'Tutorial',
        sub: 'Headphones, mic, timing calibration, chords, first song',
        badge: highlightTutorial ? 'Start here' : undefined,
        action: onTutorial,
      },
      ...(onProfile ? [{ key: 'profile', label: 'Profile', sub: profileSub, action: onProfile }] : []),
      { key: 'settings', label: 'Settings', action: onSettings },
      { key: 'about', label: 'About', action: onAbout },
    ];
    if (install.visible) list.push({ key: 'install', label: 'Install app', sub: 'Add to Home Screen', secondary: true, action: install.install });
    return list;
  }, [onPlay, onTutorial, highlightTutorial, onSettings, onProfile, profileSub, onAbout, install.visible, install.install]);

  const nav = useMenuNav({
    count: items.length,
    initialIndex: highlightTutorial ? 1 : 0,
    enabled: !install.helpOpen,
    isDisabled: (i) => !!items[i]?.disabled,
    onSelect: (i) => items[i].action?.(),
    onBack,
  });

  return (
    <ScreenShell className="gz-menu-screen" title={<Logo size="small" />}>
      <nav className="gz-menu" aria-label="Main menu">
        {items.map((it, i) => (
          <button
            key={it.key}
            className={`gz-item ${it.secondary ? 'gz-item--secondary' : ''} ${it.badge ? 'gz-item--highlight' : ''}`}
            {...nav.itemProps(i)}
          >
            {it.badge && <span className="gz-badge">{it.badge}</span>}
            <span className="gz-item__label">{it.label}</span>
            {it.sub && <span className="gz-item__sub">{it.sub}</span>}
          </button>
        ))}
      </nav>
      {install.helpOpen && <InstallHelpDialog kind={install.kind} onClose={install.closeHelp} />}
    </ScreenShell>
  );
}
