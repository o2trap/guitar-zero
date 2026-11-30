import { describe, expect, it } from 'vitest';
import { micErrorCode, micErrorHelp } from './micHelp';

describe('mic error help', () => {
  it('maps MicError codes and raw DOMException names', () => {
    expect(micErrorCode({ code: 'insecure' })).toBe('insecure');
    expect(micErrorCode({ name: 'NotAllowedError' })).toBe('denied');
    expect(micErrorCode({ name: 'NotFoundError' })).toBe('no-device');
    expect(micErrorCode({ name: 'OverconstrainedError' })).toBe('no-device');
    expect(micErrorCode(new Error('boom'))).toBe('failed');
    expect(micErrorCode(null)).toBe('failed');
  });

  it('explains how to re-enable a blocked mic', () => {
    const h = micErrorHelp('denied');
    expect(h.steps.join(' ')).toMatch(/Site settings/);
    expect(h.steps.join(' ')).toMatch(/iPad/);
    expect(micErrorHelp('insecure').body).toMatch(/https/);
  });
});
