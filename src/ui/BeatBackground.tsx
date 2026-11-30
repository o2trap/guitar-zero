/**
 * Full-screen animated backdrop: horizon glow, perspective grid floor and
 * light beams. Intensity follows the `--beat` CSS variable (0..1 pulse).
 */
export function BeatBackground() {
  return (
    <div className="gz-bg" aria-hidden="true">
      <div className="gz-bg__sky" />
      <div className="gz-bg__sun" />
      <div className="gz-bg__beams" />
      <div className="gz-bg__floor">
        <div className="gz-bg__grid" />
      </div>
      <div className="gz-bg__scan" />
    </div>
  );
}
