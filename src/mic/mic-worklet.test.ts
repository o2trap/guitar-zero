/**
 * Regression: the "gz-mic" processor must keep posting blocks after the first one. Posting with a
 * transfer list detaches the buffer (length 0), so the next buffer must not be sized from it —
 * that bug made the browser deliver exactly one block, leaving the mic stuck in 'learning' with
 * level() = 0. Runs the real processor with stubbed AudioWorkletGlobalScope globals; the fake port
 * uses structuredClone with transfer, which detaches exactly like a real MessagePort.
 */
import { describe, expect, it } from 'vitest';

interface Msg { samples: Float32Array; frame: number }
type Proc = { process(inputs: Float32Array[][]): boolean; port: FakePort };

class FakePort {
  received: Msg[] = [];
  onmessage: ((e: { data: unknown }) => void) | null = null;
  postMessage(msg: unknown, transfer: Transferable[] = []) {
    this.received.push(structuredClone(msg, { transfer }) as Msg);
  }
}

async function loadProcessor(): Promise<new (o: unknown) => Proc> {
  const g = globalThis as Record<string, unknown>;
  let ctor: (new (o: unknown) => Proc) | null = null;
  g.currentFrame = 0;
  g.AudioWorkletProcessor = class {
    port = new FakePort();
  };
  g.registerProcessor = (_name: string, c: new (o: unknown) => Proc) => {
    ctor = c;
  };
  await import('./mic-worklet');
  if (!ctor) throw new Error('processor not registered');
  return ctor;
}

describe('mic-worklet processor', () => {
  it('keeps posting full, consecutive blocks (also after switching to a direct port)', async () => {
    const Ctor = await loadProcessor();
    const p = new Ctor({ processorOptions: { blockFrames: 512 } });
    const g = globalThis as Record<string, unknown>;
    const quantum = (k: number) => {
      const ch = Float32Array.from({ length: 128 }, (_, i) => Math.sin((k * 128 + i) * 0.05));
      return [[ch, ch]];
    };
    let k = 0;
    const run = (n: number) => {
      for (let i = 0; i < n; i++, k++) {
        g.currentFrame = 1000 + k * 128;
        expect(p.process(quantum(k))).toBe(true);
      }
    };
    run(16); // 2048 frames → 4 blocks on the node's own port
    expect(p.port.received.map((m) => m.samples.length)).toEqual([512, 512, 512, 512]);
    expect(p.port.received.map((m) => m.frame)).toEqual([1000, 1512, 2024, 2536]);

    const direct = new FakePort();
    p.port.onmessage?.({ data: { type: 'port', port: direct } });
    run(40); // 5120 frames → 10 blocks on the direct port
    expect(direct.received).toHaveLength(10);
    expect(direct.received.every((m) => m.samples.length === 512)).toBe(true);
    direct.received.forEach((m, i) => expect(m.frame).toBe(3048 + i * 512));
    expect(direct.received[3].samples[5]).toBeCloseTo(Math.sin((3048 - 1000 + 3 * 512 + 5) * 0.05), 6);

    p.port.onmessage?.({ data: 'stop' });
    expect(p.process(quantum(k))).toBe(false);
  });
});
