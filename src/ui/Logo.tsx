import { LogoMark } from './LogoMark';

/** Mark + "GUITAR ZERO" wordmark with animated neon glow (CSS; paused for reduced motion). */
export function Logo({ size = 'hero' }: { size?: 'hero' | 'small' }) {
  return (
    <div className={`gz-logo gz-logo--${size}`} role="img" aria-label="Guitar Zero">
      <LogoMark className="gz-logo__mark" size="1em" />
      <div className="gz-logo__word" aria-hidden="true">
        <span className="gz-logo__guitar">GUITAR</span>
        <span className="gz-logo__zero">ZERO</span>
      </div>
    </div>
  );
}
