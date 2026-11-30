import { useEffect, useReducer, useRef, useState } from 'react';
import { sfx, unlockAudio } from '../../audio/sfx';
import { DIFFICULTY_LABELS, type InputMode, type Settings } from '../../types';
import { signed } from '../../ui/format';
import { HeadphonesIcon, HeadphonesWhy } from '../../ui/HeadphonesGate';
import { useSettings } from '../../ui/SettingsContext';
import type { MicStrum } from '../play/input';
import { LevelMeter } from '../play/LevelMeter';
import { useMic, useMicStatus } from '../play/useMic';
import { CalibrationStep } from './CalibrationStep';
import { ChordCheckStep } from './ChordCheckStep';
import { demoBacking } from './demoAudio';
import { DEMO_BPM, DEMO_PROGRESSION, DEMO_TITLE, demoDuration } from './demoSong';
import { MicErrorHelp, MicStatusNote, StepActions, StepTitle } from './StepParts';
import { currentStep, initialTutorial, inputModePatch, STEP_LABELS, tutorialReducer, type StepId } from './steps';

/**
 * The tutorial: game-styled steps with progress dots and skip.
 *   welcome (headphones) → mic (permission + meter) → calibrate → chords → practice → done
 * Tap players skip the mic and chord steps. `only` runs one step (Settings → Re-run calibration).
 */
export function TutorialScreen({
  startAt,
  only = false,
  onExit,
  onPlayPractice,
  onSongSelect,
  onComplete,
}: {
  startAt?: StepId;
  only?: boolean;
  onExit: () => void;
  onPlayPractice: (backing: AudioBuffer) => void;
  onSongSelect: () => void;
  onComplete: () => void;
}) {
  const { settings, update } = useSettings();
  const [state, dispatch] = useReducer(tutorialReducer, { mode: settings.inputMode, startAt, only }, initialTutorial);
  const step = currentStep(state);
  const mic = useMic(settings.micDeviceId);
  const [chordsPassed, setChordsPassed] = useState<number | null>(null);

  useEffect(() => {
    if (state.finished) onExit();
  }, [state.finished, onExit]);

  // Steps that don't listen shouldn't keep the mic open (and the play screen opens its own).
  const listens = step === 'mic' || step === 'calibrate' || step === 'chords';
  const stopMic = mic.stop;
  useEffect(() => {
    if (!listens) stopMic();
  }, [listens, stopMic]);

  const next = () => dispatch({ type: 'next' });
  const back = () => (state.index > 0 && !state.only ? dispatch({ type: 'back' }) : onExit());
  const setMode = (mode: InputMode) => {
    update(inputModePatch(settings, mode));
    dispatch({ type: 'setMode', mode });
  };

  let body: JSX.Element;
  switch (step) {
    case 'welcome':
      body = (
        <section className="gz-tut__step gz-tut__welcome">
          <StepTitle kicker="Welcome to Guitar Zero">Grab your guitar</StepTitle>
          <p className="gz-tut__lead">
            A few quick steps: headphones, mic, timing, four chords, then a short song. About three minutes.
          </p>
          <div className="gz-gate gz-gate--big">
            <HeadphonesIcon />
            <p className="gz-gate__lead">Put on headphones — the game hears your guitar, not the song.</p>
          </div>
          <HeadphonesWhy />
          <StepActions
            onBack={onExit}
            actions={[
              {
                label: "I'm wearing headphones",
                onSelect: () => {
                  unlockAudio();
                  update({ ...inputModePatch(settings, 'mic'), headphonesConfirmed: true });
                  dispatch({ type: 'setMode', mode: 'mic' });
                  next();
                },
              },
              {
                label: 'No mic — use tap mode',
                variant: 'ghost',
                onSelect: () => {
                  unlockAudio();
                  setMode('tap');
                  next();
                },
              },
            ]}
          />
        </section>
      );
      break;
    case 'mic':
      body = <MicStep mic={mic} sensitivity={settings.micSensitivity} onNext={next} onTap={() => setMode('tap')} onBack={back} />;
      break;
    case 'calibrate':
      body = (
        <CalibrationStep
          mode={state.mode}
          mic={mic.mic}
          micError={mic.error}
          micStarting={mic.starting}
          startMic={mic.start}
          onSaved={next}
          onSkip={() => dispatch({ type: 'skip' })}
          onBack={back}
        />
      );
      break;
    case 'chords':
      body = (
        <ChordCheckStep
          mic={mic.mic}
          micError={mic.error}
          startMic={mic.start}
          onDone={(o) => {
            setChordsPassed(o.filter((x) => x === 'ok').length);
            next();
          }}
          onSkip={() => dispatch({ type: 'skip' })}
          onBack={back}
        />
      );
      break;
    case 'practice':
      body = <PracticeStep mode={state.mode} onPlay={onPlayPractice} onSkip={() => dispatch({ type: 'skip' })} onBack={back} />;
      break;
    case 'done':
      body = <DoneStep settings={settings} chordsPassed={chordsPassed} onSongSelect={onSongSelect} onMenu={onExit} onComplete={onComplete} />;
      break;
  }

  return (
    <main className="gz-screen gz-tut" data-step={step}>
      <header className="gz-tut__head">
        <h1 className="gz-heading gz-tut__h1">{state.only ? STEP_LABELS[step] : 'Tutorial'}</h1>
        {!state.only && (
          <ol className="gz-dots" aria-label={`Step ${state.index + 1} of ${state.steps.length}: ${STEP_LABELS[step]}`}>
            {state.steps.map((s, i) => (
              <li key={s} className={`gz-dots__dot ${i < state.index ? 'is-done' : ''} ${i === state.index ? 'is-now' : ''}`} aria-current={i === state.index ? 'step' : undefined}>
                <span className="gz-visually-hidden">{STEP_LABELS[s]}</span>
              </li>
            ))}
          </ol>
        )}
        <button
          type="button"
          className="gz-chip gz-tut__skip"
          tabIndex={-1}
          onClick={() => {
            sfx.play('back');
            onExit();
          }}
        >
          {state.only ? 'Cancel' : 'Skip tutorial'}
        </button>
      </header>
      <div className="gz-screen__body">
        <div className="gz-panel gz-tut__panel">{body}</div>
      </div>
      <footer className="gz-hint" aria-hidden="true">
        ←→ move · Enter select · Esc back
      </footer>
    </main>
  );
}

