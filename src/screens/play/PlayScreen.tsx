import { useEffect, useMemo, useState } from 'react';
import { decodeFile } from '../../audio/decode';
import type { Difficulty, ScoreSummary, SongRecord } from '../../types';
import { ScreenShell } from '../../ui/ScreenShell';
import { videoIdOfSong } from '../youtube/ytMeta';
import { PlaySession, type PlayMedia } from './PlaySession';
import { RelinkPrompt } from './RelinkPrompt';

export interface PlayResult {
  summary: ScoreSummary;
  practice: boolean;
}

/**
 * Loads the song's audio (from IndexedDB, or by re-picking the file) then runs
 * a session. YouTube songs have no stored audio: they play the embed's own
 * sound, so they skip decoding and never show the re-pick prompt.
 */
export function PlayScreen({
  song,
  difficulty,
  onFinish,
  onQuit,
  onRestart,
}: {
  song: SongRecord;
  difficulty: Difficulty;
  onFinish: (r: PlayResult) => void;
  onQuit: () => void;
  onRestart: () => void;
}) {
  const [audio, setAudio] = useState<Blob | undefined>(song.audio);
  const [buffer, setBuffer] = useState<AudioBuffer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const videoId = videoIdOfSong(song);
  const media = useMemo<PlayMedia | null>(() => {
    if (videoId) return { kind: 'youtube', videoId };
    return buffer ? { kind: 'buffer', buffer } : null;
  }, [videoId, buffer]);

  useEffect(() => {
    if (!audio || videoId) return;
    let cancelled = false;
    decodeFile(audio).then(
      (b) => !cancelled && setBuffer(b),
      (e: unknown) => !cancelled && setError(e instanceof Error ? e.message : 'Could not decode audio'),
    );
    return () => {
      cancelled = true;
    };
  }, [audio, videoId]);

  if (media?.kind === 'youtube') {
    return <PlaySession song={song} difficulty={difficulty} media={media} onFinish={onFinish} onQuit={onQuit} onRestart={onRestart} />;
  }
  if (!audio) return <RelinkPrompt song={song} onLinked={setAudio} onCancel={onQuit} />;
  if (error) {
    return (
      <ScreenShell title="Can't play this song" onBack={onQuit} hint="Esc back">
        <div className="gz-panel">
          <p className="gz-warn">{error}</p>
          <button className="gz-btn" onClick={onQuit} autoFocus>
            Back
          </button>
        </div>
      </ScreenShell>
    );
  }
  if (!media) {
    return (
      <main className="gz-screen gz-loading" aria-busy="true">
        <p className="gz-heading gz-pulse">Tuning up…</p>
      </main>
    );
  }
  return <PlaySession song={song} difficulty={difficulty} media={media} onFinish={onFinish} onQuit={onQuit} onRestart={onRestart} />;
}
