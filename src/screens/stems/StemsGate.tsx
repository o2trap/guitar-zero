/**
 * Everything that has to happen before a full scan may start:
 *  1. load the stems core (this build may not have it → "Full scan unavailable in this build");
 *  2. device check (`getStemSupport()`): a weak device gets an explanation and Quick scan only;
 *  3. the model notice (first time only): size, source (Hugging Face) and licence status — the
 *     weights' licence is unverified and the maintainer accepted that risk — with a Download button;
 *  4. the model download (or cache check) with progress, cancellable.
 * Then `onReady(api, support)`.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { loadModelNoticeAccepted, saveModelNoticeAccepted } from '../../storage/stems';
import { Dialog } from '../../ui/Dialog';
import { formatBytes } from '../../ui/format';
import { loadStemsApi, StemsUnavailableError, type StemsApi, type StemSupport } from './stemsApi';

type GateState =
  | { kind: 'loading' }
  | { kind: 'unavailable'; message: string }
  | { kind: 'unsupported'; reason: string }
  | { kind: 'notice'; api: StemsApi; support: StemSupport }
  | { kind: 'downloading'; api: StemsApi; support: StemSupport; loaded: number; total: number }
  | { kind: 'error'; message: string; api: StemsApi; support: StemSupport };

export const LICENCE_LINE = "The model's licence is unverified — the maintainer accepted this risk.";

/** "~1 min per minute of song" from the support estimate. */
export function speedNote(support: StemSupport): string {
  const per = support.estSecondsPerMinute;
  const backend = support.backend === 'webgpu' ? 'your graphics chip (WebGPU)' : 'your processor (WebAssembly)';
  if (!per) return `Runs on ${backend}.`;
  const v = per >= 90 ? `${Math.round(per / 60)} min` : `${Math.round(per)} s`;
  return `Runs on ${backend}: about ${v} per minute of song.`;
}

function errorText(err: unknown): string {
  return err instanceof Error && err.message ? err.message : 'Unknown error';
}

/**
 * Rendered into <body>: the gate can sit inside panels that create their own containing block
 * (backdrop-filter / transform), which would clip a fixed-position modal.
 */
export function StemsGate(props: { onReady: (api: StemsApi, support: StemSupport) => void; onCancel: () => void; onQuickScan?: () => void }) {
  return createPortal(<GateDialogs {...props} />, document.body) as ReactNode;
}

