import { useEffect, useRef, type RefObject } from 'react';
import { levelToMeter, minLevelFor, type MicLike } from './input';

/** Writes the mic level (0..1 meter scale) to `--level` on `ref` every frame. */
export function useLevelVar(ref: RefObject<HTMLElement>, mic: Pick<MicLike, 'level'> | null, onLevel?: (v: number) => void): void {
  const cb = useRef(onLevel);
  cb.current = onLevel;
  useEffect(() => {
    if (!mic) {
      ref.current?.style.setProperty('--level', '0');
      return;
    }
    let raf = 0;
    let shown = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      let v = 0;
      try {
        v = levelToMeter(mic.level());
      } catch {
        v = 0;
      }
      // Fast attack, slower release: reads like a real VU meter.
      shown = v > shown ? v : shown + (v - shown) * 0.15;
      ref.current?.style.setProperty('--level', shown.toFixed(3));
      cb.current?.(v);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [mic, ref]);
}

/**
 * Live input meter (−60…0 dBFS) with the sensitivity gate drawn as a marker:
 * strums below the line are ignored.
 */
export function LevelMeter({
  mic,
  sensitivity,
  label = 'Input level',
  onLevel,
}: {
  mic: Pick<MicLike, 'level'> | null;
  sensitivity: number;
  label?: string;
  onLevel?: (v: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLevelVar(ref, mic, onLevel);
  const gate = levelToMeter(minLevelFor(sensitivity));
  return (
    <div ref={ref} className={`gz-level ${mic ? '' : 'is-off'}`} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={1} style={{ ['--gate' as string]: gate.toFixed(3) }}>
      <div className="gz-level__track">
        <div className="gz-level__fill" />
        <div className="gz-level__gate" title="Strums quieter than this are ignored" />
      </div>
    </div>
  );
}
