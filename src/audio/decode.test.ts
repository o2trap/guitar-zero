import { afterEach, describe, expect, it } from 'vitest';
import { ACCEPTED_TYPES, decodeFile, hashFile } from './decode';

type G = Record<string, unknown>;
const g = globalThis as unknown as G;
const saved = { OfflineAudioContext: g.OfflineAudioContext, AudioContext: g.AudioContext };

afterEach(() => {
  g.OfflineAudioContext = saved.OfflineAudioContext;
  g.AudioContext = saved.AudioContext;
  delete g.webkitOfflineAudioContext;
});

const fakeBuffer = { length: 10, sampleRate: 44100, numberOfChannels: 1 } as unknown as AudioBuffer;

describe('hashFile', () => {
  it('returns the SHA-256 hex digest of the bytes', async () => {
    const h = await hashFile(new Blob(['abc']));
    expect(h).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('decodeFile', () => {
  it('uses the promise form of decodeAudioData on an OfflineAudioContext at 44.1 kHz', async () => {
    const created: unknown[][] = [];
    g.OfflineAudioContext = class {
      constructor(...args: unknown[]) {
        created.push(args);
      }
      decodeAudioData(data: ArrayBuffer) {
        expect(data.byteLength).toBe(4);
        return Promise.resolve(fakeBuffer);
      }
    };
    await expect(decodeFile(new Blob([new Uint8Array([1, 2, 3, 4])]))).resolves.toBe(fakeBuffer);
    expect(created[0][2]).toBe(44100);
  });

  it('supports the legacy callback form (older Safari)', async () => {
    delete g.OfflineAudioContext;
    g.webkitOfflineAudioContext = class {
      decodeAudioData(_d: ArrayBuffer, ok: (b: AudioBuffer) => void) {
        setTimeout(() => ok(fakeBuffer), 0);
        return undefined;
      }
    };
    await expect(decodeFile(new Blob([new Uint8Array([1])]))).resolves.toBe(fakeBuffer);
  });

  it('falls back to AudioContext and reports a friendly error when decoding fails', async () => {
    let closed = 0;
    g.OfflineAudioContext = class {
      decodeAudioData() {
        return Promise.reject(new DOMException('bad', 'EncodingError'));
      }
    };
    g.AudioContext = class {
      decodeAudioData(_d: ArrayBuffer, _ok: unknown, fail: (e: unknown) => void) {
        fail(new DOMException('still bad', 'EncodingError'));
        return Promise.reject(new DOMException('still bad', 'EncodingError'));
      }
      close() {
        closed++;
        return Promise.resolve();
      }
    };
    await expect(decodeFile(new Blob([new Uint8Array([1])]))).rejects.toThrow(/Could not decode this file/);
    expect(closed).toBe(1);
  });

  it('rejects empty files and missing Web Audio', async () => {
    await expect(decodeFile(new Blob([]))).rejects.toThrow(/empty/);
    delete g.OfflineAudioContext;
    delete g.AudioContext;
    await expect(decodeFile(new Blob([new Uint8Array([1])]))).rejects.toThrow(/Web Audio/);
  });

  it('accepts mp3, wav and m4a', () => {
    for (const t of ['.mp3', '.wav', '.m4a', 'audio/mpeg', 'audio/wav', 'audio/mp4']) expect(ACCEPTED_TYPES).toContain(t);
  });
});
