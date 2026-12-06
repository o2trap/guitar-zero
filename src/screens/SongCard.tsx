import { useRef } from 'react';
import { DIFFICULTIES, DIFFICULTY_LABELS, type Difficulty, type SongRecord } from '../types';
import { formatScore } from '../ui/format';
import { Stars } from '../ui/Stars';
import type { MenuItemProps } from '../ui/useMenuNav';
import { formatLevelStats, levelStats } from './levelStats';
import { SongArt } from './SongArt';
import type { CardUpgrade } from './upgradeState';

const LONG_PRESS_MS = 550;

/** Small circular progress (0..1); `value` undefined = waiting (pulses). */
export function ProgressRing({ value, size = 16 }: { value?: number; size?: number }) {
  const r = 6;
  const c = 2 * Math.PI * r;
  const v = value === undefined ? 0 : Math.min(1, Math.max(0, value));
  return (
    <svg className={`gz-ring ${value === undefined ? 'is-waiting' : ''}`} viewBox="0 0 16 16" width={size} height={size} aria-hidden="true">
      <circle className="gz-ring__track" cx="8" cy="8" r={r} />
      <circle className="gz-ring__fill" cx="8" cy="8" r={r} strokeDasharray={`${c * v} ${c}`} transform="rotate(-90 8 8)" />
    </svg>
  );
}

const NOTICE: Partial<Record<NonNullable<CardUpgrade>['kind'], { text: string; title: string }>> = {
  repick: { text: 'Re-pick file to upgrade chords', title: "This song's audio isn't stored on this device: choose the same file again to re-analyse it with the new chord engine." },
  rescan: { text: 'New chord engine — Rescan', title: 'Scan this video again with the improved chord engine. Your chord edits are kept.' },
  review: { text: 'New automatic chords available — Review', title: 'The new engine re-analysed this song. Your edited chords are kept; open the editor to compare (Reset to automatic).' },
};

function LevelRow({ song, d, on, onPick, oldChart }: { song: SongRecord; d: Difficulty; on: boolean; onPick: () => void; oldChart?: boolean }) {
  const best = song.best?.[d];
  const stats = formatLevelStats(levelStats(song.chart.levels?.[d]));
  return (
    <button type="button" tabIndex={-1} role="radio" aria-checked={on} className={`gz-level gz-level--${d} ${on ? 'is-on' : ''}`} onClick={onPick}>
      <span className="gz-level__name">{DIFFICULTY_LABELS[d]}</span>
      <span className="gz-level__best">
        {best ? (
          <>
            <span className={`gz-grade gz-grade--${best.grade}`}>{best.grade}</span>
            <Stars count={best.stars} />
            <span className="gz-level__score">{formatScore(best.score)}</span>
            {oldChart && (
              <span className="gz-level__old" title="Set before the chords were upgraded by the new engine">
                (old chart)
              </span>
            )}
          </>
        ) : (
          <span className="gz-muted">Not played</span>
        )}
      </span>
      <span className="gz-level__stats">{stats}</span>
    </button>
  );
}

