/** SVG chord box. Strings run low E (left) → high e (right). */

export interface DiagramData {
  /** 6 entries, low E → high e. Absolute fret; 0 = open, null = muted. */
  frets: (number | null)[];
  /** Optional finger numbers (1-4) matching `frets`. */
  fingers?: (number | null)[];
  /** Lowest fret drawn at the top of the box (1 = nut). */
  baseFret: number;
  barre?: { fret: number; from: number; to: number };
}

const W = 100;
const H = 120;
const LEFT = 18;
const RIGHT = 88;
const TOP = 30;
const BOTTOM = 112;
const FRETS = 4;
const sx = (s: number) => LEFT + (s * (RIGHT - LEFT)) / 5;
const fy = (row: number) => TOP + (row * (BOTTOM - TOP)) / FRETS;

export function ChordDiagram({
  name,
  data,
  color,
  size = 'md',
  label,
}: {
  name: string;
  data: DiagramData | null;
  color: string;
  size?: 'sm' | 'md';
  label?: string;
}) {
  const nut = data ? data.baseFret <= 1 : true;
  const rowOf = (fret: number) => (data ? fret - Math.max(1, data.baseFret) : 0);
  return (
    <figure className={`gz-chord gz-chord--${size}`} style={{ ['--chord-color' as string]: color }}>
      {label && <figcaption className="gz-chord__label">{label}</figcaption>}
      <div className="gz-chord__name">{name}</div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${name} chord diagram`}>
        {!data ? (
          <text x={W / 2} y={H / 2 + 10} textAnchor="middle" className="gz-chord__unknown">
            ?
          </text>
        ) : (
          <>
            {/* frets */}
            {Array.from({ length: FRETS + 1 }, (_, r) => (
              <line key={`f${r}`} x1={LEFT} x2={RIGHT} y1={fy(r)} y2={fy(r)} className={r === 0 && nut ? 'gz-chord__nut' : 'gz-chord__fret'} />
            ))}
            {/* strings */}
            {Array.from({ length: 6 }, (_, s) => (
              <line key={`s${s}`} x1={sx(s)} x2={sx(s)} y1={TOP} y2={BOTTOM} className="gz-chord__string" />
            ))}
            {!nut && (
              <text x={LEFT - 4} y={fy(0.5) + 4} textAnchor="end" className="gz-chord__base">
                {data.baseFret}
              </text>
            )}
            {data.barre && rowOf(data.barre.fret) >= 0 && (
              <rect
                x={sx(Math.min(data.barre.from, data.barre.to)) - 6}
                y={fy(rowOf(data.barre.fret) + 0.5) - 6}
                width={sx(Math.max(data.barre.from, data.barre.to)) - sx(Math.min(data.barre.from, data.barre.to)) + 12}
                height={12}
                rx={6}
                className="gz-chord__dot"
              />
            )}
            {data.frets.slice(0, 6).map((f, s) => {
              if (f === null) {
                return (
                  <text key={s} x={sx(s)} y={TOP - 8} textAnchor="middle" className="gz-chord__mute">
                    ×
                  </text>
                );
              }
              if (f === 0) return <circle key={s} cx={sx(s)} cy={TOP - 12} r={4} className="gz-chord__open" />;
              const row = rowOf(f);
              if (row < 0 || row >= FRETS) return null;
              const finger = data.fingers?.[s];
              return (
                <g key={s}>
                  <circle cx={sx(s)} cy={fy(row + 0.5)} r={6.5} className="gz-chord__dot" />
                  {finger ? (
                    <text x={sx(s)} y={fy(row + 0.5) + 3.5} textAnchor="middle" className="gz-chord__finger">
                      {finger}
                    </text>
                  ) : null}
                </g>
              );
            })}
          </>
        )}
      </svg>
    </figure>
  );
}
