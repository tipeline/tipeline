import { onMounted, onUnmounted, toValue, type MaybeRefOrGetter } from 'vue';

export interface KeyboardShortcut {
  /** KeyboardEvent.key to match, case-insensitively (e.g. 'j', 'Enter'). */
  key: string;
  /** Require Cmd (macOS) or Ctrl (other platforms). Exact match: absent means Cmd/Ctrl must NOT be held. */
  meta?: boolean;
  /** Require Shift. Exact match: absent means Shift must NOT be held. */
  shift?: boolean;
  handler: (e: KeyboardEvent) => void;
  /** Shortcut only fires while this is true. Defaults to always enabled. */
  enabled?: MaybeRefOrGetter<boolean>;
  /**
   * Skip while focus is on a text input/textarea/select/contenteditable.
   * Needed for letter shortcuts like Cmd+E or Ctrl+F, which are also native
   * cursor-movement bindings inside macOS text fields.
   */
  skipWhenEditable?: boolean;
  /**
   * Handle the key before the other shortcuts and keep them from seeing it.
   * For a dialog stacked on top of another one with the same shortcut.
   */
  exclusive?: boolean;
}

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

/**
 * Registers a set of window-level keydown shortcuts for the lifetime of the
 * calling component. Shortcuts are matched in order; the first match wins.
 */
export function useKeyboardShortcuts(shortcuts: KeyboardShortcut[]) {
  function onKeydown(e: KeyboardEvent, exclusive: boolean) {
    for (const shortcut of shortcuts) {
      if (!!shortcut.exclusive !== exclusive) continue;
      if (e.key.toLowerCase() !== shortcut.key.toLowerCase()) continue;
      if (!!shortcut.meta !== (e.metaKey || e.ctrlKey)) continue;
      if (!!shortcut.shift !== e.shiftKey) continue;
      if (shortcut.skipWhenEditable && isEditableTarget(e.target)) continue;
      if (shortcut.enabled !== undefined && !toValue(shortcut.enabled)) continue;

      e.preventDefault();
      if (exclusive) e.stopPropagation();
      shortcut.handler(e);
      return;
    }
  }

  // Exclusive shortcuts listen in the capture phase, which runs before every
  // ordinary (bubble-phase) listener, so stopping the event there hides it from them.
  const onBubble = (e: KeyboardEvent) => onKeydown(e, false);
  const onCapture = (e: KeyboardEvent) => onKeydown(e, true);
  const hasExclusive = shortcuts.some((s) => s.exclusive);

  onMounted(() => {
    window.addEventListener('keydown', onBubble);
    if (hasExclusive) window.addEventListener('keydown', onCapture, true);
  });
  onUnmounted(() => {
    window.removeEventListener('keydown', onBubble);
    if (hasExclusive) window.removeEventListener('keydown', onCapture, true);
  });
}
