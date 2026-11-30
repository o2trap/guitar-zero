import { useRef } from 'react';
import type { Difficulty, SongRecord } from '../types';
import { formatScore } from '../ui/format';
import { Stars } from '../ui/Stars';
import type { MenuItemProps } from '../ui/useMenuNav';
import { DIFFICULTIES } from './DifficultyPicker';
import { SongArt } from './SongArt';

const LONG_PRESS_MS = 550;

export function SongCard({
  song,
  difficulty,
  navProps,
  index,
  onRemove,
}: {
  song: SongRecord;
  difficulty: Difficulty;
  navProps: MenuItemProps;
  index: number;
  onRemove: () => void;
}) {
  const best = song.best?.[difficulty];
  const timer = useRef<number | undefined>(undefined);
  const longPressed = useRef(false);
  const chartOnly = song.source === 'file' && !song.audio;

  const clear = () => window.clearTimeout(timer.current);
  return (
    <div className="gz-card-wrap" data-index={index}>
      <button
        className="gz-card"
        {...navProps}
        aria-label={`${song.title}${best ? `, best ${best.grade}` : ''}`}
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
        <span className="gz-card__best">
          {best ? (
            <>
              <span className={`gz-grade gz-grade--${best.grade}`}>{best.grade}</span>
              <span className="gz-card__score">{formatScore(best.score)}</span>
              <Stars count={best.stars} />
            </>
          ) : (
            <span className="gz-muted">Not played on {difficulty}</span>
          )}
        </span>
        <span className="gz-card__diffs" aria-hidden="true">
          {DIFFICULTIES.map((d) => (
            <span key={d} className={`gz-card__diff ${d === difficulty ? 'is-on' : ''}`}>
              {d[0].toUpperCase()}
              <b>{song.best?.[d]?.grade ?? '–'}</b>
            </span>
          ))}
        </span>
        {chartOnly && <span className="gz-card__badge">Re-pick file to play</span>}
      </button>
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
