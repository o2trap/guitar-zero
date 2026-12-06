/**
 * Browser recorder: AudioContext + MediaStreamAudioSourceNode(capture stream) -> AudioWorklet
 * "gz-recorder" -> mono blocks on the main thread. The worklet output goes to a zero-gain node so
 * the graph is pulled without making any sound.
 *
 * The context runs at 44.1 kHz when the browser allows it (the analyser's rate, so no resampling
 * later); otherwise at the device rate.
 */
import workletUrl from './recorder-worklet.ts?worker&url';
import type { RecorderMessage } from './recorder-worklet';

export interface RecorderBlock {
  /** Mono samples (owned by the receiver). */
  samples: Float32Array;
  /** AudioContext time just after the block's last sample. */
  endTime: number;
}

export interface Recorder {
  readonly sampleRate: number;
  /** AudioContext time now (main thread). */
  currentTime(): number;
  stop(): Promise<void>;
}

export interface WorkletRecorderOptions {
  blockFrames?: number;
  sampleRate?: number;
}

export async function startWorkletRecorder(
  stream: MediaStream,
  onBlock: (b: RecorderBlock) => void,
  opts: WorkletRecorderOptions = {},
): Promise<Recorder> {
  let ctx: AudioContext;
  try {
    ctx = new AudioContext({ sampleRate: opts.sampleRate ?? 44100, latencyHint: 'interactive' });
  } catch {
    ctx = new AudioContext({ latencyHint: 'interactive' });
  }
  try {
    await ctx.audioWorklet.addModule(workletUrl);
    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, 'gz-recorder', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 2,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
      processorOptions: { blockFrames: opts.blockFrames ?? 4096 },
    });
    const sink = ctx.createGain();
    sink.gain.value = 0;
    source.connect(node);
    node.connect(sink);
    sink.connect(ctx.destination);
    node.port.onmessage = (e: MessageEvent<RecorderMessage>) => {
      const d = e.data;
      if (d && d.samples instanceof Float32Array) onBlock({ samples: d.samples, endTime: d.endTime });
    };
    if (ctx.state !== 'running') await ctx.resume();

    let stopped = false;
    return {
      sampleRate: ctx.sampleRate,
      currentTime: () => ctx.currentTime,
      async stop() {
        if (stopped) return;
        stopped = true;
        node.port.onmessage = null;
        try {
          node.port.postMessage('stop');
          source.disconnect();
          node.disconnect();
          sink.disconnect();
        } catch {
          // already disconnected
        }
        await ctx.close().catch(() => undefined);
      },
    };
  } catch (err) {
    await ctx.close().catch(() => undefined);
    throw err;
  }
}
