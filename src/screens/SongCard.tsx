import { useRef } from 'react';
import { DIFFICULTIES, DIFFICULTY_LABELS, type Difficulty, type SongRecord } from '../types';
import { formatScore } from '../ui/format';
import { Stars } from '../ui/Stars';
import type { MenuItemProps } from '../ui/useMenuNav';
import { formatLevelStats, levelStats } from './levelStats';
import { SongArt } from './SongArt';

const LONG_PRESS_MS = 550;

function LevelRow({ song, d, on, onPick }: { song: SongRecord; d: Difficulty; on: boolean; onPick: () => void }) {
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
}: {
  song: SongRecord;
  difficulty: Difficulty;
  navProps: MenuItemProps;
  index: number;
  onRemove: () => void;
  onPickLevel: (d: Difficulty) => void;
  onEditChords: () => void;
  onPasteSheet: () => void;
}) {
  const best = song.best?.[difficulty];
  const timer = useRef<number | undefined>(undefined);
  const longPressed = useRef(false);
  const chartOnly = song.source === 'file' && !song.audio;
  const chordSource = song.chart.edited ? (song.chart.source === 'sheet' ? 'sheet' : 'user') : null;

  const clear = () => window.clearTimeout(timer.current);
  return (
    <div className={`gz-card-wrap ${navProps['data-focused'] ? 'is-focused' : ''}`} data-index={index}>
      <button
        className="gz-card"
        {...navProps}
        aria-label={`${song.title}${song.source === 'youtube' ? ' (YouTube)' : ''}, ${DIFFICULTY_LABELS[difficulty]}${best ? `, best ${best.grade}` : ''}`}
        aria-keyshortcuts="Delete E P"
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
        {(chartOnly || chordSource) && (
          <span className="gz-card__badges">
            {chordSource && (
              <span className={`gz-card__badge gz-card__badge--${chordSource}`} title={chordSource === 'sheet' ? 'Chords from a pasted chord sheet' : 'Chords fixed by you'}>
                {chordSource === 'sheet' ? '♫ Sheet' : '✎ Edited'}
              </span>
            )}
            {chartOnly && <span className="gz-card__badge">Re-pick file to play</span>}
          </span>
        )}
      </button>
      <div className="gz-levels" role="radiogroup" aria-label={`Level for ${song.title}`}>
        {DIFFICULTIES.map((d) => (
          <LevelRow key={d} song={song} d={d} on={d === difficulty} onPick={() => onPickLevel(d)} />
        ))}
      </div>
      <div className="gz-card__tools">
        <button type="button" className="gz-chip gz-card__tool" tabIndex={-1} onClick={onEditChords} aria-keyshortcuts="E" aria-label={`Edit chords of ${song.title}`}>
          ✎ Edit chords <kbd>E</kbd>
        </button>
        <button type="button" className="gz-chip gz-card__tool" tabIndex={-1} onClick={onPasteSheet} aria-keyshortcuts="P" aria-label={`Paste a chord sheet for ${song.title}`}>
          Paste sheet <kbd>P</kbd>
        </button>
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
