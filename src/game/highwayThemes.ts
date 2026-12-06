/**
 * Highway theme palettes (pure data, no Three.js) — shared by `Highway3D` and the
 * theme picker previews. Every theme keeps a very dark track and bright accents so
 * chord cards (coloured by chord family, colour-blind palette included) stay readable;
 * the themes only recolour the scene around them.
 *
 * `floor`: grid floor pattern — 'grid' (squares), 'lines' (horizontal scan lines),
 *          'dots' (dot matrix), 'waves' (rolling sine lines).
 * `horizon`: backdrop — 'rings' (glow + beat rings), 'sun' (striped setting sun),
 *            'aurora' (drifting curtains), 'line' (thin vector horizon line).
 */
export type FloorStyle = 'grid' | 'lines' | 'dots' | 'waves';
export type HorizonStyle = 'rings' | 'sun' | 'aurora' | 'line';

export interface HighwayPalette {
  name: string;
  bg: string;
  track: string;
  accent: string;
  accent2: string;
  grid: string;
  /** Zero Mode colour shift targets. */
  overdrive: string;
  overdrive2: string;
  perfect: string;
  good: string;
  miss: string;
  floor: FloorStyle;
  horizon: HorizonStyle;
}

export const HIGHWAY_PALETTES: Readonly<Record<string, HighwayPalette>> = {
  neon: {
    name: 'Neon',
    bg: '#04020b', track: '#120a2a', accent: '#21e6ff', accent2: '#8b5cff', grid: '#5b2dff',
    overdrive: '#ff2bd6', overdrive2: '#ffc04d', perfect: '#eafcff', good: '#b9a2ff', miss: '#ff3355',
    floor: 'grid', horizon: 'rings',
  },
  sunset: {
    name: 'Sunset',
    bg: '#0a0310', track: '#220a22', accent: '#ff7a59', accent2: '#ff3d8b', grid: '#c2186b',
    overdrive: '#33f5ff', overdrive2: '#fff27a', perfect: '#fff4e0', good: '#ffb0c8', miss: '#ff3b3b',
    floor: 'grid', horizon: 'rings',
  },
  ice: {
    name: 'Ice',
    bg: '#02060a', track: '#0a1622', accent: '#9ef0ff', accent2: '#4d7cff', grid: '#2a5fa8',
    overdrive: '#c6ff4d', overdrive2: '#ffffff', perfect: '#ffffff', good: '#a9c8ff', miss: '#ff4466',
    floor: 'grid', horizon: 'rings',
  },
  midnight: {
    name: 'Midnight Arcade',
    bg: '#05030f', track: '#0e0b27', accent: '#ffe14d', accent2: '#ff4fa3', grid: '#3a2bd6',
    overdrive: '#4dffea', overdrive2: '#ffffff', perfect: '#fffbe0', good: '#ffc0dd', miss: '#ff3355',
    floor: 'grid', horizon: 'sun',
  },
  deepsea: {
    name: 'Deep Sea',
    bg: '#010810', track: '#03182a', accent: '#3dffc5', accent2: '#2a8cff', grid: '#0e6a9a',
    overdrive: '#ff7ad9', overdrive2: '#d6fff4', perfect: '#e9fffa', good: '#9fd8ff', miss: '#ff5a6e',
    floor: 'waves', horizon: 'rings',
  },
  solar: {
    name: 'Solar Flare',
    bg: '#0c0402', track: '#1f0b05', accent: '#ffb22e', accent2: '#ff5a1f', grid: '#c23d12',
    overdrive: '#7af7ff', overdrive2: '#fffbd1', perfect: '#fff6dc', good: '#ffcf8a', miss: '#ff2f6d',
    floor: 'lines', horizon: 'sun',
  },
  vector: {
    name: 'Retro Vector',
    bg: '#000000', track: '#04110a', accent: '#39ff6a', accent2: '#00d4ff', grid: '#1fa244',
    overdrive: '#ff3df5', overdrive2: '#fff36b', perfect: '#eaffef', good: '#a6ffbf', miss: '#ff3b3b',
    floor: 'grid', horizon: 'line',
  },
  aurora: {
    name: 'Aurora',
    bg: '#020611', track: '#0a1426', accent: '#7dffb2', accent2: '#b57cff', grid: '#2d7a8a',
    overdrive: '#ffd166', overdrive2: '#ff7ac6', perfect: '#f2fff8', good: '#c8b8ff', miss: '#ff4d6a',
    floor: 'dots', horizon: 'aurora',
  },
};

export const DEFAULT_THEME = 'neon';

export function paletteFor(id: string): HighwayPalette {
  return HIGHWAY_PALETTES[id] ?? HIGHWAY_PALETTES[DEFAULT_THEME];
}

/** Relative luminance (sRGB, 0..1) of a #rrggbb colour. */
export function luminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return 0;
  const n = parseInt(m[1], 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

/** WCAG contrast ratio between two colours. */
export function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
