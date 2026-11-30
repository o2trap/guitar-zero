import { useEffect, useMemo, useRef, useState } from 'react';
import { sfx } from '../../audio/sfx';
import { defaultSongAligner, FALLBACK_TEXT, type AlignOutcome, type SongAligner } from '../../sheet/audioAlign';
import { EXAMPLE_SHEET } from '../../sheet/example';
import { parseSheet, type ParsedSheet } from '../../sheet/parseSheet';
import type { ChordEvent, SongRecord } from '../../types';
import { ChordDiagram } from '../../ui/ChordDiagram';
import { subscribePad } from '../../ui/gamepad';
import { signed } from '../../ui/format';
import { colorFor, diagramFor } from '../play/gameBridge';

type Phase =
  | { kind: 'idle' }
  /** Listening to the recording (first time for this song) or lining up (cached scores). */
  | { kind: 'busy'; listening: boolean; progress: number }
  /** The sheet doesn't seem to fit the recording, or the audio couldn't be used: the player decides. */
  | { kind: 'check'; outcome: AlignOutcome; sheet: ParsedSheet };

const pct = (x: number) => `${Math.round(Math.max(0, Math.min(1, x)) * 100)}%`;
const wrapTranspose = (t: number) => (t > 11 ? t - 12 : t < -11 ? t + 12 : t);

/**
 * "Paste a chord sheet": a big text box, a live preview of what was understood (sections, chords
 * with diagrams, capo/transpose, warnings) and "Use these chords", which lines the sheet up with the
 * song's recording (sheet/audioAlign.ts → sheet/hmmAlign.ts; songs without stored audio fall back
 * to sheet/align.ts) and hands the timed chords to the editor for timing fixes. When the sheet
 * doesn't seem to match the recording, it says so and offers the best transposition it found.
 * The text never leaves the device (it isn't even stored).
 */
export function SheetPaste({
  song,
  colorBlind,
  aligner: alignerProp,
  onUse,
  onCancel,
}: {
  song: SongRecord;
  colorBlind: boolean;
  aligner?: SongAligner;
  onUse: (chords: ChordEvent[], sheet: ParsedSheet, outcome: AlignOutcome) => void;
  onCancel: () => void;
}) {
  const aligner = useMemo(() => alignerProp ?? defaultSongAligner(), [alignerProp]);
  const [text, setText] = useState('');
  const [capo, setCapo] = useState<number | null>(null);
  const [transpose, setTranspose] = useState(0);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [error, setError] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const job = useRef<AbortController | null>(null);
  const parsed = useMemo(() => parseSheet(text, { capo: capo ?? undefined, transpose }), [text, capo, transpose]);
  const empty = !text.trim();
  const unique = useMemo(() => [...new Set(parsed.sequence.filter((l) => l !== 'N'))], [parsed.sequence]);
  const shift = parsed.capo + parsed.transpose;
  const avail = aligner.availability(song);
  const busy = phase.kind === 'busy';

  // A changed sheet / capo / transpose makes an earlier "doesn't match" verdict stale.
  useEffect(() => {
    setPhase((p) => (p.kind === 'check' && p.sheet !== parsed ? { kind: 'idle' } : p));
  }, [parsed]);
  useEffect(() => () => job.current?.abort(), []);

  const finish = (outcome: AlignOutcome, sheet: ParsedSheet) => {
    sfx.play('select');
    onUse(outcome.chords, sheet, outcome);
  };

  const run = async (sheet: ParsedSheet) => {
    if (sheet.sequence.length === 0) return;
    job.current?.abort();
    const ac = new AbortController();
    job.current = ac;
    setError(null);
    setPhase({ kind: 'busy', listening: avail.audio && !aligner.isReady(song), progress: 0 });
    try {
      const outcome = await aligner.align(sheet, song, {
        signal: ac.signal,
        onProgress: (p) => !ac.signal.aborted && setPhase({ kind: 'busy', listening: true, progress: p.progress }),
      });
      if (ac.signal.aborted) return;
      const doubtful = outcome.method === 'audio' ? !outcome.alignment?.matches : outcome.reason === 'failed';
      if (doubtful) {
        sfx.play('back');
        setPhase({ kind: 'check', outcome, sheet });
      } else {
        setPhase({ kind: 'idle' });
        finish(outcome, sheet);
      }
    } catch (err) {
      if (ac.signal.aborted) return;
      setPhase({ kind: 'idle' });
      setError(err instanceof Error && err.message ? err.message : "Couldn't line the sheet up with this song.");
    }
  };
  const use = () => {
    if (parsed.sequence.length === 0 || busy) return;
    if (phase.kind === 'check') finish(phase.outcome, phase.sheet);
    else void run(parsed);
  };
  const stop = () => {
    job.current?.abort();
    setPhase({ kind: 'idle' });
  };
  const acceptTranspose = (semitones: number) => {
    const next = wrapTranspose(transpose + semitones);
    setTranspose(next);
    void run(parseSheet(text, { capo: capo ?? undefined, transpose: next }));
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
        live.current.use();
      }
    };
    window.addEventListener('keydown', onKey, true);
    const unsub = subscribePad((i) => {
      if (i === 'back') live.current.onCancel();
      else if (i === 'start') live.current.use();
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
        {phase.kind === 'check' && <AlignCheck phase={phase} onTranspose={acceptTranspose} onUse={use} onBack={() => setPhase({ kind: 'idle' })} />}
        {error && <p className="gz-warn">{error}</p>}
      </section>

      <div className="gz-sheet__actions">
        {phase.kind === 'busy' ? (
          <div className="gz-sheet__note gz-sheet__busy" role="status">
            <span className="gz-small">{phase.listening ? `Listening to the song… ${pct(phase.progress)}` : 'Lining the chords up with the song…'}</span>
            {phase.listening && (
              <div className="gz-progress" role="progressbar" aria-label="Listening to the song" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(phase.progress * 100)}>
                <div className="gz-progress__fill" style={{ width: pct(phase.progress) }} />
              </div>
            )}
          </div>
        ) : (
          <p className="gz-small gz-muted gz-sheet__note">
            {avail.audio
              ? aligner.isReady(song)
                ? 'Next, the chords are lined up with the recording and the editor opens so you can check the timing.'
                : 'Next, we listen to the song to line the chords up with it (this takes a moment the first time), then the editor opens so you can check the timing.'
              : `${FALLBACK_TEXT[avail.reason]} The editor opens next so you can fix the timing.`}
          </p>
        )}
        <button type="button" className="gz-btn gz-btn--ghost" onClick={busy ? stop : onCancel}>
          {busy ? 'Stop' : 'Cancel'}
        </button>
        <button type="button" className="gz-btn" disabled={parsed.sequence.length === 0 || busy} onClick={use}>
          {busy ? (phase.listening ? 'Listening…' : 'Lining up…') : phase.kind === 'check' ? 'Use anyway' : 'Use these chords'}
        </button>
      </div>
    </div>
  );
}

