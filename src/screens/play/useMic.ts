import { useCallback, useEffect, useRef, useState } from 'react';
import { micDeps, micErrorCode, type MicErrorCode, type MicHandle, type MicStatus } from './micBridge';

export interface MicState {
  mic: MicHandle | null;
  error: MicErrorCode | null;
  starting: boolean;
}

/**
 * A microphone for menu screens (Settings meter, tutorial). Nothing starts
 * until `start()` (so no permission prompt on mount). Restarts on a device
 * change while running; stops on unmount.
 */
export function useMic(deviceId: string | undefined): MicState & { start: () => void; stop: () => void } {
  const [state, setState] = useState<MicState>({ mic: null, error: null, starting: false });
  const micRef = useRef<MicHandle | null>(null);
  const gen = useRef(0);
  const want = useRef(false);
  const device = useRef(deviceId);
  device.current = deviceId;

  const open = useCallback(() => {
    const g = ++gen.current;
    setState((s) => ({ ...s, starting: true, error: null }));
    micDeps()
      .startMic({ deviceId: device.current })
      .then(
        (h) => {
          if (g !== gen.current) {
            h.stop();
            return;
          }
          micRef.current = h;
          setState({ mic: h, error: null, starting: false });
        },
        (err: unknown) => {
          if (g === gen.current) setState({ mic: null, error: micErrorCode(err), starting: false });
        },
      );
  }, []);

  const close = useCallback(() => {
    gen.current++;
    micRef.current?.stop();
    micRef.current = null;
  }, []);

  const start = useCallback(() => {
    want.current = true;
    if (micRef.current) return;
    open();
  }, [open]);

  const stop = useCallback(() => {
    want.current = false;
    close();
    setState({ mic: null, error: null, starting: false });
  }, [close]);

  // Device picked while listening: reopen on the new one.
  useEffect(() => {
    if (!want.current || !micRef.current) return;
    close();
    open();
  }, [deviceId, open, close]);

  useEffect(() => close, [close]);

  return { ...state, start, stop };
}

/** The mic's status ('learning' = measuring the noise floor: ask the player to stay quiet). */
export function useMicStatus(mic: Pick<MicHandle, 'status' | 'onStatus'> | null): MicStatus | null {
  const [status, setStatus] = useState<MicStatus | null>(null);
  useEffect(() => {
    if (!mic) {
      setStatus(null);
      return;
    }
    setStatus(mic.status());
    return mic.onStatus(setStatus);
  }, [mic]);
  return status;
}

/** Audio inputs (labels only appear once mic permission was granted). */
export function useAudioInputs(enabled: boolean): MediaDeviceInfo[] {
  const [list, setList] = useState<MediaDeviceInfo[]>([]);
  useEffect(() => {
    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    if (!enabled || !md?.enumerateDevices) return;
    let alive = true;
    const load = () =>
      md.enumerateDevices().then(
        (all) => alive && setList(all.filter((d) => d.kind === 'audioinput')),
        () => undefined,
      );
    void load();
    md.addEventListener?.('devicechange', load);
    return () => {
      alive = false;
      md.removeEventListener?.('devicechange', load);
    };
  }, [enabled]);
  return list;
}

/** True if mic permission is already granted (so a meter can start without prompting). Unknown → false. */
export function useMicPermissionGranted(): boolean {
  const [granted, setGranted] = useState(false);
  useEffect(() => {
    let alive = true;
    let status: PermissionStatus | null = null;
    const onChange = () => alive && setGranted(status?.state === 'granted');
    try {
      void navigator.permissions
        ?.query({ name: 'microphone' as PermissionName })
        .then((s) => {
          status = s;
          onChange();
          s.addEventListener?.('change', onChange);
        })
        .catch(() => undefined);
    } catch {
      /* not supported */
    }
    return () => {
      alive = false;
      status?.removeEventListener?.('change', onChange);
    };
  }, []);
  return granted;
}
