import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ACCEPTED_TYPES } from '../audio/decode';
import { sfx } from '../audio/sfx';
import { deleteSong, listSongs } from '../storage/db';
import { DIFFICULTIES, type Difficulty, type SongRecord } from '../types';
import { Dialog } from '../ui/Dialog';
import { ScreenShell } from '../ui/ScreenShell';
import { prefersReducedMotion, useSettings } from '../ui/SettingsContext';
import { subscribePad } from '../ui/gamepad';
import { useMenuNav } from '../ui/useMenuNav';
import { AddSongCard, AddYouTubeCard, SongCard } from './SongCard';
import { yt } from './youtube/ytBridge';

/** `accept` attribute value from decode.ts's ACCEPTED_TYPES (string or list). */
const ACCEPT = ([] as string[]).concat(ACCEPTED_TYPES as unknown as string | string[]).join(',');

export function SongSelect({
  focusSongId,
  notice,
  onPlay,
  onAnalyze,
  onAddYouTube,
  onEditChords,
  onPasteSheet,
  onBack,
}: {
  focusSongId?: string;
  notice?: string;
  onPlay: (song: SongRecord, d: Difficulty) => void;
  onAnalyze: (file: File) => void;
  onAddYouTube: () => void;
  /** Open the chord editor for a song (card button, E, gamepad Y). */
  onEditChords: (song: SongRecord) => void;
  /** Paste a chord sheet for a song (card button, P, gamepad X). */
  onPasteSheet: (song: SongRecord) => void;
  onBack: () => void;
}) {
  const { settings } = useSettings();
  const [songs, setSongs] = useState<SongRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [difficulty, setDifficulty] = useState<Difficulty>(settings.difficulty);
  const [removing, setRemoving] = useState<SongRecord | null>(null);
  const [message, setMessage] = useState<string | undefined>(notice);
  const fileRef = useRef<HTMLInputElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);

  const load = useCallback(() => {
    listSongs()
      .then(setSongs)
      .catch(() => {
        setSongs([]);
        setError("Couldn't open this device's song storage. Private browsing can block it.");
      });
  }, []);
  useEffect(load, [load]);

  const ytSupport = useMemo(() => {
    try {
      return yt().getTabCaptureSupport();
    } catch {
      return { supported: false, reason: undefined };
    }
  }, []);
  const count = songs ? songs.length + 1 + (ytSupport.supported ? 1 : 0) : 0;
  const initialIndex = songs && focusSongId ? Math.max(0, songs.findIndex((s) => s.id === focusSongId)) : 0;

  const nav = useMenuNav({
    count,
    orientation: 'horizontal',
    wrap: false,
    initialIndex,
    enabled: songs !== null && !removing && !message,
    onSelect: (i) => {
      if (!songs) return;
      if (i === songs.length) fileRef.current?.click();
      else if (i === songs.length + 1) onAddYouTube();
      else onPlay(songs[i], difficulty);
    },
    onAdjust: (_i, d) => {
      // Up = easier (levels are listed top-down Beginner → Pro).
      const n = DIFFICULTIES.indexOf(difficulty) - d;
      if (n >= 0 && n < DIFFICULTIES.length) {
        setDifficulty(DIFFICULTIES[n]);
        sfx.play('click');
      }
    },
    onBack,
  });

  // Once songs load, honour the requested focus.
  const { setIndex } = nav;
  useEffect(() => {
    if (songs && focusSongId) {
      const i = songs.findIndex((s) => s.id === focusSongId);
      if (i >= 0) setIndex(i);
    }
  }, [songs, focusSongId, setIndex]);

  // Keep the focused card centred.
  const reduced = prefersReducedMotion(settings);
  useEffect(() => {
    const el = trackRef.current?.querySelector<HTMLElement>(`[data-index="${nav.index}"]`);
    el?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
  }, [nav.index, songs, reduced]);

  // Delete key removes the focused song; E edits its chords, P pastes a chord sheet (gamepad Y / X).
  useEffect(() => {
    const focused = () => (songs && !removing && !message && nav.index < songs.length ? songs[nav.index] : null);
    const onKey = (e: KeyboardEvent) => {
      const s = focused();
      if (!s || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Delete' || e.key === 'x' || e.key === 'X') {
        e.preventDefault();
        setRemoving(s);
      } else if (e.key === 'e' || e.key === 'E') {
        e.preventDefault();
        sfx.play('select');
        onEditChords(s);
      } else if (e.key === 'p' || e.key === 'P') {
        e.preventDefault();
        sfx.play('select');
        onPasteSheet(s);
      }
    };
    window.addEventListener('keydown', onKey);
    const unsub = subscribePad((i) => {
      const s = focused();
      if (!s) return;
      if (i === 'special') {
        sfx.play('select');
        onEditChords(s);
      } else if (i === 'alt') {
        sfx.play('select');
        onPasteSheet(s);
      }
    });
    return () => {
      window.removeEventListener('keydown', onKey);
      unsub();
    };
  }, [songs, nav.index, removing, message, onEditChords, onPasteSheet]);

  const confirmRemove = async () => {
    const s = removing;
    setRemoving(null);
    if (!s) return;
    await deleteSong(s.id).catch(() => setError(`Couldn't remove "${s.title}".`));
    sfx.play('back');
    load();
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const f = e.dataTransfer.files?.[0];
    if (f) onAnalyze(f);
  };

  return (
    <ScreenShell title="Choose a song" onBack={onBack} hint="←→ song · ↑↓ level · Enter play · E edit chords · P paste sheet · Del remove · Esc back" className="gz-select">
      <div className="gz-select__body" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
        {error && <p className="gz-warn">{error}</p>}
        <div className="gz-carousel" ref={trackRef} role="listbox" aria-label="Songs" aria-orientation="horizontal">
          {songs === null ? (
            <p className="gz-muted">Loading your songs…</p>
          ) : (
            <>
              {songs.map((s, i) => (
                <SongCard
                  key={s.id}
                  song={s}
                  index={i}
                  difficulty={difficulty}
                  navProps={nav.itemProps(i)}
                  onRemove={() => setRemoving(s)}
                  onEditChords={() => onEditChords(s)}
                  onPasteSheet={() => onPasteSheet(s)}
                  onPickLevel={(d) => {
                    if (d === difficulty && nav.index === i) onPlay(s, d);
                    else {
                      setDifficulty(d);
                      nav.setIndex(i);
                      sfx.play('click');
                    }
                  }}
                />
              ))}
              <AddSongCard index={songs.length} navProps={nav.itemProps(songs.length)} youTubeHint={ytSupport.supported ? undefined : (ytSupport.reason ?? '')} />
              {ytSupport.supported && <AddYouTubeCard index={songs.length + 1} navProps={nav.itemProps(songs.length + 1)} />}
            </>
          )}
        </div>
        {songs?.length === 0 && (
          <p className="gz-select__empty">
            Add an MP3, WAV or M4A from your device{ytSupport.supported ? ', or scan a YouTube video playing in this tab' : ''}. It's analysed on your device and
            kept here — nothing is uploaded.
          </p>
        )}
        <input
          ref={fileRef}
          className="gz-visually-hidden"
          type="file"
          accept={ACCEPT}
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) onAnalyze(f);
          }}
        />
      </div>
      {removing && (
        <Dialog
          title={`Remove “${removing.title}”?`}
          onClose={() => setRemoving(null)}
          actions={[
            { label: 'Cancel', variant: 'ghost', onSelect: () => setRemoving(null) },
            { label: 'Remove', variant: 'danger', onSelect: () => void confirmRemove() },
          ]}
        >
          <p>This deletes the song, its chart and your best scores from this device.</p>
        </Dialog>
      )}
      {message && (
        <Dialog title="Heads up" onClose={() => setMessage(undefined)} actions={[{ label: 'OK', onSelect: () => setMessage(undefined) }]}>
          <p>{message}</p>
        </Dialog>
      )}
    </ScreenShell>
  );
}
