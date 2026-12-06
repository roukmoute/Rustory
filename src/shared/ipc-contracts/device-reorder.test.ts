import { describe, expect, it } from "vitest";

import {
  isReorderDeviceStoriesInput,
  isReorderDeviceStoriesOutcome,
  movePackUuid,
  placePackUuid,
} from "./device-reorder";

const A = "11111111-1111-1111-1111-1111aaaaaaaa";
const B = "22222222-2222-2222-2222-2222bbbbbbbb";
const C = "33333333-3333-3333-3333-3333cccccccc";
const DEVICE = "0123456789abcdef0123456789abcdef";

describe("reorder contract guards", () => {
  it("accepts distinct canonical uuids on a device identifier and refuses drifts", () => {
    expect(isReorderDeviceStoriesInput({ deviceIdentifier: DEVICE, orderedPackUuids: [A, B] })).toBe(true);
    expect(isReorderDeviceStoriesInput({ deviceIdentifier: "nope", orderedPackUuids: [A] })).toBe(false);
    expect(isReorderDeviceStoriesInput({ deviceIdentifier: DEVICE, orderedPackUuids: [] })).toBe(false);
    expect(isReorderDeviceStoriesInput({ deviceIdentifier: DEVICE, orderedPackUuids: [A, A] })).toBe(false);
    expect(isReorderDeviceStoriesInput({ deviceIdentifier: DEVICE, orderedPackUuids: [A.toUpperCase()] })).toBe(false);
    expect(
      isReorderDeviceStoriesOutcome({
        count: 2,
        changed: true,
        deviceIdentifier: DEVICE,
      }),
    ).toBe(true);
    expect(
      isReorderDeviceStoriesOutcome({
        count: "2",
        changed: true,
        deviceIdentifier: DEVICE,
      }),
    ).toBe(false);
  });

  it("takes the identifier the device answers to once reordered, or an explicit null", () => {
    // A device that could not be read back after the write.
    expect(
      isReorderDeviceStoriesOutcome({
        count: 2,
        changed: true,
        deviceIdentifier: null,
      }),
    ).toBe(true);
    // Missing: "unreadable" could not be told from "forgotten".
    expect(isReorderDeviceStoriesOutcome({ count: 2, changed: true })).toBe(
      false,
    );
    for (const deviceIdentifier of ["", "abc", DEVICE.toUpperCase(), 42]) {
      expect(
        isReorderDeviceStoriesOutcome({ count: 2, changed: true, deviceIdentifier }),
      ).toBe(false);
    }
  });

  it("moves a pack one step and leaves edge moves harmless", () => {
    expect(movePackUuid([A, B, C], B, -1)).toEqual([B, A, C]);
    expect(movePackUuid([A, B, C], B, 1)).toEqual([A, C, B]);
    expect(movePackUuid([A, B, C], A, -1)).toEqual([A, B, C]);
    expect(movePackUuid([A, B, C], C, 1)).toEqual([A, B, C]);
    expect(movePackUuid([A, B, C], "zz", 1)).toEqual([A, B, C]);
  });

  it("places a pack in a gap of the order it was lifted from", () => {
    // Gaps are named BEFORE the pack is lifted: 0 is before the first
    // entry, `length` after the last.
    expect(placePackUuid([A, B, C], A, 2)).toEqual([B, A, C]);
    expect(placePackUuid([A, B, C], A, 3)).toEqual([B, C, A]);
    expect(placePackUuid([A, B, C], C, 0)).toEqual([C, A, B]);
    expect(placePackUuid([A, B, C], C, 1)).toEqual([A, C, B]);
    expect(placePackUuid([A, B, C], B, 0)).toEqual([B, A, C]);
    expect(placePackUuid([A, B, C], B, 3)).toEqual([A, C, B]);
  });

  it("leaves the order as it is for a pack dropped on either side of itself", () => {
    for (const [uuid, index] of [
      [A, 0],
      [B, 1],
      [C, 2],
    ] as const) {
      expect(placePackUuid([A, B, C], uuid, index)).toEqual([A, B, C]);
      expect(placePackUuid([A, B, C], uuid, index + 1)).toEqual([A, B, C]);
    }
  });

  it("keeps an unknown pack or an out-of-range gap harmless", () => {
    expect(placePackUuid([A, B, C], "zz", 1)).toEqual([A, B, C]);
    expect(placePackUuid([A, B, C], A, -5)).toEqual([A, B, C]);
    expect(placePackUuid([A, B, C], A, 99)).toEqual([B, C, A]);
    expect(placePackUuid([A, B, C], C, Number.NaN)).toEqual([C, A, B]);
    // Never the array it was given.
    const order = [A, B, C];
    expect(placePackUuid(order, B, 1)).not.toBe(order);
  });
});