function GateDialogs({
  onReady,
  onCancel,
  onQuickScan,
}: {
  onReady: (api: StemsApi, support: StemSupport) => void;
  onCancel: () => void;
  /** Offer Quick scan instead (YouTube): shown when a full scan isn't possible. */
  onQuickScan?: () => void;
}) {
  const [state, setState] = useState<GateState>({ kind: 'loading' });
  const abort = useRef<AbortController | null>(null);
  const live = useRef({ onReady });
  live.current = { onReady };
  const mounted = useRef(true);

  const download = (api: StemsApi, support: StemSupport) => {
    abort.current?.abort();
    const ac = new AbortController();
    abort.current = ac;
    setState({ kind: 'downloading', api, support, loaded: 0, total: api.modelInfo.bytes });
    api
      .ensureModel((p) => mounted.current && !ac.signal.aborted && setState({ kind: 'downloading', api, support, loaded: p.loaded, total: p.total || api.modelInfo.bytes }), ac.signal)
      .then(
        () => {
          if (!mounted.current || ac.signal.aborted) return;
          live.current.onReady(api, support);
        },
        (err: unknown) => {
          if (!mounted.current || ac.signal.aborted) return;
          setState({ kind: 'error', message: errorText(err), api, support });
        },
      );
  };

  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    (async () => {
      let api: StemsApi;
      try {
        api = await loadStemsApi();
      } catch (err) {
        if (!cancelled) setState({ kind: 'unavailable', message: err instanceof StemsUnavailableError ? err.message : errorText(err) });
        return;
      }
      const support = await api.getStemSupport().catch((err: unknown): StemSupport => ({ ok: false, backend: null, reason: errorText(err) }));
      if (cancelled) return;
      if (!support.ok) {
        setState({ kind: 'unsupported', reason: support.reason || "This device doesn't have enough memory or graphics power for stem separation." });
        return;
      }
      if (await loadModelNoticeAccepted()) {
        if (!cancelled) download(api, support);
      } else if (!cancelled) setState({ kind: 'notice', api, support });
    })();
    return () => {
      cancelled = true;
      mounted.current = false;
      abort.current?.abort();
    };
    // Runs once per mount.
  }, []);

  const quickOr = (label = 'Back') =>
    onQuickScan
      ? [
          { label: 'Use Quick scan', onSelect: onQuickScan },
          { label, variant: 'ghost' as const, onSelect: onCancel },
        ]
      : [{ label, onSelect: onCancel }];

  switch (state.kind) {
    case 'loading':
      return (
        <div className="gz-modal" role="status" aria-live="polite">
          <p className="gz-heading gz-pulse">Checking this device…</p>
        </div>
      );
    case 'unavailable':
      return (
        <Dialog title="Full scan unavailable" onClose={onCancel} actions={quickOr()}>
          <p>Full scan unavailable in this build.</p>
          <p className="gz-muted gz-small">{state.message}</p>
        </Dialog>
      );
    case 'unsupported':
      return (
        <Dialog title="This device can't remove the guitar" onClose={onCancel} actions={quickOr()}>
          <p>{state.reason}</p>
          <p className="gz-muted gz-small">
            Separating the guitar runs a large AI model on your device. {onQuickScan ? 'Quick scan still gives you chords and beats — you play along with the original audio.' : 'You can still play this song with its original audio.'}
          </p>
        </Dialog>
      );
    case 'notice': {
      const { api, support } = state;
      const info = api.modelInfo;
      return (
        <Dialog
          title="Download the stem separation model?"
          onClose={onCancel}
          actions={[
            {
              label: `Download (${formatBytes(info.bytes)})`,
              onSelect: () => {
                void saveModelNoticeAccepted(true);
                download(api, support);
              },
            },
            { label: 'Not now', variant: 'ghost', onSelect: onCancel },
          ]}
        >
          <p>Full scan removes the guitar from the song with Demucs (htdemucs_6s), an AI model that runs on your device. Nothing is uploaded.</p>
          <dl className="gz-stems-facts">
            <dt>Size</dt>
            <dd>{formatBytes(info.bytes)} · downloaded once, then kept in this browser</dd>
            <dt>Source</dt>
            <dd>
              {info.source}{' '}
              <a href={info.url} target="_blank" rel="noopener noreferrer" tabIndex={-1} className="gz-stems-facts__url">
                {shortUrl(info.url)}
              </a>
            </dd>
            <dt>Licence</dt>
            <dd>
              <strong className="gz-warn">{LICENCE_LINE}</strong>
              {info.licenceNote && <small className="gz-muted"> {info.licenceNote}</small>}
            </dd>
            <dt>Speed</dt>
            <dd>{speedNote(support)}</dd>
          </dl>
        </Dialog>
      );
    }
    case 'downloading': {
      const pct = state.total > 0 ? Math.round((state.loaded / state.total) * 100) : 0;
      return (
        <Dialog title="Getting the model" onClose={onCancel} actions={[{ label: 'Cancel', variant: 'ghost', onSelect: onCancel }]}>
          <div className="gz-progress gz-stems-bar" role="progressbar" aria-label="Model download" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
            <div className="gz-progress__fill" style={{ width: `${pct}%` }} />
          </div>
          <p className="gz-small">
            {state.loaded > 0 ? `${formatBytes(state.loaded)} of ${formatBytes(state.total)}` : 'Checking the cache…'} <span className="gz-muted">· {pct}%</span>
          </p>
          <p className="gz-muted gz-small">Only the first time: the model stays in this browser (Settings → Storage).</p>
        </Dialog>
      );
    }
    case 'error':
      return (
        <Dialog
          title="The model didn't download"
          onClose={onCancel}
          actions={[
            { label: 'Try again', onSelect: () => download(state.api, state.support) },
            ...quickOr('Cancel'),
          ]}
        >
          <p>{state.message}</p>
          <p className="gz-muted gz-small">Check your connection (or content blocker: the model comes from huggingface.co).</p>
        </Dialog>
      );
  }
}

function shortUrl(u: string): string {
  try {
    const url = new URL(u);
    return url.host + (url.pathname.length > 32 ? `${url.pathname.slice(0, 30)}…` : url.pathname);
  } catch {
    return u;
  }
}
