import type { ChordEvent, SongRecord } from '../../types';
import { ScreenShell } from '../../ui/ScreenShell';
import { useSettings } from '../../ui/SettingsContext';
import { SheetPaste } from './SheetPaste';

/** "Paste chord sheet" from the song card: the paste screen on its own; "Use these chords" opens the editor. */
export function SheetPasteScreen({ song, onUse, onCancel }: { song: SongRecord; onUse: (chords: ChordEvent[]) => void; onCancel: () => void }) {
  const { settings } = useSettings();
  return (
    <ScreenShell title="Paste chord sheet" onBack={onCancel} className="gz-sheet-screen" hint="Paste · Ctrl+Enter use these chords · Esc back">
      <SheetPaste song={song} colorBlind={settings.colorBlind} onUse={(c) => onUse(c)} onCancel={onCancel} />
    </ScreenShell>
  );
}
