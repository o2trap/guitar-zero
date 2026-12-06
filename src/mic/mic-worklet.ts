/**
 * AudioWorkletProcessor "gz-mic": downmixes the mic input to mono and posts fixed-size blocks
 *   { samples: Float32Array, frame: number }   (`frame` = AudioContext frame of samples[0])
 * to a MessagePort handed over with { type: 'port', port } (a direct channel to the analysis
 * Worker, so audio never touches the main thread), or to its own node port until then. Blocks are
 * posted even when the input has no channels (device unplugged / reconnecting) so the analyser
 * sees a continuous timeline. No DSP happens here: the render thread stays light.
 *
 * Loaded with `audioWorklet.addModule(url)` where url comes from
 * `import url from './mic-worklet.ts?worker&url'`. Must not import anything at runtime.
 */

// Type-only (erased at build time): makes this file a module and documents the block shape.
export type { MicBlockMessage } from './messages';

declare const currentFrame: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: unknown);
}
declare function registerProcessor(
  name: string,
  ctor: new (options: { processorOptions?: { blockFrames?: number } }) => AudioWorkletProcessor,
): void;

class MicProcessor extends AudioWorkletProcessor {
  private readonly blockFrames: number;
  private buf: Float32Array;
  private filled = 0;
  private startFrame = 0;
  private running = true;
  private out: MessagePort;

  constructor(options: { processorOptions?: { blockFrames?: number } }) {
    super(options);
    const requested = Math.floor(options?.processorOptions?.blockFrames ?? 512);
    this.blockFrames = Math.max(128, Math.min(8192, requested));
    this.buf = new Float32Array(this.blockFrames);
    this.out = this.port;
    this.port.onmessage = (e: MessageEvent) => {
      const d = e.data as { type?: string; port?: MessagePort } | string;
      if (d === 'stop' || (typeof d === 'object' && d?.type === 'stop')) this.running = false;
      else if (typeof d === 'object' && d?.type === 'port' && d.port) this.out = d.port;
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
        this.out.postMessage({ samples, frame: this.startFrame }, [samples.buffer]);
        // NB: `samples` is detached now (length 0) — size the new buffer from the saved length.
        this.buf = new Float32Array(this.blockFrames);
        this.filled = 0;
      }
    }
    return true;
  }
}

registerProcessor('gz-mic', MicProcessor);
