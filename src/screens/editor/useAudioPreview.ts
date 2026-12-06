/**
 * Audio preview for the chord editor: plays the song's stored audio Blob (file songs) from any
 * point through Web Audio. Songs without stored audio (YouTube songs, or files saved chart-only)
 * get a silent clock instead, so the playhead still runs and the player can follow the chords.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { decodeFile } from '../../audio/decode';
import { getAudioContext } from '../../audio/sfx';
import type { SongRecord } from '../../types';

export type PreviewStatus = 'loading' | 'ready' | 'silent' | 'error';

export interface AudioPreview {
  status: PreviewStatus;
  playing: boolean;
  /** Start playing from `from` seconds. */
  play(from: number): void;
  pause(): void;
  /** Playback position while playing (seconds). */
  now(): number;
}

export function useAudioPreview(song: SongRecord, duration: number, volume: number): AudioPreview {
  const hasAudio = song.source === 'file' && !!song.audio;
  const [status, setStatus] = useState<PreviewStatus>(hasAudio ? 'loading' : 'silent');
  const [playing, setPlaying] = useState(false);
  const buffer = useRef<AudioBuffer | null>(null);
  const node = useRef<{ src: AudioBufferSourceNode; gain: GainNode } | null>(null);
  const clock = useRef({ offset: 0, startCtx: 0, startPerf: 0 });
  const vol = useRef(volume);
  vol.current = volume;

  useEffect(() => {
    if (!hasAudio || !song.audio) return;
    let cancelled = false;
    decodeFile(song.audio).then(
      (b) => {
        if (cancelled) return;
        buffer.current = b;
        setStatus('ready');
      },
      () => !cancelled && setStatus('error'),
    );
    return () => {
      cancelled = true;
    };
  }, [hasAudio, song.audio]);

  const stopNode = useCallback(() => {
    const n = node.current;
    node.current = null;
    if (!n) return;
    n.src.onended = null;
    try {
      n.src.stop();
    } catch {
      /* not started */
    }
    n.src.disconnect();
    n.gain.disconnect();
  }, []);

  const now = useCallback((): number => {
    const c = clock.current;
    const ctx = node.current ? getAudioContext() : null;
    const elapsed = ctx ? ctx.currentTime - c.startCtx : (performance.now() - c.startPerf) / 1000;
    return Math.min(duration, c.offset + Math.max(0, elapsed));
  }, [duration]);

  const pause = useCallback(() => {
    stopNode();
    setPlaying(false);
  }, [stopNode]);

  const play = useCallback(
    (from: number) => {
      stopNode();
      const start = Math.max(0, Math.min(duration, from));
      clock.current = { offset: start, startCtx: 0, startPerf: performance.now() };
      const ctx = getAudioContext();
      const buf = buffer.current;
      if (ctx && buf && start < buf.duration) {
        if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
        const src = ctx.createBufferSource();
        src.buffer = buf;
        const gain = ctx.createGain();
        gain.gain.value = vol.current;
        src.connect(gain).connect(ctx.destination);
        src.onended = () => {
          if (node.current?.src === src) {
            node.current = null;
            setPlaying(false);
          }
        };
        clock.current.startCtx = ctx.currentTime;
        src.start(0, start);
        node.current = { src, gain };
      }
      setPlaying(true);
    },
    [duration, stopNode],
  );

  useEffect(() => stopNode, [stopNode]);

  return { status, playing, play, pause, now };
}
