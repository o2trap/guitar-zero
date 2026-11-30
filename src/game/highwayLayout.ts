/**
 * Pure layout math for the 3D highway (no Three.js, unit-tested).
 *
 * World axes: the hit line sits at z = 0, the far end of the track at
 * z = −trackLength. Cards travel toward +z. An event `lookahead` seconds in the
 * future is drawn at the far end; at its start time it crosses the hit line.
 */
import type { ChordEvent } from '../types';

export interface HighwayLayout {
  /** Seconds of song visible ahead of the hit line. */
  lookahead: number;
  /** World units from the hit line to the far end of the track. */
  trackLength: number;
  /** World z past the hit line (toward the camera) at which un-hit cards vanish. */
  pastZ: number;
  /** Gap (seconds) left between a sustain trail and the next card. */
  sustainGap: number;
  /** Sustains shorter than this (seconds) draw no trail. */
  minSustain: number;
}

export const DEFAULT_LAYOUT: Readonly<HighwayLayout> = Object.freeze({
  lookahead: 2.5,
  trackLength: 60,
  pastZ: 3,
  sustainGap: 0.08,
  minSustain: 0.3,
});

export function makeLayout(partial: Partial<HighwayLayout> = {}): HighwayLayout {
  const l = { ...DEFAULT_LAYOUT, ...partial };
  if (!(l.lookahead > 0)) l.lookahead = DEFAULT_LAYOUT.lookahead;
  if (!(l.trackLength > 0)) l.trackLength = DEFAULT_LAYOUT.trackLength;
  return l;
}

/** World units per song second. */
export function speed(layout: HighwayLayout): number {
  return layout.trackLength / layout.lookahead;
}

/** z of a moment `time` when the song is at `songTime` (0 at the hit line, negative ahead). */
export function zForTime(time: number, songTime: number, layout: HighwayLayout): number {
  return -(time - songTime) * speed(layout);
}

/** Length in world units of a sustain trail for an event of `duration` seconds (0 if too short). */
export function sustainLength(duration: number, layout: HighwayLayout): number {
  const d = duration - layout.sustainGap;
  if (!(duration >= layout.minSustain) || d <= 0) return 0;
  return d * speed(layout);
}

export interface CardPlacement {
  /** Whether anything (card or trail) should be drawn. */
  visible: boolean;
  /** Whether the head card itself should be drawn. */
  cardVisible: boolean;
  /** z of the card (event start). */
  headZ: number;
  /** Visible trail span, clipped to the track: nearZ ≥ farZ. trailLength = nearZ − farZ (0 = none). */
  trailNearZ: number;
  trailFarZ: number;
  trailLength: number;
  /** 0 at the far end → 1 at the hit line (clamped). */
  approach: number;
}

/**
 * Where to draw an event. `consumed` = the event was hit: the card disappears
 * at the hit line and its trail is clipped at the hit line (the sustain "feeds"
 * into it). Un-hit cards continue to `pastZ`.
 */
export function placeEvent(
  event: Pick<ChordEvent, 'time' | 'duration'>,
  songTime: number,
  layout: HighwayLayout,
  consumed = false,
  out?: CardPlacement,
): CardPlacement {
  const o: CardPlacement = out ?? {
    visible: false, cardVisible: false, headZ: 0, trailNearZ: 0, trailFarZ: 0, trailLength: 0, approach: 0,
  };
  const headZ = zForTime(event.time, songTime, layout);
  const len = sustainLength(event.duration, layout);
  const tailZ = headZ - len;
  const far = -layout.trackLength;
  const nearLimit = consumed ? 0 : layout.pastZ;

  o.headZ = headZ;
  o.approach = Math.min(1, Math.max(0, 1 + headZ / layout.trackLength));
  o.cardVisible = headZ >= far && headZ <= nearLimit && !(consumed && headZ > 0);

  if (len > 0) {
    const nearZ = Math.min(headZ, nearLimit);
    const farZ = Math.max(tailZ, far);
    o.trailNearZ = nearZ;
    o.trailFarZ = farZ;
    o.trailLength = Math.max(0, nearZ - farZ);
  } else {
    o.trailNearZ = o.trailFarZ = headZ;
    o.trailLength = 0;
  }
  o.visible = o.cardVisible || o.trailLength > 0;
  return o;
}

/** First index i in `events` (sorted by time) with events[i].time >= t. */
export function lowerBound(events: ReadonlyArray<Pick<ChordEvent, 'time'>>, t: number): number {
  let lo = 0;
  let hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (events[mid].time < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Candidate index range [start, end) of events (sorted by time) that may be
 * visible at `songTime`. `maxDuration` is the longest event duration in the
 * chart (so long sustains that started earlier are still included). Callers
 * still check `placeEvent().visible` per event.
 */
export function visibleRange(
  events: ReadonlyArray<Pick<ChordEvent, 'time'>>,
  songTime: number,
  layout: HighwayLayout,
  maxDuration = 0,
): { start: number; end: number } {
  const pastSec = layout.pastZ / speed(layout);
  const start = lowerBound(events, songTime - Math.max(pastSec, maxDuration) - 1e-6);
  const end = lowerBound(events, songTime + layout.lookahead + 1e-6);
  return { start, end: Math.max(start, end) };
}

export interface StrumPlacement {
  visible: boolean;
  z: number;
  /** 0 at the far end → 1 at the hit line (clamped). */
  approach: number;
}

/**
 * Where to draw a strum marker. Hit (`consumed`) markers vanish at the hit line;
 * un-hit ones continue to `pastZ`.
 */
export function placeStrum(
  time: number,
  songTime: number,
  layout: HighwayLayout,
  consumed = false,
  out?: StrumPlacement,
): StrumPlacement {
  const o: StrumPlacement = out ?? { visible: false, z: 0, approach: 0 };
  const z = zForTime(time, songTime, layout);
  o.z = z;
  o.approach = Math.min(1, Math.max(0, 1 + z / layout.trackLength));
  o.visible = z >= -layout.trackLength && z <= (consumed ? 0 : layout.pastZ);
  return o;
}
