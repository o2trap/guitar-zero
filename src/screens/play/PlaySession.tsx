import { useCallback, useEffect, useRef, useState } from 'react';
import { getAudioContext } from '../../audio/sfx';
import { DIFFICULTY_LABELS, type Difficulty, type PlayTrack, type SongRecord } from '../../types';
import { subscribePad } from '../../ui/gamepad';
import { prefersReducedMotion, useSettings } from '../../ui/SettingsContext';
import { PlayEngine, type EngineState, type HudState, type PracticeState } from './engine';
import { isWebGLAvailable, levelFor } from './gameBridge';
import { Hud } from './Hud';
import { Countdown, JudgementPop, ZeroPop, type Pop } from './Overlays';
import { PauseMenu } from './PauseMenu';
import type { PlayResult } from './PlayScreen';
import { PracticeBar } from './PracticeBar';
import { MicInputSource, TapInput, type MicStrum } from './input';
import type { MicHandle } from './micBridge';
import { MicChip } from './MicChip';
import { formatRate } from './rates';
import { DualRateTransport, mediaTransportForBlob } from './mediaTransport';
import { BufferTransport, type Transport } from './transport';
import { Dialog } from '../../ui/Dialog';
import { WaitingOverlay } from './WaitingOverlay';
import { openSyncedYouTubeTransport, openYouTubeTransport } from './youtubePlay';
import { RunTracker } from '../../progression/runTracker';
import { useEffectiveTheme } from '../../progression/useProgress';

/**
 * What the run plays.
 * - buffer: a decoded file. `blob` (the file itself) enables pitch-preserving practice speed;
 *   `backing` (stage 4) is the guitar-less track, decoded + as a Blob.
 * - youtube: the embed with its own sound, or (stage 4, `backing` set) the muted embed following
 *   our backing track.
 */
export type PlayMedia =
  | { kind: 'buffer'; buffer: AudioBuffer; blob?: Blob; backing?: { buffer: AudioBuffer; blob: Blob } }
  | { kind: 'youtube'; videoId: string; backing?: Blob };

/** Output latency of the shared context: also a fair estimate for a media element on the same device. */
function outputLatency(ctx: AudioContext | null): () => number {
  return () => (ctx ? (Number(ctx.outputLatency) || 0) + (Number(ctx.baseLatency) || 0) : 0);
}

const EMPTY_HUD: HudState = { score: 0, combo: 0, multiplier: 1, crowd: 0.5, zeroMeter: 0, zeroActive: false, current: null, next: null, changeSoon: false };

