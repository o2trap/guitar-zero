/** Pure menu-navigation logic shared by keyboard, gamepad and pointer input. */

export type Intent = 'up' | 'down' | 'left' | 'right' | 'confirm' | 'back';
export type Orientation = 'vertical' | 'horizontal';

export type NavCommand =
  | { type: 'move'; delta: -1 | 1 }
  | { type: 'adjust'; delta: -1 | 1 }
  | { type: 'select' }
  | { type: 'back' };

/** Map a KeyboardEvent.key (and code) to an intent. */
export function keyToIntent(key: string, code = ''): Intent | null {
  switch (key) {
    case 'ArrowUp':
    case 'w':
    case 'W':
      return 'up';
    case 'ArrowDown':
    case 's':
    case 'S':
      return 'down';
    case 'ArrowLeft':
    case 'a':
    case 'A':
      return 'left';
    case 'ArrowRight':
    case 'd':
    case 'D':
      return 'right';
    case 'Enter':
    case ' ':
      return 'confirm';
    case 'Escape':
    case 'Backspace':
      return 'back';
  }
  if (code === 'Space') return 'confirm';
  return null;
}

/** Translate an intent into a command for a list laid out along `orientation`. */
export function intentToCommand(intent: Intent, orientation: Orientation): NavCommand {
  switch (intent) {
    case 'confirm':
      return { type: 'select' };
    case 'back':
      return { type: 'back' };
    case 'up':
      return orientation === 'vertical' ? { type: 'move', delta: -1 } : { type: 'adjust', delta: 1 };
    case 'down':
      return orientation === 'vertical' ? { type: 'move', delta: 1 } : { type: 'adjust', delta: -1 };
    case 'left':
      return orientation === 'horizontal' ? { type: 'move', delta: -1 } : { type: 'adjust', delta: -1 };
    case 'right':
      return orientation === 'horizontal' ? { type: 'move', delta: 1 } : { type: 'adjust', delta: 1 };
  }
}

export interface MoveConfig {
  count: number;
  wrap: boolean;
  isDisabled?: (i: number) => boolean;
}

/** Next focusable index from `index` stepping by `delta`, skipping disabled items. */
export function moveIndex(index: number, delta: -1 | 1, cfg: MoveConfig): number {
  const { count, wrap, isDisabled } = cfg;
  if (count <= 0) return 0;
  let i = index;
  for (let step = 0; step < count; step++) {
    let n = i + delta;
    if (n < 0 || n >= count) {
      if (!wrap) return index;
      n = (n + count) % count;
    }
    i = n;
    if (!isDisabled?.(i)) return i;
  }
  return index;
}

/** Clamp an index into range and onto an enabled item. */
export function normalizeIndex(index: number, cfg: MoveConfig): number {
  const { count, isDisabled } = cfg;
  if (count <= 0) return 0;
  const i = Math.min(count - 1, Math.max(0, index));
  if (!isDisabled?.(i)) return i;
  const fwd = moveIndex(i, 1, { ...cfg, wrap: true });
  return fwd;
}
