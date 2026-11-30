/**
 * Regression: the "gz-recorder" processor must keep posting full blocks after the first one.
 * Posting with a transfer list detaches the buffer (length 0), so the next buffer must not be
 * sized from it — that bug would deliver exactly one block in a real browser and break the
 * quick scan. The fake port uses structuredClone with transfer, which detaches like a MessagePort.
 */
import { describe, expect, it } from 'vitest';

interface Msg { samples: Float32Array; frame: number; endTime: number }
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
  g.sampleRate = 48000;
  g.AudioWorkletProcessor = class {
    port = new FakePort();
  };
  g.registerProcessor = (_name: string, c: new (o: unknown) => Proc) => {
    ctor = c;
  };
  await import('./recorder-worklet');
  if (!ctor) throw new Error('processor not registered');
  return ctor;
}

describe('recorder-worklet processor', () => {
  it('keeps posting full, consecutive blocks', async () => {
    const Ctor = await loadProcessor();
    const p = new Ctor({ processorOptions: { blockFrames: 512 } });
    const g = globalThis as Record<string, unknown>;
    for (let k = 0; k < 40; k++) {
      g.currentFrame = 2000 + k * 128;
      const ch = Float32Array.from({ length: 128 }, (_, i) => Math.sin((k * 128 + i) * 0.03));
      expect(p.process([[ch, ch]])).toBe(true);
    }
    expect(p.port.received).toHaveLength(10);
    expect(p.port.received.every((m) => m.samples.length === 512)).toBe(true);
    p.port.received.forEach((m, i) => expect(m.frame).toBe(2000 + i * 512));
    expect(p.port.received[4].samples[7]).toBeCloseTo(Math.sin((4 * 512 + 7) * 0.03), 6);
    p.port.onmessage?.({ data: 'stop' });
    expect(p.process([[]])).toBe(false);
  });
});
