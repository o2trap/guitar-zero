/**
 * Audio file decoding and hashing (browser only).
 */

/** `accept` value for the song file input (MP3, WAV, M4A/AAC). */
export const ACCEPTED_TYPES =
  'audio/mpeg,audio/mp3,audio/wav,audio/x-wav,audio/wave,audio/vnd.wave,audio/mp4,audio/x-m4a,audio/m4a,audio/aac,.mp3,.wav,.m4a,.aac';

/** Sample rate we ask the decoder for (what the analysis uses, so it skips resampling). */
const DECODE_SAMPLE_RATE = 44100;

type AnyCtor<T> = new (...args: never[]) => T;

interface WebAudioGlobals {
  OfflineAudioContext?: AnyCtor<BaseAudioContext>;
  webkitOfflineAudioContext?: AnyCtor<BaseAudioContext>;
  AudioContext?: AnyCtor<BaseAudioContext>;
  webkitAudioContext?: AnyCtor<BaseAudioContext>;
}

/**
 * Decode an audio file to an AudioBuffer. Prefers an OfflineAudioContext at 44.1 kHz (no audio
 * device needed, output already at the analysis rate); falls back to a regular AudioContext.
 * Supports both the promise and the legacy callback form of `decodeAudioData` (older Safari).
 */
export async function decodeFile(file: Blob): Promise<AudioBuffer> {
  const data = await readArrayBuffer(file);
  if (data.byteLength === 0) throw new Error('The file is empty.');
  const g = globalThis as unknown as WebAudioGlobals;

  const attempts: Array<() => BaseAudioContext> = [];
  const Offline = g.OfflineAudioContext ?? g.webkitOfflineAudioContext;
  if (Offline) {
    const C = Offline as unknown as new (channels: number, length: number, rate: number) => BaseAudioContext;
    attempts.push(() => new C(2, 1, DECODE_SAMPLE_RATE));
  }
  const Online = g.AudioContext ?? g.webkitAudioContext;
  if (Online) attempts.push(() => new (Online as unknown as new () => BaseAudioContext)());
  if (attempts.length === 0) throw new Error('This browser does not support the Web Audio API.');

  let lastError: unknown;
  for (const make of attempts) {
    let ctx: BaseAudioContext;
    try {
      ctx = make();
    } catch (err) {
      lastError = err;
      continue;
    }
    try {
      // decodeAudioData detaches its input, so hand each attempt its own copy.
      return await decodeWith(ctx, data.slice(0));
    } catch (err) {
      lastError = err;
    } finally {
      const closable = ctx as Partial<AudioContext>;
      if (typeof closable.close === 'function' && !(ctx instanceof (Offline ?? NoCtor))) {
        closable.close().catch(() => undefined);
      }
    }
  }
  throw new Error(
    `Could not decode this file. Supported formats: MP3, WAV, M4A/AAC.${lastError ? ` (${describe(lastError)})` : ''}`,
  );
}

class NoCtor {}

function decodeWith(ctx: BaseAudioContext, data: ArrayBuffer): Promise<AudioBuffer> {
  return new Promise<AudioBuffer>((resolve, reject) => {
    let settled = false;
    const ok = (buf: AudioBuffer) => {
      if (settled) return;
      settled = true;
      resolve(buf);
    };
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      reject(err ?? new Error('decodeAudioData failed'));
    };
    try {
      const p = ctx.decodeAudioData(data, ok, fail) as Promise<AudioBuffer> | undefined;
      if (p && typeof p.then === 'function') p.then(ok, fail);
    } catch (err) {
      fail(err);
    }
  });
}

/** SHA-256 of the file bytes as lowercase hex. Requires a secure context (https or localhost). */
export async function hashFile(blob: Blob): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('crypto.subtle is unavailable (the page must be served over HTTPS or localhost).');
  const digest = await subtle.digest('SHA-256', await readArrayBuffer(blob));
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0');
  return hex;
}

/** Blob.arrayBuffer() with a FileReader fallback for older Safari. */
function readArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error('Could not read file'));
    reader.readAsArrayBuffer(blob);
  });
}

function describe(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  if (err && typeof err === 'object' && 'name' in err) return String((err as { name: unknown }).name);
  return String(err);
}
