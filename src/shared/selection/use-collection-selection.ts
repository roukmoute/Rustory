import { useCallback, useEffect, useRef } from "react";

import {
  isSelectAllShortcut,
  rangeBetween,
  type ItemSelectionMode,
} from "./collection-selection";

export interface CollectionSelectionOptions {
  /** The ids of the items the collection SHOWS, in the order it shows
   *  them: a range runs along this order, and "everything" is this list —
   *  what a search hides is never selected behind the user's back. */
  order: readonly string[];
  /** How many items are selected: Escape has nothing to do without any. */
  selectedCount: number;
  /** One item alone (`replace`), or added to / taken back from the
   *  selection (`toggle`). Absent: the collection takes no selection
   *  gesture, and no shortcut is armed. */
  onSelectOne?: (id: string, mode: "replace" | "toggle") => void;
  /** Several items at once: `replace` makes them the selection, `add` adds
   *  them to it. Absent: a range falls back to nothing, Ctrl+A is not
   *  armed. */
  onSelectMany?: (ids: readonly string[], mode: "replace" | "add") => void;
  /** Empty the selection. Absent: Escape is not armed. */
  onClear?: () => void;
}

/** True while the user is typing somewhere: Ctrl+A is then theirs to select
 *  their text with, and Escape is not ours either. */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT"
  );
}

/** True while something sits above the collection — a dialog, a menu: the
 *  keys belong to it, and what is behind must not change under it. */
function isOverlayOpen(): boolean {
  return document.querySelector('dialog[open], [role="menu"]') !== null;
}

/**
 * The selection of a collection, driven the way a file manager's is.
 *
 * Returns the ONE function its items call with what their gesture asked for
 * (see `collection-selection.ts`). A range runs from the ANCHOR — the last
 * item picked alone, added or taken back — to the item of the gesture, along
 * the order shown; picking a range does not move the anchor, so a second
 * Shift+click re-draws the range from the same place. Without an anchor
 * still shown, a range gesture picks its item alone and makes it the anchor.
 *
 * While the collection takes selections it also listens for two keys,
 * wherever the focus is — except while the user types in a field, or while
 * a dialog or a menu is open above it:
 *
 * - Ctrl+A (Cmd+A on macOS): every item shown;
 * - Escape: nothing selected.
 */
export function useCollectionSelection(
  options: CollectionSelectionOptions,
): (id: string, mode: ItemSelectionMode) => void {
  const anchorRef = useRef<string | null>(null);
  // The listener below is subscribed once and reads the latest options.
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const select = useCallback((id: string, mode: ItemSelectionMode): void => {
    const { order, onSelectOne, onSelectMany } = optionsRef.current;
    if (mode === "replace" || mode === "toggle") {
      anchorRef.current = id;
      onSelectOne?.(id, mode);
      return;
    }
    if (onSelectMany === undefined) return;
    const adding = mode === "addRange" ? "add" : "replace";
    const anchor = anchorRef.current;
    const range = anchor === null ? null : rangeBetween(order, anchor, id);
    if (range === null) {
      // Nothing to draw a range from: the item alone, and from here on the
      // place the next range starts at.
      anchorRef.current = id;
      onSelectMany([id], adding);
      return;
    }
    onSelectMany(range, adding);
  }, []);

  const armed =
    options.onSelectOne !== undefined &&
    (options.onSelectMany !== undefined || options.onClear !== undefined);
  useEffect(() => {
    if (!armed) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.repeat) return;
      const { order, selectedCount, onSelectMany, onClear } =
        optionsRef.current;
      if (isSelectAllShortcut(event)) {
        if (onSelectMany === undefined || order.length === 0) return;
        if (isTypingTarget(event.target) || isOverlayOpen()) return;
        // Never the browser's own "select all": it would paint the whole
        // page as selected text.
        event.preventDefault();
        onSelectMany(order, "replace");
        return;
      }
      if (event.key === "Escape") {
        if (onClear === undefined || selectedCount === 0) return;
        if (isTypingTarget(event.target) || isOverlayOpen()) return;
        event.preventDefault();
        anchorRef.current = null;
        onClear();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [armed]);

  return select;
}
