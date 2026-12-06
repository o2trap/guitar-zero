import { Fragment, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { sfx } from '../audio/sfx';
import { deleteAllSongs } from '../storage/db';
import { deleteAllBackings } from '../storage/stems';
import { requestPersistence } from '../storage/persist';
import { formatEstimate } from '../storage/reanalysis';
import type { ReanalysePlan } from '../storage/reanalysisQueue';
import { reanalysisQueue } from '../storage/reanalysisService';
import { DIFFICULTIES, DIFFICULTY_LABELS, type Settings } from '../types';
import { AdjustRow, RowRange } from '../ui/AdjustRow';
import { Dialog } from '../ui/Dialog';
import { formatBytes, signed } from '../ui/format';
import { InstallHelpDialog } from '../ui/InstallButton';
import { ScreenShell } from '../ui/ScreenShell';
import { useSettings } from '../ui/SettingsContext';
import { useInstallPrompt } from '../ui/useInstallPrompt';
import { useMenuNav, type MenuItemProps } from '../ui/useMenuNav';
import { LevelMeter } from './play/LevelMeter';
import { micErrorHelp } from './play/micHelp';
import { useAudioInputs, useMic, useMicPermissionGranted } from './play/useMic';
import { loadStemsApi, stemsBuilt } from './stems/stemsApi';
import { StoragePanel } from './StoragePanel';
import { inputModePatch } from './tutorial/steps';
import { useStorageInfo } from './useStorageInfo';

const DIFFS = DIFFICULTIES;

type Row =
  | { kind: 'toggle'; key: 'reducedMotion' | 'colorBlind'; label: string; hint: string }
  | {
      kind: 'range';
      key: 'effectsVolume' | 'musicVolume' | 'latencyOffsetMs' | 'micSensitivity';
      label: string;
      min: number;
      max: number;
      step: number;
      fmt: (v: number) => string;
      /** Show the live mic level meter under the slider. */
      meter?: boolean;
    }
  | { kind: 'difficulty'; label: string }
  | { kind: 'inputMode'; label: string }
  | { kind: 'device'; label: string }
  | {
      kind: 'action';
      id: 'persist' | 'deleteAll' | 'reanalyse' | 'install' | 'back' | 'testMic' | 'calibrate' | 'deleteBackings' | 'deleteModel';
      label: string;
      sub?: string;
      danger?: boolean;
    };

function songs(n: number): string {
  return `${n} song${n === 1 ? '' : 's'}`;
}

/** "3 songs · about 2 min" (+ the ones that need the player). */
function reanalyseSub(plan: ReanalysePlan | null, queued: number | null): string {
  if (queued !== null) return `Queued ${songs(queued)} — they upgrade in the background while you browse`;
  if (!plan) return 'Counting songs…';
  if (plan.count === 0) return 'No songs with stored audio';
  const needUser = plan.chartOnly + plan.youtube;
  return `${songs(plan.count)} · ${formatEstimate(plan.seconds)} · your chord edits are kept${needUser ? ` · ${songs(needUser)} need you (see their cards)` : ''}`;
}

/** Device list for the picker: "Default" first, then the real inputs (the browser's own aliases dropped). */
function deviceChoices(devices: MediaDeviceInfo[]): { id: string | undefined; label: string }[] {
  const real = devices.filter((d) => d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications');
  return [{ id: undefined, label: 'Default' }, ...real.map((d, i) => ({ id: d.deviceId, label: d.label || `Microphone ${i + 1}` }))];
}

export function SettingsScreen({ onBack, onCalibrate }: { onBack: () => void; onCalibrate?: () => void }) {
  const { settings, update } = useSettings();
  const [storage, refreshStorage] = useStorageInfo();
  const install = useInstallPrompt();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmReanalyse, setConfirmReanalyse] = useState(false);
  const [confirmBackings, setConfirmBackings] = useState(false);
  const [modelNote, setModelNote] = useState<string | null>(null);
  const showModel = useMemo(() => stemsBuilt(), []);
  const [plan, setPlan] = useState<ReanalysePlan | null>(null);
  const [queued, setQueued] = useState<number | null>(null);
  const refreshPlan = useCallback(() => {
    reanalysisQueue()
      .plan()
      .then(setPlan, () => setPlan({ count: 0, seconds: 0, chartOnly: 0, youtube: 0 }));
  }, []);
  useEffect(refreshPlan, [refreshPlan]);
  const micMode = settings.inputMode === 'mic';
  const preview = useMic(settings.micDeviceId);
  const granted = useMicPermissionGranted();
  const devices = useAudioInputs(!!preview.mic);
  const choices = useMemo(() => deviceChoices(devices), [devices]);
  const deviceIndex = Math.max(0, choices.findIndex((c) => c.id === settings.micDeviceId));

  // Live meter: start by itself only if the mic is already allowed (never prompt on entering Settings).
  const { start: startPreview, stop: stopPreview } = preview;
  useEffect(() => {
    if (!micMode) stopPreview();
    else if (granted) startPreview();
  }, [micMode, granted, startPreview, stopPreview]);

  const calibratedSub = settings.calibrated ? `Measured offset ${signed(settings.latencyOffsetMs)} ms` : `Not calibrated for ${micMode ? 'the mic' : 'tapping'} yet`;

  const rows = useMemo<Row[]>(() => {
    const r: Row[] = [
      { kind: 'toggle', key: 'reducedMotion', label: 'Reduced motion', hint: 'Calmer menus, no shake or flashing' },
      { kind: 'toggle', key: 'colorBlind', label: 'Colour-blind palette', hint: 'Chord colours safe for all colour vision' },
      { kind: 'range', key: 'effectsVolume', label: 'Effects volume', min: 0, max: 1, step: 0.05, fmt: (v) => `${Math.round(v * 100)}%` },
      { kind: 'range', key: 'musicVolume', label: 'Music volume', min: 0, max: 1, step: 0.05, fmt: (v) => `${Math.round(v * 100)}%` },
      { kind: 'range', key: 'latencyOffsetMs', label: 'Latency offset', min: -200, max: 200, step: 5, fmt: (v) => `${signed(v)} ms` },
      { kind: 'difficulty', label: 'Default level' },
      { kind: 'inputMode', label: 'Input' },
    ];
    if (micMode) {
      if (preview.mic) r.push({ kind: 'device', label: 'Microphone' });
      else r.push({ kind: 'action', id: 'testMic', label: preview.error ? 'Try the microphone again' : 'Test microphone', sub: 'Shows a live level meter' });
      r.push({ kind: 'range', key: 'micSensitivity', label: 'Mic sensitivity', min: 0, max: 1, step: 0.05, fmt: (v) => `${Math.round(v * 100)}%`, meter: true });
    }
    if (onCalibrate) r.push({ kind: 'action', id: 'calibrate', label: 'Re-run calibration', sub: calibratedSub });
    r.push({ kind: 'action', id: 'reanalyse', label: 'Re-analyse all songs', sub: reanalyseSub(plan, queued) });
    if (!storage.persisted) r.push({ kind: 'action', id: 'persist', label: 'Ask browser to keep my songs' });
    if (storage.backings && storage.backings.count > 0) {
      r.push({ kind: 'action', id: 'deleteBackings', label: 'Delete backing tracks', sub: `${storage.backings.count} · ${formatBytes(storage.backings.bytes)} · songs, chords and scores are kept` });
    }
    if (showModel) r.push({ kind: 'action', id: 'deleteModel', label: 'Delete the stem separation model', sub: modelNote ?? 'Frees its space; Full scan downloads it again when needed' });
    r.push({ kind: 'action', id: 'deleteAll', label: 'Delete all songs', danger: true });
    if (install.visible) r.push({ kind: 'action', id: 'install', label: 'Install app' });
    r.push({ kind: 'action', id: 'back', label: 'Back' });
    return r;
  }, [storage.persisted, storage.backings, showModel, modelNote, install.visible, micMode, preview.mic, preview.error, onCalibrate, calibratedSub, plan, queued]);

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
    } else if (row.kind === 'inputMode') {
      update(inputModePatch(settings, micMode ? 'tap' : 'mic'));
      sfx.play('click');
    } else if (row.kind === 'device') {
      const i = (deviceIndex + delta + choices.length) % choices.length;
      update({ micDeviceId: choices[i].id });
      sfx.play('click');
    }
  };

  const select = (i: number) => {
    const row = rows[i];
    if (row.kind === 'toggle' || row.kind === 'difficulty' || row.kind === 'inputMode' || row.kind === 'device') adjust(row, 1);
    else if (row.kind === 'action') {
      if (row.id === 'back') onBack();
      else if (row.id === 'testMic') preview.start();
      else if (row.id === 'calibrate') onCalibrate?.();
      else if (row.id === 'deleteAll') setConfirmDelete(true);
      else if (row.id === 'reanalyse') setConfirmReanalyse(true);
      else if (row.id === 'install') install.install();
      else if (row.id === 'persist') void requestPersistence().then(refreshStorage);
      else if (row.id === 'deleteBackings') setConfirmBackings(true);
      else if (row.id === 'deleteModel') {
        void loadStemsApi()
          .then((api) => api.deleteModel())
          .then(
            () => {
              setModelNote('Deleted — Full scan downloads it again when needed');
              refreshStorage();
            },
            () => setModelNote("Couldn't delete it (nothing stored?)"),
          );
      }
    }
  };

  const firstStorage = rows.findIndex((r) => r.kind === 'action' && (r.id === 'reanalyse' || r.id === 'persist' || r.id === 'deleteBackings' || r.id === 'deleteModel' || r.id === 'deleteAll'));
  const firstInput = rows.findIndex((r) => r.kind === 'inputMode');
  const micHelp = preview.error ? micErrorHelp(preview.error) : null;

  const nav = useMenuNav({
    count: rows.length,
    enabled: !confirmDelete && !confirmReanalyse && !confirmBackings && !install.helpOpen,
    isDisabled: (i) => {
      const r = rows[i];
      if (r?.kind === 'action' && r.id === 'reanalyse') return !plan || plan.count === 0 || queued !== null;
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
            {i === firstInput && <h2 className="gz-subheading">Input</h2>}
            {i === firstStorage && (
              <>
                {micMode && (
                  <div className="gz-input-notes">
                    {micHelp && (
                      <div className="gz-tut__error" role="alert">
                        <p className="gz-warn">{micHelp.title}</p>
                        <p className="gz-small">{micHelp.body}</p>
                        {micHelp.steps.length > 0 && (
                          <ul className="gz-help-steps gz-small">
                            {micHelp.steps.map((st) => (
                              <li key={st}>{st}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                    <p className="gz-muted gz-small">
                      Mic mode needs headphones (asked once per session). Echo cancellation and noise suppression are off so the mic hears your guitar as it is.
                    </p>
                  </div>
                )}
                <h2 className="gz-subheading">Storage</h2>
                <StoragePanel info={storage} />
              </>
            )}
            <SettingsRow
              row={row}
              settings={settings}
              navProps={nav.itemProps(i)}
              onAdjust={(d) => adjust(row, d)}
              onSet={update}
              deviceLabel={choices[deviceIndex]?.label ?? 'Default'}
              meter={row.kind === 'range' && row.meter ? <LevelMeter mic={preview.mic} sensitivity={settings.micSensitivity} label="Mic input level" /> : null}
            />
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
                void deleteAllSongs().then(() => {
                  refreshStorage();
                  refreshPlan();
                });
              },
            },
          ]}
        >
          <p>This removes every song, chart and best score from this device. You'll need the original files to add them again.</p>
        </Dialog>
      )}
      {confirmBackings && (
        <Dialog
          title="Delete backing tracks?"
          onClose={() => setConfirmBackings(false)}
          actions={[
            { label: 'Cancel', variant: 'ghost', onSelect: () => setConfirmBackings(false) },
            {
              label: 'Delete',
              variant: 'danger',
              onSelect: () => {
                setConfirmBackings(false);
                void deleteAllBackings().then(refreshStorage, refreshStorage);
              },
            },
          ]}
        >
          <p>This removes every “guitar removed” backing track from this device. Songs, chords and best scores stay; those songs play their original audio until you run Full scan again.</p>
        </Dialog>
      )}
      {confirmReanalyse && plan && (
        <Dialog
          title="Re-analyse all songs?"
          onClose={() => setConfirmReanalyse(false)}
          actions={[
            { label: 'Cancel', variant: 'ghost', onSelect: () => setConfirmReanalyse(false) },
            {
              label: 'Re-analyse',
              onSelect: () => {
                setConfirmReanalyse(false);
                void reanalysisQueue()
                  .reanalyseAll()
                  .then(setQueued, () => setQueued(0));
              },
            },
          ]}
        >
          <p>
            {songs(plan.count)} with audio on this device will be analysed again with the current chord engine, one at a time in the background ({formatEstimate(plan.seconds)}).
            It pauses while you play.
          </p>
          <p className="gz-muted gz-small">
            Chords you edited are kept — only the automatic chords behind “Reset to automatic” are refreshed. Best scores are kept.
            {plan.chartOnly + plan.youtube > 0 &&
              ` ${plan.chartOnly ? `${songs(plan.chartOnly)} without stored audio (re-pick the file)` : ''}${plan.chartOnly && plan.youtube ? ' and ' : ''}${plan.youtube ? `${songs(plan.youtube)} from YouTube (rescan)` : ''} can't be done automatically — their cards show how.`}
          </p>
        </Dialog>
      )}
      {install.helpOpen && <InstallHelpDialog kind={install.kind} onClose={install.closeHelp} />}
    </ScreenShell>
  );
}

function rowKey(r: Row): string {
  return r.kind === 'action' ? r.id : r.kind === 'difficulty' || r.kind === 'inputMode' || r.kind === 'device' ? r.kind : r.key;
}

function SettingsRow({
  row,
  settings,
  navProps,
  onAdjust,
  onSet,
  deviceLabel,
  meter,
}: {
  row: Row;
  settings: Settings;
  navProps: MenuItemProps;
  onAdjust: (d: -1 | 1) => void;
  onSet: (p: Partial<Settings>) => void;
  deviceLabel: string;
  meter: ReactNode;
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
        {meter}
      </AdjustRow>
    );
  }
  if (row.kind === 'difficulty') {
    return <AdjustRow label={row.label} valueText={DIFFICULTY_LABELS[settings.difficulty]} navProps={navProps} onAdjust={onAdjust} />;
  }
  if (row.kind === 'inputMode') {
    return <AdjustRow label={row.label} valueText={settings.inputMode === 'mic' ? 'Microphone' : 'Tap / keys'} navProps={navProps} onAdjust={onAdjust} />;
  }
  if (row.kind === 'device') {
    return <AdjustRow label={row.label} valueText={deviceLabel} navProps={navProps} onAdjust={onAdjust} />;
  }
  return (
    <button className={`gz-row-item gz-row-item--action ${row.danger ? 'gz-row-item--danger' : ''}`} {...navProps}>
      <span className="gz-row-item__label">
        {row.label}
        {row.sub && <small>{row.sub}</small>}
      </span>
    </button>
  );
}
