import { useEffect, useMemo, useRef, useState } from 'react';
import { decodeFile } from '../../audio/decode';
import type { Difficulty, InputMode, ScoreSummary, SongRecord } from '../../types';
import { Dialog } from '../../ui/Dialog';
import { HeadphonesGate } from '../../ui/HeadphonesGate';
import { ScreenShell } from '../../ui/ScreenShell';
import { useSettings } from '../../ui/SettingsContext';
import { videoIdOfSong } from '../youtube/ytMeta';
import { micDeps, micErrorCode, micErrorHelp, type MicErrorCode, type MicHandle } from './micBridge';
import { PlaySession, type PlayMedia } from './PlaySession';
import { RelinkPrompt } from './RelinkPrompt';

export interface PlayResult {
  summary: ScoreSummary;
  practice: boolean;
  /** How strums were detected this run (mic = chords were checked). */
  input: InputMode;
  /** Stage 5: slowest practice speed used (1 = full speed throughout). */
  minSpeed?: number;
  /** Stage 5: seconds actually played (pauses and waiting excluded). */
  playedSec?: number;
}

/**
 * Loads the song's audio (from IndexedDB, or by re-picking the file) then runs
 * a session. YouTube songs have no stored audio: they play the embed's own
 * sound, so they skip decoding and never show the re-pick prompt. `buffer`
 * (tutorial demo song) skips loading entirely.
 *
 * Mic mode (Settings.inputMode): asks for headphones once per app session,
 * then starts the microphone before the run; if the mic fails, offers tap.
 */
export function PlayScreen({
  song,
  difficulty,
  buffer: preloaded,
  onFinish,
  onQuit,
  onRestart,
  onFixChords,
}: {
  song: SongRecord;
  difficulty: Difficulty;
  /** Ready-made audio (generated tutorial backing track). */
  buffer?: AudioBuffer;
  /** Pause menu "Fix chords" (omit for the tutorial song). */
  onFixChords?: (songTime: number) => void;
  onFinish: (r: PlayResult) => void;
  onQuit: () => void;
  onRestart: () => void;
}) {
  const { settings, update } = useSettings();
  const [audio, setAudio] = useState<Blob | undefined>(song.audio);
  const [buffer, setBuffer] = useState<AudioBuffer | null>(preloaded ?? null);
  const [error, setError] = useState<string | null>(null);
  // Fixed for the run (changing Settings mid-run doesn't swap inputs).
  const [inputMode, setInputMode] = useState<InputMode>(settings.inputMode);
  const [mic, setMic] = useState<MicHandle | null>(null);
  const [micError, setMicError] = useState<MicErrorCode | null>(null);
  const micOpts = useRef({ deviceId: settings.micDeviceId, difficulty });
  const videoId = videoIdOfSong(song);
  const media = useMemo<PlayMedia | null>(() => {
    if (videoId) return { kind: 'youtube', videoId };
    return buffer ? { kind: 'buffer', buffer } : null;
  }, [videoId, buffer]);

  useEffect(() => {
    if (!audio || videoId || preloaded) return;
    let cancelled = false;
    decodeFile(audio).then(
      (b) => !cancelled && setBuffer(b),
      (e: unknown) => !cancelled && setError(e instanceof Error ? e.message : 'Could not decode audio'),
    );
    return () => {
      cancelled = true;
    };
  }, [audio, videoId, preloaded]);

  const wantMic = inputMode === 'mic' && settings.headphonesConfirmed;
  useEffect(() => {
    if (!wantMic) return;
    let cancelled = false;
    let handle: MicHandle | null = null;
    setMicError(null);
    micDeps()
      .startMic(micOpts.current)
      .then(
        (h) => {
          if (cancelled) h.stop();
          else {
            handle = h;
            setMic(h);
          }
        },
        (err: unknown) => {
          if (!cancelled) setMicError(micErrorCode(err));
        },
      );
    return () => {
      cancelled = true;
      handle?.stop();
      setMic(null);
    };
  }, [wantMic]);

  const quit = onQuit;
  if (inputMode === 'mic' && !settings.headphonesConfirmed) {
    return (
      <main className="gz-screen gz-loading">
        <HeadphonesGate onConfirm={() => update({ headphonesConfirmed: true })} onTap={() => setInputMode('tap')} onBack={quit} />
      </main>
    );
  }
  if (micError) {
    const help = micErrorHelp(micError);
    return (
      <main className="gz-screen gz-loading">
        <Dialog
          title={help.title}
          onClose={quit}
          actions={[
            { label: 'Play with tap', onSelect: () => setInputMode('tap') },
            { label: 'Back', variant: 'ghost', onSelect: quit },
          ]}
        >
          <p>{help.body}</p>
          {help.steps.length > 0 && (
            <ul className="gz-help-steps">
              {help.steps.map((st) => (
                <li key={st}>{st}</li>
              ))}
            </ul>
          )}
        </Dialog>
      </main>
    );
  }
  const micPending = inputMode === 'mic' && !mic;

  if (media?.kind === 'youtube' && !micPending) {
    return <PlaySession song={song} difficulty={difficulty} media={media} mic={mic} onFinish={onFinish} onQuit={onQuit} onRestart={onRestart} onFixChords={onFixChords} />;
  }
  if (!audio && !preloaded && !videoId) return <RelinkPrompt song={song} onLinked={setAudio} onCancel={onQuit} />;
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
  if (!media || micPending) {
    return (
      <main className="gz-screen gz-loading" aria-busy="true">
        <p className="gz-heading gz-pulse">{micPending ? 'Starting mic…' : 'Tuning up…'}</p>
        {micPending && (
          <button className="gz-btn gz-btn--ghost" onClick={onQuit}>
            Back
          </button>
        )}
      </main>
    );
  }
  return <PlaySession song={song} difficulty={difficulty} media={media} mic={mic} onFinish={onFinish} onQuit={onQuit} onRestart={onRestart} onFixChords={onFixChords} />;
}
