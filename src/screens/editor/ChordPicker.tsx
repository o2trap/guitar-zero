import { useEffect, useMemo, useRef, useState } from 'react';
import { sfx } from '../../audio/sfx';
import { SHARP_ROOTS, VOCAB_QUALITIES, toVocabLabel, type VocabQuality } from '../../sheet/chordToken';
import type { ChordLabel } from '../../types';
import { ChordDiagram } from '../../ui/ChordDiagram';
import { subscribePad } from '../../ui/gamepad';
import { colorFor, diagramFor } from '../play/gameBridge';

const QUALITY_NAMES: Record<VocabQuality, string> = { '': 'major', m: 'minor', '7': '7', maj7: 'maj7', m7: 'm7' };
const ROWS = VOCAB_QUALITIES.length; // + 1 row for "N"

function cellOf(label: ChordLabel): { r: number; c: number } {
  if (label === 'N') return { r: ROWS, c: 0 };
  const m = /^([A-G]#?)(.*)$/.exec(label);
  const c = m ? SHARP_ROOTS.indexOf(m[1] as (typeof SHARP_ROOTS)[number]) : 0;
  const r = m ? VOCAB_QUALITIES.indexOf(m[2] as VocabQuality) : 0;
  return { r: Math.max(0, r), c: Math.max(0, c) };
}
const labelOf = (r: number, c: number): ChordLabel => (r >= ROWS ? 'N' : SHARP_ROOTS[c] + VOCAB_QUALITIES[r]);

/**
 * Chord picker: 12 roots × 5 qualities + "no chord", type-ahead ("F#m7", "Bb", "Dsus4" → nearest
 * chord the game knows), recent chords (keys 1–8 when the box is empty) and the chords already
 * used in this song. Arrows / d-pad move, Enter / A picks, Esc / B closes.
 */
export function ChordPicker({
  current,
  recent,
  inSong,
  colorBlind,
  onPick,
  onClose,
}: {
  current: ChordLabel;
  recent: ChordLabel[];
  inSong: ChordLabel[];
  colorBlind: boolean;
  onPick: (label: ChordLabel) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState('');
  const [cell, setCell] = useState(() => cellOf(current));
  const input = useRef<HTMLInputElement>(null);
  const typed = useMemo(() => (text.trim() ? toVocabLabel(text) : null), [text]);
  const focused = labelOf(cell.r, cell.c);
  const previewLabel = typed ?? focused;
  const live = useRef({ cell, typed, text, recent, onPick, onClose });
  live.current = { cell, typed, text, recent, onPick, onClose };

  useEffect(() => {
    if (!window.matchMedia?.('(pointer: coarse)').matches) input.current?.focus();
  }, []);

  useEffect(() => {
    const move = (dr: number, dc: number) => {
      setCell(({ r, c }) => {
        const nr = Math.max(0, Math.min(ROWS, r + dr));
        const nc = nr === ROWS ? 0 : Math.max(0, Math.min(11, c + dc));
        return { r: nr, c: nc };
      });
      sfx.play('click');
    };
    const pick = () => {
      const l = live.current;
      l.onPick(l.typed ?? labelOf(l.cell.r, l.cell.c));
    };
    const onKey = (e: KeyboardEvent) => {
      const l = live.current;
      const inInput = e.target === input.current;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        l.onClose();
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) pick();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^[1-8]$/.test(e.key) && !l.text && l.recent[Number(e.key) - 1]) {
        e.preventDefault();
        e.stopPropagation();
        l.onPick(l.recent[Number(e.key) - 1]);
        return;
      }
      const empty = !inInput || !l.text;
      const delta: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
      const d = delta[e.key];
      if (d && (d[0] !== 0 || empty)) {
        e.preventDefault();
        e.stopPropagation();
        move(d[0], d[1]);
      }
    };
    window.addEventListener('keydown', onKey, true);
    const unsub = subscribePad((i) => {
      if (i === 'up') move(-1, 0);
      else if (i === 'down') move(1, 0);
      else if (i === 'left') move(0, -1);
      else if (i === 'right') move(0, 1);
      else if (i === 'confirm') live.current.onPick(labelOf(live.current.cell.r, live.current.cell.c));
      else if (i === 'back') live.current.onClose();
    });
    return () => {
      window.removeEventListener('keydown', onKey, true);
      unsub();
    };
  }, []);

  const chip = (l: ChordLabel, i?: number) => (
    <button key={`${l}-${i ?? ''}`} type="button" tabIndex={-1} className="gz-ed-chip" style={{ ['--chord-color' as string]: colorFor(l, colorBlind) }} onClick={() => onPick(l)}>
      {i !== undefined && <kbd>{i + 1}</kbd>}
      {l === 'N' ? 'No chord' : l}
    </button>
  );

  return (
    <div className="gz-modal gz-picker" role="presentation" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="gz-modal__panel gz-picker__panel" role="dialog" aria-modal="true" aria-label="Change chord">
        <div className="gz-picker__top">
          <div className="gz-picker__type">
            <h2 className="gz-modal__title">Change chord</h2>
            <label className="gz-picker__field">
              <span className="gz-visually-hidden">Type a chord</span>
              <input
                ref={input}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Type a chord, e.g. F#m7"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                aria-describedby="gz-picker-typed"
              />
            </label>
            <p id="gz-picker-typed" className="gz-small gz-muted" aria-live="polite">
              {text.trim() ? (typed ? <>Enter → <b>{typed === 'N' ? 'no chord' : typed}</b></> : 'Not a chord name') : 'Arrows to browse · Enter to pick · 1–8 recent'}
            </p>
            {recent.length > 0 && (
              <div className="gz-picker__row">
                <span className="gz-picker__rowname">Recent</span>
                {recent.slice(0, 8).map((l, i) => chip(l, i))}
              </div>
            )}
            {inSong.length > 0 && (
              <div className="gz-picker__row">
                <span className="gz-picker__rowname">In this song</span>
                {inSong.slice(0, 12).map((l) => chip(l))}
              </div>
            )}
          </div>
          <ChordDiagram name={previewLabel === 'N' ? 'No chord' : previewLabel} data={previewLabel === 'N' ? null : diagramFor(previewLabel)} color={colorFor(previewLabel, colorBlind)} />
        </div>
        <div className="gz-picker__grid" role="grid" aria-label="All chords">
          {VOCAB_QUALITIES.map((q, r) => (
            <div key={q || 'maj'} role="row" className="gz-picker__gridrow">
              <span className="gz-picker__q" role="rowheader">
                {QUALITY_NAMES[q]}
              </span>
              {SHARP_ROOTS.map((root, c) => {
                const l = root + q;
                const on = cell.r === r && cell.c === c;
                return (
                  <button
                    key={l}
                    type="button"
                    role="gridcell"
                    tabIndex={-1}
                    aria-selected={on}
                    className={`gz-picker__cell ${on ? 'is-focused' : ''} ${l === current ? 'is-current' : ''}`}
                    style={{ ['--chord-color' as string]: colorFor(l, colorBlind) }}
                    onMouseEnter={() => setCell({ r, c })}
                    onClick={() => onPick(l)}
                  >
                    {l}
                  </button>
                );
              })}
            </div>
          ))}
          <div role="row" className="gz-picker__gridrow">
            <span className="gz-picker__q" role="rowheader" />
            <button
              type="button"
              role="gridcell"
              tabIndex={-1}
              aria-selected={cell.r === ROWS}
              className={`gz-picker__cell gz-picker__cell--none ${cell.r === ROWS ? 'is-focused' : ''} ${current === 'N' ? 'is-current' : ''}`}
              onMouseEnter={() => setCell({ r: ROWS, c: 0 })}
              onClick={() => onPick('N')}
            >
              No chord (N)
            </button>
          </div>
        </div>
        <div className="gz-modal__actions">
          <button type="button" className="gz-btn gz-btn--ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="gz-btn" onClick={() => onPick(previewLabel)}>
            Use {previewLabel === 'N' ? 'no chord' : previewLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
