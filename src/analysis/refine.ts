/**
 * Boundary refinement. ChordsDetection averages chroma over a ~0.75-1 s window, which gives stable
 * labels but smears boundaries by up to half a window (worse when the two chords share notes).
 * Given the labels, we re-place each chord-to-chord boundary at the split point that best fits
 * the UNSMOOTHED per-frame chroma: within +-`radius` frames, pick k maximising
 *   sum_{j<k} sim(h_j, T_a) + sum_{j>=k} sim(h_j, T_b)
 * where T_a / T_b are triad templates of the left / right chords and sim is cosine similarity.
 * Pure function; HPCP layout matches essentia's HPCP with referenceFrequency 440 (bin 0 = A).
 */
import type { ChordEvent, ChordLabel } from '../types';
import { NO_CHORD } from './segments';

const PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** 12-bin triad template in HPCP (A-based) bin order, or null for "N"/unparseable labels. */
export function triadTemplate(label: ChordLabel): Float32Array | null {
  const m = /^([A-G])([#b]?)(.*)$/.exec(label);
  if (!m) return null;
  let pc = PC[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
  pc = (pc + 12) % 12;
  const minor = /^m(?!aj)/.test(m[3]);
  const t = new Float32Array(12);
  for (const iv of [0, minor ? 3 : 4, 7]) t[(pc + iv - 9 + 24) % 12] = 1;
  return t;
}

function cosine(h: Float32Array, off: number, t: Float32Array): number {
  let dot = 0;
  let hh = 0;
  let tt = 0;
  for (let i = 0; i < 12; i++) {
    const v = h[off + i];
    dot += v * t[i];
    hh += v * v;
    tt += t[i] * t[i];
  }
  return hh > 0 && tt > 0 ? dot / Math.sqrt(hh * tt) : 0;
}

/**
 * @param events contiguous events from `framesToEvents` (song seconds)
 * @param hpcp   per-frame 12-bin chroma, frame i at `hpcp[i*12 .. i*12+11]`, centred at i*hop
 * @param hopSeconds frame hop in seconds
 * @param radiusSeconds max distance a boundary may move
 */
export function refineBoundaries(
  events: readonly ChordEvent[],
  hpcp: Float32Array,
  hopSeconds: number,
  radiusSeconds = 0.6,
): ChordEvent[] {
  const list = events.map((e) => ({ ...e }));
  const nFrames = Math.floor(hpcp.length / 12);
  const R = Math.max(1, Math.round(radiusSeconds / hopSeconds));
  // Boundary time t <-> first frame of the right event k: t = (k - 0.5) * hop.
  const toFrame = (t: number) => Math.round(t / hopSeconds + 0.5);

  for (let i = 1; i < list.length; i++) {
    const a = list[i - 1];
    const b = list[i];
    if (a.chord === NO_CHORD || b.chord === NO_CHORD) continue;
    if (Math.abs(b.time - (a.time + a.duration)) > 1e-6) continue;
    const ta = triadTemplate(a.chord);
    const tb = triadTemplate(b.chord);
    if (!ta || !tb) continue;

    const k0 = toFrame(b.time);
    const aFirst = toFrame(a.time);
    const bEnd = toFrame(b.time + b.duration); // exclusive
    // Keep at least one frame in each event.
    const lo = Math.max(aFirst + 1, k0 - R, 1);
    const hi = Math.min(bEnd - 1, k0 + R, nFrames - 1);
    if (hi <= lo) continue;

    // Evaluate on the fixed span [lo-1, hi] so every candidate is scored over the same frames.
    const spanLo = lo - 1;
    let score = 0;
    for (let j = spanLo; j <= hi; j++) score += cosine(hpcp, j * 12, tb);
    let bestK = spanLo;
    let best = -Infinity;
    for (let k = lo; k <= hi; k++) {
      // Moving the split from k-1 to k turns frame k-1 from b into a.
      const j = k - 1;
      score += cosine(hpcp, j * 12, ta) - cosine(hpcp, j * 12, tb);
      if (score > best + 1e-9 || (Math.abs(score - best) <= 1e-9 && Math.abs(k - k0) < Math.abs(bestK - k0))) {
        best = score;
        bestK = k;
      }
    }
    const t = Math.max(a.time + hopSeconds * 0.5, (bestK - 0.5) * hopSeconds);
    const bEndT = b.time + b.duration;
    if (t >= bEndT - hopSeconds * 0.5) continue;
    a.duration = t - a.time;
    b.time = t;
    b.duration = bEndT - t;
  }
  return list;
}
