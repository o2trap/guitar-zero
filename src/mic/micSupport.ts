/** Mic feature detection and typed errors (no audio imports, safe to unit-test). */

export type MicErrorCode = 'denied' | 'no-device' | 'insecure' | 'unsupported' | 'failed';

export class MicError extends Error {
  readonly code: MicErrorCode;
  constructor(code: MicErrorCode, message?: string, options?: { cause?: unknown }) {
    super(message ?? MIC_ERROR_MESSAGES[code]);
    this.name = 'MicError';
    this.code = code;
    if (options?.cause !== undefined) (this as { cause?: unknown }).cause = options.cause;
  }
}

/** Friendly default text per code (the UI may use its own). */
export const MIC_ERROR_MESSAGES: Readonly<Record<MicErrorCode, string>> = {
  denied: 'Microphone access was blocked. Allow the microphone for this site and try again.',
  'no-device': 'No microphone was found. Plug one in (or pick another input) and try again.',
  insecure: 'The microphone only works on a secure (https://) page.',
  unsupported: 'This browser cannot analyse microphone audio (needs getUserMedia + AudioWorklet).',
  failed: 'The microphone could not be started.',
};

export interface MicEnvironment {
  isSecureContext?: boolean;
  hasGetUserMedia: boolean;
  hasAudioContext: boolean;
  hasAudioWorklet: boolean;
}

export function currentMicEnvironment(): MicEnvironment {
  const g = globalThis as unknown as {
    isSecureContext?: boolean;
    navigator?: Navigator;
    AudioContext?: unknown;
    webkitAudioContext?: unknown;
    AudioWorkletNode?: unknown;
  };
  return {
    isSecureContext: g.isSecureContext,
    hasGetUserMedia: typeof g.navigator?.mediaDevices?.getUserMedia === 'function',
    hasAudioContext: typeof g.AudioContext === 'function' || typeof g.webkitAudioContext === 'function',
    hasAudioWorklet: typeof g.AudioWorkletNode === 'function',
  };
}

/** Can mic scoring run here? `reason` is a MicErrorCode when not. */
export function getMicSupport(env: MicEnvironment = currentMicEnvironment()): { supported: boolean; reason?: MicErrorCode } {
  if (env.isSecureContext === false) return { supported: false, reason: 'insecure' };
  if (!env.hasGetUserMedia || !env.hasAudioContext || !env.hasAudioWorklet) return { supported: false, reason: 'unsupported' };
  return { supported: true };
}

/** Map a getUserMedia rejection to a MicError. */
export function micErrorFrom(err: unknown): MicError {
  if (err instanceof MicError) return err;
  const name = (err as { name?: string } | null)?.name ?? '';
  const msg = (err as { message?: string } | null)?.message;
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return new MicError('denied', undefined, { cause: err });
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return new MicError('no-device', undefined, { cause: err });
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return new MicError('failed', msg ? `${MIC_ERROR_MESSAGES.failed} (${msg})` : undefined, { cause: err });
    case 'TypeError':
      return new MicError('unsupported', undefined, { cause: err });
    default:
      return new MicError('failed', undefined, { cause: err });
  }
}
