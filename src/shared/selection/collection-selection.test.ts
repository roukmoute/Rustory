import { describe, expect, it } from "vitest";

import {
  isDeleteShortcut,
  isSelectAllShortcut,
  itemMoveOfKey,
  itemReached,
  rangeBetween,
  selectionIntentOfClick,
  type ItemBox,
} from "./collection-selection";

const NONE = { shiftKey: false, altKey: false, ctrlKey: false, metaKey: false };

describe("selectionIntentOfClick", () => {
  it("leaves a click without a modifier to the item", () => {
    expect(selectionIntentOfClick(NONE)).toBe("plain");
  });

  it("reads Ctrl or Cmd as adding the item, or taking it back", () => {
    expect(selectionIntentOfClick({ ...NONE, ctrlKey: true })).toBe("toggle");
    expect(selectionIntentOfClick({ ...NONE, metaKey: true })).toBe("toggle");
  });

  it("reads Shift as a range, and Alt as the same", () => {
    expect(selectionIntentOfClick({ ...NONE, shiftKey: true })).toBe("range");
    expect(selectionIntentOfClick({ ...NONE, altKey: true })).toBe("range");
    expect(
      selectionIntentOfClick({ ...NONE, shiftKey: true, altKey: true }),
    ).toBe("range");
  });

  it("reads Ctrl or Cmd held with Shift or Alt as a range added to the selection", () => {
    expect(
      selectionIntentOfClick({ ...NONE, shiftKey: true, ctrlKey: true }),
    ).toBe("addRange");
    expect(
      selectionIntentOfClick({ ...NONE, shiftKey: true, metaKey: true }),
    ).toBe("addRange");
    expect(
      selectionIntentOfClick({ ...NONE, altKey: true, ctrlKey: true }),
    ).toBe("addRange");
  });
});

describe("rangeBetween", () => {
  const ORDER = ["a", "b", "c", "d", "e"];

  it("gives every id from the anchor to the target, both included, in the order shown", () => {
    expect(rangeBetween(ORDER, "b", "d")).toEqual(["b", "c", "d"]);
  });

  it("gives the same range whichever end was picked first", () => {
    expect(rangeBetween(ORDER, "d", "b")).toEqual(["b", "c", "d"]);
  });

  it("gives the item alone when both ends are the same", () => {
    expect(rangeBetween(ORDER, "c", "c")).toEqual(["c"]);
  });

  it("reaches the first and the last item", () => {
    expect(rangeBetween(ORDER, "a", "e")).toEqual(ORDER);
  });

  it("has no range when an end is not shown", () => {
    expect(rangeBetween(ORDER, "z", "c")).toBeNull();
    expect(rangeBetween(ORDER, "c", "z")).toBeNull();
    expect(rangeBetween([], "a", "a")).toBeNull();
  });
});

describe("isSelectAllShortcut", () => {
  const key = (over: Partial<Parameters<typeof isSelectAllShortcut>[0]>) => ({
    key: "a",
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...over,
  });

  it("is Ctrl+A, and Cmd+A", () => {
    expect(isSelectAllShortcut(key({ ctrlKey: true }))).toBe(true);
    expect(isSelectAllShortcut(key({ metaKey: true }))).toBe(true);
    // The key as a keyboard in capitals reports it.
    expect(isSelectAllShortcut(key({ ctrlKey: true, key: "A" }))).toBe(true);
  });

  it("is not the letter alone, another letter, or the same with one more key held", () => {
    expect(isSelectAllShortcut(key({}))).toBe(false);
    expect(isSelectAllShortcut(key({ ctrlKey: true, key: "q" }))).toBe(false);
    expect(isSelectAllShortcut(key({ ctrlKey: true, shiftKey: true }))).toBe(
      false,
    );
    expect(isSelectAllShortcut(key({ ctrlKey: true, altKey: true }))).toBe(
      false,
    );
  });
});

describe("isDeleteShortcut", () => {
  const key = (over: Partial<Parameters<typeof isDeleteShortcut>[0]>) => ({
    key: "Delete",
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...over,
  });

  it("is Delete alone, and Cmd+Backspace", () => {
    expect(isDeleteShortcut(key({}))).toBe(true);
    expect(isDeleteShortcut(key({ key: "Backspace", metaKey: true }))).toBe(
      true,
    );
  });

  it("is not Backspace alone, nor Delete with another key held", () => {
    expect(isDeleteShortcut(key({ key: "Backspace" }))).toBe(false);
    expect(isDeleteShortcut(key({ shiftKey: true }))).toBe(false);
    expect(isDeleteShortcut(key({ ctrlKey: true }))).toBe(false);
    expect(isDeleteShortcut(key({ altKey: true }))).toBe(false);
    expect(isDeleteShortcut(key({ metaKey: true }))).toBe(false);
    expect(
      isDeleteShortcut(key({ key: "Backspace", metaKey: true, shiftKey: true })),
    ).toBe(false);
    expect(isDeleteShortcut(key({ key: "d" }))).toBe(false);
  });
});

