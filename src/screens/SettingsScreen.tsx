import { Fragment, useMemo, useState } from 'react';
import { sfx } from '../audio/sfx';
import { deleteAllSongs } from '../storage/db';
import { requestPersistence } from '../storage/persist';
import type { Difficulty, Settings } from '../types';
import { AdjustRow, RowRange } from '../ui/AdjustRow';
import { Dialog } from '../ui/Dialog';
import { signed } from '../ui/format';
import { InstallHelpDialog } from '../ui/InstallButton';
import { ScreenShell } from '../ui/ScreenShell';
import { useSettings } from '../ui/SettingsContext';
import { useInstallPrompt } from '../ui/useInstallPrompt';
import { useMenuNav, type MenuItemProps } from '../ui/useMenuNav';
import { StoragePanel } from './StoragePanel';
import { useStorageInfo } from './useStorageInfo';

const DIFFS: Difficulty[] = ['easy', 'medium', 'hard'];
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

type Row =
  | { kind: 'toggle'; key: 'reducedMotion' | 'colorBlind'; label: string; hint: string }
  | { kind: 'range'; key: 'effectsVolume' | 'musicVolume' | 'latencyOffsetMs'; label: string; min: number; max: number; step: number; fmt: (v: number) => string }
  | { kind: 'difficulty'; label: string }
  | { kind: 'action'; id: 'persist' | 'deleteAll' | 'install' | 'back'; label: string; danger?: boolean };

export function SettingsScreen({ onBack }: { onBack: () => void }) {
  const { settings, update } = useSettings();
  const [storage, refreshStorage] = useStorageInfo();
  const install = useInstallPrompt();
  const [confirmDelete, setConfirmDelete] = useState(false);

  const rows = useMemo<Row[]>(() => {
    const r: Row[] = [
      { kind: 'toggle', key: 'reducedMotion', label: 'Reduced motion', hint: 'Calmer menus, no shake or flashing' },
      { kind: 'toggle', key: 'colorBlind', label: 'Colour-blind palette', hint: 'Chord colours safe for all colour vision' },
      { kind: 'range', key: 'effectsVolume', label: 'Effects volume', min: 0, max: 1, step: 0.05, fmt: (v) => `${Math.round(v * 100)}%` },
      { kind: 'range', key: 'musicVolume', label: 'Music volume', min: 0, max: 1, step: 0.05, fmt: (v) => `${Math.round(v * 100)}%` },
      { kind: 'range', key: 'latencyOffsetMs', label: 'Latency offset', min: -200, max: 200, step: 5, fmt: (v) => `${signed(v)} ms` },
      { kind: 'difficulty', label: 'Default difficulty' },
    ];
    if (!storage.persisted) r.push({ kind: 'action', id: 'persist', label: 'Ask browser to keep my songs' });
    r.push({ kind: 'action', id: 'deleteAll', label: 'Delete all songs', danger: true });
    if (install.visible) r.push({ kind: 'action', id: 'install', label: 'Install app' });
    r.push({ kind: 'action', id: 'back', label: 'Back' });
    return r;
  }, [storage.persisted, install.visible]);

  const adjust = (row: Row, delta: -1 | 1) => {
    if (row.kind === 'toggle') {
      update({ [row.key]: !settings[row.key] } as Partial<Settings>);
      sfx.play('click');
    } else if (row.kind === 'range') {
      const v = Math.min(row.max, Math.max(row.min, Math.round((settings[row.key] + delta * row.step) / row.step) * row.step));
      update({ [row.key]: Number(v.toFixed(2)) } as Partial<Settings>);
      if (row.key === 'effectsVolume') sfx.setVolume(v);
      sfx.play('click');
    } else if (row.kind === 'difficulty') {
      const i = (DIFFS.indexOf(settings.difficulty) + delta + DIFFS.length) % DIFFS.length;
      update({ difficulty: DIFFS[i] });
      sfx.play('click');
    }
  };

  const select = (i: number) => {
    const row = rows[i];
    if (row.kind === 'toggle' || row.kind === 'difficulty') adjust(row, 1);
    else if (row.kind === 'action') {
      if (row.id === 'back') onBack();
      else if (row.id === 'deleteAll') setConfirmDelete(true);
      else if (row.id === 'install') install.install();
      else if (row.id === 'persist') void requestPersistence().then(refreshStorage);
    }
  };

  const firstStorage = rows.findIndex((r) => r.kind === 'action' && (r.id === 'persist' || r.id === 'deleteAll'));

  const nav = useMenuNav({
    count: rows.length,
    enabled: !confirmDelete && !install.helpOpen,
    isDisabled: (i) => {
      const r = rows[i];
      return r?.kind === 'action' && r.id === 'deleteAll' && storage.songs === 0;
    },
    onSelect: select,
    onAdjust: (i, d) => adjust(rows[i], d),
    onBack,
  });

  return (
    <ScreenShell title="Settings" onBack={onBack} hint="↑↓ move · ←→ change · Enter toggle · Esc back">
      <div className="gz-panel gz-settings">
        <h2 className="gz-subheading">Gameplay</h2>
        {rows.map((row, i) => (
          <Fragment key={rowKey(row)}>
            {i === firstStorage && (
              <>
                <h2 className="gz-subheading">Storage</h2>
                <StoragePanel info={storage} />
              </>
            )}
            <SettingsRow row={row} settings={settings} navProps={nav.itemProps(i)} onAdjust={(d) => adjust(row, d)} onSet={update} />
          </Fragment>
        ))}
      </div>
      {confirmDelete && (
        <Dialog
          title="Delete all songs?"
          onClose={() => setConfirmDelete(false)}
          actions={[
            { label: 'Cancel', variant: 'ghost', onSelect: () => setConfirmDelete(false) },
            {
              label: 'Delete all',
              variant: 'danger',
              onSelect: () => {
                setConfirmDelete(false);
                void deleteAllSongs().then(refreshStorage);
              },
            },
          ]}
        >
          <p>This removes every song, chart and best score from this device. You'll need the original files to add them again.</p>
        </Dialog>
      )}
      {install.helpOpen && <InstallHelpDialog kind={install.kind} onClose={install.closeHelp} />}
    </ScreenShell>
  );
}

