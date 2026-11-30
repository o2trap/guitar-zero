import { useCallback, useState, useSyncExternalStore } from 'react';
import { getInstallState, promptInstall, subscribeInstall, type InstallKind } from './installPrompt';

export interface InstallApi {
  visible: boolean;
  kind: InstallKind;
  /** Native prompt on Chromium; otherwise opens the help dialog. */
  install: () => void;
  helpOpen: boolean;
  closeHelp: () => void;
}

export function useInstallPrompt(): InstallApi {
  const state = useSyncExternalStore(subscribeInstall, getInstallState, getInstallState);
  const [helpOpen, setHelpOpen] = useState(false);
  const install = useCallback(() => {
    if (state.kind === 'prompt') {
      void promptInstall().then((r) => {
        if (r === 'unavailable') setHelpOpen(true);
      });
    } else {
      setHelpOpen(true);
    }
  }, [state.kind]);
  const closeHelp = useCallback(() => setHelpOpen(false), []);
  return { visible: state.visible, kind: state.kind, install, helpOpen, closeHelp };
}
