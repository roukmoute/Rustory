/**
 * The selection gestures of a collection of items, as a file manager
 * teaches them — pure rules, shared by every collection that lets several
 * of its items be picked (the library's stories, the drafts, the stories of
 * the device).
 *
 * | Gesture | What it asks for |
 * | --- | --- |
 * | click | this item alone (`plain`) |
 * | Ctrl / Cmd + click | add this item, or take it back (`toggle`) |
 * | Shift + click, Alt + click | every item from the last one picked to this one (`range`) |
 * | Ctrl / Cmd + Shift (or Alt) + click | that range ADDED to what is selected (`addRange`) |
 *
 * Shift is the key file managers use for a range. Alt asks for the same:
 * it is the key some people reach for, and it clashes with nothing here.
 *
 * And from the keyboard, with the focus on an item:
 *
 * | Key | What it asks for |
 * | --- | --- |
 * | an arrow, Home, End | the focus on the neighbouring item, the first, the last |
 * | Shift + one of them | the same, and the range extended up to that item |
 * | Delete (Cmd + Backspace on macOS) | the selection deleted — after its owner's confirmation |
 */

/** How ONE gesture on ONE item changes the selection of its collection. */
export type ItemSelectionMode = "replace" | "toggle" | "range" | "addRange";

/** What the modifier keys held during a click ask for. `plain` is left to
 *  the item: a click on what is already selected has rules of its own. */
export type ClickSelectionIntent = "plain" | "toggle" | "range" | "addRange";

/** The modifier keys of a pointer or keyboard event. */
export interface SelectionModifiers {
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}

export function selectionIntentOfClick(
  modifiers: SelectionModifiers,
): ClickSelectionIntent {
  const adding = modifiers.ctrlKey || modifiers.metaKey;
  if (modifiers.shiftKey || modifiers.altKey) {
    return adding ? "addRange" : "range";
  }
  return adding ? "toggle" : "plain";
}

/**
 * The ids from `anchor` to `target`, both included, in the order the
 * collection SHOWS them — whichever of the two comes first. `null` when
 * either is not shown: there is no range to speak of.
 */
export function rangeBetween(
  order: readonly string[],
  anchor: string,
  target: string,
): string[] | null {
  const from = order.indexOf(anchor);
  const to = order.indexOf(target);
  if (from === -1 || to === -1) return null;
  return order.slice(Math.min(from, to), Math.max(from, to) + 1);
}

/** True for the "select everything" shortcut: Ctrl+A, or Cmd+A on macOS —
 *  and nothing else held. */
export function isSelectAllShortcut(event: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): boolean {
  return (
    (event.ctrlKey || event.metaKey) &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === "a"
  );
}

/** True for the "delete what is selected" shortcut: Delete alone, or
 *  Cmd+Backspace as macOS has it — a laptop keyboard there has no Delete. */
export function isDeleteShortcut(event: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): boolean {
  if (event.ctrlKey || event.altKey || event.shiftKey) return false;
  if (event.key === "Delete") return !event.metaKey;
  return event.key === "Backspace" && event.metaKey;
}

/** Where a key moves the focus to, among the items of a collection. */
export type ItemMove = "previous" | "next" | "up" | "down" | "first" | "last";

/** The move a key asks for — `null` for every key that is no move. */
export function itemMoveOfKey(key: string): ItemMove | null {
  switch (key) {
    case "ArrowLeft":
      return "previous";
    case "ArrowRight":
      return "next";
    case "ArrowUp":
      return "up";
    case "ArrowDown":
      return "down";
    case "Home":
      return "first";
    case "End":
      return "last";
    default:
      return null;
  }
}

/** Where an item sits on the screen: what a layout says of it. */
export interface ItemBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * The index of the item a move reaches from the item at `from`, the items
 * being laid out as `boxes` (in the order shown) — cards wrapping on
 * several rows, or one row per item.
 *
 * `previous` / `next` follow the order shown, across the rows. `up` /
 * `down` go to the nearest row above / below and, in it, to the item whose
 * middle is closest to this one's — the last row may be shorter. A move
 * that has nowhere to go stays where it is: the focus never wraps around.
 */
export function itemReached(
  boxes: readonly ItemBox[],
  from: number,
  move: ItemMove,
): number {
  const here = boxes[from];
  if (here === undefined) return from;
  switch (move) {
    case "previous":
      return Math.max(0, from - 1);
    case "next":
      return Math.min(boxes.length - 1, from + 1);
    case "first":
      return 0;
    case "last":
      return boxes.length - 1;
    case "up":
    case "down": {
      // A row is told by where its items start: two items of one row may
      // differ by a pixel, never by half an item.
      const slack = here.height / 2;
      const beyond = (box: ItemBox): boolean =>
        move === "down" ? box.top > here.top + slack : box.top < here.top - slack;
      let rowTop: number | null = null;
      for (const box of boxes) {
        if (!beyond(box)) continue;
        if (
          rowTop === null ||
          (move === "down" ? box.top < rowTop : box.top > rowTop)
        ) {
          rowTop = box.top;
        }
      }
      if (rowTop === null) return from;
      const middle = here.left + here.width / 2;
      let reached = from;
      let nearest = Number.POSITIVE_INFINITY;
      boxes.forEach((box, index) => {
        if (Math.abs(box.top - rowTop) > slack) return;
        const distance = Math.abs(box.left + box.width / 2 - middle);
        if (distance < nearest) {
          nearest = distance;
          reached = index;
        }
      });
      return reached;
    }
  }
}
