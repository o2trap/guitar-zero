/**
 * Durable-storage helpers. Browsers may evict IndexedDB data under storage
 * pressure unless the origin is granted persistent storage. Every function is
 * feature-detected and never throws.
 */

export interface StorageUsage {
  usage: number;
  quota: number;
}

function storageManager(): StorageManager | undefined {
  try {
    return typeof navigator !== 'undefined' ? navigator.storage : undefined;
  } catch {
    return undefined;
  }
}

/** Ask the browser to keep our data. Resolves true if storage is (now) persistent. */
export async function requestPersistence(): Promise<boolean> {
  const sm = storageManager();
  try {
    if (!sm?.persist) return false;
    if (sm.persisted && (await sm.persisted())) return true;
    return await sm.persist();
  } catch {
    return false;
  }
}

/** True if the browser has already granted persistent storage. */
export async function isPersisted(): Promise<boolean> {
  const sm = storageManager();
  try {
    return sm?.persisted ? await sm.persisted() : false;
  } catch {
    return false;
  }
}

/** Bytes used / available for this origin, or null if the browser won't say. */
export async function getUsage(): Promise<StorageUsage | null> {
  const sm = storageManager();
  try {
    if (!sm?.estimate) return null;
    const est = await sm.estimate();
    if (typeof est.usage !== 'number' || typeof est.quota !== 'number') return null;
    return { usage: est.usage, quota: est.quota };
  } catch {
    return null;
  }
}

/** iPhone / iPad Safari (incl. iPadOS that reports itself as a Mac). */
export function isIOSSafari(ua: string = typeof navigator !== 'undefined' ? navigator.userAgent : '', touchPoints: number = typeof navigator !== 'undefined' ? navigator.maxTouchPoints ?? 0 : 0): boolean {
  const iOS = /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);
  const safari = /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
  return iOS && safari;
}

/** True when launched from the Home Screen (iOS) or as an installed PWA. */
export function isStandalone(): boolean {
  try {
    const nav = navigator as Navigator & { standalone?: boolean };
    return nav.standalone === true || matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches;
  } catch {
    return false;
  }
}
