import { useMemo, useRef, useState } from 'react';
import { sfx } from '../../audio/sfx';
import { ACHIEVEMENTS, type AchievementDef } from '../../progression/achievements';
import { exportFileName, exportProgress, favouriteSong, parseProgressExport, ProgressImportError } from '../../progression/progress';
import { importProgress } from '../../progression/service';
import { THEMES, isThemeUnlocked, unlockText, type ThemeInfo } from '../../progression/themes';
import type { PlayerProgress } from '../../progression/types';
import { usePlayerProgress } from '../../progression/useProgress';
import { levelProgress, titleForLevel } from '../../progression/xp';
import { Dialog } from '../../ui/Dialog';
import { formatScore } from '../../ui/format';
import { ScreenShell } from '../../ui/ScreenShell';
import { useSettings } from '../../ui/SettingsContext';
import { useMenuNav, type MenuItemProps } from '../../ui/useMenuNav';
import { ThemeSwatch } from './ThemeSwatch';

export type ProfileTab = 'overview' | 'achievements' | 'themes';
const TABS: { id: ProfileTab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'achievements', label: 'Achievements' },
  { id: 'themes', label: 'Themes' },
];

type Item =
  | { kind: 'tabs' }
  | { kind: 'export' }
  | { kind: 'import' }
  | { kind: 'achievement'; a: AchievementDef }
  | { kind: 'theme'; t: ThemeInfo }
  | { kind: 'back' };

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

