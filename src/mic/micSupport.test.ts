import { describe, expect, it } from 'vitest';
import { getMicSupport, MicError, micErrorFrom } from './micSupport';

const full = { isSecureContext: true, hasGetUserMedia: true, hasAudioContext: true, hasAudioWorklet: true };

describe('getMicSupport', () => {
  it('needs a secure context, getUserMedia, AudioContext and AudioWorklet', () => {
    expect(getMicSupport(full)).toEqual({ supported: true });
    expect(getMicSupport({ ...full, isSecureContext: false })).toEqual({ supported: false, reason: 'insecure' });
    expect(getMicSupport({ ...full, hasAudioWorklet: false })).toEqual({ supported: false, reason: 'unsupported' });
    expect(getMicSupport({ ...full, hasGetUserMedia: false })).toEqual({ supported: false, reason: 'unsupported' });
    expect(getMicSupport({ ...full, hasAudioContext: false }).supported).toBe(false);
  });

  it('reports unsupported in plain Node', () => {
    expect(getMicSupport().supported).toBe(false);
  });
});

describe('micErrorFrom', () => {
  const named = (name: string) => Object.assign(new Error(name), { name });
  it('maps getUserMedia errors to codes', () => {
    expect(micErrorFrom(named('NotAllowedError')).code).toBe('denied');
    expect(micErrorFrom(named('SecurityError')).code).toBe('denied');
    expect(micErrorFrom(named('NotFoundError')).code).toBe('no-device');
    expect(micErrorFrom(named('OverconstrainedError')).code).toBe('no-device');
    expect(micErrorFrom(named('NotReadableError')).code).toBe('failed');
    expect(micErrorFrom(named('TypeError')).code).toBe('unsupported');
    expect(micErrorFrom('weird').code).toBe('failed');
  });

  it('keeps MicErrors and has friendly messages', () => {
    const e = new MicError('insecure');
    expect(micErrorFrom(e)).toBe(e);
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe('MicError');
    expect(e.message).toMatch(/https/);
  });
});
