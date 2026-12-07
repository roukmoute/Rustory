import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";

import {
  isDeleteShortcut,
  isSelectAllShortcut,
  itemMoveOfKey,
  itemReached,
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
   *  selection (`toggle`). `replace` on the item that is already the only
   *  one selected must change nothing: an arrow that lands on it asks for
   *  just that. Absent: the collection takes no selection gesture, and no
   *  shortcut is armed. */
  onSelectOne?: (id: string, mode: "replace" | "toggle") => void;
  /** Several items at once: `replace` makes them the selection, `add` adds
   *  them to it. Absent: a range falls back to nothing, Ctrl+A is not
   *  armed. */
  onSelectMany?: (ids: readonly string[], mode: "replace" | "add") => void;
  /** Empty the selection. Absent: Escape is not armed. */
  onClear?: () => void;
  /** Ask to delete what is selected: its owner confirms before anything
   *  goes. Absent — nothing can be deleted, or not now: Delete is not
   *  armed. */
  onDelete?: () => void;
  /** What finds, inside the element that holds the items, the part of each
   *  item that takes the focus: one per item, in the order of `order`.
   *  Absent: the arrows are left to the page. */
  itemSelector?: string;
}

export interface CollectionSelection {
  /** The ONE function the items call with what their gesture asked for. */
  select: (id: string, mode: ItemSelectionMode) => void;
  /** For the element that holds the items: the arrows, Home and End, and
   *  the focus that stays among the items when one of them goes. */
  listProps: {
    ref: (node: HTMLElement | null) => void;
    onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
    onKeyUp: (event: React.KeyboardEvent<HTMLElement>) => void;
    onFocus: (event: React.FocusEvent<HTMLElement>) => void;
    onBlur: (event: React.FocusEvent<HTMLElement>) => void;
  };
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

/** An item the keyboard reached stops saying so when the focus goes on. */
function forgetReached(event: Event): void {
  const item = event.currentTarget as HTMLElement;
  // The WINDOW lost the focus, not the item: the keyboard is still there.
  if (document.activeElement === item) return;
  delete item.dataset.reachedByKeyboard;
  item.removeEventListener("blur", forgetReached);
}

/**
 * Give the focus to an item the keyboard has reached, and show the whole of
 * it — its card, not only the part that takes the focus. The page is
 * scrolled once it has taken the shape the move gives it: the first
 * selection brings a bar of actions over the bottom of the page, and the
 * card must stop clear of it (its scroll margins say by how much).
 *
 * The item says the keyboard brought the focus there
 * (`data-reached-by-keyboard`, while it keeps the focus), and its ring is
 * drawn on that: a browser that last saw a click keeps a focus moved by a
 * script invisible, and the user would not see where the arrows took them.
 */
function reach(item: HTMLElement): void {
  item.dataset.reachedByKeyboard = "";
  item.addEventListener("blur", forgetReached);
  item.focus();
  requestAnimationFrame(() => {
    if (!item.isConnected) return;
    (item.closest("li") ?? item).scrollIntoView({
      block: "nearest",
      inline: "nearest",
    });
  });
}

/**
 * The selection of a collection, driven the way a file manager's is.
 *
 * `select` is the ONE function its items call with what their gesture asked
 * for (see `collection-selection.ts`). A range runs from the ANCHOR — the
 * last item picked alone, added or taken back — to the item of the gesture,
 * along the order shown; picking a range does not move the anchor, so a
 * second Shift+click re-draws the range from the same place. Without an
 * anchor still shown, a range gesture picks its item alone and makes it the
 * anchor.
 *
 * `listProps` go on the element that holds the items. With the focus on an
 * item, an arrow (or Home, End) moves it to a neighbour, never further than
 * the first or the last:
 *
 * - alone, the item reached becomes the selection;
 * - with Shift, the range runs from the anchor up to it — from the item
 *   the focus left when no anchor is shown; with Ctrl+Shift it is added;
 * - with Ctrl, the focus moves and the selection stays.
 *
 * While an arrow is HELD the focus alone runs along, and the selection
 * joins it when the key is released: what a single selection sets off — a
 * comparison with the device, a panel — is not asked for at every item
 * passed.
 *
 * When the item that last had the focus goes away — deleted — and nothing
 * else holds the focus, the item that takes its place gets it: the arrows
 * keep answering. Nothing is selected by that. A list that only went away
 * to be read again gives the focus back to the same item when it returns.
 *
 * While the collection takes selections it also listens for three keys,
 * wherever the focus is — except while the user types in a field, or while
 * a dialog or a menu is open above it:
 *
 * - Ctrl+A (Cmd+A on macOS): every item shown;
 * - Escape: nothing selected;
 * - Delete (Cmd+Backspace on macOS): `onDelete`, for what is selected.
 */
export function useCollectionSelection(
  options: CollectionSelectionOptions,
): CollectionSelection {
  const anchorRef = useRef<string | null>(null);
  // The item a held arrow has reached and that is not selected yet.
  const pendingRef = useRef<string | null>(null);
  // The element that holds the items, while there is one — and the element
  // that holds IT, which stays while a list is away to be read again.
  const listRef = useRef<HTMLElement | null>(null);
  const homeRef = useRef<HTMLElement | null>(null);
  const attachList = useCallback((node: HTMLElement | null): void => {
    listRef.current = node;
    if (node !== null) homeRef.current = node.parentElement;
  }, []);
  // The item that last had the focus: which one, and where it stood among
  // the others.
  const focusedRef = useRef<{
    item: HTMLElement;
    id: string | undefined;
    index: number;
  } | null>(null);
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

  /** Give the selection to the item a held arrow stopped on. */
  const settle = useCallback((): void => {
    const id = pendingRef.current;
    if (id === null) return;
    pendingRef.current = null;
    if (optionsRef.current.order.includes(id)) select(id, "replace");
  }, [select]);

  const onListKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLElement>): void => {
      if (event.defaultPrevented) return;
      // Alt + an arrow is another gesture — it carries a story along the
      // device's wheel — and Cmd + an arrow is the system's.
      if (event.altKey || event.metaKey) return;
      const move = itemMoveOfKey(event.key);
      if (move === null) return;
      const { order, itemSelector, onSelectOne } = optionsRef.current;
      if (itemSelector === undefined) return;
      const items = Array.from(
        event.currentTarget.querySelectorAll<HTMLElement>(itemSelector),
      );
      const from = items.indexOf(event.target as HTMLElement);
      // Pressed on a control INSIDE an item — its menu, a button: the key
      // is that control's. And a list that does not show one item per id
      // cannot say which id an item is: nothing is moved, nothing selected.
      if (from === -1 || items.length !== order.length) return;
      // From here the key is the collection's: the page does not scroll
      // under it, even when there is nowhere further to go.
      event.preventDefault();
      const reached = itemReached(
        items.map((item) => item.getBoundingClientRect()),
        from,
        move,
      );
      const target = items[reached];
      if (target !== undefined) reach(target);
      const id = order[reached];
      if (id === undefined || onSelectOne === undefined) return;
      if (event.shiftKey) {
        // The range starts where the selection stands: on the item a held
        // arrow was on, else on the anchor — and, when none is shown, on
        // the item the focus has just left.
        const start = pendingRef.current ?? anchorRef.current;
        pendingRef.current = null;
        anchorRef.current =
          start !== null && order.includes(start)
            ? start
            : (order[from] ?? null);
        select(id, event.ctrlKey ? "addRange" : "range");
        return;
      }
      // Ctrl: the focus moves, what is selected stays.
      if (event.ctrlKey) return;
      if (event.repeat) {
        pendingRef.current = id;
        return;
      }
      pendingRef.current = null;
      select(id, "replace");
    },
    [select],
  );

  const onListFocus = useCallback(
    (event: React.FocusEvent<HTMLElement>): void => {
      const { order, itemSelector } = optionsRef.current;
      if (itemSelector === undefined) return;
      const item = event.target as HTMLElement;
      const index = Array.from(
        event.currentTarget.querySelectorAll<HTMLElement>(itemSelector),
      ).indexOf(item);
      // A control inside an item took the focus: the last ITEM that had
      // it is still the place to come back to.
      if (index !== -1) focusedRef.current = { item, id: order[index], index };
    },
    [],
  );

  // After every render: the item that had the focus may just have gone.
  useLayoutEffect(() => {
    const last = focusedRef.current;
    if (last === null || last.item.isConnected) return;
    // Something else holds the focus — a field, a button, a dialog: it
    // keeps it, and the place is forgotten. What holds it AROUND the list
    // — the page itself, a region that took it for want of anything
    // better — holds it for nobody in particular.
    const active = document.activeElement;
    if (active !== null && !active.contains(homeRef.current)) {
      focusedRef.current = null;
      return;
    }
    const { order, itemSelector } = optionsRef.current;
    const items =
      itemSelector === undefined
        ? []
        : Array.from(
            listRef.current?.querySelectorAll<HTMLElement>(itemSelector) ?? [],
          );
    // No item for now — the list may only be read again: the place is kept
    // for when items are back.
    if (items.length === 0) return;
    focusedRef.current = null;
    // The same item when it is still shown, else the one in its place.
    const same = last.id === undefined ? -1 : order.indexOf(last.id);
    const heir =
      items[same !== -1 ? same : Math.min(last.index, items.length - 1)];
    if (heir !== undefined) reach(heir);
  });

  const onListBlur = useCallback(
    (event: React.FocusEvent<HTMLElement>): void => {
      // The focus left the items altogether while an arrow was held: the
      // key will not be released here.
      if (!event.currentTarget.contains(event.relatedTarget)) settle();
    },
    [settle],
  );

  const armed =
    options.onSelectOne !== undefined &&
    (options.onSelectMany !== undefined ||
      options.onClear !== undefined ||
      options.onDelete !== undefined);
  useEffect(() => {
    if (!armed) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.repeat) return;
      const { order, selectedCount, onSelectMany, onClear, onDelete } =
        optionsRef.current;
      if (isDeleteShortcut(event)) {
        if (onDelete === undefined || selectedCount === 0) return;
        // A held arrow has not handed the selection over yet: what is
        // selected is not what the focus shows, and nothing is deleted on
        // that.
        if (pendingRef.current !== null) return;
        if (isTypingTarget(event.target) || isOverlayOpen()) return;
        event.preventDefault();
        onDelete();
        return;
      }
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
        pendingRef.current = null;
        onClear();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [armed]);

  return useMemo(
    () => ({
      select,
      listProps: {
        ref: attachList,
        onKeyDown: onListKeyDown,
        onKeyUp: settle,
        onFocus: onListFocus,
        onBlur: onListBlur,
      },
    }),
    [select, attachList, onListKeyDown, settle, onListFocus, onListBlur],
  );
}