describe("itemMoveOfKey", () => {
  it("reads the four arrows, Home and End", () => {
    expect(itemMoveOfKey("ArrowLeft")).toBe("previous");
    expect(itemMoveOfKey("ArrowRight")).toBe("next");
    expect(itemMoveOfKey("ArrowUp")).toBe("up");
    expect(itemMoveOfKey("ArrowDown")).toBe("down");
    expect(itemMoveOfKey("Home")).toBe("first");
    expect(itemMoveOfKey("End")).toBe("last");
  });

  it("reads no other key as a move", () => {
    for (const key of ["a", " ", "Enter", "Tab", "PageDown", "Escape"]) {
      expect(itemMoveOfKey(key)).toBeNull();
    }
  });
});

describe("itemReached", () => {
  /** `count` cards of 200 × 300 wrapping on rows of `columns`. */
  const grid = (count: number, columns: number): ItemBox[] =>
    Array.from({ length: count }, (_, index) => ({
      left: (index % columns) * 220,
      top: Math.floor(index / columns) * 320,
      width: 200,
      height: 300,
    }));
  /** `count` rows of 900 × 60, one item per row. */
  const rows = (count: number): ItemBox[] =>
    Array.from({ length: count }, (_, index) => ({
      left: 0,
      top: index * 70,
      width: 900,
      height: 60,
    }));

  it("follows the order shown with the left and right arrows, across the rows", () => {
    const boxes = grid(7, 3);
    expect(itemReached(boxes, 1, "next")).toBe(2);
    expect(itemReached(boxes, 2, "next")).toBe(3);
    expect(itemReached(boxes, 3, "previous")).toBe(2);
  });

  it("never wraps around at either end", () => {
    const boxes = grid(7, 3);
    expect(itemReached(boxes, 0, "previous")).toBe(0);
    expect(itemReached(boxes, 6, "next")).toBe(6);
    expect(itemReached(boxes, 1, "up")).toBe(1);
    expect(itemReached(boxes, 6, "down")).toBe(6);
  });

  it("goes to the card right above or below with the up and down arrows", () => {
    const boxes = grid(9, 3);
    expect(itemReached(boxes, 1, "down")).toBe(4);
    expect(itemReached(boxes, 4, "down")).toBe(7);
    expect(itemReached(boxes, 7, "up")).toBe(4);
    expect(itemReached(boxes, 5, "up")).toBe(2);
  });

  it("lands on the nearest card of a last row that is shorter", () => {
    // Rows: 0 1 2 / 3 4 5 / 6
    const boxes = grid(7, 3);
    expect(itemReached(boxes, 5, "down")).toBe(6);
    expect(itemReached(boxes, 3, "down")).toBe(6);
    expect(itemReached(boxes, 6, "up")).toBe(3);
  });

  it("goes by the middle of the cards, and to the first of two that are as near", () => {
    // One wide card above three: its middle is over the second.
    const wide: ItemBox[] = [
      { left: 0, top: 0, width: 600, height: 300 },
      { left: 0, top: 320, width: 200, height: 300 },
      { left: 220, top: 320, width: 200, height: 300 },
      { left: 440, top: 320, width: 200, height: 300 },
    ];
    expect(itemReached(wide, 0, "down")).toBe(2);
    // A card half-way between two below: the first one.
    const between: ItemBox[] = [
      { left: 110, top: 0, width: 200, height: 300 },
      { left: 0, top: 320, width: 200, height: 300 },
      { left: 220, top: 320, width: 200, height: 300 },
    ];
    expect(itemReached(between, 0, "down")).toBe(1);
  });

  it("takes two cards that differ by a pixel as one row", () => {
    const boxes = grid(6, 3);
    boxes[1] = { ...boxes[1]!, top: 1 };
    expect(itemReached(boxes, 0, "down")).toBe(3);
    expect(itemReached(boxes, 4, "up")).toBe(1);
    // …and stays put where there is no row above.
    expect(itemReached(boxes, 0, "up")).toBe(0);
  });

  it("steps one row at a time when the stories are listed", () => {
    const boxes = rows(4);
    expect(itemReached(boxes, 1, "down")).toBe(2);
    expect(itemReached(boxes, 1, "up")).toBe(0);
    expect(itemReached(boxes, 3, "down")).toBe(3);
  });

  it("jumps to the first and to the last", () => {
    const boxes = grid(7, 3);
    expect(itemReached(boxes, 4, "first")).toBe(0);
    expect(itemReached(boxes, 4, "last")).toBe(6);
  });

  it("stays where it is when nothing is laid out, or the item is not one of them", () => {
    const flat: ItemBox[] = Array.from({ length: 3 }, () => ({
      left: 0,
      top: 0,
      width: 0,
      height: 0,
    }));
    expect(itemReached(flat, 1, "down")).toBe(1);
    expect(itemReached(flat, 1, "up")).toBe(1);
    expect(itemReached(grid(3, 3), 9, "next")).toBe(9);
  });
});
