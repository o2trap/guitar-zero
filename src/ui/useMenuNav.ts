/**
 * Unified menu navigation: arrow keys / WASD, Enter / Space to select,
 * Escape to go back, Gamepad (d-pad / left stick, A / B) and pointer.
 * Only one enabled menu should be mounted at a time.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { sfx } from '../audio/sfx';
import { subscribePad } from './gamepad';
import { intentToCommand, keyToIntent, moveIndex, normalizeIndex, type Intent, type Orientation } from './menuNav';

export interface MenuNavOptions {
  count: number;
  orientation?: Orientation;
  wrap?: boolean;
  initialIndex?: number;
  enabled?: boolean;
  isDisabled?: (i: number) => boolean;
  onSelect?: (i: number) => void;
  onBack?: () => void;
  /** Perpendicular axis (e.g. left/right on a vertical list) — sliders, pickers. */
  onAdjust?: (i: number, delta: -1 | 1) => void;
  /** Play navigation sounds (default true). */
  sounds?: boolean;
}

export interface MenuItemProps {
  ref: (el: HTMLElement | null) => void;
  tabIndex: number;
  'data-focused': boolean;
  'aria-disabled'?: boolean;
  onMouseEnter: () => void;
  onFocus: () => void;
  onClick: () => void;
}

const MENU_INTENTS: ReadonlySet<string> = new Set<Intent>(['up', 'down', 'left', 'right', 'confirm', 'back']);

function isTextField(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  if (t.isContentEditable) return true;
  if (t instanceof HTMLTextAreaElement) return true;
  return t instanceof HTMLInputElement && !['range', 'checkbox', 'radio', 'button', 'file'].includes(t.type);
}

export function useMenuNav(opts: MenuNavOptions) {
  const { count, wrap = true, initialIndex = 0, enabled = true } = opts;
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const [index, setIndexState] = useState(() => normalizeIndex(initialIndex, { count, wrap, isDisabled: opts.isDisabled }));
  const indexRef = useRef(index);
  indexRef.current = index;
  const els = useRef<(HTMLElement | null)[]>([]);
  const fromPointer = useRef(false);

  const setIndex = useCallback((i: number) => {
    indexRef.current = i;
    setIndexState(i);
  }, []);

  // Keep index valid when the list changes size.
  useEffect(() => {
    const n = normalizeIndex(indexRef.current, { count, wrap, isDisabled: optsRef.current.isDisabled });
    if (n !== indexRef.current) setIndex(n);
  }, [count, wrap, setIndex]);

  // Move DOM focus with the logical index (keeps the focus ring + screen readers in sync).
  useEffect(() => {
    if (!enabled) return;
    const el = els.current[index];
    if (el && document.activeElement !== el) {
      el.focus({ preventScroll: fromPointer.current });
    }
    fromPointer.current = false;
  }, [index, enabled]);

  const handle = useCallback(
    (intent: Intent): boolean => {
      const o = optsRef.current;
      const cmd = intentToCommand(intent, o.orientation ?? 'vertical');
      const cur = indexRef.current;
      switch (cmd.type) {
        case 'move': {
          const n = moveIndex(cur, cmd.delta, { count: o.count, wrap: o.wrap ?? true, isDisabled: o.isDisabled });
          if (n !== cur) {
            setIndex(n);
            if (o.sounds !== false) sfx.play('click');
          }
          return true;
        }
        case 'adjust':
          if (o.onAdjust && !o.isDisabled?.(cur)) {
            o.onAdjust(cur, cmd.delta);
            return true;
          }
          return false;
        case 'select':
          if (o.isDisabled?.(cur)) {
            if (o.sounds !== false) sfx.play('miss', 0.4);
            return true;
          }
          if (o.onSelect) {
            if (o.sounds !== false) sfx.play('select');
            o.onSelect(cur);
            return true;
          }
          return false;
        case 'back':
          if (o.onBack) {
            if (o.sounds !== false) sfx.play('back');
            o.onBack();
            return true;
          }
          return false;
      }
    },
    [setIndex],
  );

  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      if (isTextField(e.target)) return;
      const intent = keyToIntent(e.key, e.code);
      if (!intent) return;
      if (intent === 'confirm' && e.repeat) {
        e.preventDefault();
        return;
      }
      if (handle(intent)) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    const unsub = subscribePad((i) => {
      if (MENU_INTENTS.has(i)) handle(i as Intent);
    });
    return () => {
      window.removeEventListener('keydown', onKey);
      unsub();
    };
  }, [enabled, handle]);

  const itemProps = useCallback(
    (i: number): MenuItemProps => {
      const disabled = optsRef.current.isDisabled?.(i) ?? false;
      return {
        ref: (el) => {
          els.current[i] = el;
        },
        tabIndex: i === index ? 0 : -1,
        'data-focused': i === index,
        ...(disabled ? { 'aria-disabled': true } : {}),
        onMouseEnter: () => {
          if (!disabled && indexRef.current !== i) {
            fromPointer.current = true;
            setIndex(i);
          }
        },
        onFocus: () => {
          if (indexRef.current !== i) setIndex(i);
        },
        onClick: () => {
          if (indexRef.current !== i) setIndex(i);
          handle('confirm');
        },
      };
    },
    [index, handle, setIndex],
  );

  return { index, setIndex, itemProps };
}
