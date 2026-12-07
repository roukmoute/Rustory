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
