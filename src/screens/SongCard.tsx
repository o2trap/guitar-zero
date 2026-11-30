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
}: {
  song: SongRecord;
  difficulty: Difficulty;
  navProps: MenuItemProps;
  index: number;
  onRemove: () => void;
  onPickLevel: (d: Difficulty) => void;
}) {
  const best = song.best?.[difficulty];
  const timer = useRef<number | undefined>(undefined);
  const longPressed = useRef(false);
  const chartOnly = song.source === 'file' && !song.audio;

  const clear = () => window.clearTimeout(timer.current);
  return (
    <div className={`gz-card-wrap ${navProps['data-focused'] ? 'is-focused' : ''}`} data-index={index}>
      <button
        className="gz-card"
        {...navProps}
        aria-label={`${song.title}, ${DIFFICULTY_LABELS[difficulty]}${best ? `, best ${best.grade}` : ''}`}
        aria-keyshortcuts="Delete"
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
        <SongArt id={song.id} title={song.title} art={song.art} />
        <span className="gz-card__title">{song.title}</span>
        {song.artist && <span className="gz-card__artist">{song.artist}</span>}
        {chartOnly && <span className="gz-card__badge">Re-pick file to play</span>}
      </button>
      <div className="gz-levels" role="radiogroup" aria-label={`Level for ${song.title}`}>
        {DIFFICULTIES.map((d) => (
          <LevelRow key={d} song={song} d={d} on={d === difficulty} onPick={() => onPickLevel(d)} />
        ))}
      </div>
      <button type="button" className="gz-card__remove" tabIndex={-1} aria-label={`Remove ${song.title}`} onClick={onRemove}>
        ✕
      </button>
    </div>
  );
}

export function AddSongCard({ navProps, index }: { navProps: MenuItemProps; index: number }) {
  return (
    <div className="gz-card-wrap" data-index={index}>
      <button className="gz-card gz-card--add" {...navProps}>
        <span className="gz-card--add__plus" aria-hidden="true">
          +
        </span>
        <span className="gz-card__title">Add song</span>
        <span className="gz-muted">MP3 · WAV · M4A from your device</span>
      </button>
      {/* Stage 2: a "From YouTube" card slots in here (hidden in stage 1). */}
    </div>
  );
}