function formatDate(ts: number): string {
  try {
    return new Date(ts).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
}

/** Player profile: level, title, XP bar, stats, achievements, highway themes, progress backup. */
export function ProfileScreen({ onBack, initialTab = 'overview' }: { onBack: () => void; initialTab?: ProfileTab }) {
  const progress = usePlayerProgress();
  const { settings, update } = useSettings();
  const [tab, setTab] = useState<ProfileTab>(initialTab);
  const [pending, setPending] = useState<PlayerProgress | null>(null);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const items = useMemo<Item[]>(() => {
    const list: Item[] = [{ kind: 'tabs' }];
    if (tab === 'overview') list.push({ kind: 'export' }, { kind: 'import' });
    if (tab === 'achievements') for (const a of ACHIEVEMENTS) list.push({ kind: 'achievement', a });
    if (tab === 'themes') for (const t of THEMES) list.push({ kind: 'theme', t });
    list.push({ kind: 'back' });
    return list;
  }, [tab]);

  const switchTab = (delta: -1 | 1) => {
    const i = TABS.findIndex((t) => t.id === tab);
    setTab(TABS[(i + delta + TABS.length) % TABS.length].id);
    sfx.play('click');
  };

  const doExport = () => {
    if (!progress) return;
    try {
      const blob = new Blob([exportProgress(progress)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = exportFileName();
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice({ text: `Saved ${a.download}. Keep it somewhere safe.` });
    } catch {
      setNotice({ text: "Couldn't create the backup file.", error: true });
    }
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      setPending(parseProgressExport(await file.text()));
    } catch (err) {
      setNotice({ text: err instanceof ProgressImportError ? err.message : "Couldn't read that file.", error: true });
    }
  };

  const select = (i: number) => {
    const it = items[i];
    switch (it.kind) {
      case 'tabs':
        switchTab(1);
        break;
      case 'export':
        doExport();
        break;
      case 'import':
        fileRef.current?.click();
        break;
      case 'theme':
        if (progress && isThemeUnlocked(it.t.id, progress)) update({ highwayTheme: it.t.id });
        else sfx.play('miss', 0.4);
        break;
      case 'back':
        onBack();
        break;
    }
  };

  const nav = useMenuNav({
    count: items.length,
    enabled: !pending,
    onSelect: select,
    onAdjust: (i, d) => {
      if (items[i]?.kind === 'tabs') switchTab(d);
    },
    onBack,
  });

  const lp = levelProgress(progress?.xp ?? 0);
  const unlockedCount = progress ? ACHIEVEMENTS.filter((a) => progress.unlockedAt[a.id] !== undefined).length : 0;

  return (
    <ScreenShell className="gz-profile" title="Profile" onBack={onBack} hint="↑↓ move · ←→ tabs · Enter select · Esc back">
      <div className="gz-panel gz-profile__panel">
        <header className="gz-profile__hero">
          <div className="gz-levelbadge" aria-label={`Level ${lp.level}`}>
            <span className="gz-levelbadge__label">LV</span>
            <span className="gz-levelbadge__n">{lp.level}</span>
          </div>
          <div className="gz-profile__who">
            <p className="gz-profile__title">{titleForLevel(lp.level)}</p>
            <div className="gz-xpbar" role="progressbar" aria-label="XP to next level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(lp.fraction * 100)}>
              <div className="gz-xpbar__fill" style={{ width: `${lp.fraction * 100}%` }} />
            </div>
            <p className="gz-small gz-muted">
              {formatScore(progress?.xp ?? 0)} XP · {lp.max ? 'max level' : `${formatScore(lp.toNext)} XP to level ${lp.level + 1}`}
              {progress && progress.streak.current > 1 ? ` · ${progress.streak.current}-day streak` : ''}
            </p>
          </div>
        </header>

        <TabBar tab={tab} navProps={nav.itemProps(0)} onPick={setTab} />

        {!progress && <p className="gz-muted gz-pulse">Loading…</p>}

        {progress && tab === 'overview' && (
          <>
            <Stats p={progress} />
            <h2 className="gz-subheading">Backup</h2>
            <p className="gz-small gz-muted">
              Progress lives only in this browser. Save a backup file to keep it safe or move it to another device; importing merges and never removes anything.
            </p>
            <div className="gz-row gz-profile__backup">
              <button className="gz-btn gz-btn--ghost" {...nav.itemProps(1)}>
                Export progress
              </button>
              <button className="gz-btn gz-btn--ghost" {...nav.itemProps(2)}>
                Import progress
              </button>
            </div>
            {notice && (
              <p className={notice.error ? 'gz-warn' : 'gz-tip'} role="status">
                {notice.text}
              </p>
            )}
          </>
        )}

        {progress && tab === 'achievements' && (
          <>
            <p className="gz-small gz-muted">
              {unlockedCount} / {ACHIEVEMENTS.length} unlocked
            </p>
            <ul className="gz-achgrid">
              {ACHIEVEMENTS.map((a, k) => (
                <AchievementTile key={a.id} a={a} at={progress.unlockedAt[a.id]} navProps={nav.itemProps(1 + k)} />
              ))}
            </ul>
          </>
        )}

        {progress && tab === 'themes' && (
          <ul className="gz-themegrid">
            {THEMES.map((t, k) => (
              <ThemeCard key={t.id} t={t} unlocked={isThemeUnlocked(t.id, progress)} selected={settings.highwayTheme === t.id} navProps={nav.itemProps(1 + k)} />
            ))}
          </ul>
        )}

        <div className="gz-row">
          <button className="gz-btn" {...nav.itemProps(items.length - 1)}>
            Back
          </button>
        </div>
      </div>
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        hidden
        onChange={(e) => {
          void onFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      {pending && (
        <Dialog
          title="Import progress?"
          onClose={() => setPending(null)}
          actions={[
            { label: 'Cancel', variant: 'ghost', onSelect: () => setPending(null) },
            {
              label: 'Merge',
              onSelect: () => {
                const p = pending;
                setPending(null);
                void importProgress(p).then(
                  () => setNotice({ text: 'Progress imported and merged.' }),
                  () => setNotice({ text: "Couldn't save the imported progress.", error: true }),
                );
              },
            },
          ]}
        >
          <p>
            The backup has level {levelProgress(pending.xp).level}, {Object.keys(pending.unlockedAt).length} achievements and {pending.stats.songsPlayed} songs played.
          </p>
          <p className="gz-muted gz-small">It is merged with this device's progress: the higher XP and stats win, achievements from both are kept. Nothing is removed.</p>
        </Dialog>
      )}
    </ScreenShell>
  );
}

function TabBar({ tab, navProps, onPick }: { tab: ProfileTab; navProps: MenuItemProps; onPick: (t: ProfileTab) => void }) {
  // The bar is ONE menu item (←→ switches tabs); the tab buttons are for pointers.
  const { onClick, ...rest } = navProps;
  void onClick;
  return (
    <div className="gz-tabs" role="tablist" aria-label="Profile sections" {...rest}>
      {TABS.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          tabIndex={-1}
          aria-selected={tab === t.id}
          className={`gz-tab ${tab === t.id ? 'is-on' : ''}`}
          onClick={() => {
            sfx.play('click');
            onPick(t.id);
          }}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

function Stats({ p }: { p: PlayerProgress }) {
  const fav = favouriteSong(p);
  const rows: [string, string][] = [
    ['Songs played', formatScore(p.stats.songsPlayed)],
    ['Total strums', formatScore(p.stats.totalStrums)],
    ['Best combo', formatScore(p.stats.bestCombo)],
    ['S grades', formatScore(p.stats.sGrades)],
    ['Clean changes', formatScore(p.stats.cleanChanges)],
    ['Zero Mode triggers', formatScore(p.stats.zeroActivations)],
    ['Time played', formatDuration(p.stats.timePlayedSec)],
    ['Best streak', `${p.streak.best} day${p.streak.best === 1 ? '' : 's'}`],
  ];
  return (
    <>
      <dl className="gz-stats gz-profile__stats">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <p className="gz-profile__fav">
        <span className="gz-hud__label">Favourite song</span> {fav ? `${fav.title} (${fav.plays} play${fav.plays === 1 ? '' : 's'})` : '—'}
      </p>
    </>
  );
}

function AchievementTile({ a, at, navProps }: { a: AchievementDef; at: number | undefined; navProps: MenuItemProps }) {
  const unlocked = at !== undefined;
  const secret = !unlocked && a.hidden;
  return (
    <li>
      <button type="button" className={`gz-ach ${unlocked ? 'is-unlocked' : 'is-locked'} ${secret ? 'is-hidden' : ''}`} {...navProps}>
        <span className="gz-ach__icon" aria-hidden="true">
          {unlocked ? '★' : secret ? '?' : '◇'}
        </span>
        <span className="gz-ach__name">{secret ? '???' : a.name}</span>
        <span className="gz-ach__desc">{secret ? 'Hidden achievement. Keep playing.' : a.description}</span>
        <span className="gz-ach__date">{unlocked ? (at ? formatDate(at) : 'Earned') : 'Locked'}</span>
      </button>
    </li>
  );
}

function ThemeCard({ t, unlocked, selected, navProps }: { t: ThemeInfo; unlocked: boolean; selected: boolean; navProps: MenuItemProps }) {
  return (
    <li>
      <button type="button" className={`gz-themecard ${unlocked ? '' : 'is-locked'} ${selected ? 'is-selected' : ''}`} aria-pressed={selected} {...navProps}>
        <ThemeSwatch id={t.id} locked={!unlocked} />
        <span className="gz-themecard__name">{t.name}</span>
        <span className="gz-themecard__blurb">{t.blurb}</span>
        <span className="gz-themecard__status">{selected ? 'Selected' : unlocked ? 'Unlocked · Enter to use' : `Locked · ${unlockText(t)}`}</span>
      </button>
    </li>
  );
}
