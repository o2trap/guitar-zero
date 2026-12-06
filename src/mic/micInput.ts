/**
 * Browser mic input for strum scoring.
 *
 *   getUserMedia (no echo cancellation / noise suppression / AGC)
 *     → MediaStreamAudioSourceNode → AudioWorklet "gz-mic" (mono blocks of 512 + frame index;
 *       no DSP on the render thread) ──MessagePort──▶ analysis Worker (MicAnalyzer: onsets +
 *       chroma) ──▶ main thread: chord matching against the expected chord (cheap) → onStrum.
 *
 * The worklet output feeds a zero-gain node into the destination so the graph is pulled
 * silently. If a module Worker cannot be created (or dies), analysis falls back to the main
 * thread with the same MicAnalyzer.
 *
 * Timing: `Strum.ctxTime` is the AudioContext time at which the strum's first sample reached the
 * worklet — block size and position inside the block are compensated exactly. The remaining
 * device/OS input latency (and output latency of whatever the player is listening to) is NOT
 * removed: measure it with the calibration tutorial (`estimateLatency`) and subtract it.
 * Strum events are delivered ~0.2–0.25 s after the attack (the chroma window must be heard
 * first); use `onOnset` for instant (~30 ms) feedback without chord info.
 *
 * Pass `ctx` to share the game's AudioContext so mic times are on the transport's clock.
 * Call `startMic` from a user gesture (it may need to resume the context).
 */
import workletUrl from './mic-worklet.ts?worker&url';
import type { ChordLabel, Difficulty } from '../types';
import { buildStrum, MicAnalyzer, type MicAnalyzerEvent, type MicAnalyzerOptions, type Strum, type StrumFeatures } from './analyzer';
import { chordMatchOptionsFor, type ChordMatchOptions } from './chordMatch';
import type { MicBlockMessage, MainToWorkerMessage, WorkerToMainMessage } from './messages';
import { getMicSupport, MicError, micErrorFrom } from './micSupport';
import type { Onset } from './onset';

export type { Strum, StrumFeatures } from './analyzer';
export type { Onset } from './onset';
export { MicError, getMicSupport, type MicErrorCode } from './micSupport';

export interface StartMicOptions {
  deviceId?: string;
  /** Share an existing AudioContext (recommended: the game's). Not closed by `stop()`. */
  ctx?: AudioContext;
  /** Chord-match strictness preset. Default 'advanced'. */
  difficulty?: Difficulty;
  /** Overrides on top of the difficulty preset. */
  match?: Partial<ChordMatchOptions>;
  analyzer?: Omit<MicAnalyzerOptions, 'sampleRate'>;
  /** Where MicAnalyzer runs. Default 'auto' (Worker, falling back to main thread). */
  analysis?: 'auto' | 'worker' | 'main';
}

/**
 * 'learning'  — first ~1 s after start / relearn / device switch: measuring the noise floor, no strums reported.
 * 'listening' — normal.
 * 'reconnecting' — the input track ended (unplugged / device switched); trying to re-acquire.
 * 'ended'     — gave up (or stopped).
 */
export type MicStatus = 'learning' | 'listening' | 'reconnecting' | 'ended';

export interface MicInput {
  readonly ctx: AudioContext;
  /** Smoothed input RMS 0..1 (~60 ms), for a level meter. */
  level(): number;
  onStrum(cb: (s: Strum) => void): () => void;
  /** Called with the RAW `Strum.ctxTime` (apply your latency offset inside). null = nothing expected. */
  setExpectedChordProvider(fn: ((ctxTime: number) => ChordLabel | null) | null): void;
  stop(): void;
  // ---- extensions beyond CONTRACTS.md ----
  /** Instant onset (no chord), ~30 ms after the attack. Same clock as Strum.ctxTime. */
  onOnset(cb: (o: Onset) => void): () => void;
  onStatus(cb: (s: MicStatus, err?: MicError) => void): () => void;
  status(): MicStatus;
  /** Change chord-match strictness (difficulty preset or explicit options). */
  setMatchOptions(o: Difficulty | Partial<ChordMatchOptions>): void;
  /** Re-learn the noise floor (player should be quiet for ~1 s). */
  relearnNoise(): void;
  /** Learned noise-floor RMS (0 while learning). */
  noiseFloor(): number;
  /** Where the analysis runs. */
  analysis(): 'worker' | 'main';
  /** Label of the current input device ('' until permission is granted / unknown). */
  deviceLabel(): string;
  /** Approximate performance.now() for an AudioContext time (±1 render quantum). */
  ctxTimeToPerfMs(ctxTime: number): number;
}

function constraints(deviceId?: string): MediaStreamConstraints {
  return {
    audio: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: { ideal: 1 },
    },
    video: false,
  };
}

const loadedContexts = new WeakSet<BaseAudioContext>();

