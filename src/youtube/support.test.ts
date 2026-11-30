import { describe, expect, it } from 'vitest';
import { getTabCaptureSupport, type SupportEnv } from './support';

const CHROME_WIN =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const EDGE =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';
const OPERA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 OPR/115.0.0.0';
const FIREFOX = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0';
const SAFARI =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const ANDROID_CHROME =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const IPAD_DESKTOP_UA = SAFARI; // iPadOS 13+ claims to be a Mac

function env(ua: string, over: Partial<SupportEnv> & { navigator?: Partial<NonNullable<SupportEnv['navigator']>> } = {}): SupportEnv {
  const { navigator: navOver, ...rest } = over;
  return {
    isSecureContext: true,
    AudioWorkletNode: function AudioWorkletNode() {},
    navigator: {
      userAgent: ua,
      maxTouchPoints: 0,
      mediaDevices: {
        getDisplayMedia: () => Promise.resolve(),
        getSupportedConstraints: () => ({ suppressLocalAudioPlayback: true }),
      },
      ...navOver,
    },
    ...rest,
  };
}

describe('getTabCaptureSupport', () => {
  it('supports desktop Chrome, Edge and Opera', () => {
    for (const ua of [CHROME_WIN, EDGE, OPERA]) {
      expect(getTabCaptureSupport(env(ua))).toEqual({ supported: true, suppressLocalAudio: true });
    }
  });

  it('uses UA-CH brands when present', () => {
    const e = env('Mozilla/5.0 (X11; Linux x86_64)', {
      navigator: { userAgentData: { mobile: false, brands: [{ brand: 'Chromium', version: '131' }, { brand: 'Not_A Brand', version: '24' }] } },
    });
    expect(getTabCaptureSupport(e).supported).toBe(true);
  });

  it('reports missing suppressLocalAudioPlayback without blocking', () => {
    const e = env(CHROME_WIN, {
      navigator: { mediaDevices: { getDisplayMedia: () => Promise.resolve(), getSupportedConstraints: () => ({}) } },
    });
    expect(getTabCaptureSupport(e)).toEqual({ supported: true, suppressLocalAudio: false });
  });

  it('rejects Firefox, Safari and mobile', () => {
    for (const ua of [FIREFOX, SAFARI, IPHONE, ANDROID_CHROME]) {
      const r = getTabCaptureSupport(env(ua));
      expect(r.supported, ua).toBe(false);
      expect(r.reason).toBeTruthy();
    }
    expect(getTabCaptureSupport(env(FIREFOX)).reason).toMatch(/Firefox/);
    expect(getTabCaptureSupport(env(SAFARI)).reason).toMatch(/Safari/);
  });

  it('rejects iPadOS (desktop UA + touch) and UA-CH mobile', () => {
    expect(getTabCaptureSupport(env(IPAD_DESKTOP_UA, { navigator: { maxTouchPoints: 5 } })).supported).toBe(false);
    const androidHints = env(CHROME_WIN, {
      navigator: { userAgentData: { mobile: true, brands: [{ brand: 'Google Chrome', version: '131' }] } },
    });
    expect(getTabCaptureSupport(androidHints).supported).toBe(false);
  });

  it('needs getDisplayMedia, AudioWorklet and a secure context', () => {
    expect(getTabCaptureSupport(env(CHROME_WIN, { navigator: { mediaDevices: undefined } })).supported).toBe(false);
    expect(getTabCaptureSupport(env(CHROME_WIN, { AudioWorkletNode: undefined })).supported).toBe(false);
    expect(getTabCaptureSupport(env(CHROME_WIN, { isSecureContext: false })).supported).toBe(false);
    expect(getTabCaptureSupport({}).supported).toBe(false);
  });

  it('does not throw when getSupportedConstraints throws', () => {
    const e = env(CHROME_WIN, {
      navigator: {
        mediaDevices: {
          getDisplayMedia: () => Promise.resolve(),
          getSupportedConstraints: () => {
            throw new Error('boom');
          },
        },
      },
    });
    expect(getTabCaptureSupport(e)).toEqual({ supported: true, suppressLocalAudio: false });
  });

  it('is false in Node (no navigator media devices)', () => {
    expect(getTabCaptureSupport().supported).toBe(false);
  });
});
