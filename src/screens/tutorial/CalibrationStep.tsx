import { useEffect, useRef, useState } from 'react';
import { getAudioContext, unlockAudio } from '../../audio/sfx';
import type { InputMode } from '../../types';
import { signed } from '../../ui/format';
import { subscribePad } from '../../ui/gamepad';
import { useSettings } from '../../ui/SettingsContext';
import { CtxPerfMap } from '../play/input';
import { micDeps, type LatencyEstimate, type MicErrorCode, type MicHandle } from '../play/micBridge';
import { useMicStatus } from '../play/useMic';
import { beatHits, CAL_BEATS, CAL_BPM, CAL_COUNT_IN, clickPlan, describeCalibration, inputsInWindow, toLatencySetting, type ClickPlan } from './calibrate';
import { MicErrorHelp, MicStatusNote, StepActions, StepTitle } from './StepParts';

type Phase = 'intro' | 'run' | 'result';

interface Result {
  est: LatencyEstimate;
  hits: (number | null)[];
}

/** One metronome click on the shared context (through the player's headphones). */
function click(ctx: AudioContext, at: number, accent: boolean): void {
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = 'square';
  o.frequency.value = accent ? 1760 : 1100;
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(accent ? 0.35 : 0.2, at + 0.002);
  g.gain.exponentialRampToValueAtTime(0.0001, at + 0.05);
  o.connect(g).connect(ctx.destination);
  o.start(at);
  o.stop(at + 0.06);
}

/**
 * Latency calibration: 4 count-in clicks then 8 clicks at 90 bpm with a
 * visual pulse. Mic players strum muted strings on each click; tap players
 * press Space / Enter / the pad / gamepad A. `estimateLatency` → Settings.
 */
