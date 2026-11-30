/** Deterministic generated "album art" for songs without artwork. */

/** 32-bit FNV-1a hash of a string. */
export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export interface GeneratedArt {
  hueA: number;
  hueB: number;
  /** CSS `background` value. */
  background: string;
}

export function artFromId(id: string): GeneratedArt {
  const h = hashString(id);
  const hueA = h % 360;
  const hueB = (hueA + 60 + ((h >>> 9) % 160)) % 360;
  const angle = (h >>> 3) % 360;
  const cx = 20 + ((h >>> 12) % 60);
  const cy = 20 + ((h >>> 18) % 60);
  const stripe = 6 + ((h >>> 24) % 10);
  const background = [
    `radial-gradient(circle at ${cx}% ${cy}%, hsla(${hueB}, 100%, 65%, 0.85), transparent 55%)`,
    `repeating-linear-gradient(${(angle + 90) % 360}deg, hsla(0, 0%, 100%, 0.06) 0 2px, transparent 2px ${stripe}px)`,
    `linear-gradient(${angle}deg, hsl(${hueA}, 90%, 38%), hsl(${hueB}, 85%, 14%))`,
  ].join(', ');
  return { hueA, hueB, background };
}

/** One or two initials for the art tile. */
export function initials(title: string): string {
  const words = title.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  return (words[0][0] + (words[1]?.[0] ?? '')).toUpperCase();
}
