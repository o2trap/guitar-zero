import { useMemo } from 'react';
import { InstallHelpDialog } from '../ui/InstallButton';
import { Logo } from '../ui/Logo';
import { ScreenShell } from '../ui/ScreenShell';
import { useInstallPrompt } from '../ui/useInstallPrompt';
import { useMenuNav } from '../ui/useMenuNav';

interface Item {
  key: string;
  label: string;
  sub?: string;
  disabled?: boolean;
  secondary?: boolean;
  action?: () => void;
}

export function MainMenu({ onPlay, onSettings, onAbout, onBack }: { onPlay: () => void; onSettings: () => void; onAbout: () => void; onBack: () => void }) {
  const install = useInstallPrompt();
  const items = useMemo<Item[]>(() => {
    const list: Item[] = [
      { key: 'play', label: 'Play', sub: 'Pick a song from your device', action: onPlay },
      { key: 'tutorial', label: 'Tutorial', sub: 'Coming in stage 3', disabled: true },
      { key: 'settings', label: 'Settings', action: onSettings },
      { key: 'about', label: 'About', action: onAbout },
    ];
    if (install.visible) list.push({ key: 'install', label: 'Install app', sub: 'Add to Home Screen', secondary: true, action: install.install });
    return list;
  }, [onPlay, onSettings, onAbout, install.visible, install.install]);

  const nav = useMenuNav({
    count: items.length,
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
            className={`gz-item ${it.secondary ? 'gz-item--secondary' : ''}`}
            {...nav.itemProps(i)}
          >
            <span className="gz-item__label">{it.label}</span>
            {it.sub && <span className="gz-item__sub">{it.sub}</span>}
          </button>
        ))}
      </nav>
      {install.helpOpen && <InstallHelpDialog kind={install.kind} onClose={install.closeHelp} />}
    </ScreenShell>
  );
}
