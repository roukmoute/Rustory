import { act, fireEvent, render, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ItemBox } from "./collection-selection";
import {
  useCollectionSelection,
  type CollectionSelectionOptions,
} from "./use-collection-selection";

const ORDER = ["a", "b", "c", "d", "e"];

function setup(over: Partial<CollectionSelectionOptions> = {}) {
  const onSelectOne = vi.fn();
  const onSelectMany = vi.fn();
  const onClear = vi.fn();
  const initialProps: CollectionSelectionOptions = {
    order: ORDER,
    selectedCount: 0,
    onSelectOne,
    onSelectMany,
    onClear,
    ...over,
  };
  const hook = renderHook(
    (props: CollectionSelectionOptions) => useCollectionSelection(props),
    { initialProps },
  );
  return { ...hook, onSelectOne, onSelectMany, onClear, initialProps };
}

function press(init: KeyboardEventInit, target: EventTarget = window): boolean {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  act(() => {
    target.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

/** A collection on the screen: one focusable item per id, each with a
 *  control of its own inside, the way a card carries its menu. `away`
 *  takes the list off the screen, as while it is read again; `unshown`
 *  names an id the list says it has and does not show. */
function Items({
  away = false,
  unshown,
  ...options
}: CollectionSelectionOptions & {
  away?: boolean;
  unshown?: string;
}): React.JSX.Element {
  const selection = useCollectionSelection({
    itemSelector: ".item",
    ...options,
  });
  return (
    <>
      <section tabIndex={-1} aria-label="histoires">
        {away ? (
          <p>Lecture…</p>
        ) : (
          <ul {...selection.listProps}>
            {options.order
              .filter((id) => id !== unshown)
              .map((id) => (
              <li key={id} data-card={id}>
                <div className="item" role="button" tabIndex={0} data-id={id}>
                  {id}
                  <button type="button">menu {id}</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      <button type="button">ailleurs</button>
    </>
  );
}

function show(over: Partial<CollectionSelectionOptions> = {}) {
  const onSelectOne = vi.fn();
  const onSelectMany = vi.fn();
  const onClear = vi.fn();
  const onDelete = vi.fn();
  const props: CollectionSelectionOptions = {
    order: ORDER,
    selectedCount: 0,
    onSelectOne,
    onSelectMany,
    onClear,
    onDelete,
    ...over,
  };
  const view = render(<Items {...props} />);
  const item = (id: string): HTMLElement =>
    view.container.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
  /** The focus on an item, then a key pressed there. */
  const key = (id: string, init: KeyboardEventInit): boolean => {
    act(() => item(id).focus());
    return press(init, item(id));
  };
  const focused = (): string | undefined =>
    (document.activeElement as HTMLElement | null)?.dataset.id;
  return {
    ...view,
    props,
    item,
    key,
    focused,
    onSelectOne,
    onSelectMany,
    onClear,
    onDelete,
  };
}

/** Lay the items out as cards wrapping on rows of `columns`. */
function layOutAsGrid(columns: number): void {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement): DOMRect {
      const index = ORDER.indexOf(this.dataset.id ?? "");
      const box: ItemBox = {
        left: (index % columns) * 220,
        top: Math.floor(index / columns) * 320,
        width: 200,
        height: 300,
      };
      return box as DOMRect;
    },
  );
}

describe("useCollectionSelection — gestures on an item", () => {
  it("hands a single pick over as it is", () => {
    const { result, onSelectOne, onSelectMany } = setup();
    act(() => result.current.select("b", "replace"));
    act(() => result.current.select("d", "toggle"));
    expect(onSelectOne.mock.calls).toEqual([
      ["b", "replace"],
      ["d", "toggle"],
    ]);
    expect(onSelectMany).not.toHaveBeenCalled();
  });

  it("draws a range from the last item picked to the item of the gesture, in the order shown", () => {
    const { result, onSelectMany } = setup();
    act(() => result.current.select("b", "replace"));
    act(() => result.current.select("d", "range"));
    expect(onSelectMany).toHaveBeenLastCalledWith(["b", "c", "d"], "replace");
  });

  it("draws the range backwards just as well", () => {
    const { result, onSelectMany } = setup();
    act(() => result.current.select("d", "replace"));
    act(() => result.current.select("a", "range"));
    expect(onSelectMany).toHaveBeenLastCalledWith(
      ["a", "b", "c", "d"],
      "replace",
    );
  });

  it("keeps its anchor through a range: the next one starts from the same place", () => {
    const { result, onSelectMany } = setup();
    act(() => result.current.select("c", "replace"));
    act(() => result.current.select("e", "range"));
    act(() => result.current.select("a", "range"));
    expect(onSelectMany.mock.calls).toEqual([
      [["c", "d", "e"], "replace"],
      [["a", "b", "c"], "replace"],
    ]);
  });

  it("takes an item added or taken back as the new anchor", () => {
    const { result, onSelectMany } = setup();
    act(() => result.current.select("a", "replace"));
    act(() => result.current.select("d", "toggle"));
    act(() => result.current.select("e", "range"));
    expect(onSelectMany).toHaveBeenLastCalledWith(["d", "e"], "replace");
  });

  it("adds the range to the selection when asked to", () => {
    const { result, onSelectMany } = setup();
    act(() => result.current.select("b", "replace"));
    act(() => result.current.select("c", "addRange"));
    expect(onSelectMany).toHaveBeenLastCalledWith(["b", "c"], "add");
  });

  it("picks the item alone when nothing was picked before, and ranges from it afterwards", () => {
    const { result, onSelectOne, onSelectMany } = setup();
    act(() => result.current.select("c", "range"));
    expect(onSelectMany).toHaveBeenLastCalledWith(["c"], "replace");
    expect(onSelectOne).not.toHaveBeenCalled();
    act(() => result.current.select("e", "range"));
    expect(onSelectMany).toHaveBeenLastCalledWith(["c", "d", "e"], "replace");
  });

  it("picks the item alone when the anchor is no longer shown", () => {
    const { result, rerender, onSelectMany, initialProps } = setup();
    act(() => result.current.select("a", "replace"));
    // A search now hides the anchor.
    rerender({ ...initialProps, order: ["c", "d", "e"] });
    act(() => result.current.select("e", "range"));
    expect(onSelectMany).toHaveBeenLastCalledWith(["e"], "replace");
    // …and that item is where the next range starts.
    act(() => result.current.select("c", "range"));
    expect(onSelectMany).toHaveBeenLastCalledWith(["c", "d", "e"], "replace");
  });

  it("runs a range along what is shown NOW, never over what a search hides", () => {
    const { result, rerender, onSelectMany, initialProps } = setup();
    act(() => result.current.select("a", "replace"));
    rerender({ ...initialProps, order: ["a", "c", "e"] });
    act(() => result.current.select("e", "range"));
    expect(onSelectMany).toHaveBeenLastCalledWith(["a", "c", "e"], "replace");
  });

  it("does nothing with a range when several items cannot be picked at once", () => {
    const { result, onSelectOne } = setup({ onSelectMany: undefined });
    act(() => result.current.select("a", "replace"));
    act(() => result.current.select("c", "range"));
    expect(onSelectOne.mock.calls).toEqual([["a", "replace"]]);
  });
});

describe("useCollectionSelection — keys", () => {
  it("selects every item shown on Ctrl+A and on Cmd+A, instead of the page's text", () => {
    const { onSelectMany } = setup();
    expect(press({ key: "a", ctrlKey: true })).toBe(true);
    expect(onSelectMany).toHaveBeenLastCalledWith(ORDER, "replace");
    expect(press({ key: "a", metaKey: true })).toBe(true);
    expect(onSelectMany).toHaveBeenCalledTimes(2);
  });

  it("selects only what is shown", () => {
    const { rerender, onSelectMany, initialProps } = setup();
    rerender({ ...initialProps, order: ["b", "d"] });
    press({ key: "a", ctrlKey: true });
    expect(onSelectMany).toHaveBeenLastCalledWith(["b", "d"], "replace");
  });

  it("leaves Ctrl+A alone when there is nothing to select", () => {
    const { onSelectMany } = setup({ order: [] });
    expect(press({ key: "a", ctrlKey: true })).toBe(false);
    expect(onSelectMany).not.toHaveBeenCalled();
  });

  it("empties the selection on Escape, and only when there is one", () => {
    const { rerender, onClear, initialProps } = setup();
    expect(press({ key: "Escape" })).toBe(false);
    expect(onClear).not.toHaveBeenCalled();
    rerender({ ...initialProps, selectedCount: 2 });
    expect(press({ key: "Escape" })).toBe(true);
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("forgets its anchor when the selection is emptied by Escape", () => {
    const { result, rerender, onSelectMany, initialProps } = setup();
    act(() => result.current.select("a", "replace"));
    rerender({ ...initialProps, selectedCount: 1 });
    press({ key: "Escape" });
    act(() => result.current.select("c", "range"));
    expect(onSelectMany).toHaveBeenLastCalledWith(["c"], "replace");
  });

  it("leaves both keys to a field the user is typing in", () => {
    const { onSelectMany, onClear } = setup({ selectedCount: 3 });
    const { getByRole } = render(<input aria-label="Chercher" />);
    const field = getByRole("textbox");
    expect(press({ key: "a", ctrlKey: true }, field)).toBe(false);
    expect(press({ key: "Escape" }, field)).toBe(false);
    expect(onSelectMany).not.toHaveBeenCalled();
    expect(onClear).not.toHaveBeenCalled();
  });

  it("leaves both keys alone while a dialog or a menu is open above the collection", () => {
    const { onSelectMany, onClear } = setup({ selectedCount: 3 });
    const dialog = document.createElement("dialog");
    dialog.setAttribute("open", "");
    document.body.append(dialog);
    expect(press({ key: "a", ctrlKey: true })).toBe(false);
    expect(press({ key: "Escape" })).toBe(false);
    dialog.remove();
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    document.body.append(menu);
    expect(press({ key: "a", ctrlKey: true })).toBe(false);
    expect(press({ key: "Escape" })).toBe(false);
    expect(onSelectMany).not.toHaveBeenCalled();
    expect(onClear).not.toHaveBeenCalled();
    menu.remove();
    // Nothing above it any more: the keys are the collection's again.
    press({ key: "a", ctrlKey: true });
    expect(onSelectMany).toHaveBeenCalledTimes(1);
  });

  it("leaves a key another handler already took", () => {
    const { onClear } = setup({ selectedCount: 3 });
    const { getByRole } = render(
      <button onKeyDown={(event) => event.preventDefault()}>Glisser</button>,
    );
    fireEvent.keyDown(getByRole("button"), { key: "Escape" });
    expect(onClear).not.toHaveBeenCalled();
  });

  it("ignores a key held down, and other keys", () => {
    const { onSelectMany, onClear } = setup({ selectedCount: 3 });
    press({ key: "a", ctrlKey: true, repeat: true });
    press({ key: "a" });
    press({ key: "a", ctrlKey: true, shiftKey: true });
    press({ key: "Enter" });
    expect(onSelectMany).not.toHaveBeenCalled();
    expect(onClear).not.toHaveBeenCalled();
  });

  it("arms no key for a collection that takes no selection", () => {
    const { onSelectMany, onClear } = setup({
      onSelectOne: undefined,
      selectedCount: 3,
    });
    expect(press({ key: "a", ctrlKey: true })).toBe(false);
    expect(press({ key: "Escape" })).toBe(false);
    expect(onSelectMany).not.toHaveBeenCalled();
    expect(onClear).not.toHaveBeenCalled();
  });

  it("stops listening when the collection goes away", () => {
    const { unmount, onSelectMany } = setup();
    unmount();
    expect(press({ key: "a", ctrlKey: true })).toBe(false);
    expect(onSelectMany).not.toHaveBeenCalled();
  });
});

describe("useCollectionSelection — arrows between the items", () => {
  it("moves the focus to the next item and makes it the selection, instead of scrolling the page", () => {
    const { key, focused, onSelectOne, onSelectMany } = show();
    expect(key("b", { key: "ArrowRight" })).toBe(true);
    expect(focused()).toBe("c");
    expect(onSelectOne.mock.calls).toEqual([["c", "replace"]]);
    expect(key("c", { key: "ArrowLeft" })).toBe(true);
    expect(focused()).toBe("b");
    expect(onSelectOne).toHaveBeenLastCalledWith("b", "replace");
    expect(onSelectMany).not.toHaveBeenCalled();
  });

  it("stays on the first and on the last item, which become the selection", () => {
    const { key, focused, onSelectOne } = show();
    expect(key("a", { key: "ArrowLeft" })).toBe(true);
    expect(focused()).toBe("a");
    expect(onSelectOne).toHaveBeenLastCalledWith("a", "replace");
    expect(key("e", { key: "ArrowRight" })).toBe(true);
    expect(focused()).toBe("e");
    expect(onSelectOne).toHaveBeenLastCalledWith("e", "replace");
  });

  it("goes to the item below and above, as the items are laid out", () => {
    layOutAsGrid(3);
    // Rows: a b c / d e
    const { key, focused, onSelectOne } = show();
    key("b", { key: "ArrowDown" });
    expect(focused()).toBe("e");
    expect(onSelectOne).toHaveBeenLastCalledWith("e", "replace");
    key("e", { key: "ArrowUp" });
    expect(focused()).toBe("b");
    // No third item on the second row: the nearest one.
    key("c", { key: "ArrowDown" });
    expect(focused()).toBe("e");
    // Nothing under the last row.
    key("d", { key: "ArrowDown" });
    expect(focused()).toBe("d");
  });

  it("jumps to the first and to the last item", () => {
    const { key, focused, onSelectOne } = show();
    key("c", { key: "End" });
    expect(focused()).toBe("e");
    expect(onSelectOne).toHaveBeenLastCalledWith("e", "replace");
    key("e", { key: "Home" });
    expect(focused()).toBe("a");
    expect(onSelectOne).toHaveBeenLastCalledWith("a", "replace");
  });

  it("extends the range from the last item picked with Shift, and takes it back the same way", () => {
    const { key, focused, onSelectOne, onSelectMany } = show();
    key("a", { key: "ArrowRight" });
    expect(onSelectOne.mock.calls).toEqual([["b", "replace"]]);
    key("b", { key: "ArrowRight", shiftKey: true });
    expect(onSelectMany).toHaveBeenLastCalledWith(["b", "c"], "replace");
    key("c", { key: "ArrowRight", shiftKey: true });
    expect(onSelectMany).toHaveBeenLastCalledWith(["b", "c", "d"], "replace");
    key("d", { key: "ArrowLeft", shiftKey: true });
    expect(onSelectMany).toHaveBeenLastCalledWith(["b", "c"], "replace");
    expect(focused()).toBe("c");
    // Past the anchor, the range runs the other way.
    key("c", { key: "Home", shiftKey: true });
    expect(onSelectMany).toHaveBeenLastCalledWith(["a", "b"], "replace");
    expect(onSelectOne).toHaveBeenCalledTimes(1);
  });

  it("starts the range on the item the focus leaves when nothing was picked", () => {
    const { key, onSelectMany } = show();
    key("c", { key: "ArrowRight", shiftKey: true });
    expect(onSelectMany).toHaveBeenLastCalledWith(["c", "d"], "replace");
    // …and that item stays where the range starts.
    key("d", { key: "ArrowRight", shiftKey: true });
    expect(onSelectMany).toHaveBeenLastCalledWith(["c", "d", "e"], "replace");
  });

  it("starts the range on the item the focus leaves when the one picked is no longer shown", () => {
    const { rerender, props, item, onSelectMany } = show();
    act(() => item("a").focus());
    press({ key: "ArrowLeft" }, item("a"));
    // A search now hides the item picked.
    rerender(<Items {...props} order={["c", "d", "e"]} />);
    act(() => item("d").focus());
    press({ key: "ArrowRight", shiftKey: true }, item("d"));
    expect(onSelectMany).toHaveBeenLastCalledWith(["d", "e"], "replace");
  });

  it("draws the range from the item picked, wherever the focus has gone since", () => {
    const { key, onSelectMany } = show();
    key("a", { key: "ArrowRight" });
    // The focus is taken to d without picking anything, then Shift+arrow.
    key("d", { key: "ArrowRight", shiftKey: true });
    expect(onSelectMany).toHaveBeenLastCalledWith(
      ["b", "c", "d", "e"],
      "replace",
    );
  });

  it("adds the range to the selection with Ctrl+Shift", () => {
    const { key, onSelectMany } = show();
    key("c", { key: "ArrowRight", shiftKey: true, ctrlKey: true });
    expect(onSelectMany).toHaveBeenLastCalledWith(["c", "d"], "add");
  });

  it("moves the focus alone with Ctrl", () => {
    const { key, focused, onSelectOne, onSelectMany } = show();
    expect(key("b", { key: "ArrowRight", ctrlKey: true })).toBe(true);
    expect(focused()).toBe("c");
    expect(onSelectOne).not.toHaveBeenCalled();
    expect(onSelectMany).not.toHaveBeenCalled();
  });

  it("lets the focus run alone while an arrow is held, and selects where it stops", () => {
    const { key, item, focused, onSelectOne } = show();
    key("a", { key: "ArrowRight" });
    expect(onSelectOne.mock.calls).toEqual([["b", "replace"]]);
    press({ key: "ArrowRight", repeat: true }, item("b"));
    press({ key: "ArrowRight", repeat: true }, item("c"));
    expect(focused()).toBe("d");
    // Two items passed, none of them selected on the way.
    expect(onSelectOne).toHaveBeenCalledTimes(1);
    act(() => {
      fireEvent.keyUp(item("d"), { key: "ArrowRight" });
    });
    expect(onSelectOne.mock.calls).toEqual([
      ["b", "replace"],
      ["d", "replace"],
    ]);
    // Released once: a second key going up selects nothing more.
    act(() => {
      fireEvent.keyUp(item("d"), { key: "ArrowRight" });
    });
    expect(onSelectOne).toHaveBeenCalledTimes(2);
  });

  it("selects where a held arrow stood when the focus leaves the items", () => {
    const { key, item, getByRole, onSelectOne } = show();
    key("a", { key: "ArrowRight" });
    press({ key: "ArrowRight", repeat: true }, item("b"));
    expect(onSelectOne).toHaveBeenCalledTimes(1);
    act(() => getByRole("button", { name: "ailleurs" }).focus());
    expect(onSelectOne).toHaveBeenLastCalledWith("c", "replace");
  });

  it("does not select an item a held arrow stood on once it is no longer shown", () => {
    const { key, item, rerender, props, onSelectOne } = show();
    key("a", { key: "ArrowRight" });
    press({ key: "ArrowRight", repeat: true }, item("b"));
    rerender(<Items {...props} order={["a", "b"]} />);
    act(() => {
      fireEvent.keyUp(item("b"), { key: "ArrowRight" });
    });
    expect(onSelectOne.mock.calls).toEqual([["b", "replace"]]);
  });

  it("starts a range where a held arrow stood, and keeps it when the key is released", () => {
    const { key, item, onSelectOne, onSelectMany } = show();
    key("a", { key: "ArrowRight" });
    press({ key: "ArrowRight", repeat: true }, item("b"));
    // The arrow still held, Shift comes down: the repeats extend a range.
    press({ key: "ArrowRight", repeat: true, shiftKey: true }, item("c"));
    expect(onSelectMany).toHaveBeenLastCalledWith(["c", "d"], "replace");
    act(() => {
      fireEvent.keyUp(item("d"), { key: "ArrowRight" });
    });
    expect(onSelectOne).toHaveBeenCalledTimes(1);
  });

  it("forgets where a held arrow stood when Escape empties the selection", () => {
    const { key, item, onSelectOne, onClear } = show({ selectedCount: 1 });
    key("a", { key: "ArrowRight" });
    press({ key: "ArrowRight", repeat: true }, item("b"));
    press({ key: "Escape" }, item("c"));
    expect(onClear).toHaveBeenCalledTimes(1);
    act(() => {
      fireEvent.keyUp(item("c"), { key: "ArrowRight" });
    });
    expect(onSelectOne).toHaveBeenCalledTimes(1);
  });

  it("leaves Alt+arrow and Cmd+arrow to whoever they belong to", () => {
    const { key, focused, onSelectOne } = show();
    expect(key("b", { key: "ArrowRight", altKey: true })).toBe(false);
    expect(key("b", { key: "ArrowRight", metaKey: true })).toBe(false);
    expect(focused()).toBe("b");
    expect(onSelectOne).not.toHaveBeenCalled();
  });

  it("leaves an arrow pressed on a control inside an item", () => {
    const { getByRole, onSelectOne } = show();
    const menu = getByRole("button", { name: "menu b" });
    act(() => menu.focus());
    expect(press({ key: "ArrowRight" }, menu)).toBe(false);
    expect(document.activeElement).toBe(menu);
    expect(onSelectOne).not.toHaveBeenCalled();
  });

  it("leaves a key another handler already took, and the keys that are no move", () => {
    const { item, key, focused, onSelectOne } = show();
    item("b").addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown") event.preventDefault();
    });
    key("b", { key: "ArrowDown" });
    expect(key("b", { key: "PageDown" })).toBe(false);
    expect(key("b", { key: "a" })).toBe(false);
    expect(focused()).toBe("b");
    expect(onSelectOne).not.toHaveBeenCalled();
  });

  it("moves nothing and selects nothing in a list that does not show one item per id", () => {
    const view = show();
    view.rerender(<Items {...view.props} unshown="a" />);
    // Four items for five ids: the third item is not the third id.
    expect(view.key("c", { key: "ArrowRight" })).toBe(false);
    expect(view.focused()).toBe("c");
    expect(view.onSelectOne).not.toHaveBeenCalled();
  });

  it("forgets where a held arrow stood once another key is pressed", () => {
    const { key, item, onSelectOne } = show();
    key("a", { key: "ArrowRight" });
    press({ key: "ArrowRight", repeat: true }, item("b"));
    // Still held, and another arrow goes down: that one decides.
    press({ key: "ArrowLeft" }, item("c"));
    expect(onSelectOne).toHaveBeenLastCalledWith("b", "replace");
    act(() => {
      fireEvent.keyUp(item("b"), { key: "ArrowRight" });
    });
    expect(onSelectOne.mock.calls).toEqual([
      ["b", "replace"],
      ["b", "replace"],
    ]);
  });

  it("leaves the arrows to the page when it is not told where the items are", () => {
    const { key, focused, onSelectOne } = show({ itemSelector: undefined });
    // `Items` sets a selector unless told otherwise: told otherwise here.
    expect(key("b", { key: "ArrowRight" })).toBe(false);
    expect(focused()).toBe("b");
    expect(onSelectOne).not.toHaveBeenCalled();
  });

  it("moves the focus alone in a collection that takes no selection", () => {
    const { key, focused, onSelectMany } = show({ onSelectOne: undefined });
    expect(key("b", { key: "ArrowRight" })).toBe(true);
    expect(focused()).toBe("c");
    key("c", { key: "ArrowRight", shiftKey: true });
    expect(onSelectMany).not.toHaveBeenCalled();
  });

  it("moves the focus without a range when several items cannot be picked at once", () => {
    const { key, focused, onSelectOne } = show({ onSelectMany: undefined });
    key("b", { key: "ArrowRight", shiftKey: true });
    expect(focused()).toBe("c");
    expect(onSelectOne).not.toHaveBeenCalled();
  });
});

describe("useCollectionSelection — what the keyboard reaches is shown", () => {
  /** Hold the frames back, and say which cards were scrolled into view. */
  function watchScrolls() {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation(
      (callback) => frames.push(callback),
    );
    const shown: Array<[string | undefined, unknown]> = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
      this: Element,
      how?: boolean | ScrollIntoViewOptions,
    ) {
      shown.push([(this as HTMLElement).dataset.card, how]);
    });
    const nextFrame = (): void => {
      for (const frame of frames.splice(0)) frame(0);
    };
    return { shown, nextFrame };
  }

  /** The items that say the keyboard brought the focus to them. */
  const marked = (container: HTMLElement): Array<string | undefined> =>
    [
      ...container.querySelectorAll<HTMLElement>("[data-reached-by-keyboard]"),
    ].map((item) => item.dataset.id);

  it("marks the item an arrow reached, for its focus to show, and unmarks it when the focus goes on", () => {
    const { key, item, getByRole, container } = show();
    // A click gave b the focus: the browser draws no ring, and none is asked.
    act(() => item("b").focus());
    expect(marked(container)).toEqual([]);
    key("b", { key: "ArrowRight" });
    expect(marked(container)).toEqual(["c"]);
    key("c", { key: "ArrowRight", ctrlKey: true });
    expect(marked(container)).toEqual(["d"]);
    // An arrow with nowhere to go still says where the keyboard is.
    key("e", { key: "ArrowRight" });
    expect(marked(container)).toEqual(["e"]);
    act(() => getByRole("button", { name: "ailleurs" }).focus());
    expect(marked(container)).toEqual([]);
  });

  it("keeps the mark while the window, not the item, loses the focus", () => {
    const { key, item, container } = show();
    key("b", { key: "ArrowRight" });
    // Another window comes forward: the item hears a blur and stays the
    // page's focused element.
    act(() => {
      item("c").dispatchEvent(new FocusEvent("blur"));
    });
    expect(document.activeElement).toBe(item("c"));
    expect(marked(container)).toEqual(["c"]);
    // Back, the focus goes on with the arrows: the mark follows it.
    key("c", { key: "ArrowRight" });
    expect(marked(container)).toEqual(["d"]);
  });

  it("marks the item that takes the focus of one that went away", () => {
    const { rerender, props, item, container } = show();
    act(() => item("b").focus());
    rerender(<Items {...props} order={["a", "c", "d", "e"]} />);
    expect(marked(container)).toEqual(["c"]);
  });

  it("shows the whole card of the item an arrow reached, once the page has taken its shape", () => {
    const { shown, nextFrame } = watchScrolls();
    const { key } = show();
    key("b", { key: "ArrowRight" });
    // Not before the frame: the first selection brings a bar over the page.
    expect(shown).toEqual([]);
    nextFrame();
    expect(shown).toEqual([["c", { block: "nearest", inline: "nearest" }]]);
  });

  it("shows again the item the focus is on when an arrow has nowhere to go", () => {
    const { shown, nextFrame } = watchScrolls();
    const { key } = show();
    key("e", { key: "ArrowRight" });
    nextFrame();
    expect(shown.map(([card]) => card)).toEqual(["e"]);
  });

  it("shows the item that takes the focus of one that went away", () => {
    const { shown, nextFrame } = watchScrolls();
    const { rerender, props, item } = show();
    act(() => item("b").focus());
    rerender(<Items {...props} order={["a", "c", "d", "e"]} />);
    nextFrame();
    expect(shown.map(([card]) => card)).toEqual(["c"]);
  });

  it("does not scroll to an item that went away before the frame", () => {
    const { shown, nextFrame } = watchScrolls();
    const { key, rerender, props } = show();
    key("b", { key: "ArrowRight", ctrlKey: true });
    // c, just reached, goes away: b takes the focus, and is the one shown.
    rerender(<Items {...props} order={["a", "b"]} />);
    nextFrame();
    expect(shown.map(([card]) => card)).toEqual(["b"]);
  });
});

describe("useCollectionSelection — the focus when an item goes away", () => {
  it("gives the focus to the item that takes the place of the one that had it, and selects nothing", () => {
    const { rerender, props, item, focused, onSelectOne, onSelectMany } = show();
    act(() => item("b").focus());
    rerender(<Items {...props} order={["a", "c", "d", "e"]} />);
    expect(focused()).toBe("c");
    expect(onSelectOne).not.toHaveBeenCalled();
    expect(onSelectMany).not.toHaveBeenCalled();
  });

  it("gives it to the last item when the one that had it was the last", () => {
    const { rerender, props, item, focused } = show();
    act(() => item("e").focus());
    rerender(<Items {...props} order={["a", "b", "c"]} />);
    expect(focused()).toBe("c");
  });

  it("leaves the focus where the user took it meanwhile", () => {
    const { rerender, props, item, getByRole } = show();
    act(() => item("b").focus());
    const elsewhere = getByRole("button", { name: "ailleurs" });
    act(() => elsewhere.focus());
    rerender(<Items {...props} order={["a", "c", "d", "e"]} />);
    expect(document.activeElement).toBe(elsewhere);
  });

  it("follows the focus from item to item: only the one that has it matters", () => {
    const { rerender, props, item, focused } = show();
    act(() => item("b").focus());
    act(() => item("d").focus());
    // The item the focus had left goes: the focus has nothing to do with it.
    rerender(<Items {...props} order={["a", "c", "d", "e"]} />);
    expect(focused()).toBe("d");
    rerender(<Items {...props} order={["a", "c", "e"]} />);
    expect(focused()).toBe("e");
  });

  it("comes back to the last item that had the focus, not to a control inside another", () => {
    const { rerender, props, item, getByRole, focused } = show();
    act(() => item("b").focus());
    const menu = getByRole("button", { name: "menu d" });
    act(() => menu.focus());
    // The control keeps the focus while it is there…
    rerender(<Items {...props} order={["a", "c", "d", "e"]} />);
    expect(document.activeElement).toBe(menu);
    // …and b, gone meanwhile, is no longer a place to come back to.
    rerender(<Items {...props} order={["a", "c", "e"]} />);
    expect(focused()).toBeUndefined();
  });

  it("remembers the last item that had the focus through a control that took it and let it go", () => {
    const { rerender, props, item, getByRole, focused } = show();
    act(() => item("b").focus());
    const menu = getByRole("button", { name: "menu d" });
    act(() => menu.focus());
    act(() => menu.blur());
    rerender(<Items {...props} order={["a", "c", "d", "e"]} />);
    expect(focused()).toBe("c");
  });

  it("keeps the place of an item that stays while others change, for the day it goes", () => {
    const { rerender, props, item, focused } = show();
    act(() => item("c").focus());
    rerender(<Items {...props} order={["a", "b", "c"]} />);
    expect(focused()).toBe("c");
    act(() => item("c").blur());
    rerender(<Items {...props} order={["a", "b"]} />);
    expect(focused()).toBe("b");
  });

  it("gives the focus to nothing when no item is left, or when it is not told where the items are", () => {
    const { rerender, props, item, unmount } = show();
    act(() => item("b").focus());
    rerender(<Items {...props} order={[]} />);
    expect(document.activeElement).toBe(document.body);
    unmount();

    const blind = show({ itemSelector: undefined });
    act(() => blind.item("b").focus());
    blind.rerender(
      <Items {...blind.props} order={["a", "c", "d", "e"]} />,
    );
    expect(document.activeElement).toBe(document.body);
  });

  it("keeps the place while the list is away, and gives the focus back to the same item when it returns", () => {
    const { rerender, props, item, focused } = show();
    act(() => item("d").focus());
    rerender(<Items {...props} away />);
    expect(document.activeElement).toBe(document.body);
    // Back with one item less before it: the same item, not the same rank.
    rerender(<Items {...props} order={["b", "c", "d", "e"]} />);
    expect(focused()).toBe("d");
  });

  it("gives the focus to the item in its place when the one that had it did not return", () => {
    const { rerender, props, item, focused } = show();
    act(() => item("b").focus());
    rerender(<Items {...props} away />);
    rerender(<Items {...props} order={["a", "c", "d", "e"]} />);
    expect(focused()).toBe("c");
  });

  it("forgets the place once something else took the focus while the list was away", () => {
    const { rerender, props, item, getByRole } = show();
    act(() => item("b").focus());
    rerender(<Items {...props} away />);
    const elsewhere = getByRole("button", { name: "ailleurs" });
    act(() => elsewhere.focus());
    rerender(<Items {...props} />);
    expect(document.activeElement).toBe(elsewhere);
    // The focus let go later is not a reason to take it.
    act(() => elsewhere.blur());
    rerender(<Items {...props} order={["a", "c"]} />);
    expect(document.activeElement).toBe(document.body);
  });

  it("takes the focus from a region around the list that held it for want of anything better", () => {
    const { rerender, props, item, getByRole, focused } = show();
    act(() => item("b").focus());
    rerender(<Items {...props} away />);
    // The list away, its region took the focus so that it is not lost.
    const region = getByRole("region", { name: "histoires" });
    act(() => region.focus());
    rerender(<Items {...props} away />);
    expect(document.activeElement).toBe(region);
    rerender(<Items {...props} order={["a", "c", "d", "e"]} />);
    expect(focused()).toBe("c");
  });

  it("does nothing when the items change and the one that had the focus stays", () => {
    const { rerender, props, item, focused } = show();
    act(() => item("c").focus());
    rerender(<Items {...props} order={["c", "a"]} />);
    expect(focused()).toBe("c");
  });
});

describe("useCollectionSelection — Delete", () => {
  it("asks to delete what is selected, on Delete and on Cmd+Backspace", () => {
    const { onDelete } = show({ selectedCount: 2 });
    expect(press({ key: "Delete" })).toBe(true);
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(press({ key: "Backspace", metaKey: true })).toBe(true);
    expect(onDelete).toHaveBeenCalledTimes(2);
  });

  it("does nothing when nothing is selected", () => {
    const { onDelete } = show({ selectedCount: 0 });
    expect(press({ key: "Delete" })).toBe(false);
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("does nothing when nothing can be deleted", () => {
    show({ selectedCount: 2, onDelete: undefined });
    expect(press({ key: "Delete" })).toBe(false);
  });

  it("is armed by the deletion alone", () => {
    const { onDelete } = show({
      selectedCount: 1,
      onSelectMany: undefined,
      onClear: undefined,
    });
    press({ key: "Delete" });
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("leaves the key to a field the user is typing in", () => {
    const { onDelete } = show({ selectedCount: 2 });
    const { getByRole } = render(<input aria-label="Chercher" />);
    expect(press({ key: "Delete" }, getByRole("textbox"))).toBe(false);
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("leaves the key alone while a dialog or a menu is open above the collection", () => {
    const { onDelete } = show({ selectedCount: 2 });
    const dialog = document.createElement("dialog");
    dialog.setAttribute("open", "");
    document.body.append(dialog);
    expect(press({ key: "Delete" })).toBe(false);
    dialog.remove();
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    document.body.append(menu);
    expect(press({ key: "Delete" })).toBe(false);
    expect(onDelete).not.toHaveBeenCalled();
    menu.remove();
    press({ key: "Delete" });
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("ignores the key held down, taken by another handler, or pressed with another", () => {
    const { item, onDelete } = show({ selectedCount: 2 });
    press({ key: "Delete", repeat: true });
    press({ key: "Delete", shiftKey: true });
    press({ key: "Delete", ctrlKey: true });
    press({ key: "Backspace" });
    item("b").addEventListener("keydown", (event) => event.preventDefault());
    press({ key: "Delete" }, item("b"));
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("deletes nothing while a held arrow has not handed the selection over", () => {
    const { key, item, onDelete } = show({ selectedCount: 1 });
    key("a", { key: "ArrowRight" });
    press({ key: "ArrowRight", repeat: true }, item("b"));
    // The selection is still on b, the focus on c.
    expect(press({ key: "Delete" }, item("c"))).toBe(false);
    expect(onDelete).not.toHaveBeenCalled();
    act(() => {
      fireEvent.keyUp(item("c"), { key: "ArrowRight" });
    });
    press({ key: "Delete" }, item("c"));
    expect(onDelete).toHaveBeenCalledTimes(1);
  });
});
