import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { sfx } from '../../audio/sfx';
import { applyChordEdit, automaticChords, hasBestScores } from '../../chart/edit';
import { beatGrid, blockAt, blockEnd, beatLength, sameChords, snapToBeat, toTrack } from '../../chart/track';
import { getSong, putSong } from '../../storage/db';
import type { ChartSource, ChordEvent, ChordLabel, SongRecord } from '../../types';
import { ChordDiagram } from '../../ui/ChordDiagram';
import { Dialog } from '../../ui/Dialog';
import { subscribePad } from '../../ui/gamepad';
import { ScreenShell } from '../../ui/ScreenShell';
import { useSettings } from '../../ui/SettingsContext';
import { colorFor, diagramFor } from '../play/gameBridge';
import { ChordPicker } from './ChordPicker';
import { canRedo, canUndo, editorReducer, initEditor, type EditorAction, type EditorState } from './editorModel';
import { describeOutcome } from '../../sheet/audioAlign';
import { SheetPaste } from './SheetPaste';
import { Timeline, formatClock } from './Timeline';
import { useAudioPreview } from './useAudioPreview';

const ZOOM_MIN = 8;
const ZOOM_MAX = 400;
const ZOOM_STEP = 1.35;
const RECENT_MAX = 8;

const SOURCE_TEXT: Record<ChartSource, string> = { auto: 'Automatic chords', user: '✎ Edited by you', sheet: 'From a chord sheet' };

export interface EditorStart {
  chords: ChordEvent[];
  origin: ChartSource;
}

function initState(song: SongRecord, duration: number, startTime: number, start?: EditorStart): EditorState {
  const beats = beatGrid(song.chart.beat, duration);
  const base = toTrack(song.chart.chords, duration);
  let s = initEditor(base, song.chart.source ?? (song.chart.edited ? 'user' : 'auto'), beats, Math.max(0, blockAt(base, startTime)));
  // A pasted sheet arrives as one undoable step on top of the saved chords.
  if (start) s = editorReducer(s, { type: 'replace', chords: toTrack(start.chords, duration), origin: start.origin });
  return s;
}

/**
 * The chord editor: fix the song's base chord track (`chart.chords`) by hand.
 * Keyboard: ←/→ block · Shift+←/→ playhead by a beat · Space play/pause · Enter/C change chord ·
 * S split · M merge with next · Del delete · N insert no-chord · , / . move the block's start
 * (Alt: its end) · G snap · +/− zoom · Ctrl+Z / Ctrl+Shift+Z undo/redo · Ctrl+S save · Esc back.
 * Gamepad: d-pad ←/→ block, ↑/↓ zoom · A change chord · B back · X split · Y play/pause ·
 * LB/RB move start boundary · LT/RT undo/redo · Start save.
 */
