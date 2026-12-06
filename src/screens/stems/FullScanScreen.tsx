/**
 * "Remove guitar" for a FILE song: model notice / device check (StemsGate), then the full-scan
 * job with progress + ETA. Cancel any time; the song stays as it was. YouTube songs go through
 * the add-from-YouTube screen instead (they need a 1x capture of the tab).
 */
import { useEffect, useRef, useState } from 'react';
import { decodeFile } from '../../audio/decode';
import { sfx } from '../../audio/sfx';
import { getSong, isQuotaError } from '../../storage/db';
import { markStemsFailed, putBacking } from '../../storage/stems';
import type { SongRecord } from '../../types';
import { ScreenShell } from '../../ui/ScreenShell';
import { useMenuNav } from '../../ui/useMenuNav';
import { runFileFullScan, StemsUnsupportedError, type FullScanProgress } from './fullScanJob';
import { FILE_STEPS, StemsProgress } from './StemsProgress';
import { StemsGate } from './StemsGate';
import type { StemsApi } from './stemsApi';

type Stage = { kind: 'gate' } | { kind: 'running'; progress: FullScanProgress } | { kind: 'error'; message: string };

export function friendlyStemsError(err: unknown): string {
  if (isQuotaError(err)) return "This device is out of storage space for the backing track. Delete some songs or backing tracks in Settings → Storage and try again.";
  if (err instanceof StemsUnsupportedError) return err.message;
  const m = err instanceof Error && err.message ? err.message : String(err);
  if (/memory|allocation|OOM/i.test(m)) return `The device ran out of memory while separating (${m}). Close other tabs and try again, or try a shorter song.`;
  return m || 'Unknown error';
}

export function FullScanScreen({ song, onDone, onCancel }: { song: SongRecord; onDone: (songId: string, toast?: string) => void; onCancel: () => void }) {
  const [stage, setStage] = useState<Stage>({ kind: 'gate' });
  const [attempt, setAttempt] = useState(0);
  const abort = useRef<AbortController | null>(null);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => () => abort.current?.abort(), []);

  const start = (api: StemsApi) => {
    abort.current?.abort();
    const ac = new AbortController();
    abort.current = ac;
    setStage({ kind: 'running', progress: { phase: 'model', overall: 0 } });
    void (async () => {
      // Re-read: the stored audio is what gets separated.
      const rec = (await getSong(song.id).catch(() => undefined)) ?? song;
      try {
        await runFileFullScan(rec, (p) => !ac.signal.aborted && setStage({ kind: 'running', progress: p }), ac.signal, { api, decode: decodeFile, putBacking, markStemsFailed });
        if (ac.signal.aborted) return;
        sfx.play('go');
        window.setTimeout(() => done.current(song.id, `Backing track ready: “${song.title}” — the guitar is out.`), 500);
      } catch (err) {
        if (ac.signal.aborted || (err as { name?: string })?.name === 'AbortError') return;
        console.error(err);
        sfx.play('miss');
        setStage({ kind: 'error', message: friendlyStemsError(err) });
      }
    })();
  };

  const cancel = () => {
    abort.current?.abort();
    onCancel();
  };

  const nav = useMenuNav({
    count: stage.kind === 'error' ? 2 : 1,
    orientation: 'horizontal',
    enabled: stage.kind !== 'gate',
    onSelect: (i) => {
      if (stage.kind === 'error' && i === 0) {
        setStage({ kind: 'gate' });
        setAttempt((a) => a + 1);
      } else cancel();
    },
    onBack: cancel,
  });

  return (
    <ScreenShell title="Remove guitar" onBack={cancel} hint="Esc cancel" className="gz-analyze gz-fullscan">
      <div className="gz-panel gz-analyze__panel">
        <p className="gz-analyze__song">{song.title}</p>
        {stage.kind === 'gate' && <StemsGate key={attempt} onReady={(api) => start(api)} onCancel={cancel} />}
        {stage.kind === 'running' && (
          <>
            <StemsProgress
              progress={stage.progress}
              steps={FILE_STEPS}
              note="Full scan makes a backing track without the guitar, so you play the guitar part. Everything runs on your device; your chords and best scores stay as they are."
            />
            <button type="button" className="gz-btn gz-btn--ghost" {...nav.itemProps(0)}>
              Cancel
            </button>
          </>
        )}
        {stage.kind === 'error' && (
          <>
            <p className="gz-warn" role="alert">
              Couldn't remove the guitar.
              <br />
              <small className="gz-muted">{stage.message}</small>
            </p>
            <p className="gz-muted gz-small">The song itself is fine: it plays with its original audio.</p>
            <div className="gz-row">
              <button type="button" className="gz-btn" {...nav.itemProps(0)}>
                Try again
              </button>
              <button type="button" className="gz-btn gz-btn--ghost" {...nav.itemProps(1)}>
                Back
              </button>
            </div>
          </>
        )}
      </div>
    </ScreenShell>
  );
}
