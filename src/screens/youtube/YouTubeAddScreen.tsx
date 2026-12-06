/**
 * Add a song from YouTube: paste link → preview + notice + scan mode →
 * share-prompt guide → quick scan (2x) → saved, back to song select.
 *
 * Stage 4: "Full scan (1x)" adds a step after the preview (StemsGate: device check, model notice,
 * model download) before the share guide, then captures at 1x and separates the guitar out
 * (runYouTubeFullScan). Only the backing track is stored, never the captured audio.
 *
 * One embedded player lives for the whole flow (preview, guide and scan all
 * show the same video), because the scan captures THIS tab while it plays.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { sfx } from '../../audio/sfx';
import { getSong } from '../../storage/db';
import { markStemsFailed, putBacking } from '../../storage/stems';
import { runYouTubeFullScan, type FullScanProgress } from '../stems/fullScanJob';
import { friendlyStemsError } from '../stems/FullScanScreen';
import { StemsGate } from '../stems/StemsGate';
import type { StemsApi } from '../stems/stemsApi';
import { FullScanStep } from './FullScanStep';
import { ScreenShell } from '../../ui/ScreenShell';
import { PreviewStep } from './PreviewStep';
import { saveYouTubeScan } from './saveScan';
import { ScanStep, type ScanView } from './ScanStep';
import { ShareGuide, type GuideError } from './ShareGuide';
import { UrlStep } from './UrlStep';
import { yt, type Capture, type Player, type ScanProgress } from './ytBridge';
import { captureErrorCode, friendlyYouTubeError, youTubeSongId } from './ytMeta';

type Step = 'url' | 'preview' | 'stems' | 'guide' | 'scan';
export type ScanMode = 'quick' | 'full';

const TITLES: Record<Step, string> = {
  url: 'Add from YouTube',
  preview: 'Scan this video?',
  stems: 'Full scan',
  guide: 'Share this tab',
  scan: 'Scanning',
};

const HINTS: Record<Step, string> = {
  url: 'Enter continue · ↓ buttons · Esc back',
  preview: '↑↓ move · Enter select · Esc change video',
  stems: '←→ move · Enter select · Esc back',
  guide: '←→ move · Enter open the share prompt · Esc back',
  scan: 'Esc cancel',
};

const FULL_IDLE: FullScanProgress = { phase: 'capturing', overall: 0 };

const IDLE_VIEW: ScanView = { phase: 'capturing', songTime: 0, duration: 0, coverage: 0, rate: 2, pausedByPlayer: false, fillingGaps: false, analysis: null };

function message(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function toView(p: ScanProgress): ScanView {
  return {
    phase: p.phase,
    songTime: p.songTime,
    duration: p.duration,
    coverage: p.coverage,
    rate: p.rate && p.rate > 0 ? p.rate : 2,
    pausedByPlayer: p.status === 'paused',
    fillingGaps: !!p.fillingGaps,
    analysis: typeof p.analysis === 'number' ? p.analysis : null,
  };
}

function callIfFn(f: unknown): void {
  if (typeof f === 'function') (f as () => void)();
}

/**
 * `rescanVideoId`: scan a video that's already in the library again (e.g. after a chord-engine
 * upgrade). Starts at the preview (no link to paste) and merges the result into the stored song
 * (`saveYouTubeScan`): the player's chord edits, title and best scores are kept.
 */
