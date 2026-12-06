import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ACCEPTED_TYPES } from '../audio/decode';
import { sfx } from '../audio/sfx';
import { deleteSong, listSongs } from '../storage/db';
import { reanalysisQueue } from '../storage/reanalysisService';
import { DIFFICULTIES, type Difficulty, type SongRecord } from '../types';
import { Dialog } from '../ui/Dialog';
import { ScreenShell } from '../ui/ScreenShell';
import { prefersReducedMotion, useSettings } from '../ui/SettingsContext';
import { subscribePad } from '../ui/gamepad';
import { useMenuNav } from '../ui/useMenuNav';
import { AddSongCard, AddYouTubeCard, SongCard } from './SongCard';
import { cardUpgrade, oldChartLevels, type CardUpgrade } from './upgradeState';
import { stemsBuilt } from './stems/stemsApi';
import { useReanalysis } from './useReanalysis';
import { videoIdOfSong } from './youtube/ytMeta';
import { yt } from './youtube/ytBridge';

interface Toast {
  text: string;
  action?: { label: string; run: () => void };
}

const TOAST_MS = 7000;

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
  onRepick,
  onRescan,
  onFullScan,
  toast: initialToast,
  onBack,
}: {
  focusSongId?: string;
  notice?: string;
  /** A short, non-blocking message (e.g. "Chords upgraded"). */
  toast?: string;
  /** Chart-only song with an outdated chart: re-pick the file (hash-checked) to re-analyse it. */
  onRepick?: (song: SongRecord) => void;
  /** YouTube song: scan the video again (result merged; chord edits kept). */
  onRescan?: (song: SongRecord) => void;
  /** Stage 4: "Remove guitar" (full scan) for a song. */
  onFullScan?: (song: SongRecord) => void;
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
  const [toast, setToast] = useState<Toast | null>(initialToast ? { text: initialToast } : null);
  const fileRef = useRef<HTMLInputElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const rq = useReanalysis();

  const load = useCallback(() => {
    listSongs()
      .then(setSongs)
      .catch(() => {
        setSongs([]);
        setError("Couldn't open this device's song storage. Private browsing can block it.");
      });
  }, []);
  useEffect(load, [load]);

  // Toasts fade by themselves.
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), TOAST_MS);
    return () => window.clearTimeout(t);
  }, [toast]);

  // Background chord upgrades: pick up new songs, refresh cards when one finishes.
  const editRef = useRef(onEditChords);
  editRef.current = onEditChords;
  useEffect(() => {
    const q = reanalysisQueue();
    void q.refresh();
    return q.onEvent((e) => {
      if (e.type === 'upgraded') {
        load();
        if (e.outcome === 'auto-only' && q.getSnapshot().meta[e.id]?.reviewPending) {
          setToast({
            text: `New automatic chords for “${e.title}” — your edits are kept.`,
            action: {
              label: 'Review',
              run: () => {
                void q.dismissReview(e.id);
                editRef.current(e.record);
              },
            },
          });
        } else if (e.outcome === 'replaced') setToast({ text: `Chords upgraded: “${e.title}”.` });
      } else if (e.exhausted) {
        setToast({ text: `Couldn't upgrade the chords of “${e.title}” — the old chords are kept.` });
      }
    });
  }, [load]);

  const ytSupport = useMemo(() => {
    try {
      return yt().getTabCaptureSupport();
    } catch {
      return { supported: false, reason: undefined };
    }
  }, []);
  const count = songs ? songs.length + 1 + (ytSupport.supported ? 1 : 0) : 0;
  const stemsOk = useMemo(() => stemsBuilt(), []);
  /** Where "Remove guitar" is possible: a file with stored audio, or a YouTube video this browser can capture. */
  const fullScanFor = useCallback(
    (s: SongRecord): (() => void) | undefined => {
      if (!onFullScan || !stemsOk || s.stems?.status === 'ready') return undefined;
      if (s.source === 'file' && s.audio) return () => onFullScan(s);
      if (s.source === 'youtube' && ytSupport.supported && videoIdOfSong(s)) return () => onFullScan(s);
      return undefined;
    },
    [onFullScan, stemsOk, ytSupport.supported],
  );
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

  // The focused song jumps the background re-analysis queue.
  const focusedId = songs && nav.index < songs.length ? songs[nav.index].id : null;
  useEffect(() => {
    if (focusedId) reanalysisQueue().prioritize(focusedId);
  }, [focusedId, rq.jobs]);

  const upgrades = useMemo(() => {
    const m = new Map<string, CardUpgrade>();
    for (const s of songs ?? []) m.set(s.id, cardUpgrade(s, rq, { rescanSupported: ytSupport.supported && !!onRescan }));
    return m;
  }, [songs, rq, ytSupport.supported, onRescan]);

  const upgradeAction = useCallback(
    (s: SongRecord): (() => void) | undefined => {
      const u = upgrades.get(s.id);
      if (u?.kind === 'repick' && onRepick) return () => onRepick(s);
      if (u?.kind === 'rescan' && onRescan) return () => onRescan(s);
      if (u?.kind === 'review')
        return () => {
          void reanalysisQueue().dismissReview(s.id);
          onEditChords(s);
        };
      return undefined;
    },
    [upgrades, onRepick, onRescan, onEditChords],
  );

  // Delete key removes the focused song; E edits its chords, P pastes a chord sheet (gamepad Y / X); R = upgrade action.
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
      } else if (e.key === 'g' || e.key === 'G') {
        const act = fullScanFor(s);
        if (!act) return;
        e.preventDefault();
        sfx.play('select');
        act();
      } else if (e.key === 'r' || e.key === 'R') {
        const act = upgradeAction(s);
        if (!act) return;
        e.preventDefault();
        sfx.play('select');
        act();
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
  }, [songs, nav.index, removing, message, onEditChords, onPasteSheet, upgradeAction, fullScanFor]);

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
    <ScreenShell title="Choose a song" onBack={onBack} hint={`←→ song · ↑↓ level · Enter play · E edit chords · P paste sheet · R upgrade${stemsOk ? ' · G remove guitar' : ''} · Del remove · Esc back`} className="gz-select">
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
                  upgrade={upgrades.get(s.id) ?? null}
                  oldChart={oldChartLevels(s, rq)}
                  onUpgradeAction={upgradeAction(s)}
                  onRescan={s.source === 'youtube' && ytSupport.supported && onRescan && videoIdOfSong(s) ? () => onRescan(s) : undefined}
                  onFullScan={fullScanFor(s)}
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
      {toast && (
        <div className="gz-toast" role="status" aria-live="polite">
          <span>{toast.text}</span>
          {toast.action && (
            <button
              type="button"
              className="gz-btn"
              tabIndex={-1}
              onClick={() => {
                const a = toast.action;
                setToast(null);
                a?.run();
              }}
            >
              {toast.action.label}
            </button>
          )}
          <button type="button" className="gz-toast__close" tabIndex={-1} aria-label="Dismiss" onClick={() => setToast(null)}>
            ✕
          </button>
        </div>
      )}
      {removing && (
        <Dialog
          title={`Remove “${removing.title}”?`}
          onClose={() => setRemoving(null)}
          actions={[
            { label: 'Cancel', variant: 'ghost', onSelect: () => setRemoving(null) },
            { label: 'Remove', variant: 'danger', onSelect: () => void confirmRemove() },
          ]}
        >
          <p>This deletes the song, its chart{removing.stems?.status === 'ready' ? ', its backing track' : ''} and your best scores from this device.</p>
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