export function SongCard({
  song,
  difficulty,
  navProps,
  index,
  onRemove,
  onPickLevel,
  onEditChords,
  onPasteSheet,
  upgrade = null,
  oldChart = {},
  onUpgradeAction,
  onRescan,
  onFullScan,
}: {
  song: SongRecord;
  difficulty: Difficulty;
  navProps: MenuItemProps;
  index: number;
  onRemove: () => void;
  onPickLevel: (d: Difficulty) => void;
  onEditChords: () => void;
  onPasteSheet: () => void;
  /** Chord-engine upgrade state (see upgradeState.ts). */
  upgrade?: CardUpgrade;
  /** Levels whose best was set on the chart before a re-analysis replaced it. */
  oldChart?: Partial<Record<Difficulty, boolean>>;
  /** The notice's action (re-pick / rescan / review), also on R. */
  onUpgradeAction?: () => void;
  /** YouTube songs: scan the video again (omit where tab capture isn't supported). */
  onRescan?: () => void;
  /** Stage 4: "Remove guitar" — make a backing track (omit where a full scan isn't possible). */
  onFullScan?: () => void;
}) {
  const stems = song.stems?.status ?? 'none';
  const best = song.best?.[difficulty];
  const timer = useRef<number | undefined>(undefined);
  const longPressed = useRef(false);
  const chartOnly = song.source === 'file' && !song.audio;
  const chordSource = song.chart.edited ? (song.chart.source === 'sheet' ? 'sheet' : 'user') : null;
  const improving = upgrade?.kind === 'running' || upgrade?.kind === 'queued';
  const notice = upgrade ? NOTICE[upgrade.kind] : undefined;
  const showRepick = chartOnly && upgrade?.kind !== 'repick';

  const clear = () => window.clearTimeout(timer.current);
  return (
    <div className={`gz-card-wrap ${navProps['data-focused'] ? 'is-focused' : ''}`} data-index={index}>
      <button
        className="gz-card"
        {...navProps}
        aria-label={`${song.title}${song.source === 'youtube' ? ' (YouTube)' : ''}, ${DIFFICULTY_LABELS[difficulty]}${best ? `, best ${best.grade}` : ''}`}
        aria-keyshortcuts={notice ? 'Delete E P R' : 'Delete E P'}
        onPointerDown={() => {
          longPressed.current = false;
          clear();
          timer.current = window.setTimeout(() => {
            longPressed.current = true;
            onRemove();
          }, LONG_PRESS_MS);
        }}
        onPointerUp={clear}
        onPointerLeave={clear}
        onPointerCancel={clear}
        onContextMenu={(e) => {
          e.preventDefault();
          clear();
          longPressed.current = true;
          onRemove();
        }}
        onClick={() => {
          if (longPressed.current) {
            longPressed.current = false;
            return;
          }
          navProps.onClick();
        }}
      >
        <SongArt id={song.id} title={song.title} art={song.art} badge={song.source === 'youtube' ? 'YouTube' : undefined} />
        <span className="gz-card__title">{song.title}</span>
        {song.artist && <span className="gz-card__artist">{song.artist}</span>}
        {(showRepick || chordSource || improving || upgrade?.kind === 'failed' || stems === 'ready') && (
          <span className="gz-card__badges">
            {(upgrade?.kind === 'running' || upgrade?.kind === 'queued') && (
              <span className="gz-card__badge gz-card__badge--improving" role="status" title={upgrade.kind === 'queued' ? 'Queued: re-analysing with the new chord engine' : 'Re-analysing with the new chord engine'}>
                <ProgressRing value={upgrade.kind === 'running' ? upgrade.progress : undefined} />
                Improving chords…
                {upgrade.kind === 'running' && <span className="gz-visually-hidden"> {Math.round(upgrade.progress * 100)}%</span>}
              </span>
            )}
            {upgrade?.kind === 'failed' && (
              <span className="gz-card__badge gz-card__badge--muted" title={`The new chord engine couldn't analyse this song; the old chords are kept. Settings → Storage → Re-analyse all songs tries again.${upgrade.error ? ` (${upgrade.error})` : ''}`}>
                Old chords kept
              </span>
            )}
            {chordSource && (
              <span className={`gz-card__badge gz-card__badge--${chordSource}`} title={chordSource === 'sheet' ? 'Chords from a pasted chord sheet' : 'Chords fixed by you'}>
                {chordSource === 'sheet' ? '♫ Sheet' : '✎ Edited'}
              </span>
            )}
            {showRepick && <span className="gz-card__badge">Re-pick file to play</span>}
            {stems === 'ready' && (
              <span className="gz-card__badge gz-card__badge--stems" title="Full scan done: plays a backing track without the guitar (switch to the original in the pause menu)">
                ♪ Guitar removed
              </span>
            )}
          </span>
        )}
      </button>
      {notice && upgrade && onUpgradeAction && (
        <button type="button" className={`gz-card__notice gz-card__notice--${upgrade.kind}`} tabIndex={-1} onClick={onUpgradeAction} title={notice.title} aria-keyshortcuts="R">
          <span>{notice.text}</span> <kbd>R</kbd>
        </button>
      )}
      <div className="gz-levels" role="radiogroup" aria-label={`Level for ${song.title}`}>
        {DIFFICULTIES.map((d) => (
          <LevelRow key={d} song={song} d={d} on={d === difficulty} onPick={() => onPickLevel(d)} oldChart={oldChart[d]} />
        ))}
      </div>
      <div className="gz-card__tools">
        <button type="button" className="gz-chip gz-card__tool" tabIndex={-1} onClick={onEditChords} aria-keyshortcuts="E" aria-label={`Edit chords of ${song.title}`}>
          ✎ Edit chords <kbd>E</kbd>
        </button>
        <button type="button" className="gz-chip gz-card__tool" tabIndex={-1} onClick={onPasteSheet} aria-keyshortcuts="P" aria-label={`Paste a chord sheet for ${song.title}`}>
          Paste sheet <kbd>P</kbd>
        </button>
        {onFullScan && stems !== 'ready' && (
          <button
            type="button"
            className="gz-chip gz-card__tool gz-card__tool--wide gz-card__tool--stems"
            tabIndex={-1}
            onClick={onFullScan}
            aria-keyshortcuts="G"
            aria-label={`Remove the guitar from ${song.title} (full scan)`}
            title={stems === 'failed' ? `The last full scan failed${song.stems?.error ? `: ${song.stems.error}` : ''}. Try again.` : 'Full scan: make a backing track without the guitar'}
          >
            {stems === 'failed' ? '↻ Remove guitar' : '♪ Remove guitar'} <kbd>G</kbd>
          </button>
        )}
        {onRescan && (
          <button type="button" className="gz-chip gz-card__tool gz-card__tool--wide" tabIndex={-1} onClick={onRescan} aria-label={`Rescan ${song.title} from YouTube`} title="Scan the video again (your chord edits are kept)">
            ↻ Rescan
          </button>
        )}
      </div>
      <button type="button" className="gz-card__remove" tabIndex={-1} aria-label={`Remove ${song.title}`} onClick={onRemove}>
        ✕
      </button>
    </div>
  );
}

