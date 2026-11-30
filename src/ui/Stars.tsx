/** 1–5 star rating. `animate` staggers a pop-in per star. */
export function Stars({ count, max = 5, animate = false, className = '' }: { count: number; max?: number; animate?: boolean; className?: string }) {
  return (
    <div className={`gz-stars ${animate ? 'gz-stars--animate' : ''} ${className}`} role="img" aria-label={`${count} of ${max} stars`}>
      {Array.from({ length: max }, (_, i) => (
        <svg key={i} viewBox="0 0 24 24" className={i < count ? 'gz-star gz-star--on' : 'gz-star'} style={{ animationDelay: `${0.4 + i * 0.15}s` }} aria-hidden="true">
          <path d="M12 2.5l2.9 6.2 6.8.8-5 4.6 1.4 6.7L12 17.4l-6.1 3.4 1.4-6.7-5-4.6 6.8-.8z" />
        </svg>
      ))}
    </div>
  );
}
