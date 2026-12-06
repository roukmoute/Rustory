import { describe, expect, it } from "vitest";

import {
  isSendArchiveFileToDeviceInput,
  isSendPackToDeviceInput,
  isSendPackToDeviceOutcome,
} from "./device-send";

const DEVICE_ID = "0123456789abcdef0123456789abcdef";
const STORY_ID = "0197a5d0-0000-7000-8000-000000000000";
const PACK_UUID = "abababab-abab-abab-abab-ababfac5562d";

describe("isSendPackToDeviceInput", () => {
  it("accepts the two canonical identifiers", () => {
    expect(
      isSendPackToDeviceInput({ deviceIdentifier: DEVICE_ID, storyId: STORY_ID }),
    ).toBe(true);
  });

  it("rejects a non-hex device identifier", () => {
    expect(
      isSendPackToDeviceInput({ deviceIdentifier: "ZZZ", storyId: STORY_ID }),
    ).toBe(false);
  });

  it("rejects a non-canonical story id", () => {
    expect(
      isSendPackToDeviceInput({ deviceIdentifier: DEVICE_ID, storyId: "nope" }),
    ).toBe(false);
  });

  it("rejects an unknown field so no path can be smuggled in", () => {
    // The archive is resolved by Rust from the story id: an `archivePath`
    // crossing IPC would be a boundary breach.
    expect(
      isSendPackToDeviceInput({
        deviceIdentifier: DEVICE_ID,
        storyId: STORY_ID,
        archivePath: "/sneaky.zip",
      }),
    ).toBe(false);
  });
});

describe("isSendArchiveFileToDeviceInput", () => {
  it("accepts a device identifier and the pointer to the dropped archive", () => {
    expect(
      isSendArchiveFileToDeviceInput({
        deviceIdentifier: DEVICE_ID,
        archivePath: "/home/moi/Le renard.zip",
      }),
    ).toBe(true);
  });

  it("rejects a non-hex device identifier, an empty or missing pointer", () => {
    expect(
      isSendArchiveFileToDeviceInput({
        deviceIdentifier: "ZZZ",
        archivePath: "/home/moi/Le renard.zip",
      }),
    ).toBe(false);
    expect(
      isSendArchiveFileToDeviceInput({
        deviceIdentifier: DEVICE_ID,
        archivePath: "",
      }),
    ).toBe(false);
    expect(
      isSendArchiveFileToDeviceInput({ deviceIdentifier: DEVICE_ID }),
    ).toBe(false);
    expect(isSendArchiveFileToDeviceInput(null)).toBe(false);
  });

  it("rejects an unknown field: a file is sent OR a story, never both", () => {
    expect(
      isSendArchiveFileToDeviceInput({
        deviceIdentifier: DEVICE_ID,
        archivePath: "/home/moi/Le renard.zip",
        storyId: STORY_ID,
      }),
    ).toBe(false);
  });
});

describe("isSendPackToDeviceOutcome", () => {
  it("accepts a sent outcome with canonical uuid and counts", () => {
    expect(
      isSendPackToDeviceOutcome({
        packUuid: PACK_UUID,
        imageCount: 117,
        audioCount: 223,
        alreadyUpToDate: false,
        deviceIdentifier: DEVICE_ID,
      }),
    ).toBe(true);
  });

  it("accepts zero counts (a text-only pack)", () => {
    expect(
      isSendPackToDeviceOutcome({
        packUuid: PACK_UUID,
        imageCount: 0,
        audioCount: 0,
        alreadyUpToDate: false,
        deviceIdentifier: DEVICE_ID,
      }),
    ).toBe(true);
  });

  it("rejects a non-canonical or uppercase pack uuid", () => {
    expect(
      isSendPackToDeviceOutcome({
        packUuid: PACK_UUID.toUpperCase(),
        imageCount: 1,
        audioCount: 1,
        alreadyUpToDate: false,
        deviceIdentifier: DEVICE_ID,
      }),
    ).toBe(false);
  });

  it("rejects negative or non-integer counts", () => {
    expect(
      isSendPackToDeviceOutcome({
        packUuid: PACK_UUID,
        imageCount: -1,
        audioCount: 0,
        alreadyUpToDate: false,
        deviceIdentifier: DEVICE_ID,
      }),
    ).toBe(false);
    expect(
      isSendPackToDeviceOutcome({
        packUuid: PACK_UUID,
        imageCount: 1.5,
        audioCount: 0,
        alreadyUpToDate: false,
        deviceIdentifier: DEVICE_ID,
      }),
    ).toBe(false);
  });

  it("rejects an extra key", () => {
    expect(
      isSendPackToDeviceOutcome({
        packUuid: PACK_UUID,
        imageCount: 1,
        audioCount: 1,
        family: "lunii",
        alreadyUpToDate: false,
        deviceIdentifier: DEVICE_ID,
      }),
    ).toBe(false);
  });

  it("rejects a missing count", () => {
    expect(
      isSendPackToDeviceOutcome({
        packUuid: PACK_UUID,
        imageCount: 1,
        alreadyUpToDate: false,
        deviceIdentifier: DEVICE_ID,
      }),
    ).toBe(false);
  });

  it("accepts an explicit null for a device that could not be read back", () => {
    expect(
      isSendPackToDeviceOutcome({
        packUuid: PACK_UUID,
        imageCount: 1,
        audioCount: 1,
        alreadyUpToDate: false,
        deviceIdentifier: null,
      }),
    ).toBe(true);
  });

  it("accepts a send settled without a write: the device already held the story", () => {
    expect(
      isSendPackToDeviceOutcome({
        packUuid: PACK_UUID,
        imageCount: 1,
        audioCount: 7,
        alreadyUpToDate: true,
        deviceIdentifier: DEVICE_ID,
      }),
    ).toBe(true);
  });

  it("rejects an outcome that does not say whether anything was written", () => {
    const outcome = {
      packUuid: PACK_UUID,
      imageCount: 1,
      audioCount: 1,
      deviceIdentifier: DEVICE_ID,
    };
    // Missing: "sent" could not be told from "nothing to send".
    expect(isSendPackToDeviceOutcome(outcome)).toBe(false);
    for (const alreadyUpToDate of ["yes", 1, null]) {
      expect(isSendPackToDeviceOutcome({ ...outcome, alreadyUpToDate })).toBe(
        false,
      );
    }
  });

  it("rejects an outcome whose device identifier is missing or malformed", () => {
    const outcome = {
      packUuid: PACK_UUID,
      imageCount: 1,
      audioCount: 1,
      alreadyUpToDate: false,
    };
    // Missing: the batch could not tell "unreadable" from "forgotten".
    expect(isSendPackToDeviceOutcome(outcome)).toBe(false);
    for (const deviceIdentifier of ["", "abc", DEVICE_ID.toUpperCase(), 42]) {
      expect(isSendPackToDeviceOutcome({ ...outcome, deviceIdentifier })).toBe(
        false,
      );
    }
  });
});