/** Audio input devices (labels are empty until mic permission has been granted once). */
export async function listMicDevices(): Promise<MediaDeviceInfo[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const all = await navigator.mediaDevices.enumerateDevices();
  return all.filter((d) => d.kind === 'audioinput');
}

export async function startMic(opts: StartMicOptions = {}): Promise<MicInput> {
  const support = getMicSupport();
  if (!support.supported) throw new MicError(support.reason ?? 'unsupported');

  const ownsCtx = !opts.ctx;
  let ctx: AudioContext;
  try {
    ctx = opts.ctx ?? new AudioContext({ latencyHint: 'interactive' });
  } catch (err) {
    throw new MicError('unsupported', undefined, { cause: err });
  }
  if (!ctx.audioWorklet) {
    if (ownsCtx) void ctx.close().catch(() => undefined);
    throw new MicError('unsupported');
  }
  // Kick the resume while we are still inside the user gesture.
  const resumed = ctx.state === 'running' ? Promise.resolve() : ctx.resume().catch(() => undefined);

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia(constraints(opts.deviceId));
  } catch (err) {
    if (ownsCtx) void ctx.close().catch(() => undefined);
    throw micErrorFrom(err);
  }

  let node: AudioWorkletNode;
  let source: MediaStreamAudioSourceNode;
  let sink: GainNode;
  try {
    if (!loadedContexts.has(ctx)) {
      await ctx.audioWorklet.addModule(workletUrl);
      loadedContexts.add(ctx);
    }
    node = new AudioWorkletNode(ctx, 'gz-mic', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 2,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
      processorOptions: { blockFrames: 512 },
    });
    source = ctx.createMediaStreamSource(stream);
    sink = ctx.createGain();
    sink.gain.value = 0;
    source.connect(node);
    node.connect(sink);
    sink.connect(ctx.destination);
    await resumed;
  } catch (err) {
    stream.getTracks().forEach((t) => t.stop());
    if (ownsCtx) void ctx.close().catch(() => undefined);
    throw new MicError('failed', undefined, { cause: err });
  }

  // ---------------- state ----------------
  const sampleRate = ctx.sampleRate;
  const strumCbs = new Set<(s: Strum) => void>();
  const onsetCbs = new Set<(o: Onset) => void>();
  const statusCbs = new Set<(s: MicStatus, err?: MicError) => void>();
  let provider: ((ctxTime: number) => ChordLabel | null) | null = null;
  let matchOpts: ChordMatchOptions = { ...chordMatchOptionsFor(opts.difficulty ?? 'advanced'), ...opts.match };
  let status: MicStatus = 'learning';
  let stopped = false;
  let lastLevel = 0;
  let floor = 0;
  let mode: 'worker' | 'main' = 'main';
  let worker: Worker | null = null;
  let mainAnalyzer: MicAnalyzer | null = null;
  let mainPort: MessagePort | null = null;
  let track: MediaStreamTrack | null = stream.getAudioTracks()[0] ?? null;

  const setStatus = (s: MicStatus, err?: MicError) => {
    if (s === status && !err) return;
    status = s;
    for (const cb of statusCbs) cb(s, err);
  };

  const emitFeatures = (f: StrumFeatures) => {
    let expected: ChordLabel | null = null;
    try {
      expected = provider ? provider(f.ctxTime) : null;
    } catch {
      expected = null;
    }
    const s = buildStrum(f, expected, matchOpts);
    for (const cb of strumCbs) cb(s);
  };
  const emitOnset = (o: Onset) => {
    for (const cb of onsetCbs) cb(o);
  };
  const handleLearning = (learning: boolean) => {
    if (status === 'reconnecting' || status === 'ended') return;
    setStatus(learning ? 'learning' : 'listening');
  };

  const handleAnalyzerEvents = (events: MicAnalyzerEvent[]) => {
    for (const e of events) {
      if (e.type === 'onset') emitOnset(e.onset);
      else emitFeatures(e.features);
    }
  };

  const startMain = () => {
    if (stopped) return;
    mode = 'main';
    mainAnalyzer = new MicAnalyzer({ ...opts.analyzer, sampleRate });
    const ch = new MessageChannel();
    node.port.postMessage({ type: 'port', port: ch.port1 }, [ch.port1]);
    mainPort = ch.port2;
    mainPort.onmessage = (e: MessageEvent<MicBlockMessage>) => {
      const a = mainAnalyzer;
      const d = e.data;
      if (!a || !d || !(d.samples instanceof Float32Array)) return;
      handleAnalyzerEvents(a.process(d.samples, d.frame));
      lastLevel = a.level();
      floor = a.noiseFloor;
      handleLearning(a.isLearning);
    };
  };

  const stopWorker = () => {
    if (!worker) return;
    worker.onmessage = null;
    worker.onerror = null;
    try {
      worker.postMessage({ type: 'stop' } satisfies MainToWorkerMessage);
    } catch {
      // already gone
    }
    worker.terminate();
    worker = null;
  };

  const startWorker = (): boolean => {
    try {
      worker = new Worker(new URL('./mic-worker.ts', import.meta.url), { type: 'module' });
    } catch {
      worker = null;
      return false;
    }
    mode = 'worker';
    worker.onmessage = (e: MessageEvent<WorkerToMainMessage>) => {
      const m = e.data;
      if (m.type === 'features') emitFeatures(m.features);
      else if (m.type === 'onset') emitOnset({ time: m.time, strength: m.strength });
      else if (m.type === 'level') {
        lastLevel = m.rms;
        floor = m.noiseFloor;
        handleLearning(m.learning);
      } else if (m.type === 'error') {
        stopWorker();
        startMain();
      }
    };
    worker.onerror = () => {
      // Module workers can fail to load (old browsers / CSP): analyse on the main thread instead.
      stopWorker();
      startMain();
    };
    const ch = new MessageChannel();
    node.port.postMessage({ type: 'port', port: ch.port1 }, [ch.port1]);
    worker.postMessage({ type: 'init', sampleRate, port: ch.port2, options: opts.analyzer } satisfies MainToWorkerMessage, [ch.port2]);
    return true;
  };

  if (opts.analysis === 'main' || !startWorker()) startMain();

  const relearnAnalyzer = () => {
    if (mode === 'worker') worker?.postMessage({ type: 'relearn' } satisfies MainToWorkerMessage);
    else mainAnalyzer?.relearnNoise();
    floor = 0;
  };
  const relearn = () => {
    relearnAnalyzer();
    if (status !== 'reconnecting' && status !== 'ended') setStatus('learning');
  };

  // ---------------- device loss / change ----------------
  let reacquiring = false;
  const onTrackEnded = () => void reacquire();
  const onDeviceChange = () => {
    if (track && track.readyState === 'ended') void reacquire();
  };
  const attachTrack = (t: MediaStreamTrack | null) => {
    track?.removeEventListener('ended', onTrackEnded);
    track = t;
    track?.addEventListener('ended', onTrackEnded);
  };
  attachTrack(track);
  navigator.mediaDevices.addEventListener?.('devicechange', onDeviceChange);

  async function reacquire(): Promise<void> {
    if (stopped || reacquiring) return;
    reacquiring = true;
    setStatus('reconnecting');
    for (let attempt = 0; attempt < 3 && !stopped; attempt++) {
      try {
        // First try the same device, then fall back to the default input.
        const s = await navigator.mediaDevices.getUserMedia(constraints(attempt === 0 ? opts.deviceId : undefined));
        if (stopped) {
          s.getTracks().forEach((t) => t.stop());
          break;
        }
        try {
          source.disconnect();
        } catch {
          // already disconnected
        }
        stream.getTracks().forEach((t) => t.stop());
        stream = s;
        source = ctx.createMediaStreamSource(stream);
        source.connect(node);
        attachTrack(stream.getAudioTracks()[0] ?? null);
        reacquiring = false;
        // New device → new noise floor.
        relearnAnalyzer();
        setStatus('learning');
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
      }
    }
    reacquiring = false;
    if (!stopped) setStatus('ended', new MicError('no-device'));
  }

  const input: MicInput = {
    ctx,
    level: () => lastLevel,
    onStrum(cb) {
      strumCbs.add(cb);
      return () => strumCbs.delete(cb);
    },
    setExpectedChordProvider(fn) {
      provider = fn;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      navigator.mediaDevices.removeEventListener?.('devicechange', onDeviceChange);
      attachTrack(null);
      stopWorker();
      if (mainPort) {
        mainPort.onmessage = null;
        mainPort.close();
      }
      mainAnalyzer = null;
      try {
        node.port.postMessage('stop');
        source.disconnect();
        node.disconnect();
        sink.disconnect();
      } catch {
        // already disconnected
      }
      stream.getTracks().forEach((t) => t.stop());
      if (ownsCtx) void ctx.close().catch(() => undefined);
      setStatus('ended');
      strumCbs.clear();
      onsetCbs.clear();
      statusCbs.clear();
    },
    onOnset(cb) {
      onsetCbs.add(cb);
      return () => onsetCbs.delete(cb);
    },
    onStatus(cb) {
      statusCbs.add(cb);
      return () => statusCbs.delete(cb);
    },
    status: () => status,
    setMatchOptions(o) {
      matchOpts = typeof o === 'string' ? chordMatchOptionsFor(o) : { ...matchOpts, ...o };
    },
    relearnNoise: relearn,
    noiseFloor: () => floor,
    analysis: () => mode,
    deviceLabel: () => track?.label ?? '',
    ctxTimeToPerfMs: (t) => performance.now() + (t - ctx.currentTime) * 1000,
  };
  return input;
}