export function YouTubeAddScreen({
  onDone,
  onCancel,
  rescanVideoId,
  initialMode = 'quick',
}: {
  onDone: (songId: string, notice?: string) => void;
  onCancel: () => void;
  rescanVideoId?: string;
  /** Stage 4: the song card's "Remove guitar" opens with Full scan focused. */
  initialMode?: ScanMode;
}) {
  const rescan = !!rescanVideoId;
  const [mode, setMode] = useState<ScanMode>(initialMode);
  const [full, setFull] = useState<FullScanProgress>(FULL_IDLE);
  const stemsApi = useRef<StemsApi | null>(null);
  const [step, setStep] = useState<Step>(rescan ? 'preview' : 'url');
  const [videoId, setVideoId] = useState<string | null>(rescanVideoId ?? null);
  const [player, setPlayer] = useState<Player | null>(null);
  const [playerError, setPlayerError] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [duration, setDuration] = useState(0);
  const [guideError, setGuideError] = useState<GuideError | null>(null);
  const [picking, setPicking] = useState(false);
  const [view, setView] = useState<ScanView>(IDLE_VIEW);
  const [scanError, setScanError] = useState<string | null>(null);
  const [tabMuted, setTabMuted] = useState(true);
  const hostRef = useRef<HTMLDivElement>(null);
  const scan = useRef<{ token: number; abort: AbortController; capture: Capture; stoppedByUser: boolean; offEnded: unknown } | null>(null);
  const tokenRef = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [hearsScan] = useState(() => {
    try {
      return yt().getTabCaptureSupport().suppressLocalAudio === false;
    } catch {
      return false;
    }
  });
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  // ---- the embedded player (one per chosen video) ----
  useEffect(() => {
    const host = hostRef.current;
    if (!videoId || !host) return;
    let cancelled = false;
    let p: Player | null = null;
    let poll = 0;
    const el = document.createElement('div');
    el.className = 'gz-yt-video__el';
    host.appendChild(el);
    setPlayerError(null);
    yt()
      .createPlayer(el, videoId, { controls: true })
      .then(
        (pl) => {
          if (cancelled) {
            pl.destroy();
            return;
          }
          p = pl;
          setPlayer(pl);
          // Errors after ready (video removed, embedding blocked…). destroy() drops the listener.
          pl.onError((err) => !cancelled && setPlayerError(friendlyYouTubeError(err, 'YouTube reported a problem with this video.')));
          // Title / length arrive with the video's metadata; poll briefly.
          let tries = 0;
          const read = () => {
            const t = pl.getVideoTitle?.() ?? '';
            const d = pl.getDuration?.() ?? 0;
            if (t) setTitle(t);
            if (d > 0) setDuration(d);
            if ((t && d > 0) || ++tries > 40) window.clearInterval(poll);
          };
          read();
          poll = window.setInterval(read, 500);
        },
        (err: unknown) => {
          if (!cancelled) setPlayerError(friendlyYouTubeError(err, "Couldn't load this video. It may be private or not allow embedding."));
        },
      );
    return () => {
      cancelled = true;
      window.clearInterval(poll);
      try {
        p?.destroy();
      } catch {
        /* already gone */
      }
      host.replaceChildren();
      setPlayer(null);
      setTitle('');
      setDuration(0);
    };
  }, [videoId]);

  /** Put the player back to a normal, paused state at 1x. */
  const restorePlayer = useCallback(() => {
    if (!player) return;
    try {
      // (runQuickScan restores the mute state itself.)
      player.pauseVideo();
      player.setPlaybackRate(1);
      player.seekTo(0);
    } catch {
      /* player gone */
    }
  }, [player]);

  /** Stop any running scan (capture off, player restored). Results arriving later are ignored. */
  const stopScan = useCallback(
    (byUser = false) => {
      const s = scan.current;
      if (!s) return;
      s.stoppedByUser = byUser;
      scan.current = null;
      callIfFn(s.offEnded);
      s.abort.abort();
      try {
        s.capture.stop();
      } catch {
        /* already stopped */
      }
      restorePlayer();
    },
    [restorePlayer],
  );

  // Leaving the screen mid-scan: stop capturing.
  const stopRef = useRef(stopScan);
  stopRef.current = stopScan;
  useEffect(() => () => stopRef.current(), []);

  // ---- steps ----
  const submitUrl = async (id: string) => {
    const songId = youTubeSongId(id);
    const existing = await getSong(songId).catch(() => undefined);
    if (existing) {
      sfx.play('select');
      doneRef.current(songId);
      return;
    }
    setVideoId(id);
    setStep('preview');
  };

  const changeVideo = () => {
    setVideoId(null);
    setGuideError(null);
    setStep('url');
  };

  /** Full scan (1x): capture + chords → separation → chart and backing saved. */
  const runFullScan = (capture: Capture, api: StemsApi) => {
    if (!player || !videoId) {
      capture.stop();
      return;
    }
    const token = ++tokenRef.current;
    const abort = new AbortController();
    const entry = { token, abort, capture, stoppedByUser: false, offEnded: undefined as unknown };
    scan.current = entry;
    setScanError(null);
    setTabMuted((capture as { localPlaybackSuppressed?: boolean }).localPlaybackSuppressed !== false);
    setFull(FULL_IDLE);
    setStep('scan');
    // Stop sharing the tab as soon as the capture is over (separation needs no tab).
    let capturedDone = false;
    entry.offEnded = capture.onEnded(() => {
      if (scan.current?.token !== token || capturedDone) return;
      stopScan(true);
      sfx.play('back');
      setGuideError({ problem: 'stopped' });
      setStep('guide');
    });
    const live = () => scan.current?.token === token;
    const releaseCapture = () => {
      if (capturedDone) return;
      capturedDone = true;
      callIfFn(entry.offEnded);
      try {
        capture.stop();
      } catch {
        /* already stopped */
      }
      restorePlayer();
    };
    runYouTubeFullScan(
      (p) => {
        if (!live()) return;
        if (p.phase === 'separating' || p.phase === 'encoding' || p.phase === 'saving') releaseCapture();
        setFull(p);
      },
      abort.signal,
      { api, scan: (onP, signal, options) => yt().runQuickScan(player, capture, onP, signal, options) },
    ).then(
      async (res) => {
        if (!live()) return;
        scan.current = null;
        releaseCapture();
        const raw = title || player.getVideoTitle?.() || 'YouTube video';
        let songId: string;
        try {
          songId = (await saveYouTubeScan(videoId, res.chart, raw)).songId;
        } catch (err) {
          setScanError(`The chart couldn't be saved on this device (${message(err, 'storage error')}).`);
          return;
        }
        let notice: string | undefined;
        try {
          await putBacking(songId, res.backing, res.meta);
          if (res.coverage < 0.9) notice = `Parts of the video (${Math.round((1 - res.coverage) * 100)}%) weren't captured — ads or buffering. The backing track is silent there.`;
        } catch (err) {
          const msg = friendlyStemsError(err);
          await markStemsFailed(songId, msg);
          notice = `The chords are saved, but the backing track couldn't be stored: ${msg}`;
        }
        setFull({ phase: 'done', overall: 1 });
        sfx.play('go');
        window.setTimeout(() => doneRef.current(songId, notice), 400);
      },
      (err: unknown) => {
        if (tokenRef.current !== token || entry.stoppedByUser || abort.signal.aborted) return;
        stopScan();
        if ((err as { code?: unknown } | null)?.code === 'ended') {
          sfx.play('back');
          setGuideError({ problem: 'stopped' });
          setStep('guide');
          return;
        }
        console.error(err);
        sfx.play('miss');
        setScanError((err as { name?: string })?.name === 'ScanError' || (err as { code?: unknown })?.code ? friendlyYouTubeError(err, 'Unknown error') : friendlyStemsError(err));
      },
    );
  };

  const runScan = (capture: Capture) => {
    if (mode === 'full' && stemsApi.current) {
      runFullScan(capture, stemsApi.current);
      return;
    }
    if (!player || !videoId) {
      capture.stop();
      return;
    }
    const token = ++tokenRef.current;
    const abort = new AbortController();
    const entry = { token, abort, capture, stoppedByUser: false, offEnded: undefined as unknown };
    scan.current = entry;
    setScanError(null);
    setTabMuted((capture as { localPlaybackSuppressed?: boolean }).localPlaybackSuppressed !== false);
    setView({ ...IDLE_VIEW, duration });
    setStep('scan');

    // Chrome's "Stop sharing" bar → treat as cancel, with a message.
    entry.offEnded = capture.onEnded(() => {
      if (scan.current?.token !== token) return;
      stopScan(true);
      sfx.play('back');
      setGuideError({ problem: 'stopped' });
      setStep('guide');
    });

    const live = () => scan.current?.token === token;
    yt()
      .runQuickScan(player, capture, (p) => live() && setView(toView(p)), abort.signal)
      .then(
        async (chart) => {
          if (!live()) return;
          scan.current = null;
          callIfFn(entry.offEnded);
          try {
            capture.stop();
          } catch {
            /* already stopped */
          }
          restorePlayer();
          setView((v) => ({ ...v, phase: 'done', coverage: 1 }));
          const raw = title || player.getVideoTitle?.() || 'YouTube video';
          let songId: string;
          try {
            // A video already in the library (rescan) is merged: chord edits, title and scores kept.
            songId = (await saveYouTubeScan(videoId, chart, raw)).songId;
          } catch (err) {
            setScanError(`The chart couldn't be saved on this device (${message(err, 'storage error')}).`);
            return;
          }
          sfx.play('go');
          window.setTimeout(() => doneRef.current(songId), 400);
        },
        (err: unknown) => {
          if (tokenRef.current !== token || entry.stoppedByUser || abort.signal.aborted) return;
          stopScan();
          if ((err as { code?: unknown } | null)?.code === 'ended') {
            // Sharing stopped from Chrome's bar (seen by the scan before our listener).
            sfx.play('back');
            setGuideError({ problem: 'stopped' });
            setStep('guide');
            return;
          }
          console.error(err);
          sfx.play('miss');
          setScanError(friendlyYouTubeError(err, 'Unknown error'));
        },
      );
  };

  /** Runs inside the click / Enter handler: startTabCapture() must be the first thing (user activation). */
  const openPicker = () => {
    const activated = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive ?? true;
    let pending: Promise<Capture>;
    try {
      pending = yt().startTabCapture();
    } catch (err) {
      pending = Promise.reject(err);
    }
    player?.pauseVideo();
    setPicking(true);
    setGuideError(null);
    pending.then(
      (capture) => {
        // Left the screen while the prompt was open: never leave the tab captured (it stays muted).
        if (!mounted.current) {
          capture.stop();
          return;
        }
        setPicking(false);
        sfx.play('select');
        runScan(capture);
      },
      (err: unknown) => {
        setPicking(false);
        sfx.play('miss', 0.5);
        if (!mounted.current) return;
        const code = captureErrorCode(err);
        if (code === 'denied' && !activated) setGuideError({ problem: 'no-activation' });
        else if (code === 'ended') setGuideError({ problem: 'stopped' });
        else if (code === 'failed') setGuideError({ problem: 'failed', detail: message(err, '') || undefined });
        else if (code) setGuideError({ problem: code });
        else setGuideError({ problem: 'failed', detail: message(err, '') || undefined });
      },
    );
  };

  const cancelScan = () => {
    stopScan();
    sfx.play('back');
    setStep('preview');
  };

  // ---- render ----
  // A rescan has no link step: backing out of the preview leaves.
  const back = step === 'url' || (rescan && step === 'preview') ? onCancel : step === 'preview' ? changeVideo : step === 'guide' || step === 'stems' ? () => setStep('preview') : cancelScan;
  let side: JSX.Element | null = null;
  switch (step) {
    case 'preview':
      side = (
        <PreviewStep
          title={title}
          duration={duration}
          error={playerError}
          initialMode={initialMode}
          onQuickScan={() => {
            setMode('quick');
            setGuideError(null);
            setStep('guide');
          }}
          onFullScan={() => {
            setMode('full');
            setGuideError(null);
            setStep('stems');
          }}
          onChangeVideo={rescan ? onCancel : changeVideo}
          rescan={rescan}
        />
      );
      break;
    case 'stems':
      side = (
        <div className="gz-yt-side">
          <h2 className="gz-yt-side__title">{title || 'Full scan'}</h2>
          <p className="gz-muted gz-small">Getting the guitar separator ready…</p>
          <StemsGate
            onReady={(api) => {
              stemsApi.current = api;
              setStep('guide');
            }}
            onCancel={() => setStep('preview')}
            onQuickScan={() => {
              setMode('quick');
              setStep('guide');
            }}
          />
        </div>
      );
      break;
    case 'guide':
      side = <ShareGuide error={guideError} busy={picking} hearsScan={hearsScan} rate={mode === 'full' ? 1 : 2} onOpenPicker={openPicker} onBack={() => setStep('preview')} />;
      break;
    case 'scan':
      side =
        mode === 'full' ? (
          <FullScanStep progress={full} error={scanError} tabMuted={tabMuted} onCancel={cancelScan} onRetry={() => setStep('guide')} />
        ) : (
          <ScanStep view={view} error={scanError} tabMuted={tabMuted} onCancel={cancelScan} onRetry={() => setStep('guide')} />
        );
      break;
  }

  return (
    <ScreenShell title={rescan && step === 'preview' ? 'Rescan this video?' : step === 'scan' && mode === 'full' ? 'Full scan' : TITLES[step]} onBack={back} hint={HINTS[step]} className="gz-yt">
      {step === 'url' ? (
        <UrlStep onSubmit={submitUrl} onBack={onCancel} />
      ) : (
        <div className={`gz-yt__layout gz-yt__layout--${step}`}>
          <div className={`gz-yt-video ${step === 'scan' && (mode === 'full' ? full.scan?.phase !== 'paused-ad' : view.phase !== 'paused-ad') ? 'is-locked' : ''}`}>
            <div ref={hostRef} className="gz-yt-video__host" />
            {!player && !playerError && <p className="gz-yt-video__loading gz-pulse">Loading YouTube…</p>}
            {step === 'scan' && <span className="gz-yt-video__rate">{mode === 'full' ? '1' : view.rate}x</span>}
          </div>
          <div className="gz-panel gz-yt__panel">{side}</div>
        </div>
      )}
    </ScreenShell>
  );
}