function rowKey(r: Row): string {
  return r.kind === 'action' ? r.id : r.kind === 'difficulty' ? 'difficulty' : r.key;
}

function SettingsRow({
  row,
  settings,
  navProps,
  onAdjust,
  onSet,
}: {
  row: Row;
  settings: Settings;
  navProps: MenuItemProps;
  onAdjust: (d: -1 | 1) => void;
  onSet: (p: Partial<Settings>) => void;
}) {
  if (row.kind === 'toggle') {
    const on = settings[row.key];
    return (
      <button className="gz-row-item gz-toggle" role="switch" aria-checked={on} {...navProps}>
        <span className="gz-row-item__label">
          {row.label}
          <small>{row.hint}</small>
        </span>
        <span className={`gz-pill ${on ? 'gz-pill--on' : ''}`}>{on ? 'ON' : 'OFF'}</span>
      </button>
    );
  }
  if (row.kind === 'range') {
    const v = settings[row.key];
    return (
      <AdjustRow label={row.label} valueText={row.fmt(v)} navProps={navProps} onAdjust={onAdjust} slider={{ min: row.min, max: row.max, now: v }}>
        <RowRange label={row.label} min={row.min} max={row.max} step={row.step} value={v} onChange={(nv) => onSet({ [row.key]: nv } as Partial<Settings>)} />
      </AdjustRow>
    );
  }
  if (row.kind === 'difficulty') {
    return <AdjustRow label={row.label} valueText={cap(settings.difficulty)} navProps={navProps} onAdjust={onAdjust} />;
  }
  return (
    <button className={`gz-row-item gz-row-item--action ${row.danger ? 'gz-row-item--danger' : ''}`} {...navProps}>
      <span className="gz-row-item__label">{row.label}</span>
    </button>
  );
}
