import { act, fireEvent, render, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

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
});

describe("useCollectionSelection — gestures on an item", () => {
  it("hands a single pick over as it is", () => {
    const { result, onSelectOne, onSelectMany } = setup();
    act(() => result.current("b", "replace"));
    act(() => result.current("d", "toggle"));
    expect(onSelectOne.mock.calls).toEqual([
      ["b", "replace"],
      ["d", "toggle"],
    ]);
    expect(onSelectMany).not.toHaveBeenCalled();
  });

  it("draws a range from the last item picked to the item of the gesture, in the order shown", () => {
    const { result, onSelectMany } = setup();
    act(() => result.current("b", "replace"));
    act(() => result.current("d", "range"));
    expect(onSelectMany).toHaveBeenLastCalledWith(["b", "c", "d"], "replace");
  });

  it("draws the range backwards just as well", () => {
    const { result, onSelectMany } = setup();
    act(() => result.current("d", "replace"));
    act(() => result.current("a", "range"));
    expect(onSelectMany).toHaveBeenLastCalledWith(
      ["a", "b", "c", "d"],
      "replace",
    );
  });

  it("keeps its anchor through a range: the next one starts from the same place", () => {
    const { result, onSelectMany } = setup();
    act(() => result.current("c", "replace"));
    act(() => result.current("e", "range"));
    act(() => result.current("a", "range"));
    expect(onSelectMany.mock.calls).toEqual([
      [["c", "d", "e"], "replace"],
      [["a", "b", "c"], "replace"],
    ]);
  });

  it("takes an item added or taken back as the new anchor", () => {
    const { result, onSelectMany } = setup();
    act(() => result.current("a", "replace"));
    act(() => result.current("d", "toggle"));
    act(() => result.current("e", "range"));
    expect(onSelectMany).toHaveBeenLastCalledWith(["d", "e"], "replace");
  });

  it("adds the range to the selection when asked to", () => {
    const { result, onSelectMany } = setup();
    act(() => result.current("b", "replace"));
    act(() => result.current("c", "addRange"));
    expect(onSelectMany).toHaveBeenLastCalledWith(["b", "c"], "add");
  });

  it("picks the item alone when nothing was picked before, and ranges from it afterwards", () => {
    const { result, onSelectOne, onSelectMany } = setup();
    act(() => result.current("c", "range"));
    expect(onSelectMany).toHaveBeenLastCalledWith(["c"], "replace");
    expect(onSelectOne).not.toHaveBeenCalled();
    act(() => result.current("e", "range"));
    expect(onSelectMany).toHaveBeenLastCalledWith(["c", "d", "e"], "replace");
  });

  it("picks the item alone when the anchor is no longer shown", () => {
    const { result, rerender, onSelectMany, initialProps } = setup();
    act(() => result.current("a", "replace"));
    // A search now hides the anchor.
    rerender({ ...initialProps, order: ["c", "d", "e"] });
    act(() => result.current("e", "range"));
    expect(onSelectMany).toHaveBeenLastCalledWith(["e"], "replace");
    // …and that item is where the next range starts.
    act(() => result.current("c", "range"));
    expect(onSelectMany).toHaveBeenLastCalledWith(["c", "d", "e"], "replace");
  });

  it("runs a range along what is shown NOW, never over what a search hides", () => {
    const { result, rerender, onSelectMany, initialProps } = setup();
    act(() => result.current("a", "replace"));
    rerender({ ...initialProps, order: ["a", "c", "e"] });
    act(() => result.current("e", "range"));
    expect(onSelectMany).toHaveBeenLastCalledWith(["a", "c", "e"], "replace");
  });

  it("does nothing with a range when several items cannot be picked at once", () => {
    const { result, onSelectOne } = setup({ onSelectMany: undefined });
    act(() => result.current("a", "replace"));
    act(() => result.current("c", "range"));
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
    act(() => result.current("a", "replace"));
    rerender({ ...initialProps, selectedCount: 1 });
    press({ key: "Escape" });
    act(() => result.current("c", "range"));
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
