import { useCallback, useEffect, useRef, useState } from 'react';
import { getAudioContext } from '../../audio/sfx';
import { DIFFICULTY_LABELS, type Difficulty, type SongRecord } from '../../types';
import { subscribePad } from '../../ui/gamepad';
import { prefersReducedMotion, useSettings } from '../../ui/SettingsContext';
import { PlayEngine, type EngineState, type HudState, type PracticeState } from './engine';
import { isWebGLAvailable, levelFor } from './gameBridge';
import { Hud } from './Hud';
import { Countdown, JudgementPop, type Pop } from './Overlays';
import { PauseMenu } from './PauseMenu';
import type { PlayResult } from './PlayScreen';
import { PracticeBar } from './PracticeBar';
import { stepSpeed } from './timing';

const EMPTY_HUD: HudState = { score: 0, combo: 0, multiplier: 1, crowd: 0.5, zeroMeter: 0, zeroActive: false, current: null, next: null, changeSoon: false };

export function PlaySession({
  song,
  difficulty,
  buffer,
  onFinish,
  onQuit,
  onRestart,
}: {
  song: SongRecord;
  difficulty: Difficulty;
  buffer: AudioBuffer;
  onFinish: (r: PlayResult) => void;
  onQuit: () => void;
  onRestart: () => void;
}) {
  const { settings } = useSettings();
  const reducedMotion = prefersReducedMotion(settings);
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<PlayEngine | null>(null);
  const [state, setState] = useState<EngineState>('countin');
  const [hud, setHud] = useState<HudState>(EMPTY_HUD);
  const [pop, setPop] = useState<Pop | null>(null);
  const [count, setCount] = useState<3 | 2 | 1 | 0 | null>(null);
  const [practice, setPractice] = useState<PracticeState>({ speed: 1, loop: { a: null, b: null, on: false }, practice: false });
  const [showPractice, setShowPractice] = useState(false);
  const [webgl, setWebgl] = useState(true);
  const [fatal, setFatal] = useState<string | null>(null);

  // Latest callbacks/settings without re-creating the engine.
  const live = useRef({ onFinish, settings });
  live.current = { onFinish, settings };

  useEffect(() => {
    const ctx = getAudioContext();
    const root = rootRef.current;
    const stage = stageRef.current;
    if (!ctx || !root || !stage) {
      setFatal('Web Audio is not available in this browser.');
      return;
    }
    const s = live.current.settings;
    // A fresh canvas per engine: never hand Three.js a canvas a previous renderer used.
    let canvas: HTMLCanvasElement | null = null;
    if (isWebGLAvailable()) {
      canvas = document.createElement('canvas');
      canvas.className = 'gz-play__canvas';
      stage.appendChild(canvas);
    }
    let popId = 0;
    const engine = new PlayEngine({
      ctx,
      buffer,
      level: levelFor(song.chart, difficulty),
      // confidence 0 = no real beat grid: let the engine extrapolate a steady pulse instead.
      beats: song.chart.beat.confidence > 0 ? song.chart.beat.beats : [],
      bpm: song.chart.beat.bpm,
      duration: Math.min(buffer.duration, song.chart.duration || buffer.duration),
      canvas,
      root,
      colorBlind: s.colorBlind,
      reducedMotion: prefersReducedMotion(s),
      theme: s.highwayTheme,
      musicVolume: s.musicVolume,
      latencyOffsetMs: s.latencyOffsetMs,
      callbacks: {
        onState: setState,
        onHud: setHud,
        onJudgement: (j, c) => setPop({ j, strum: c.strum, change: c.change, id: ++popId }),
        onCountdown: setCount,
        onPractice: setPractice,
        onFinish: (summary, isPractice) => live.current.onFinish({ summary, practice: isPractice }),
      },
    });
    setWebgl(engine.webgl);
    engineRef.current = engine;
    engine.start();
    return () => {
      engine.dispose();
      engineRef.current = null;
      canvas?.remove();
    };
  }, [buffer, song, difficulty]);

  const pause = useCallback(() => engineRef.current?.pause(), []);
  const resume = useCallback(() => engineRef.current?.resume(), []);
  const setSpeed = useCallback((v: number) => engineRef.current?.setSpeed(v), []);

  // Keyboard + gamepad input.
  useEffect(() => {
    const running = () => {
      const s = engineRef.current?.currentState;
      return s === 'playing' || s === 'countin';
    };
    const onKey = (e: KeyboardEvent) => {
      const eng = engineRef.current;
      if (!eng || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === ' ' || e.key === 'Enter' || e.code === 'Space') {
        if (!running()) return;
        e.preventDefault();
        if (!e.repeat) eng.strum(e.timeStamp);
        return;
      }
      if (e.key === 'Escape' || e.key === 'p' || e.key === 'P') {
        if (running() || eng.currentState === 'resuming') {
          e.preventDefault();
          eng.pause();
        }
        return;
      }
      if (e.repeat) return;
      switch (e.key) {
        case '[':
          eng.setSpeed(stepSpeed(eng.getSpeed(), -1));
          break;
        case ']':
          eng.setSpeed(stepSpeed(eng.getSpeed(), 1));
          break;
        case '1':
          eng.setLoopA();
          break;
        case '2':
          eng.setLoopB();
          break;
        case 'l':
        case 'L':
          eng.toggleLoop();
          break;
        case 'z':
        case 'Z':
          eng.activateZero();
          break;
      }
    };
    const unsubPad = subscribePad((i) => {
      const eng = engineRef.current;
      if (!eng) return;
      if (i === 'confirm' && running()) eng.strum();
      else if (i === 'start') {
        if (eng.currentState === 'paused') eng.resume();
        else eng.pause();
      } else if (i === 'special') eng.activateZero();
    });
    const onVis = () => {
      if (document.visibilityState === 'hidden') engineRef.current?.pause();
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', onVis);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', onVis);
      unsubPad();
    };
  }, []);

  if (fatal) {
    return (
      <main className="gz-screen">
        <p className="gz-warn">{fatal}</p>
        <button className="gz-btn" onClick={onQuit} autoFocus>
          Back
        </button>
      </main>
    );
  }

  const paused = state === 'paused';
  return (
    <div ref={rootRef} className={`gz-play ${reducedMotion ? 'is-calm' : ''}`} data-state={state}>
      <div ref={stageRef} className="gz-play__stage" aria-hidden="true" />
      {!webgl && (
        <p className="gz-play__nogl" role="note">
          3D highway unavailable (WebGL is off on this device). Play along with the chord cards — strum when the NEXT bar fills.
        </p>
      )}
      <Hud hud={hud} colorBlind={settings.colorBlind} onZero={() => engineRef.current?.activateZero()} />
      <div className="gz-play__top">
        <span className="gz-play__level">{DIFFICULTY_LABELS[difficulty]}</span>
        <button type="button" className={`gz-chip ${showPractice ? 'is-on' : ''}`} tabIndex={-1} onClick={() => setShowPractice((v) => !v)} aria-expanded={showPractice}>
          Practice{practice.speed < 1 ? ` ${Math.round(practice.speed * 100)}%` : ''}
        </button>
        <button type="button" className="gz-pausebtn" tabIndex={-1} onClick={pause} aria-label="Pause">
          <span />
          <span />
        </button>
      </div>
      {showPractice && (
        <PracticeBar
          practice={practice}
          onSpeed={setSpeed}
          onA={() => engineRef.current?.setLoopA()}
          onB={() => engineRef.current?.setLoopB()}
          onToggleLoop={() => engineRef.current?.toggleLoop()}
          onClear={() => engineRef.current?.clearLoop()}
        />
      )}
      <JudgementPop pop={pop} />
      <Countdown value={count} />
      <button
        type="button"
        className="gz-strum"
        tabIndex={-1}
        aria-label="Strum"
        onPointerDown={(e) => {
          e.preventDefault();
          engineRef.current?.strum(e.timeStamp);
        }}
      >
        <span>STRUM</span>
      </button>
      {paused && (
        <PauseMenu
          title={song.title}
          practice={practice}
          onResume={resume}
          onRestart={onRestart}
          onQuit={onQuit}
          onSpeed={setSpeed}
          onToggleLoop={() => engineRef.current?.toggleLoop()}
        />
      )}
    </div>
  );
}
