import { describe, expect, it, vi } from 'vitest';
import { CaptureError, displayMediaConstraints, startTabCapture, type DisplayMediaDevices } from './capture';

class FakeTrack extends EventTarget {
  readyState: 'live' | 'ended' = 'live';
  stopped = false;
  constructor(
    readonly kind: 'audio' | 'video',
    private settings: Record<string, unknown> = {},
    private handle: { handle?: string } | null = null,
  ) {
    super();
  }
  getSettings() {
    return this.settings;
  }
  getCaptureHandle() {
    return this.handle;
  }
  stop() {
    this.stopped = true;
    this.readyState = 'ended';
  }
}

class FakeStream {
  constructor(public tracks: FakeTrack[]) {}
  getTracks() {
    return this.tracks;
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === 'video');
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === 'audio');
  }
  removeTrack(t: FakeTrack) {
    this.tracks = this.tracks.filter((x) => x !== t);
  }
}

function devices(stream: FakeStream | Error, supported: Record<string, boolean> = { suppressLocalAudioPlayback: true }) {
  const md: DisplayMediaDevices & { lastConstraints?: unknown } = {
    getDisplayMedia: vi.fn(async (c: unknown) => {
      md.lastConstraints = c;
      if (stream instanceof Error) throw stream;
      return stream as unknown as MediaStream;
    }),
    getSupportedConstraints: () => supported,
  };
  return md;
}

const named = (name: string) => Object.assign(new Error(name), { name });

describe('startTabCapture', () => {
  it('requests this tab with audio, validates, stops video, keeps audio', async () => {
    const video = new FakeTrack('video', { displaySurface: 'browser' });
    const audio = new FakeTrack('audio', { suppressLocalAudioPlayback: true });
    const md = devices(new FakeStream([video, audio]));
    const cap = await startTabCapture({ mediaDevices: md });
    expect(md.lastConstraints).toMatchObject({
      video: true,
      audio: { suppressLocalAudioPlayback: true, echoCancellation: false },
      preferCurrentTab: true,
      selfBrowserSurface: 'include',
      systemAudio: 'exclude',
    });
    expect(video.stopped).toBe(true);
    expect(audio.stopped).toBe(false);
    expect(cap.audioTrack).toBe(audio);
    expect(cap.localPlaybackSuppressed).toBe(true);
    expect((cap.stream as unknown as FakeStream).getVideoTracks()).toHaveLength(0);

    const ended = vi.fn();
    cap.onEnded(ended);
    audio.dispatchEvent(new Event('ended'));
    expect(ended).toHaveBeenCalledTimes(1);
    expect(cap.ended).toBe(true);
  });

  it('stop() stops tracks and does not fire onEnded', async () => {
    const audio = new FakeTrack('audio');
    const cap = await startTabCapture({
      mediaDevices: devices(new FakeStream([new FakeTrack('video', { displaySurface: 'browser' }), audio])),
    });
    const ended = vi.fn();
    cap.onEnded(ended);
    cap.stop();
    expect(audio.stopped).toBe(true);
    expect(ended).not.toHaveBeenCalled();
    expect(cap.ended).toBe(true);
  });

  it('omits suppressLocalAudioPlayback when unsupported', () => {
    expect((displayMediaConstraints(false).audio as Record<string, unknown>).suppressLocalAudioPlayback).toBeUndefined();
  });

  it.each([
    ['NotAllowedError', 'denied'],
    ['AbortError', 'denied'],
    ['InvalidStateError', 'denied'],
    ['NotSupportedError', 'unsupported'],
    ['TypeError', 'unsupported'],
    ['NotReadableError', 'failed'],
  ])('maps %s to %s', async (name, code) => {
    await expect(startTabCapture({ mediaDevices: devices(named(name)) })).rejects.toMatchObject({ name: 'CaptureError', code });
  });

  it('rejects a window/screen share (wrong-surface) and stops it', async () => {
    const video = new FakeTrack('video', { displaySurface: 'window' });
    const audio = new FakeTrack('audio');
    await expect(startTabCapture({ mediaDevices: devices(new FakeStream([video, audio])) })).rejects.toMatchObject({
      code: 'wrong-surface',
    });
    expect(video.stopped && audio.stopped).toBe(true);
  });

  it('rejects a share without tab audio (no-audio)', async () => {
    const video = new FakeTrack('video', { displaySurface: 'browser' });
    const err = await startTabCapture({ mediaDevices: devices(new FakeStream([video])) }).catch((e) => e);
    expect(err).toBeInstanceOf(CaptureError);
    expect(err.code).toBe('no-audio');
    expect(video.stopped).toBe(true);
  });

  it('rejects another tab when the capture handle does not match', async () => {
    const md = devices(
      new FakeStream([new FakeTrack('video', { displaySurface: 'browser' }, { handle: 'someone-else' }), new FakeTrack('audio')]),
    );
    md.setCaptureHandleConfig = vi.fn();
    vi.stubGlobal('location', { origin: 'https://guitar-zero.example' });
    try {
      await expect(startTabCapture({ mediaDevices: md })).rejects.toMatchObject({ code: 'wrong-surface' });
      expect(md.setCaptureHandleConfig).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('is unsupported without getDisplayMedia', async () => {
    await expect(startTabCapture({ mediaDevices: {} as DisplayMediaDevices })).rejects.toMatchObject({ code: 'unsupported' });
  });
});
