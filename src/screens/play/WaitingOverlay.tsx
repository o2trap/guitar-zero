/**
 * Shown while a YouTube video can't play (an ad, buffering). The game clock is
 * frozen; the video is enlarged and clickable so the player can skip an ad.
 * When it plays again the engine counts back in.
 */
export function WaitingOverlay({ onPause }: { onPause: () => void }) {
  return (
    <div className="gz-waiting" role="status" aria-live="polite">
      <p className="gz-waiting__title">
        <span className="gz-waiting__dot" aria-hidden="true" />
        Waiting for YouTube…
      </p>
      <p className="gz-muted gz-small">An ad or buffering paused the video. The game is frozen and picks up with a short countdown when the song plays again.</p>
      <button type="button" className="gz-chip" tabIndex={-1} onClick={onPause}>
        Pause menu
      </button>
    </div>
  );
}