export function CalibrationStep({
  mode,
  mic,
  micError,
  micStarting,
  startMic,
  onSaved,
  onSkip,
  onBack,
}: {
  mode: InputMode;
  mic: MicHandle | null;
  micError: MicErrorCode | null;
  micStarting: boolean;
  startMic: () => void;
  onSaved: () => void;
  onSkip: () => void;
  onBack: () => void;
}) {
  const { settings, update } = useSettings();
  const [phase, setPhase] = useState<Phase>('intro');
  const [beat, setBeat] = useState<number>(-CAL_COUNT_IN - 1);
  const [hits, setHits] = useState<(number | null)[]>(() => Array(CAL_BEATS).fill(null));
  const [result, setResult] = useState<Result | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [run, setRun] = useState(0);
  // Buttons ignore keys for a moment after the result appears: an extra tap on Space must not hit "Try again".
  const [armed, setArmed] = useState(true);
  useEffect(() => {
    if (phase !== 'result') return;
    setArmed(false);
    const t = window.setTimeout(() => setArmed(true), 900);
    return () => window.clearTimeout(t);
  }, [phase]);
  const pulseRef = useRef<HTMLDivElement>(null);
  const tapRef = useRef<((perfMs: number) => void) | null>(null);
  const needMic = mode === 'mic';
  const micStatus = useMicStatus(needMic ? mic : null);

  useEffect(() => {
    if (needMic && !mic && !micError && !micStarting) startMic();
  }, [needMic, mic, micError, micStarting, startMic]);

  useEffect(() => {
    if (phase !== 'run') return;
    const ctx = getAudioContext();
    if (!ctx) {
      setProblem('Web Audio is not available in this browser.');
      setPhase('intro');
      return;
    }
    const outLat = (Number(ctx.outputLatency) || 0) + (Number(ctx.baseLatency) || 0);
    const plan0 = clickPlan(ctx.currentTime + 0.6, CAL_BPM, CAL_COUNT_IN, CAL_BEATS);
    plan0.countIn.forEach((t) => click(ctx, t, false));
    plan0.beats.forEach((t) => click(ctx, t, true));
    // Compare against what the player HEARS.
    const heard: ClickPlan = { countIn: plan0.countIn.map((t) => t + outLat), beats: plan0.beats.map((t) => t + outLat), period: plan0.period };
    const all = [...heard.countIn, ...heard.beats];

    const shared = new CtxPerfMap();
    const micMap = new CtxPerfMap();
    const sample = () => {
      shared.sample(ctx.currentTime, performance.now());
      if (mic && mic.ctx !== ctx) micMap.sample(mic.ctx.currentTime, performance.now());
    };
    sample();
    const sampler = window.setInterval(sample, 25);
    const inputs: number[] = [];
    const add = (t: number) => {
      if (!Number.isFinite(t)) return;
      inputs.push(t);
      setHits(beatHits(heard.beats, inputsInWindow(inputs, heard), heard.period));
    };

    let offMic = () => {};
    if (needMic && mic) {
      mic.setExpectedChordProvider(() => null);
      // Onsets (~30 ms after the attack, no chord needed: muted chops count), same clock as Strum.ctxTime.
      offMic = mic.onOnset((o) => add(mic.ctx === ctx ? o.time : shared.ctxAt(micMap.perfAt(o.time))));
    }
    tapRef.current = needMic ? null : (perfMs) => add(shared.ctxAt(perfMs));
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setPhase('intro'); // cancel this run
        return;
      }
      if (e.key === ' ' || e.key === 'Enter' || e.code === 'Space') {
        e.preventDefault();
        if (!e.repeat) tapRef.current?.(e.timeStamp);
      }
    };
    window.addEventListener('keydown', onKey);
    const offPad = subscribePad((i) => {
      if (i === 'confirm') tapRef.current?.(performance.now());
    });

    let raf = 0;
    let lastIdx = -999;
    const frame = () => {
      raf = requestAnimationFrame(frame);
      const now = ctx.currentTime;
      let idx = -1;
      for (let i = 0; i < all.length; i++) if (all[i] <= now) idx = i;
      if (idx !== lastIdx && idx >= 0) {
        lastIdx = idx;
        setBeat(idx - CAL_COUNT_IN);
      }
      const since = idx >= 0 ? now - all[idx] : 1;
      pulseRef.current?.style.setProperty('--pulse', Math.max(0, 1 - since / 0.35).toFixed(3));
    };
    raf = requestAnimationFrame(frame);

    const endAt = heard.beats[heard.beats.length - 1] + 0.9;
    const timer = window.setTimeout(
      () => {
        const used = inputsInWindow(inputs, heard);
        let est: LatencyEstimate;
        try {
          est = micDeps().estimateLatency(heard.beats, used);
        } catch {
          est = { offsetMs: 0, jitterMs: 0, matched: 0, ok: false };
        }
        setResult({ est, hits: beatHits(heard.beats, used, heard.period) });
        setPhase('result');
      },
      Math.max(0, (endAt - ctx.currentTime) * 1000),
    );

    return () => {
      window.clearInterval(sampler);
      window.clearTimeout(timer);
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKey);
      offPad();
      offMic();
      tapRef.current = null;
    };
  }, [phase, run, needMic, mic]);

  const begin = () => {
    unlockAudio(); // inside the click / key gesture (iOS)
    void mic?.ctx.resume?.().catch(() => undefined);
    setProblem(null);
    setResult(null);
    setHits(Array(CAL_BEATS).fill(null));
    setBeat(-CAL_COUNT_IN - 1);
    setRun((r) => r + 1);
    setPhase('run');
  };

  const save = () => {
    if (!result) return;
    update({ latencyOffsetMs: toLatencySetting(result.est.offsetMs).latencyOffsetMs, calibrated: true });
    onSaved();
  };

  const micBlocked = needMic && !mic;
  const how = needMic ? 'Mute the strings with your fretting hand and strum on every click.' : 'Tap Space (or the pad below / gamepad A) on every click.';

  return (
    <section className="gz-tut__step gz-tut__cal" aria-labelledby="gz-cal-title">
      <StepTitle kicker={needMic ? 'Mic latency' : 'Tap latency'}>
        <span id="gz-cal-title">Calibrate your timing</span>
      </StepTitle>
      <p className="gz-tut__lead">
        {CAL_COUNT_IN} clicks to listen, then {CAL_BEATS} to play along at {CAL_BPM} BPM. {how}
      </p>

      <div
        ref={pulseRef}
        className={`gz-metro ${phase === 'run' ? 'is-running' : ''}`}
        data-count={phase === 'run' && beat < 0 ? 'true' : undefined}
        onPointerDown={(e) => {
          if (phase !== 'run' || needMic) return;
          e.preventDefault();
          tapRef.current?.(e.timeStamp);
        }}
        role={phase === 'run' && !needMic ? 'button' : undefined}
        aria-label={phase === 'run' && !needMic ? 'Tap on the click' : undefined}
      >
        <div className="gz-metro__ring" aria-hidden="true" />
        <div className="gz-metro__label" aria-live="polite">
          {phase !== 'run' ? (needMic ? 'STRUM' : 'TAP') : beat < 0 ? (beat >= -CAL_COUNT_IN ? `${-beat}` : 'Ready') : needMic ? 'Strum!' : 'Tap!'}
        </div>
      </div>

      <ol className="gz-beats" aria-label="Your hits">
        {(phase === 'result' && result ? result.hits : hits).map((h, i) => (
          <li
            key={i}
            className={`gz-beats__dot ${h === null ? '' : Math.abs(h) <= 40 ? 'is-tight' : 'is-loose'} ${phase === 'run' && i === beat ? 'is-now' : ''}`}
            title={h === null ? 'missed' : `${signed(h)} ms`}
          >
            <span className="gz-visually-hidden">{h === null ? `Beat ${i + 1}: missed` : `Beat ${i + 1}: ${signed(h)} ms`}</span>
          </li>
        ))}
      </ol>

      {micBlocked && micError && <MicErrorHelp code={micError} />}
      {micBlocked && !micError && <p className="gz-muted gz-pulse">Starting the mic…</p>}
      {phase !== 'result' && <MicStatusNote status={micStatus} />}
      {problem && <p className="gz-warn">{problem}</p>}

      {phase === 'result' && result && (
        <div className={`gz-tut__result ${result.est.ok ? 'is-ok' : 'is-bad'}`} role="status">
          {result.est.ok ? (
            <dl className="gz-stats">
              <div>
                <dt>Delay</dt>
                <dd>
                  {Math.round(result.est.offsetMs)}
                  <small> ms</small>
                </dd>
              </div>
              <div>
                <dt>Spread</dt>
                <dd>
                  ±{Math.round(result.est.jitterMs)}
                  <small> ms</small>
                </dd>
              </div>
              <div>
                <dt>Caught</dt>
                <dd>
                  {result.est.matched}
                  <small>/{CAL_BEATS}</small>
                </dd>
              </div>
            </dl>
          ) : null}
          <p>{describeCalibration(result.est)}</p>
          {result.est.ok && (
            <p className="gz-muted gz-small">
              Saved as a latency offset of {signed(toLatencySetting(result.est.offsetMs).latencyOffsetMs)} ms (Settings → Latency offset). Was{' '}
              {signed(settings.latencyOffsetMs)} ms.
            </p>
          )}
        </div>
      )}

      {phase === 'intro' && (
        <StepActions
          onBack={onBack}
          actions={[
            { label: 'Start', onSelect: begin, disabled: micBlocked || micStatus === 'learning' },
            ...(micBlocked && micError ? [{ label: 'Retry mic', variant: 'ghost' as const, onSelect: startMic }] : []),
            { label: 'Skip', variant: 'ghost', onSelect: onSkip },
          ]}
        />
      )}
      {phase === 'run' && <p className="gz-hint gz-tut__running">Listening… keep going until the last click.</p>}
      {phase === 'result' && result && (
        <StepActions
          onBack={onBack}
          enabled={armed}
          actions={
            result.est.ok
              ? [
                  { label: 'Save & continue', onSelect: save },
                  { label: 'Try again', variant: 'ghost', onSelect: begin },
                ]
              : [
                  { label: 'Try again', onSelect: begin },
                  { label: 'Skip', variant: 'ghost', onSelect: onSkip },
                ]
          }
        />
      )}
    </section>
  );
}
