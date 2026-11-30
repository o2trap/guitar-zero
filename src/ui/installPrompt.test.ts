import { describe, expect, it } from 'vitest';
import { computeInstallState, isIOSDevice } from './installPrompt';
import { isIOSSafari } from '../storage/persist';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const IPAD_DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const CRIOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0 Mobile/15E148 Safari/604.1';

describe('install state', () => {
  it('detects iOS incl. iPadOS-as-Mac', () => {
    expect(isIOSDevice(IPHONE, 5)).toBe(true);
    expect(isIOSDevice(IPAD_DESKTOP, 5)).toBe(true);
    expect(isIOSDevice(IPAD_DESKTOP, 0)).toBe(false);
    expect(isIOSSafari(IPHONE, 5)).toBe(true);
    expect(isIOSSafari(CRIOS, 5)).toBe(false);
    expect(isIOSSafari(IPAD_DESKTOP, 0)).toBe(false);
  });
  it('hides when installed, prefers native prompt, falls back to help', () => {
    expect(computeInstallState({ standalone: true, installed: false, hasPrompt: true, ios: false }).visible).toBe(false);
    expect(computeInstallState({ standalone: false, installed: true, hasPrompt: false, ios: false }).visible).toBe(false);
    expect(computeInstallState({ standalone: false, installed: false, hasPrompt: true, ios: false }).kind).toBe('prompt');
    expect(computeInstallState({ standalone: false, installed: false, hasPrompt: false, ios: true }).kind).toBe('ios');
    expect(computeInstallState({ standalone: false, installed: false, hasPrompt: false, ios: false }).kind).toBe('manual');
  });
});
