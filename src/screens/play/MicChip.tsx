import { useRef } from 'react';
import type { MicLike, MicStrum } from './input';
import { useLevelVar } from './LevelMeter';
import type { MicHandle } from './micBridge';
import { useMicStatus } from './useMic';

/** Play-screen chip in mic mode: live input level + the last chord the mic heard (✓ right / ✗ wrong). */
export function MicChip({ mic, heard }: { mic: Pick<MicLike, 'level'> & Pick<MicHandle, 'status' | 'onStatus'>; heard: { s: MicStrum; counted: boolean; id: number } | null }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLevelVar(ref, mic);
  const status = useMicStatus(mic);
  const s = heard?.s;
  const mark = s?.chordOk === true ? '✓' : s?.chordOk === false ? '✗' : '';
  const chord = s && s.chord && s.chord !== 'N' ? s.chord : '…';
  return (
    <span
      ref={ref}
      className="gz-micchip"
      data-ok={s?.chordOk === undefined ? undefined : String(s.chordOk)}
      role="status"
      aria-label={s ? `Mic heard ${chord}${mark === '✓' ? ', right chord' : mark === '✗' ? ', wrong chord' : ''}` : 'Mic listening'}
    >
      <span className="gz-micchip__dot" aria-hidden="true" />
      <span className="gz-micchip__label">MIC</span>
      {status === 'learning' || status === 'reconnecting' ? (
        <span className="gz-micchip__chord gz-pulse">{status === 'learning' ? 'quiet…' : 'reconnecting…'}</span>
      ) : (
        <span key={heard?.id} className="gz-micchip__chord">
          {chord}
          {mark && <b>{mark}</b>}
        </span>
      )}
    </span>
  );
}