function MicStep({
  mic,
  sensitivity,
  onNext,
  onTap,
  onBack,
}: {
  mic: ReturnType<typeof useMic>;
  sensitivity: number;
  onNext: () => void;
  onTap: () => void;
  onBack: () => void;
}) {
  const [heard, setHeard] = useState(false);
  const [lastChord, setLastChord] = useState<string | null>(null);
  const loud = useRef(false);
  const m = mic.mic;
  const status = useMicStatus(m);
  useEffect(() => {
    if (!m) return;
    m.setExpectedChordProvider(() => null);
    return m.onStrum((s: MicStrum) => {
      setHeard(true);
      if (s.chord && s.chord !== 'N') setLastChord(s.chord);
    });
  }, [m]);
  return (
    <section className="gz-tut__step gz-tut__mic">
      <StepTitle kicker="Microphone">{m ? 'Strum any chord — watch the meter' : 'Let the game hear you'}</StepTitle>
      {!m && !mic.error && (
        <p className="gz-tut__lead">
          Your browser will ask to use the microphone. The sound is analysed on this device and thrown away: nothing is recorded or uploaded.
        </p>
      )}
      {mic.error && <MicErrorHelp code={mic.error} />}
      {m && (
        <>
          <MicStatusNote status={status} />
          <LevelMeter
            mic={m}
            sensitivity={sensitivity}
            onLevel={(v) => {
              if (!loud.current && v > 0.55) {
                loud.current = true;
                setHeard(true);
              }
            }}
          />
          <p className={`gz-tut__status ${heard ? 'gz-ok' : 'gz-muted'}`} role="status">
            {heard ? `Heard you!${lastChord ? ` (sounded like ${lastChord})` : ''}` : 'Play a few strums. The bar should jump past the line.'}
          </p>
          <p className="gz-muted gz-small">Meter not moving? Pick another mic or raise the sensitivity in Settings → Input.</p>
        </>
      )}
      {mic.starting && <p className="gz-muted gz-pulse">Waiting for permission…</p>}
      <StepActions
        onBack={onBack}
        actions={
          m
            ? [{ label: heard ? 'Next' : 'Next anyway', variant: heard ? 'primary' : 'ghost', onSelect: onNext }]
            : [
                { label: mic.error ? 'Try again' : 'Allow microphone', onSelect: mic.start, disabled: mic.starting },
                { label: 'Use tap mode', variant: 'ghost', onSelect: onTap },
              ]
        }
      />
    </section>
  );
}