/** "Doesn't seem to match" / "couldn't listen" panel shown before anything is used. */
function AlignCheck({
  phase,
  onTranspose,
  onUse,
  onBack,
}: {
  phase: Extract<Phase, { kind: 'check' }>;
  onTranspose: (semitones: number) => void;
  onUse: () => void;
  onBack: () => void;
}) {
  const { outcome } = phase;
  const a = outcome.alignment;
  if (outcome.method === 'estimate' || !a) {
    return (
      <div className="gz-sheet__check" role="alert">
        <p className="gz-sheet__check-title">Couldn't listen to the song</p>
        <p className="gz-small">
          {FALLBACK_TEXT[outcome.reason ?? 'failed']}
          {outcome.error && <span className="gz-muted"> ({outcome.error})</span>}
        </p>
        <div className="gz-sheet__check-actions">
          <button type="button" className="gz-chip" onClick={onUse}>
            Use anyway
          </button>
          <button type="button" className="gz-chip" onClick={onBack}>
            Back to the sheet
          </button>
        </div>
      </div>
    );
  }
  const s = a.suggestion;
  const good = s && s.matches;
  return (
    <div className="gz-sheet__check" role="alert">
      <p className="gz-sheet__check-title">These chords don't seem to match this recording</p>
      <p className="gz-small">
        They fit the audio {pct(a.confidence)}.{' '}
        {good ? (
          <>
            Moved <b>{signed(s.semitones)}</b> semitone{Math.abs(s.semitones) === 1 ? '' : 's'} they fit {pct(s.confidence)}: the sheet is probably in another key, or the capo is
            different.
          </>
        ) : (
          <>Is it the right song? Check the capo and transpose, or use the chords anyway and fix the timing in the editor.</>
        )}
      </p>
      <div className="gz-sheet__check-actions">
        {good && (
          <button type="button" className="gz-chip is-on" onClick={() => onTranspose(s.semitones)}>
            Transpose {signed(s.semitones)} and use
          </button>
        )}
        <button type="button" className="gz-chip" onClick={onUse}>
          {good ? 'Use as written' : 'Use anyway'}
        </button>
        <button type="button" className="gz-chip" onClick={onBack}>
          Back to the sheet
        </button>
      </div>
    </div>
  );
}