export function ChordEditor({
  song,
  startTime = 0,
  start,
  onDone,
}: {
  song: SongRecord;
  /** Open with the playhead here (pause menu "Fix chords"). */
  startTime?: number;
  /** Open with these chords instead of the saved ones (e.g. from a pasted sheet). */
  start?: EditorStart;
  /** `saved` is the updated record, or null when leaving without saving. */
  onDone: (saved: SongRecord | null) => void;
}) {
  const { settings } = useSettings();
  const colorBlind = settings.colorBlind;
  const duration = useMemo(() => song.chart.duration || Math.max(1, ...song.chart.chords.map(blockEnd)), [song]);
  const [state, dispatch] = useReducer(editorReducer, undefined, () => initState(song, duration, startTime, start));
  const baseline = useMemo(() => ({ chords: toTrack(song.chart.chords, duration), origin: song.chart.source ?? 'auto' }), [song, duration]);
  const chords = state.doc.chords;
  const dirty = !sameChords(chords, baseline.chords) || state.doc.origin !== baseline.origin;
  const selected = chords[state.selected];
  const beatLen = useMemo(() => beatLength(state.beats), [state.beats]);

  const [time, setTime] = useState(() => Math.max(0, Math.min(duration, startTime)));
  const [zoom, setZoom] = useState(60);
  const [snap, setSnap] = useState(true);
  const [picker, setPicker] = useState<number | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [confirm, setConfirm] = useState<'leave' | 'save' | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [recent, setRecent] = useState<ChordLabel[]>([]);
  const preview = useAudioPreview(song, duration, settings.musicVolume);
  const modal = picker !== null || sheetOpen || confirm !== null || saving;

  const autoTrack = useMemo(() => toTrack(automaticChords(song.chart), duration), [song, duration]);
  const canReset = autoTrack.some((c) => c.chord !== 'N') && !sameChords(chords, autoTrack);
  const inSong = useMemo(() => [...new Set(chords.map((c) => c.chord).filter((c) => c !== 'N'))], [chords]);

  // Playhead follows playback; the block under it becomes the selection.
  const { playing, now } = preview;
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const t = now();
      setTime(t);
      if (t >= duration - 1e-3) preview.pause();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, now, duration]);
  useEffect(() => {
    if (!playing) return;
    const i = blockAt(chords, time);
    if (i >= 0 && i !== state.selected) dispatch({ type: 'select', index: i });
  }, [playing, time, chords, state.selected]);

  const seek = useCallback(
    (t: number) => {
      const c = Math.max(0, Math.min(duration, t));
      setTime(c);
      if (preview.playing) preview.play(c);
    },
    [duration, preview],
  );
  const togglePlay = useCallback(() => {
    if (preview.playing) {
      setTime(preview.now());
      preview.pause();
    } else preview.play(time >= duration - 0.05 ? 0 : time);
  }, [preview, time, duration]);

  const act = useCallback(
    (a: EditorAction, sound: 'click' | 'select' | 'back' | null = 'click') => {
      dispatch(a);
      if (sound) sfx.play(sound);
    },
    [],
  );
  const selectBlock = useCallback(
    (i: number) => {
      const b = chords[Math.max(0, Math.min(chords.length - 1, i))];
      if (!b) return;
      dispatch({ type: 'select', index: i });
      seek(b.time);
    },
    [chords, seek],
  );
  const pick = (label: ChordLabel) => {
    if (picker !== null) act({ type: 'setChord', index: picker, chord: label }, 'select');
    setRecent((r) => [label, ...r.filter((x) => x !== label)].slice(0, RECENT_MAX));
    setPicker(null);
  };
  const splitHere = () => act({ type: 'split', time, snap });
  const insertN = () => act({ type: 'insertN', time, snap });
  const reset = () => act({ type: 'replace', chords: autoTrack, origin: 'auto' }, 'select');
  const zoomBy = (f: number) => setZoom((z) => Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z * f)));
  const nudge = (edge: 'start' | 'end', dir: -1 | 1) => act({ type: 'nudgeBoundary', index: state.selected, edge, dir, snap });

  const save = async (keepScores: boolean) => {
    setConfirm(null);
    setSaving(true);
    setError(null);
    preview.pause();
    try {
      const fresh = (await getSong(song.id).catch(() => undefined)) ?? song;
      const rec = applyChordEdit(fresh, chords, state.doc.origin, { keepScores });
      await putSong(rec);
      sfx.play('go');
      onDone(rec);
    } catch (err) {
      setSaving(false);
      setError(`Couldn't save the chords on this device (${err instanceof Error ? err.message : 'storage error'}).`);
    }
  };
  const requestSave = () => {
    if (!dirty) {
      onDone(null);
      return;
    }
    if (hasBestScores(song)) setConfirm('save');
    else void save(false);
  };
  const back = () => {
    preview.pause();
    if (dirty) setConfirm('leave');
    else onDone(null);
  };

  // Keyboard + gamepad (off while a modal owns the input).
  const live = useRef({ act, back, requestSave, togglePlay, selectBlock, seek, splitHere, insertN, zoomBy, nudge, state, time, beatLen, snap });
  live.current = { act, back, requestSave, togglePlay, selectBlock, seek, splitHere, insertN, zoomBy, nudge, state, time, beatLen, snap };
  useEffect(() => {
    if (modal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const L = live.current;
      const i = L.state.selected;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      let handled = true;
      if (mod && k === 'z') L.act({ type: e.shiftKey ? 'redo' : 'undo' }, 'back');
      else if (mod && k === 'y') L.act({ type: 'redo' }, 'back');
      else if (mod && k === 's') L.requestSave();
      else if (mod || (e.altKey && e.code !== 'Comma' && e.code !== 'Period')) handled = false;
      else if (k === 'Escape') L.back();
      else if (k === ' ') {
        if (!e.repeat) L.togglePlay();
      }
      else if (k === 'ArrowLeft' || k === 'ArrowRight') {
        const d = k === 'ArrowLeft' ? -1 : 1;
        if (e.shiftKey) L.seek(L.time + d * L.beatLen);
        else L.selectBlock(i + d);
      } else if (k === 'Home') L.seek(0);
      else if (k === 'End') L.seek(Number.POSITIVE_INFINITY);
      else if (k === 'Enter' || k === 'c') {
        if (!e.repeat) setPicker(i);
      }
      else if (k === 's') L.splitHere();
      else if (k === 'm') L.act({ type: 'mergeNext', index: i });
      else if (k === 'Delete' || k === 'Backspace') L.act({ type: 'delete', index: i }, 'back');
      else if (k === 'n') L.insertN();
      else if (k === ',' || k === '<' || e.code === 'Comma') L.nudge(e.altKey ? 'end' : 'start', -1);
      else if (k === '.' || k === '>' || e.code === 'Period') L.nudge(e.altKey ? 'end' : 'start', 1);
      else if (k === 'g') setSnap((v) => !v);
      else if (k === '+' || k === '=') L.zoomBy(ZOOM_STEP);
      else if (k === '-' || k === '_') L.zoomBy(1 / ZOOM_STEP);
      else handled = false;
      if (handled) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    const unsub = subscribePad((p) => {
      const L = live.current;
      const i = L.state.selected;
      if (p === 'left' || p === 'right') L.selectBlock(i + (p === 'left' ? -1 : 1));
      else if (p === 'up') L.zoomBy(ZOOM_STEP);
      else if (p === 'down') L.zoomBy(1 / ZOOM_STEP);
      else if (p === 'confirm') setPicker(i);
      else if (p === 'back') L.back();
      else if (p === 'alt') L.splitHere();
      else if (p === 'special') L.togglePlay();
      else if (p === 'lb' || p === 'rb') L.nudge('start', p === 'lb' ? -1 : 1);
      else if (p === 'lt') L.act({ type: 'undo' }, 'back');
      else if (p === 'rt') L.act({ type: 'redo' }, 'back');
      else if (p === 'start') L.requestSave();
    });
    return () => {
      window.removeEventListener('keydown', onKey);
      unsub();
    };
  }, [modal]);

  const next = chords[state.selected + 1];
  const selBeats = selected ? Math.round(selected.duration / beatLen) : 0;
  const atPlayhead = chords[blockAt(chords, time)];
  const snappedPlayhead = snap ? snapToBeat(time, state.beats) : time;

  return (
    <ScreenShell
      title={
        <div className="gz-ed__head">
          <h1 className="gz-heading">Edit chords</h1>
          <span className="gz-ed__song">{song.title}</span>
          <span className={`gz-ed__source gz-ed__source--${state.doc.origin}`}>{SOURCE_TEXT[state.doc.origin]}</span>
        </div>
      }
      onBack={back}
      className="gz-ed"
      hint="←→ chord · Space play · Enter change · S split · M merge · Del delete · N no chord · , . move edge · G snap · Ctrl+Z undo · Ctrl+S save"
    >
      <div className="gz-ed__top">
        <div className="gz-ed__now">
          {selected && (
            <ChordDiagram
              label={`Chord ${state.selected + 1} of ${chords.length}`}
              name={selected.chord === 'N' ? 'No chord' : selected.chord}
              data={selected.chord === 'N' ? null : diagramFor(selected.chord)}
              color={colorFor(selected.chord, colorBlind)}
            />
          )}
          <div className="gz-ed__info">
            {selected && (
              <p className="gz-ed__range">
                {formatClock(selected.time)} – {formatClock(blockEnd(selected))} <span className="gz-muted">· {selBeats} beat{selBeats === 1 ? '' : 's'}</span>
              </p>
            )}
            {next && <p className="gz-muted gz-small">Next: {next.chord === 'N' ? 'no chord' : next.chord}</p>}
            <button type="button" className="gz-btn gz-ed__change" tabIndex={-1} onClick={() => setPicker(state.selected)}>
              Change chord
            </button>
          </div>
        </div>
        <div className="gz-ed__tools" role="toolbar" aria-label="Edit">
          <ToolButton label="Split" k="S" onClick={splitHere} title={`Split at the playhead (${formatClock(snappedPlayhead)})`} />
          <ToolButton label="Merge →" k="M" onClick={() => act({ type: 'mergeNext', index: state.selected })} disabled={state.selected >= chords.length - 1} />
          <ToolButton label="Delete" k="Del" onClick={() => act({ type: 'delete', index: state.selected }, 'back')} />
          <ToolButton label="No chord" k="N" onClick={insertN} disabled={atPlayhead?.chord === 'N'} title="Insert a one-beat no-chord gap at the playhead" />
          <ToolButton label="◀ Start" k="," onClick={() => nudge('start', -1)} disabled={state.selected === 0} title="Move this chord's start earlier" />
          <ToolButton label="Start ▶" k="." onClick={() => nudge('start', 1)} disabled={state.selected === 0} title="Move this chord's start later" />
          <ToolButton label="↶ Undo" k="Ctrl+Z" onClick={() => act({ type: 'undo' }, 'back')} disabled={!canUndo(state)} />
          <ToolButton label="↷ Redo" k="Ctrl+⇧+Z" onClick={() => act({ type: 'redo' }, 'back')} disabled={!canRedo(state)} />
        </div>
      </div>

      <Timeline
        chords={chords}
        beats={state.beats}
        duration={duration}
        zoom={zoom}
        time={time}
        selected={state.selected}
        snap={snap}
        follow={preview.playing}
        colorBlind={colorBlind}
        onSeek={seek}
        onSelect={(i, t) => {
          dispatch({ type: 'select', index: i });
          seek(t);
        }}
        onOpenPicker={setPicker}
        onMoveBoundary={(i, t, s) => act({ type: 'moveBoundary', index: i, time: t, snap: s })}
      />

      <div className="gz-ed__transport">
        <button type="button" className="gz-ed__play" tabIndex={-1} onClick={togglePlay} aria-label={preview.playing ? 'Pause' : 'Play from the playhead'}>
          {preview.playing ? '❚❚' : '▶'}
        </button>
        <span className="gz-ed__time">
          {formatClock(time)} <span className="gz-muted">/ {formatClock(duration, false)}</span>
        </span>
        <span className="gz-ed__audio gz-small gz-muted">
          {preview.status === 'loading' && 'Loading audio…'}
          {preview.status === 'error' && "Couldn't load the audio — the playhead runs silently."}
          {preview.status === 'silent' && (song.source === 'youtube' ? 'No audio preview for YouTube songs — the playhead runs silently.' : 'No stored audio — the playhead runs silently.')}
        </span>
        <span className="gz-ed__grow" />
        <button type="button" className={`gz-chip ${snap ? 'is-on' : ''}`} tabIndex={-1} aria-pressed={snap} onClick={() => setSnap((v) => !v)} title="Snap edits to the beat grid (G). Hold Shift while dragging for free movement.">
          Snap to beat
        </button>
        <span className="gz-ed__zoom" role="group" aria-label="Zoom">
          <button type="button" className="gz-stepper__btn" tabIndex={-1} aria-label="Zoom out" onClick={() => zoomBy(1 / ZOOM_STEP)}>
            −
          </button>
          <span className="gz-small gz-muted">Zoom</span>
          <button type="button" className="gz-stepper__btn" tabIndex={-1} aria-label="Zoom in" onClick={() => zoomBy(ZOOM_STEP)}>
            +
          </button>
        </span>
      </div>

      {error && <p className="gz-warn">{error}</p>}
      {notice && !error && (
        <p className="gz-small gz-muted gz-ed__notice" role="status">
          {notice}
        </p>
      )}

      <div className="gz-ed__footer">
        <button type="button" className="gz-chip" tabIndex={-1} onClick={() => setSheetOpen(true)}>
          Paste chord sheet
        </button>
        <button type="button" className="gz-chip" tabIndex={-1} onClick={reset} disabled={!canReset} title="Go back to the chords the analysis found (undoable)">
          Reset to automatic
        </button>
        <span className="gz-ed__grow" />
        <button type="button" className="gz-btn gz-btn--ghost" tabIndex={-1} onClick={back}>
          {dirty ? 'Cancel' : 'Back'}
        </button>
        <button type="button" className="gz-btn" tabIndex={-1} onClick={requestSave} disabled={saving || !dirty}>
          {saving ? 'Saving…' : 'Save chords'}
        </button>
      </div>

      {picker !== null && chords[picker] && (
        <ChordPicker current={chords[picker].chord} recent={recent} inSong={inSong} colorBlind={colorBlind} onPick={pick} onClose={() => setPicker(null)} />
      )}
      {sheetOpen && (
        <div className="gz-modal gz-sheet-modal" role="dialog" aria-modal="true" aria-label="Paste chord sheet">
          <div className="gz-modal__panel gz-sheet-modal__panel">
            <h2 className="gz-modal__title">Paste chord sheet</h2>
            <SheetPaste
              song={{ ...song, chart: { ...song.chart, chords } }}
              colorBlind={colorBlind}
              onCancel={() => setSheetOpen(false)}
              onUse={(c, _sheet, outcome) => {
                act({ type: 'replace', chords: toTrack(c, duration), origin: 'sheet' }, null);
                setNotice(describeOutcome(outcome));
                setSheetOpen(false);
              }}
            />
          </div>
        </div>
      )}
      {confirm === 'leave' && (
        <Dialog
          title="Leave without saving?"
          onClose={() => setConfirm(null)}
          actions={[
            { label: 'Keep editing', variant: 'ghost', onSelect: () => setConfirm(null) },
            { label: 'Discard changes', variant: 'danger', onSelect: () => onDone(null) },
          ]}
        >
          <p>Your chord changes haven't been saved.</p>
        </Dialog>
      )}
      {confirm === 'save' && (
        <Dialog
          title="Save chords"
          onClose={() => setConfirm(null)}
          actions={[
            { label: 'Keep scores', onSelect: () => void save(true) },
            { label: 'Clear scores', variant: 'danger', onSelect: () => void save(false) },
            { label: 'Cancel', variant: 'ghost', onSelect: () => setConfirm(null) },
          ]}
        >
          <p>This song has best scores set on the old chords. Keep them, or clear them so the new chart starts fresh?</p>
          <p className="gz-muted gz-small">All three levels are rebuilt from your chords either way.</p>
        </Dialog>
      )}
    </ScreenShell>
  );
}

function ToolButton({ label, k, onClick, disabled, title }: { label: string; k: string; onClick: () => void; disabled?: boolean; title?: string }) {
  return (
    <button type="button" className="gz-ed-tool" tabIndex={-1} onClick={onClick} disabled={disabled} title={title ?? label}>
      <span>{label}</span>
      <kbd>{k}</kbd>
    </button>
  );
}