/**
 * "Add song" (file upload). When YouTube scanning isn't available in this
 * browser, a small expandable hint says why.
 */
export function AddSongCard({ navProps, index, youTubeHint }: { navProps: MenuItemProps; index: number; youTubeHint?: string }) {
  return (
    <div className={`gz-card-wrap ${navProps['data-focused'] ? 'is-focused' : ''}`} data-index={index}>
      <button className="gz-card gz-card--add" {...navProps}>
        <span className="gz-card--add__plus" aria-hidden="true">
          +
        </span>
        <span className="gz-card__title">Add song</span>
        <span className="gz-muted">MP3 · WAV · M4A from your device</span>
      </button>
      {youTubeHint !== undefined && (
        <details className="gz-yt-hint">
          <summary>YouTube scanning needs desktop Chrome or Edge — upload an audio file instead</summary>
          <p>{youTubeHint || 'This browser cannot share a tab’s audio with the page.'}</p>
        </details>
      )}
    </div>
  );
}

/** "Add from YouTube" — only rendered where tab capture works (desktop Chromium). */
export function AddYouTubeCard({ navProps, index }: { navProps: MenuItemProps; index: number }) {
  return (
    <div className={`gz-card-wrap ${navProps['data-focused'] ? 'is-focused' : ''}`} data-index={index}>
      <button className="gz-card gz-card--add gz-card--yt" {...navProps}>
        <span className="gz-card--yt__icon" aria-hidden="true">
          <svg viewBox="0 0 48 34" width="56" height="40">
            <rect x="1.5" y="1.5" width="45" height="31" rx="9" fill="none" stroke="currentColor" strokeWidth="3" />
            <path d="M19 10 L32 17 L19 24 Z" fill="currentColor" />
          </svg>
        </span>
        <span className="gz-card__title">Add from YouTube</span>
        <span className="gz-muted">Paste a link · quick scan at 2x</span>
      </button>
    </div>
  );
}
