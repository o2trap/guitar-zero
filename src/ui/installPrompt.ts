/**
 * "Add to Home Screen" state. `captureInstallPrompt()` must run early (from
 * main.tsx) so Chromium's one-shot `beforeinstallprompt` event isn't missed.
 */
import { isStandalone } from '../storage/persist';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform?: string }>;
}

export type InstallKind = 'prompt' | 'ios' | 'manual';

export interface InstallState {
  /** Show an install button at all. */
  visible: boolean;
  kind: InstallKind;
}

let deferred: BeforeInstallPromptEvent | null = null;
let installed = false;
let captured = false;
let snapshot: InstallState | null = null;
const subs = new Set<() => void>();

function emit(): void {
  snapshot = null;
  subs.forEach((f) => f());
}

/** iPhone/iPad (iPadOS reports itself as a Mac with touch points). */
export function isIOSDevice(ua: string, maxTouchPoints: number): boolean {
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1);
}

export function computeInstallState(opts: { standalone: boolean; installed: boolean; hasPrompt: boolean; ios: boolean }): InstallState {
  if (opts.standalone || opts.installed) return { visible: false, kind: 'manual' };
  if (opts.hasPrompt) return { visible: true, kind: 'prompt' };
  if (opts.ios) return { visible: true, kind: 'ios' };
  return { visible: true, kind: 'manual' };
}

export function captureInstallPrompt(): void {
  if (captured || typeof window === 'undefined') return;
  captured = true;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as BeforeInstallPromptEvent;
    emit();
  });
  window.addEventListener('appinstalled', () => {
    installed = true;
    deferred = null;
    emit();
  });
  try {
    matchMedia('(display-mode: standalone)').addEventListener('change', emit);
  } catch {
    /* old Safari */
  }
}

export function getInstallState(): InstallState {
  if (!snapshot) {
    const nav = typeof navigator !== 'undefined' ? navigator : undefined;
    snapshot = computeInstallState({
      standalone: typeof window !== 'undefined' && isStandalone(),
      installed,
      hasPrompt: deferred !== null,
      ios: nav ? isIOSDevice(nav.userAgent, nav.maxTouchPoints ?? 0) : false,
    });
  }
  return snapshot;
}

export function subscribeInstall(f: () => void): () => void {
  subs.add(f);
  return () => subs.delete(f);
}

/** Show the native Chromium prompt. */
export async function promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const ev = deferred;
  if (!ev) return 'unavailable';
  deferred = null; // the event can only be used once
  try {
    await ev.prompt();
    const choice = await ev.userChoice;
    if (choice.outcome === 'accepted') installed = true;
    return choice.outcome;
  } catch {
    return 'unavailable';
  } finally {
    emit();
  }
}
