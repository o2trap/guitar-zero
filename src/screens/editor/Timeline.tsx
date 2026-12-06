import { useEffect, useMemo, useRef, useState } from 'react';
import { blockEnd } from '../../chart/track';
import type { ChordEvent } from '../../types';
import { colorFor } from '../play/gameBridge';
import { moveBoundary } from './editorModel';

/** Ruler label spacing candidates (seconds). */
const LABEL_STEPS = [0.5, 1, 2, 5, 10, 15, 30, 60, 120];

export function formatClock(t: number, tenths = true): string {
  const s = Math.max(0, t);
  const m = Math.floor(s / 60);
  const sec = s - m * 60;
  return `${m}:${(tenths ? sec.toFixed(1) : Math.floor(sec).toString()).padStart(tenths ? 4 : 2, '0')}`;
}

/**
 * Horizontal, scrollable lane of chord blocks with a ruler, beat grid ticks and a playhead.
 * Pointer: tap a block to select it (and move the playhead there), double-click to change its
 * chord, tap the ruler to move the playhead, drag a block's left edge to move that boundary
 * (snaps to beats; hold Shift for free movement).
 */
export function Timeline({
  chords,
  beats,
  duration,
  zoom,
  time,
  selected,
  snap,
  follow,
  colorBlind,
  onSeek,
  onSelect,
  onOpenPicker,
  onMoveBoundary,
}: {
  chords: ChordEvent[];
  beats: number[];
  duration: number;
  /** Pixels per second. */
  zoom: number;
  time: number;
  selected: number;
  snap: boolean;
  /** Keep the playhead in view (while playing). */
  follow: boolean;
  colorBlind: boolean;
  onSeek: (t: number) => void;
  onSelect: (index: number, t: number) => void;
  onOpenPicker: (index: number) => void;
  onMoveBoundary: (index: number, t: number, snap: boolean) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ index: number; t: number; snap: boolean } | null>(null);
  const width = Math.max(1, duration * zoom);

  const shown = useMemo(() => (drag ? moveBoundary(chords, drag.index, drag.t, beats, drag.snap) : chords), [drag, chords, beats]);

  const timeAt = (clientX: number): number => {
    const r = inner.current?.getBoundingClientRect();
    return r ? Math.max(0, Math.min(duration, (clientX - r.left) / zoom)) : 0;
  };

  // Keep the playhead visible while playing; otherwise keep the selected block visible.
  useEffect(() => {
    const el = scroller.current;
    if (!el || !follow) return;
    const x = time * zoom;
    if (x < el.scrollLeft + el.clientWidth * 0.1 || x > el.scrollLeft + el.clientWidth * 0.85) el.scrollLeft = x - el.clientWidth * 0.3;
  }, [time, zoom, follow]);
  useEffect(() => {
    const el = scroller.current;
    const b = chords[selected];
    if (!el || !b || follow) return;
    const x0 = b.time * zoom;
    const x1 = blockEnd(b) * zoom;
    if (x0 < el.scrollLeft || x1 > el.scrollLeft + el.clientWidth) el.scrollLeft = Math.max(0, x0 - el.clientWidth * 0.25);
    // Only when the selection or zoom changes, not on every edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, zoom, follow]);
  // Zooming keeps the playhead where it was on screen.
  const lastZoom = useRef(zoom);
  useEffect(() => {
    const el = scroller.current;
    if (!el || lastZoom.current === zoom) return;
    const screenX = time * lastZoom.current - el.scrollLeft;
    el.scrollLeft = Math.max(0, time * zoom - screenX);
    lastZoom.current = zoom;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom]);

  const step = LABEL_STEPS.find((s) => s * zoom >= 64) ?? 300;
  const labels: number[] = [];
  for (let t = 0; t <= duration + 1e-6; t += step) labels.push(t);
  const beatPx = beats.length > 1 ? (beats[beats.length - 1] - beats[0]) / (beats.length - 1) * zoom : 0;
  const every = beatPx >= 6 ? 1 : beatPx * 4 >= 6 ? 4 : 0;

  return (
    <div className="gz-tl" ref={scroller}>
      <div className="gz-tl__inner" ref={inner} style={{ width }}>
        <div
          className="gz-tl__ruler"
          onPointerDown={(e) => {
            e.preventDefault();
            onSeek(timeAt(e.clientX));
          }}
        >
          {labels.map((t) => (
            <span key={t} className="gz-tl__label" style={{ left: t * zoom }}>
              {formatClock(t, step < 1)}
            </span>
          ))}
        </div>
        <div className="gz-tl__beats" aria-hidden="true">
          {every > 0 &&
            beats.map((b, i) =>
              i % every === 0 ? <span key={i} className={`gz-tl__beat ${i % 4 === 0 ? 'is-bar' : ''}`} style={{ left: b * zoom }} /> : null,
            )}
        </div>
        <div className="gz-tl__lane" role="listbox" aria-label="Chords" aria-orientation="horizontal">
          {shown.map((c, i) => {
            const color = colorFor(c.chord, colorBlind);
            const w = c.duration * zoom;
            return (
              <div
                key={`${i}-${c.time}`}
                role="option"
                aria-selected={i === selected}
                aria-label={`${c.chord === 'N' ? 'No chord' : c.chord}, ${formatClock(c.time)} to ${formatClock(blockEnd(c))}`}
                className={`gz-tl__block ${i === selected ? 'is-selected' : ''} ${c.chord === 'N' ? 'is-none' : ''} ${w < 14 * Math.max(2, c.chord.length) ? 'is-narrow' : ''}`}
                style={{ left: c.time * zoom, width: w, ['--chord-color' as string]: color }}
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  onSelect(i, timeAt(e.clientX));
                }}
                onDoubleClick={() => onOpenPicker(i)}
              >
                {w > 18 && <span className="gz-tl__name">{c.chord === 'N' ? '—' : c.chord}</span>}
              </div>
            );
          })}
          {shown.map((c, i) =>
            i === 0 ? null : (
              <div
                key={`h${i}`}
                className={`gz-tl__handle ${drag?.index === i ? 'is-dragging' : ''} ${i === selected || i === selected + 1 ? 'is-near' : ''}`}
                style={{ left: c.time * zoom }}
                role="separator"
                aria-label={`Boundary at ${formatClock(c.time)}`}
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                  setDrag({ index: i, t: c.time, snap: snap && !e.shiftKey });
                }}
                onPointerMove={(e) => {
                  if (drag?.index !== i) return;
                  setDrag({ index: i, t: timeAt(e.clientX), snap: snap && !e.shiftKey });
                }}
                onPointerUp={(e) => {
                  if (drag?.index !== i) return;
                  onMoveBoundary(i, timeAt(e.clientX), snap && !e.shiftKey);
                  setDrag(null);
                }}
                onPointerCancel={() => setDrag(null)}
              />
            ),
          )}
        </div>
        <div className="gz-tl__playhead" style={{ left: time * zoom }} aria-hidden="true" />
      </div>
    </div>
  );
}
