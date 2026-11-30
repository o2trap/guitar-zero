/**
 * AudioWorkletProcessor "gz-recorder": downmixes its input to mono and posts fixed-size blocks
 *   { samples: Float32Array, frame: number, endTime: number }
 * to the main thread (buffer transferred). `frame` is the AudioContext frame index of the block's
 * first sample, `endTime` the context time just after its last sample. Blocks are posted even
 * when the input has no channels (silence), so the main thread keeps a steady clock.
 *
 * Loaded with `audioWorklet.addModule(url)` where url comes from
 * `import url from './recorder-worklet.ts?worker&url'` (Vite bundles it to a plain ES module).
 * Must not import anything: AudioWorkletGlobalScope has no DOM.
 */

// AudioWorkletGlobalScope globals (TypeScript's DOM lib does not describe them).
declare const sampleRate: number;
declare const currentFrame: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: unknown);
}
declare function registerProcessor(
  name: string,
  ctor: new (options: { processorOptions?: { blockFrames?: number } }) => AudioWorkletProcessor,
): void;

export interface RecorderMessage {
  samples: Float32Array;
  frame: number;
  endTime: number;
}

class RecorderProcessor extends AudioWorkletProcessor {
  private buf: Float32Array;
  /** Block size, kept separately: the posted buffer is transferred (detached, length 0). */
  private readonly blockFrames: number;
  private filled = 0;
  private startFrame = 0;
  private running = true;

  constructor(options: { processorOptions?: { blockFrames?: number } }) {
    super(options);
    const requested = Math.floor(options?.processorOptions?.blockFrames ?? 4096);
    this.blockFrames = Math.max(128, Math.min(32768, requested));
    this.buf = new Float32Array(this.blockFrames);
    this.port.onmessage = (e: MessageEvent) => {
      if (e.data === 'stop') this.running = false;
    };
  }

  process(inputs: Float32Array[][]): boolean {
    if (!this.running) return false;
    const input = inputs[0] ?? [];
    const channels = input.length;
    const frames = channels > 0 ? input[0].length : 128;
    const inv = channels > 0 ? 1 / channels : 0;
    for (let i = 0; i < frames; i++) {
      if (this.filled === 0) this.startFrame = currentFrame + i;
      let v = 0;
      for (let c = 0; c < channels; c++) v += input[c][i];
      this.buf[this.filled++] = v * inv;
      if (this.filled === this.buf.length) {
        const samples = this.buf;
        const msg: RecorderMessage = { samples, frame: this.startFrame, endTime: (currentFrame + i + 1) / sampleRate };
        this.port.postMessage(msg, [samples.buffer]);
        this.buf = new Float32Array(this.blockFrames);
        this.filled = 0;
      }
    }
    return true;
  }
}

registerProcessor('gz-recorder', RecorderProcessor);
