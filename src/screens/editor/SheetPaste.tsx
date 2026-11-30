import { useEffect, useMemo, useRef, useState } from 'react';
import { sfx } from '../../audio/sfx';
import { defaultAligner, type SheetAligner } from '../../sheet/align';
import { EXAMPLE_SHEET } from '../../sheet/example';
import { parseSheet, type ParsedSheet } from '../../sheet/parseSheet';
import type { ChordEvent, SongRecord } from '../../types';
import { ChordDiagram } from '../../ui/ChordDiagram';
import { subscribePad } from '../../ui/gamepad';
import { signed } from '../../ui/format';
import { colorFor, diagramFor } from '../play/gameBridge';

/**
 * "Paste a chord sheet": a big text box, a live preview of what was understood (sections, chords
 * with diagrams, capo/transpose, warnings) and "Use these chords", which lines the sheet up with the
 * song (see sheet/align.ts) and hands the timed chords to the editor for timing fixes.
 * The text never leaves the device (it isn't even stored).
 */
export function SheetPaste({
  song,
  colorBlind,
  aligner = defaultAligner,
  onUse,
  onCancel,
}: {
  song: SongRecord;
  colorBlind: boolean;
  aligner?: SheetAligner;
  onUse: (chords: ChordEvent[], sheet: ParsedSheet) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState('');
  const [capo, setCapo] = useState<number | null>(null);
  const [transpose, setTranspose] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const parsed = useMemo(() => parseSheet(text, { capo: capo ?? undefined, transpose }), [text, capo, transpose]);
  const empty = !text.trim();
  const unique = useMemo(() => [...new Set(parsed.sequence.filter((l) => l !== 'N'))], [parsed.sequence]);
  const shift = parsed.capo + parsed.transpose;

  const use = async () => {
    if (parsed.sequence.length === 0 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const chords = await aligner.align(parsed, song.chart);
      sfx.play('select');
      onUse(chords, parsed);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "Couldn't line the sheet up with this song.");
      setBusy(false);
    }
  };
  const live = useRef({ use, onCancel });
  live.current = { use, onCancel };

  useEffect(() => {
    if (!window.matchMedia?.('(pointer: coarse)').matches) area.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        live.current.onCancel();
      } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        void live.current.use();
      }
    };
    window.addEventListener('keydown', onKey, true);
    const unsub = subscribePad((i) => {
      if (i === 'back') live.current.onCancel();
      else if (i === 'start') void live.current.use();
    });
    return () => {
      window.removeEventListener('keydown', onKey, true);
      unsub();
    };
  }, []);

  const step = (v: number, d: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v + d));

  return (
    <div className="gz-sheet">
      <div className="gz-sheet__input">
        <label htmlFor="gz-sheet-text" className="gz-sheet__label">
          Paste the chord sheet for <b>{song.title}</b>
        </label>
        <textarea
          id="gz-sheet-text"
          ref={area}
          className="gz-sheet__text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={'Paste chords from a chord website here, for example:\n\n[Verse]\nG        D\nSome words of the song\nEm       C\nMore words…\n\nChord-over-lyrics, [C]ChordPro, | C . . . | bars, Capo, x2 and Repeat chorus all work.'}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
        />
        <div className="gz-sheet__inputbar">
          <p className="gz-sheet__privacy">
            <span aria-hidden="true">🔒</span> Your pasted sheet stays on this device.
          </p>
          <span className="gz-sheet__grow" />
          {empty ? (
            <button type="button" className="gz-chip" onClick={() => setText(EXAMPLE_SHEET)}>
              Try an example
            </button>
          ) : (
            <button type="button" className="gz-chip" onClick={() => setText('')}>
              Clear
            </button>
          )}
        </div>
      </div>

      <section className="gz-sheet__preview" aria-label="What we understood" aria-live="polite">
        <div className="gz-sheet__controls">
          <div className="gz-stepper" role="group" aria-label="Capo">
            <span className="gz-stepper__label">Capo</span>
            <button type="button" className="gz-stepper__btn" aria-label="Capo down" onClick={() => setCapo(step(parsed.capo, -1, 0, 12))}>
              −
            </button>
            <span className="gz-stepper__value">{parsed.capo === 0 ? 'none' : parsed.capo}</span>
            <button type="button" className="gz-stepper__btn" aria-label="Capo up" onClick={() => setCapo(step(parsed.capo, 1, 0, 12))}>
              +
            </button>
            {parsed.detectedCapo !== null && capo === null && <span className="gz-stepper__note">from the sheet</span>}
            {capo !== null && parsed.detectedCapo !== capo && (
              <button type="button" className="gz-stepper__note gz-linkbtn" onClick={() => setCapo(null)}>
                {parsed.detectedCapo === null ? 'auto' : `sheet says ${parsed.detectedCapo}`}
              </button>
            )}
          </div>
          <div className="gz-stepper" role="group" aria-label="Transpose">
            <span className="gz-stepper__label">Transpose</span>
            <button type="button" className="gz-stepper__btn" aria-label="Transpose down" onClick={() => setTranspose((t) => step(t, -1, -11, 11))}>
              −
            </button>
            <span className="gz-stepper__value">{transpose === 0 ? '0' : signed(transpose)}</span>
            <button type="button" className="gz-stepper__btn" aria-label="Transpose up" onClick={() => setTranspose((t) => step(t, 1, -11, 11))}>
              +
            </button>
          </div>
        </div>

        {empty ? (
          <p className="gz-muted gz-sheet__hint">The chords we find show up here, section by section, before anything changes.</p>
        ) : (
          <>
            <p className="gz-sheet__summary">
              <b>{parsed.sequence.length}</b> chords in <b>{parsed.sections.length}</b> section{parsed.sections.length === 1 ? '' : 's'}
              {shift !== 0 && <span className="gz-muted"> · shapes as written, sounding {signed(shift)} semitone{Math.abs(shift) === 1 ? '' : 's'}</span>}
            </p>
            {unique.length > 0 && (
              <div className="gz-sheet__diagrams">
                {unique.slice(0, 10).map((l) => (
                  <ChordDiagram key={l} size="sm" name={l} data={diagramFor(l)} color={colorFor(l, colorBlind)} />
                ))}
              </div>
            )}
            <ol className="gz-sheet__sections">
              {parsed.sections.map((s, i) => (
                <li key={i} className="gz-sheet__section">
                  <span className="gz-sheet__sname">
                    {s.name || 'Chords'}
                    {s.repeat > 1 && <span className="gz-sheet__tag">×{s.repeat}</span>}
                    {s.ref && <span className="gz-sheet__tag">repeat</span>}
                  </span>
                  <span className="gz-sheet__chords">
                    {s.chords.map((c, j) => (
                      <span key={j} className="gz-ed-chip gz-ed-chip--static" style={{ ['--chord-color' as string]: colorFor(c.label, colorBlind) }} title={c.written !== c.sounding ? `Written ${c.written}` : undefined}>
                        {c.label === 'N' ? 'N.C.' : c.sounding}
                        {shift !== 0 && c.label !== 'N' && <small>{c.written}</small>}
                      </span>
                    ))}
                  </span>
                </li>
              ))}
            </ol>
          </>
        )}
        {parsed.warnings.length > 0 && !empty && (
          <ul className="gz-sheet__warnings">
            {parsed.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        )}
        {error && <p className="gz-warn">{error}</p>}
      </section>

      <div className="gz-sheet__actions">
        <p className="gz-small gz-muted gz-sheet__note">Next, the editor opens with these chords spread over the song so you can fix the timing.</p>
        <button type="button" className="gz-btn gz-btn--ghost" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="gz-btn" disabled={parsed.sequence.length === 0 || busy} onClick={() => void use()}>
          {busy ? 'Lining up…' : 'Use these chords'}
        </button>
      </div>
    </div>
  );
}