export function PlaySession({
  song,
  difficulty,
  media,
  mic = null,
  onFinish,
  onQuit,
  onRestart,
  onFixChords,
  initialTrack = 'backing',
  onTrackChange,
}: {
  song: SongRecord;
  difficulty: Difficulty;
  media: PlayMedia;
  /** Stage 4: start with the backing (guitar removed) or the original audio, when there is a backing. */
  initialTrack?: PlayTrack;
  /** The player toggled the track (remembered for the next run). */
  onTrackChange?: (t: PlayTrack) => void;
  /** Pause menu "Fix chords": open the chord editor at this song time. */
  onFixChords?: (songTime: number) => void;
  /** Mic mode: a running microphone (owned by the caller). Null = tap mode. */
  mic?: MicHandle | null;
  onFinish: (r: PlayResult) => void;
  onQuit: () => void;
  onRestart: () => void;
}) {
  const { settings } = useSettings();
  const reducedMotion = prefersReducedMotion(settings);
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLDivElement>(null);
  const isVideo = media.kind === 'youtube';
  const engineRef = useRef<PlayEngine | null>(null);
  const tapRef = useRef<TapInput | null>(null);
  const [heard, setHeard] = useState<{ s: MicStrum; counted: boolean; id: number } | null>(null);
  const [state, setState] = useState<EngineState>('countin');
  const [hud, setHud] = useState<HudState>(EMPTY_HUD);
  const [pop, setPop] = useState<Pop | null>(null);
  const [count, setCount] = useState<3 | 2 | 1 | 0 | null>(null);
  const [practice, setPractice] = useState<PracticeState>({
    speed: 1,
    loop: { a: null, b: null, on: false },
    practice: false,
    rates: null,
    pitchPreserved: isVideo,
    track: null,
  });
  const [loading, setLoading] = useState(isVideo);
  /** A YouTube player error after the video loaded (removed, blocked…): the run can't continue. */
  const [playerError, setPlayerError] = useState<string | null>(null);
  const playerErrorRef = useRef<string | null>(null);
  playerErrorRef.current = playerError;
  const [showPractice, setShowPractice] = useState(false);
  const [webgl, setWebgl] = useState(true);
  const [fatal, setFatal] = useState<string | null>(null);
  /** "ZERO MODE!" pop: id per activation, 0 = hidden. */
  const [zeroPop, setZeroPop] = useState(0);
  const zeroPops = useRef(0);
  const theme = useEffectiveTheme(settings.highwayTheme);
  const themeRef = useRef(theme);
  themeRef.current = theme;

  // Latest callbacks/settings without re-creating the engine.
  const live = useRef({ onFinish, settings, initialTrack });
  live.current = { onFinish, settings, initialTrack };

  useEffect(() => {
    const root = rootRef.current;
    const stage = stageRef.current;
    if (!root || !stage) return;
    const s = live.current.settings;
    let cancelled = false;
    let engine: PlayEngine | null = null;
    let canvas: HTMLCanvasElement | null = null;
    let transport: Transport | null = null;
    const stopInputs: (() => void)[] = [];
    const videoHost = videoRef.current;
    const tracker = new RunTracker();

    const makeTransport = async (): Promise<Transport> => {
      const track = live.current.initialTrack;
      if (media.kind === 'buffer') {
        const ctx = getAudioContext();
        if (!ctx) throw new Error('Web Audio is not available in this browser.');
        const { buffer, blob, backing } = media;
        // 100%: Web Audio (sample-accurate count-in, mic on the same clock). Below 100%: an
        // <audio> element with preservesPitch, so practice speed doesn't lower the pitch.
        return new DualRateTransport(
          (kind, tr) => {
            const src = tr === 'backing' ? backing : { buffer, blob };
            if (!src) return null;
            if (kind === 'exact') return new BufferTransport(ctx, src.buffer, s.musicVolume);
            if (!src.blob) return null;
            return mediaTransportForBlob(src.blob, { duration: src.buffer.duration, volume: s.musicVolume, latencySec: outputLatency(ctx), clockContext: ctx });
          },
          { hasBacking: !!backing, track, volume: s.musicVolume },
        );
      }
      if (!videoHost) throw new Error('No video area.');
      const onPlayerError = (msg: string) => {
        if (cancelled) return;
        engine?.pause();
        setPlayerError(msg);
      };
      if (media.backing) {
        return openSyncedYouTubeTransport(videoHost, media.videoId, song.chart.duration, s.musicVolume, media.backing, onPlayerError, {
          track,
          latencySec: outputLatency(getAudioContext()),
        });
      }
      return openYouTubeTransport(videoHost, media.videoId, song.chart.duration, s.musicVolume, onPlayerError);
    };

    makeTransport().then(
      (t) => {
        if (cancelled) {
          t.dispose();
          return;
        }
        transport = t;
        // A fresh canvas per engine: never hand Three.js a canvas a previous renderer used.
        if (isWebGLAvailable()) {
          canvas = document.createElement('canvas');
          canvas.className = 'gz-play__canvas';
          stage.appendChild(canvas);
        }
        let popId = 0;
        const fileLen = media.kind === 'buffer' ? media.buffer.duration : 0;
        const duration = media.kind === 'buffer' ? Math.min(fileLen, song.chart.duration || fileLen) : song.chart.duration || t.duration;
        engine = new PlayEngine({
          transport: t,
          level: levelFor(song.chart, difficulty),
          // confidence 0 = no real beat grid: let the engine extrapolate a steady pulse instead.
          beats: song.chart.beat.confidence > 0 ? song.chart.beat.beats : [],
          bpm: song.chart.beat.bpm,
          duration,
          canvas,
          root,
          colorBlind: s.colorBlind,
          reducedMotion: prefersReducedMotion(s),
          theme: themeRef.current,
          latencyOffsetMs: s.latencyOffsetMs,
          callbacks: {
            onState: (st) => {
              tracker.state(st);
              setState(st);
            },
            onHud: setHud,
            onJudgement: (j, c) => setPop({ j, strum: c.strum, change: c.change, id: ++popId }),
            onCountdown: setCount,
            onPractice: (p) => {
              tracker.speed(p.speed);
              setPractice(p);
            },
            onFinish: (summary, isPractice) =>
              live.current.onFinish({ summary, practice: isPractice, input: mic ? 'mic' : 'tap', minSpeed: tracker.minSpeed, playedSec: tracker.playedSec() }),
          },
        });
        // Input: keys / gamepad / STRUM button always (in mic mode they're a fallback and count as tap:
        // timing only, chordOk undefined); plus the mic in mic mode.
        const tap = new TapInput({ clock: engine.inputClock, blocked: () => !!playerErrorRef.current });
        engine.attachInput(tap);
        tap.start();
        tapRef.current = tap;
        stopInputs.push(() => tap.stop());
        if (mic) {
          let heardId = 0;
          const src = new MicInputSource({
            mic,
            clock: engine.inputClock,
            level: levelFor(song.chart, difficulty),
            goodWindow: engine.goodWindow,
            transportCtx: t.clockContext ?? null,
            sensitivity: s.micSensitivity,
            onHeard: (st, counted) => setHeard({ s: st, counted, id: ++heardId }),
          });
          engine.attachInput(src);
          src.start();
          stopInputs.push(() => src.stop());
        }
        setWebgl(engine.webgl);
        tracker.speed(engine.getSpeed());
        setPractice(engine.practiceState());
        setLoading(false);
        engineRef.current = engine;
        engine.start();
      },
      (err: unknown) => {
        if (!cancelled) setFatal(err instanceof Error && err.message ? err.message : "Couldn't start this song.");
      },
    );
    return () => {
      cancelled = true;
      stopInputs.forEach((f) => f());
      tapRef.current = null;
      if (engine) engine.dispose(); // disposes the transport too
      else transport?.dispose();
      engineRef.current = null;
      canvas?.remove();
      videoHost?.replaceChildren();
    };
  }, [media, song, difficulty, mic]);

  // "ZERO MODE!" pop whenever Zero Mode switches on.
  useEffect(() => {
    if (!hud.zeroActive) return;
    setZeroPop(++zeroPops.current);
    const t = window.setTimeout(() => setZeroPop(0), 1400);
    return () => window.clearTimeout(t);
  }, [hud.zeroActive]);

  const pause = useCallback(() => engineRef.current?.pause(), []);
  const resume = useCallback(() => engineRef.current?.resume(), []);
  const setSpeed = useCallback((v: number) => engineRef.current?.setSpeed(v), []);
  const trackCb = useRef(onTrackChange);
  trackCb.current = onTrackChange;
  const setTrack = useCallback((t: PlayTrack) => {
    engineRef.current?.setTrack(t);
    trackCb.current?.(t);
  }, []);

  // Keyboard + gamepad controls (strumming itself is TapInput's, see input.ts).
  useEffect(() => {
    const running = () => {
      const s = engineRef.current?.currentState;
      return s === 'playing' || s === 'countin';
    };
    const onKey = (e: KeyboardEvent) => {
      const eng = engineRef.current;
      if (playerErrorRef.current) return; // the error dialog owns the keys
      if (!eng || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === ' ' || e.key === 'Enter' || e.code === 'Space') return; // TapInput

      if (e.key === 'Escape' || e.key === 'p' || e.key === 'P') {
        if (running() || eng.currentState === 'resuming' || eng.currentState === 'waiting') {
          e.preventDefault();
          eng.pause();
        }
        return;
      }
      if (e.repeat) return;
      switch (e.key) {
        case '[':
          eng.stepSpeed(-1);
          break;
        case ']':
          eng.stepSpeed(1);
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
        case 'b':
        case 'B': {
          const tr = eng.practiceState().track;
          if (tr) setTrack(tr === 'backing' ? 'original' : 'backing');
          break;
        }
      }
    };
    const unsubPad = subscribePad((i) => {
      const eng = engineRef.current;
      if (!eng || playerErrorRef.current) return;
      if (i === 'start') {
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
  }, [setTrack]);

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
    <div ref={rootRef} className={`gz-play ${reducedMotion ? 'is-calm' : ''} ${isVideo ? 'gz-play--video' : ''}`} data-state={state} data-zero={hud.zeroActive || undefined}>
      <div ref={stageRef} className="gz-play__stage" aria-hidden="true" />
      {isVideo && (
        <div className="gz-play__video" aria-label={`YouTube video: ${song.title}`}>
          <div ref={videoRef} className="gz-play__video-host" />
          {loading && <p className="gz-play__video-loading gz-pulse">Loading video…</p>}
        </div>
      )}
      {!webgl && (
        <p className="gz-play__nogl" role="note">
          3D highway unavailable (WebGL is off on this device). Play along with the chord cards — strum when the NEXT bar fills.
        </p>
      )}
      <Hud hud={hud} colorBlind={settings.colorBlind} onZero={() => engineRef.current?.activateZero()} />
      <div className="gz-play__top">
        {mic && <MicChip mic={mic} heard={heard} />}
        <span className="gz-play__level">{DIFFICULTY_LABELS[difficulty]}</span>
        {practice.track && (
          <button
            type="button"
            className={`gz-chip gz-play__track ${practice.track === 'backing' ? 'is-on' : ''}`}
            tabIndex={-1}
            onClick={() => setTrack(practice.track === 'backing' ? 'original' : 'backing')}
            title="B: switch between the backing track (guitar removed) and the original audio"
            aria-label={`Audio: ${practice.track === 'backing' ? 'guitar removed' : 'original'} (B to switch)`}
          >
            {practice.track === 'backing' ? 'Guitar removed' : 'Original audio'}
          </button>
        )}
        <button type="button" className={`gz-chip ${showPractice ? 'is-on' : ''}`} tabIndex={-1} onClick={() => setShowPractice((v) => !v)} aria-expanded={showPractice}>
          Practice{practice.speed < 1 ? ` ${formatRate(practice.speed)}` : ''}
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
          onTrack={setTrack}
        />
      )}
      <JudgementPop pop={pop} />
      <ZeroPop id={zeroPop} />
      <Countdown value={count} />
      {state === 'waiting' && <WaitingOverlay onPause={pause} />}
      <button
        type="button"
        className={`gz-strum ${mic ? 'gz-strum--fallback' : ''}`}
        tabIndex={-1}
        aria-label={mic ? 'Strum (tap fallback, timing only)' : 'Strum'}
        onPointerDown={(e) => {
          e.preventDefault();
          tapRef.current?.pointer(e.timeStamp);
        }}
      >
        <span>STRUM</span>
        {mic && <small>tap</small>}
      </button>
      {playerError && (
        <Dialog title="YouTube stopped playing" onClose={onQuit} actions={[{ label: 'Quit to song select', onSelect: onQuit }]}>
          <p>{playerError}</p>
          <p className="gz-muted gz-small">Your chart is still saved. This run's score isn't kept.</p>
        </Dialog>
      )}
      {paused && !playerError && (
        <PauseMenu
          title={song.title}
          practice={practice}
          onResume={resume}
          onRestart={onRestart}
          onQuit={onQuit}
          onSpeed={setSpeed}
          onToggleLoop={() => engineRef.current?.toggleLoop()}
          onTrack={setTrack}
          onFixChords={onFixChords ? () => onFixChords(Math.max(0, engineRef.current?.position ?? 0)) : undefined}
        />
      )}
    </div>
  );
}
