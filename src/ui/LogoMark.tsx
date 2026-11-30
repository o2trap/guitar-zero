import { useId } from 'react';

/**
 * The Guitar Zero mark: a stadium-shaped zero that doubles as a soundhole,
 * six strings converging on a highway vanishing point, and an acid-lime
 * strum slash through the zero. Original artwork (AGPL-3.0 with the app).
 * Kept in sync with public/logo.svg.
 */
export function LogoMark({ size = 64, className, title }: { size?: number | string; className?: string; title?: string }) {
  const id = useId().replace(/:/g, '');
  const ring = `gzr${id}`;
  const glow = `gzg${id}`;
  const clip = `gzc${id}`;
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 64 64"
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
    >
      <defs>
        <linearGradient id={ring} x1="0" y1="0" x2="0.4" y2="1">
          <stop offset="0" stopColor="#ff2bd6" />
          <stop offset="1" stopColor="#22e6ff" />
        </linearGradient>
        <filter id={glow} x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="1.6" result="b" />
          <feMerge>
            <feMergeNode in="b" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
        <clipPath id={clip}>
          <rect x="17" y="11" width="30" height="42" rx="15" />
        </clipPath>
      </defs>
      <g filter={`url(#${glow})`}>
        <g clipPath={`url(#${clip})`} stroke="#c9f6ff" strokeWidth="1.3" strokeLinecap="round" opacity="0.9">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <line key={i} x1={29.5 + i} y1="-6" x2={19.5 + i * 5} y2="58" />
          ))}
        </g>
        <rect x="14" y="8" width="36" height="48" rx="18" fill="none" stroke={`url(#${ring})`} strokeWidth="6" />
        <line x1="21" y1="47" x2="43" y2="17" stroke="#b6ff2e" strokeWidth="5" strokeLinecap="round" />
      </g>
    </svg>
  );
}
