/**
 * Can this browser run the YouTube quick scan (tab capture of our own tab, with tab audio)?
 *
 * Needs, all at once:
 *  - a desktop Chromium browser (Chrome, Edge, Opera, Brave, ...): only Chromium supports
 *    `preferCurrentTab` + tab audio in getDisplayMedia; Firefox and Safari capture no tab audio,
 *    and mobile browsers have no getDisplayMedia at all;
 *  - a secure context with `navigator.mediaDevices.getDisplayMedia`;
 *  - AudioWorklet (the recorder runs there).
 * `suppressLocalAudioPlayback` (Chrome 109+) is reported separately: without it the scan still
 * works but the user hears the 2x audio while it runs.
 */

export interface TabCaptureSupport {
  supported: boolean;
  /** Human-readable reason when not supported. */
  reason?: string;
  /** True when the browser can mute the tab locally while capturing (`suppressLocalAudioPlayback`). */
  suppressLocalAudio?: boolean;
}

interface UADataLike {
  mobile?: boolean;
  platform?: string;
  brands?: ReadonlyArray<{ brand: string; version: string }>;
}

/** The bits of the browser environment we look at (injectable for tests). */
export interface SupportEnv {
  navigator?: {
    userAgent?: string;
    platform?: string;
    maxTouchPoints?: number;
    userAgentData?: UADataLike;
    mediaDevices?: {
      getDisplayMedia?: unknown;
      getSupportedConstraints?: () => Record<string, boolean | undefined>;
    };
  };
  isSecureContext?: boolean;
  AudioWorkletNode?: unknown;
  AudioContext?: unknown;
}

const CHROMIUM_BRANDS = /chromium|google chrome|microsoft edge|opera|brave|vivaldi|yandex|samsung internet/i;

export function getTabCaptureSupport(env: SupportEnv = globalThis as unknown as SupportEnv): TabCaptureSupport {
  const nav = env.navigator;
  if (!nav) return { supported: false, reason: 'Not running in a browser.' };
  const ua = nav.userAgent ?? '';
  const uaData = nav.userAgentData;

  if (isMobile(nav, ua)) {
    return { supported: false, reason: 'YouTube quick scan needs desktop Chrome or Edge (mobile browsers cannot capture tab audio).' };
  }
  if (/Firefox\/|FxiOS/.test(ua) && !uaData) {
    return { supported: false, reason: 'Firefox cannot capture tab audio. Use desktop Chrome or Edge for YouTube quick scan.' };
  }
  if (!isChromium(uaData, ua)) {
    return {
      supported: false,
      reason: /Safari\//.test(ua)
        ? 'Safari cannot capture tab audio. Use desktop Chrome or Edge for YouTube quick scan.'
        : 'YouTube quick scan needs a desktop Chromium browser (Chrome, Edge, Opera).',
    };
  }
  if (env.isSecureContext === false) {
    return { supported: false, reason: 'Tab capture needs a secure (https) page.' };
  }
  const md = nav.mediaDevices;
  if (!md || typeof md.getDisplayMedia !== 'function') {
    return { supported: false, reason: 'This browser does not support screen/tab capture (getDisplayMedia).' };
  }
  if (typeof env.AudioWorkletNode !== 'function') {
    return { supported: false, reason: 'This browser does not support AudioWorklet.' };
  }
  let suppress = false;
  try {
    suppress = !!md.getSupportedConstraints?.().suppressLocalAudioPlayback;
  } catch {
    suppress = false;
  }
  return { supported: true, suppressLocalAudio: suppress };
}

function isMobile(nav: NonNullable<SupportEnv['navigator']>, ua: string): boolean {
  if (nav.userAgentData?.mobile) return true;
  if (/Android|iPhone|iPad|iPod|Mobile|CriOS|EdgiOS/i.test(ua)) return true;
  // iPadOS 13+ reports itself as a Mac; touch points give it away.
  if (/Macintosh/.test(ua) && (nav.maxTouchPoints ?? 0) > 1) return true;
  return false;
}

function isChromium(uaData: UADataLike | undefined, ua: string): boolean {
  if (uaData?.brands?.some((b) => CHROMIUM_BRANDS.test(b.brand))) return true;
  // UA-CH is Chromium-only; fall back to the UA string (Chrome/Edg/OPR tokens, not Safari-only).
  return /\b(Chrome|Chromium|Edg|OPR)\/\d+/.test(ua);
}
