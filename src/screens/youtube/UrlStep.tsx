import { useRef, useState } from 'react';
import { sfx } from '../../audio/sfx';
import { useMenuNav } from '../../ui/useMenuNav';
import { yt } from './ytBridge';

/** Step 1: paste a YouTube link. Validated with `parseVideoId`. */
export function UrlStep({ onSubmit, onBack }: { onSubmit: (videoId: string) => Promise<void> | void; onBack: () => void }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const parsed = value.trim() ? yt().parseVideoId(value.trim()) : null;

  const submit = async (raw = value) => {
    const id = yt().parseVideoId(raw.trim());
    if (!id) {
      setError(raw.trim() ? "That doesn't look like a YouTube link. Try one like youtube.com/watch?v=… or youtu.be/…" : 'Paste a YouTube link first.');
      sfx.play('miss', 0.4);
      inputRef.current?.focus();
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await onSubmit(id);
    } finally {
      setBusy(false);
    }
  };

  const paste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      setValue(text);
      setError(null);
      if (yt().parseVideoId(text.trim())) nav.setIndex(2);
    } catch {
      setError("Couldn't read the clipboard. Click the box and paste with Ctrl+V (⌘V on a Mac).");
    }
  };

  const nav = useMenuNav({
    count: 4,
    enabled: !busy,
    onSelect: (i) => {
      if (i === 0) inputRef.current?.focus();
      else if (i === 1) void paste();
      else if (i === 2) void submit();
      else onBack();
    },
    // Buttons sit in a row under the box: ←→ moves between them.
    onAdjust: (i, d) => {
      if (i > 0) nav.setIndex(Math.min(3, Math.max(1, i + d)));
    },
    onBack,
  });

  const { ref: navRef, ...inputNav } = nav.itemProps(0);
  return (
    <form
      className="gz-panel gz-yt-url"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <label className="gz-yt-url__label" htmlFor="gz-yt-url">
        Paste a YouTube link
      </label>
      <input
        id="gz-yt-url"
        ref={(el) => {
          inputRef.current = el;
          navRef(el);
        }}
        {...inputNav}
        onClick={() => nav.setIndex(0)}
        className="gz-input"
        type="text"
        inputMode="url"
        enterKeyHint="go"
        autoComplete="off"
        spellCheck={false}
        placeholder="https://www.youtube.com/watch?v=…"
        value={value}
        aria-invalid={error ? true : undefined}
        aria-describedby="gz-yt-url-help"
        onChange={(e) => {
          setValue(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            sfx.play('back');
            onBack();
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            nav.setIndex(parsed ? 2 : 1);
          }
        }}
      />
      <p id="gz-yt-url-help" className={`gz-small ${error ? 'gz-warn' : parsed ? 'gz-ok' : 'gz-muted'}`} aria-live="polite">
        {error ?? (parsed ? `Found video ${parsed}` : 'Works with youtube.com, youtu.be, Shorts and music.youtube.com links.')}
      </p>
      <div className="gz-row">
        <button type="button" className="gz-btn gz-btn--ghost" {...nav.itemProps(1)}>
          Paste
        </button>
        <button type="button" className="gz-btn" {...nav.itemProps(2)} disabled={busy}>
          {busy ? 'Checking…' : 'Continue'}
        </button>
        <button type="button" className="gz-btn gz-btn--ghost" {...nav.itemProps(3)}>
          Back
        </button>
      </div>
    </form>
  );
}
