import { useRef, useState } from 'react';
import { ACCEPTED_TYPES, hashFile } from '../../audio/decode';
import { putSong } from '../../storage/db';
import type { SongRecord } from '../../types';
import { ScreenShell } from '../../ui/ScreenShell';
import { useMenuNav } from '../../ui/useMenuNav';

const ACCEPT = ([] as string[]).concat(ACCEPTED_TYPES as unknown as string | string[]).join(',');

/**
 * Shown when a song's audio isn't stored (storage was full when it was added):
 * the player re-picks the file, we verify its SHA-256 matches, then play.
 */
export function RelinkPrompt({ song, onLinked, onCancel }: { song: SongRecord; onLinked: (audio: Blob) => void; onCancel: () => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const nav = useMenuNav({
    count: 2,
    orientation: 'horizontal',
    enabled: !busy,
    onSelect: (i) => (i === 0 ? fileRef.current?.click() : onCancel()),
    onBack: onCancel,
  });

  const check = async (file: File) => {
    setBusy(true);
    setStatus('Checking file…');
    try {
      const id = await hashFile(file);
      if (id !== song.id) {
        setStatus("That's a different file from the one this chart was made from. Pick the same file.");
        return;
      }
      // Try to keep it this time; play regardless.
      await putSong({ ...song, audio: file }).catch(() => undefined);
      onLinked(file);
    } catch {
      setStatus("Couldn't read that file.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScreenShell title="Pick the file again" onBack={onCancel} hint="Enter choose file · Esc back">
      <div className="gz-panel">
        <p>
          The chart for <strong>{song.title}</strong> is saved, but its audio isn't on this device (storage was full). Choose the same file to
          play — we'll check it matches.
        </p>
        {status && (
          <p className="gz-warn" aria-live="polite">
            {status}
          </p>
        )}
        <div className="gz-row">
          <button className="gz-btn" {...nav.itemProps(0)}>
            Choose file
          </button>
          <button className="gz-btn gz-btn--ghost" {...nav.itemProps(1)}>
            Back
          </button>
        </div>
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
            if (f) void check(f);
          }}
        />
      </div>
    </ScreenShell>
  );
}
