import type { CSSProperties } from 'react';
import { paletteFor } from '../../game/highwayThemes';

/**
 * A tiny CSS-only highway preview in a theme's colours: background, horizon style,
 * grid floor pattern, dark track with glowing edges and the hit line. No WebGL.
 */
export function ThemeSwatch({ id, small = false, locked = false }: { id: string; small?: boolean; locked?: boolean }) {
  const p = paletteFor(id);
  const style = {
    '--sw-bg': p.bg,
    '--sw-track': p.track,
    '--sw-accent': p.accent,
    '--sw-accent2': p.accent2,
    '--sw-grid': p.grid,
  } as CSSProperties;
  return (
    <span
      className={`gz-swatch gz-swatch--floor-${p.floor} gz-swatch--horizon-${p.horizon} ${small ? 'gz-swatch--small' : ''} ${locked ? 'is-locked' : ''}`}
      style={style}
      aria-hidden="true"
    >
      <span className="gz-swatch__sky" />
      <span className="gz-swatch__floor" />
      <span className="gz-swatch__track">
        <span className="gz-swatch__card" />
        <span className="gz-swatch__hit" />
      </span>
    </span>
  );
}
