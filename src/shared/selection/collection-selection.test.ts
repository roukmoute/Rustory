import { describe, expect, it } from "vitest";

import {
  isSelectAllShortcut,
  rangeBetween,
  selectionIntentOfClick,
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
