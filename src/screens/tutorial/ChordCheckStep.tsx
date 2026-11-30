import { useEffect, useRef, useState } from 'react';
import { sfx } from '../../audio/sfx';
import type { ChordLabel } from '../../types';
import { ChordDiagram } from '../../ui/ChordDiagram';
import { useSettings } from '../../ui/SettingsContext';
import { colorFor, diagramFor } from '../play/gameBridge';
import type { MicStrum } from '../play/input';
import { LevelMeter } from '../play/LevelMeter';
import type { MicErrorCode, MicHandle } from '../play/micBridge';
import { useMicStatus } from '../play/useMic';
import { MicErrorHelp, MicStatusNote, StepActions, StepTitle } from './StepParts';

export const CHECK_CHORDS: readonly ChordLabel[] = ['G', 'C', 'D', 'Em'];
/** Wrong strums before "skip this chord" + tips appear. */
export const TRIES_BEFORE_SKIP = 3;

type Outcome = 'ok' | 'skipped';

/**
 * Chord check: G, C, D, Em one at a time. Waits for a strum the mic says is
 * the right chord, showing what it hears live. After 3 misses: tips + skip.
 */
export function ChordCheckStep({
  mic,
  micError,
  startMic,
  onDone,
  onSkip,
  onBack,
}: {
  mic: MicHandle | null;
  micError: MicErrorCode | null;
  startMic: () => void;
  onDone: (outcomes: Outcome[]) => void;
  onSkip: () => void;
  onBack: () => void;
}) {
  const { settings } = useSettings();
  const [index, setIndex] = useState(0);
  const [fails, setFails] = useState(0);
  const [heard, setHeard] = useState<{ s: MicStrum; id: number } | null>(null);
  const [passed, setPassed] = useState(false);
  const outcomes = useRef<Outcome[]>([]);
  const target = CHECK_CHORDS[index];
  const status = useMicStatus(mic);
  const live = useRef({ target, passed });
  live.current = { target, passed };

  useEffect(() => {
    if (!mic && !micError) startMic();
  }, [mic, micError, startMic]);

  useEffect(() => {
    if (!mic) return;
    let id = 0;
    mic.setExpectedChordProvider(() => live.current.target);
    const off = mic.onStrum((s) => {
      if (live.current.passed) return;
      setHeard({ s, id: ++id });
      const ok = s.chordOk ?? s.chord === live.current.target;
      if (ok) {
        setPassed(true);
        sfx.play('perfect', 0.6);
      } else {
        setFails((f) => f + 1);
        sfx.play('miss', 0.35);
      }
    });
    return () => {
      off();
      mic.setExpectedChordProvider(() => null);
    };
  }, [mic]);

  const advance = (o: Outcome) => {
    outcomes.current = [...outcomes.current, o];
    if (index + 1 >= CHECK_CHORDS.length) {
      onDone(outcomes.current);
      return;
    }
    setIndex(index + 1);
    setFails(0);
    setHeard(null);
    setPassed(false);
  };

  // Right chord: celebrate briefly, then the next one.
  useEffect(() => {
    if (!passed) return;
    const t = window.setTimeout(() => advance('ok'), 1100);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- advance closes over the current index on purpose
  }, [passed]);

  const s = heard?.s;
  const heardChord = s && s.chord && s.chord !== 'N' ? s.chord : null;
  const stuck = fails >= TRIES_BEFORE_SKIP;

  return (
    <section className="gz-tut__step gz-tut__chords" aria-labelledby="gz-chords-title">
      <StepTitle kicker={`Chord ${index + 1} of ${CHECK_CHORDS.length}`}>
        <span id="gz-chords-title">Strum {target}</span>
      </StepTitle>
      <div className="gz-chordcheck">
        <div className={`gz-chordcheck__target ${passed ? 'is-passed' : ''}`}>
          <ChordDiagram name={target} data={diagramFor(target)} color={colorFor(target, settings.colorBlind)} label="Play this" />
        </div>
        <div className="gz-chordcheck__heard" aria-live="polite">
          <span className="gz-tut__kicker">The mic hears</span>
          <span key={heard?.id} className={`gz-chordcheck__name ${passed ? 'is-ok' : heardChord ? 'is-wrong' : ''}`}>
            {heardChord ?? (s ? '?' : '…')}
          </span>
          <span className="gz-small gz-muted">{passed ? 'Nice — that’s it!' : s ? `Not quite (${fails} ${fails === 1 ? 'try' : 'tries'})` : 'Strum all six strings once and let it ring'}</span>
          <LevelMeter mic={mic} sensitivity={settings.micSensitivity} />
          <MicStatusNote status={status} />
        </div>
      </div>
      <ol className="gz-chordcheck__list" aria-label="Chords">
        {CHECK_CHORDS.map((c, i) => (
          <li key={c} className={i < index ? 'is-done' : i === index ? 'is-now' : ''}>
            {c}
          </li>
        ))}
      </ol>
      {!mic && micError && <MicErrorHelp code={micError} />}
      {stuck && !passed && (
        <ul className="gz-tip gz-help-steps" aria-label="Tips">
          <li>Tune up: an out-of-tune string can turn {target} into another chord.</li>
          <li>Move closer to the mic (or the mic closer to the guitar) and strum firmly.</li>
          <li>Press just behind the frets so every note rings — no buzzing or muted strings.</li>
          <li>Hearing nothing? Raise Mic sensitivity in Settings → Input.</li>
        </ul>
      )}
      <StepActions
        onBack={onBack}
        actions={[
          ...(stuck && !passed ? [{ label: `Skip ${target}`, onSelect: () => advance('skipped') }] : []),
          { label: 'Skip chord check', variant: 'ghost' as const, onSelect: onSkip },
        ]}
      />
    </section>
  );
}