function PracticeStep({ mode, onPlay, onSkip, onBack }: { mode: InputMode; onPlay: (b: AudioBuffer) => void; onSkip: () => void; onBack: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // Start rendering the backing track as soon as the step shows.
  useEffect(() => {
    void demoBacking().catch(() => undefined);
  }, []);
  const play = () => {
    unlockAudio();
    setBusy(true);
    setErr(null);
    demoBacking().then(onPlay, (e: unknown) => {
      setBusy(false);
      setErr(e instanceof Error ? e.message : "Couldn't build the practice track.");
    });
  };
  return (
    <section className="gz-tut__step gz-tut__practice">
      <StepTitle kicker="Practice song">{DEMO_TITLE}</StepTitle>
      <div className="gz-tut__song">
        <div className="gz-tut__song-art" aria-hidden="true">
          {DEMO_PROGRESSION.map((c) => (
            <span key={c}>{c}</span>
          ))}
        </div>
        <dl className="gz-tut__facts">
          <div>
            <dt>Chords</dt>
            <dd>{DEMO_PROGRESSION.join(' – ')}</dd>
          </div>
          <div>
            <dt>Tempo</dt>
            <dd>{DEMO_BPM} BPM</dd>
          </div>
          <div>
            <dt>Level</dt>
            <dd>{DIFFICULTY_LABELS.beginner}</dd>
          </div>
          <div>
            <dt>Length</dt>
            <dd>{Math.round(demoDuration())} s</dd>
          </div>
        </dl>
      </div>
      <ul className="gz-help-steps">
        <li>Chords fly down the highway. Strum once as each one hits the line.</li>
        <li>{mode === 'mic' ? 'Play the chord shown on the card — the mic checks it.' : 'Tap Space / the STRUM button (or gamepad A) on each one.'}</li>
        <li>The guide guitar in the track strums with you. Pause any time with Esc.</li>
      </ul>
      {err && <p className="gz-warn">{err}</p>}
      <StepActions
        onBack={onBack}
        actions={[
          { label: busy ? 'Building track…' : 'Play', onSelect: play, disabled: busy },
          { label: 'Skip', variant: 'ghost', onSelect: onSkip },
        ]}
      />
    </section>
  );
}

function DoneStep({
  settings,
  chordsPassed,
  onSongSelect,
  onMenu,
  onComplete,
}: {
  settings: Settings;
  chordsPassed: number | null;
  onSongSelect: () => void;
  onMenu: () => void;
  onComplete: () => void;
}) {
  const done = useRef(onComplete);
  useEffect(() => {
    done.current();
  }, []);
  return (
    <section className="gz-tut__step gz-tut__done">
      <StepTitle kicker="All set">{settings.calibrated ? "You're calibrated" : "You're ready"}</StepTitle>
      <dl className="gz-tut__facts">
        <div>
          <dt>Input</dt>
          <dd>{settings.inputMode === 'mic' ? 'Microphone' : 'Tap / keys'}</dd>
        </div>
        <div>
          <dt>Latency offset</dt>
          <dd>
            {signed(settings.latencyOffsetMs)} ms{settings.calibrated ? '' : ' (not measured)'}
          </dd>
        </div>
        {chordsPassed !== null && (
          <div>
            <dt>Chords checked</dt>
            <dd>{chordsPassed}/4</dd>
          </div>
        )}
      </dl>
      <p className="gz-tut__lead">Add a song from your device (or YouTube) and play along. Re-run calibration any time from Settings → Input.</p>
      <StepActions
        onBack={onMenu}
        actions={[
          { label: 'Song select', onSelect: onSongSelect },
          { label: 'Main menu', variant: 'ghost', onSelect: onMenu },
        ]}
      />
    </section>
  );
}
