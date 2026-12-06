import { describe, expect, it } from "vitest";

import {
  MAX_DELETE_PACKS,
  isDeleteDeviceStoriesInput,
  isDeleteDeviceStoriesOutcome,
  isDeleteDeviceStoryInput,
  isDeleteDeviceStoryOutcome,
} from "./device-delete";

const DEVICE_ID = "0123456789abcdef0123456789abcdef";
const PACK_UUID = "abababab-abab-abab-abab-ababfac5562d";

describe("isDeleteDeviceStoryInput", () => {
  it("accepts the two canonical identifiers", () => {
    expect(
      isDeleteDeviceStoryInput({ deviceIdentifier: DEVICE_ID, packUuid: PACK_UUID }),
    ).toBe(true);
  });

  it("rejects a non-hex device identifier", () => {
    expect(
      isDeleteDeviceStoryInput({ deviceIdentifier: "ZZZ", packUuid: PACK_UUID }),
    ).toBe(false);
  });

  it("rejects a non-canonical pack uuid", () => {
    expect(
      isDeleteDeviceStoryInput({ deviceIdentifier: DEVICE_ID, packUuid: "nope" }),
    ).toBe(false);
  });

  it("rejects an unknown field so no path can be smuggled in", () => {
    expect(
      isDeleteDeviceStoryInput({
        deviceIdentifier: DEVICE_ID,
        packUuid: PACK_UUID,
        mountPath: "/sneaky",
      }),
    ).toBe(false);
  });
});

describe("isDeleteDeviceStoryOutcome", () => {
  it("accepts a present-delete outcome", () => {
    expect(isDeleteDeviceStoryOutcome({ packUuid: PACK_UUID, wasPresent: true })).toBe(
      true,
    );
  });

  it("accepts an idempotent no-op outcome (wasPresent=false)", () => {
    expect(
      isDeleteDeviceStoryOutcome({ packUuid: PACK_UUID, wasPresent: false }),
    ).toBe(true);
  });

  it("rejects a missing / non-boolean wasPresent", () => {
    expect(isDeleteDeviceStoryOutcome({ packUuid: PACK_UUID })).toBe(false);
    expect(
      isDeleteDeviceStoryOutcome({ packUuid: PACK_UUID, wasPresent: "yes" }),
    ).toBe(false);
  });

  it("rejects an extra key", () => {
    expect(
      isDeleteDeviceStoryOutcome({
        packUuid: PACK_UUID,
        wasPresent: true,
        family: "lunii",
      }),
    ).toBe(false);
  });
});

const SECOND_PACK = "cdcdcdcd-cdcd-cdcd-cdcd-cdcdcdcd0002";

describe("isDeleteDeviceStoriesInput", () => {
  it("accepts a device and a list of distinct canonical packs", () => {
    expect(
      isDeleteDeviceStoriesInput({
        deviceIdentifier: DEVICE_ID,
        packUuids: [PACK_UUID, SECOND_PACK],
      }),
    ).toBe(true);
    expect(
      isDeleteDeviceStoriesInput({
        deviceIdentifier: DEVICE_ID,
        packUuids: [PACK_UUID],
      }),
    ).toBe(true);
  });

  it("rejects an empty list, a repeat, a malformed pack or device", () => {
    expect(
      isDeleteDeviceStoriesInput({ deviceIdentifier: DEVICE_ID, packUuids: [] }),
    ).toBe(false);
    expect(
      isDeleteDeviceStoriesInput({
        deviceIdentifier: DEVICE_ID,
        packUuids: [PACK_UUID, PACK_UUID],
      }),
    ).toBe(false);
    expect(
      isDeleteDeviceStoriesInput({
        deviceIdentifier: DEVICE_ID,
        packUuids: [PACK_UUID, "nope"],
      }),
    ).toBe(false);
    expect(
      isDeleteDeviceStoriesInput({
        deviceIdentifier: "ZZZ",
        packUuids: [PACK_UUID],
      }),
    ).toBe(false);
    expect(
      isDeleteDeviceStoriesInput({
        deviceIdentifier: DEVICE_ID,
        packUuids: PACK_UUID,
      }),
    ).toBe(false);
  });

  it("rejects more packs than one batch may carry", () => {
    const many = Array.from(
      { length: MAX_DELETE_PACKS + 1 },
      (_, i) => `abababab-abab-abab-abab-${i.toString(16).padStart(12, "0")}`,
    );
    expect(
      isDeleteDeviceStoriesInput({
        deviceIdentifier: DEVICE_ID,
        packUuids: many.slice(0, MAX_DELETE_PACKS),
      }),
    ).toBe(true);
    expect(
      isDeleteDeviceStoriesInput({
        deviceIdentifier: DEVICE_ID,
        packUuids: many,
      }),
    ).toBe(false);
  });

  it("rejects an unknown key so no path can be smuggled in", () => {
    expect(
      isDeleteDeviceStoriesInput({
        deviceIdentifier: DEVICE_ID,
        packUuids: [PACK_UUID],
        mountPath: "/sneaky",
      }),
    ).toBe(false);
  });
});

describe("isDeleteDeviceStoriesOutcome", () => {
  const REFUSAL = {
    code: "DEVICE_DELETE_FAILED",
    message: "Suppression impossible: l'appareil a refusé l'écriture.",
    userAction: "Vérifie que l'appareil est bien connecté puis réessaie.",
    details: { source: "delete_rejected", cause: "write_rejected" },
  };

  it("accepts every pack outcome with a null or an AppError refusal", () => {
    expect(
      isDeleteDeviceStoriesOutcome({
        results: [
          { packUuid: PACK_UUID, outcome: "deleted" },
          { packUuid: SECOND_PACK, outcome: "notPresent" },
        ],
        failure: null,
      }),
    ).toBe(true);
    expect(
      isDeleteDeviceStoriesOutcome({
        results: [
          { packUuid: PACK_UUID, outcome: "failed" },
          { packUuid: SECOND_PACK, outcome: "notAttempted" },
        ],
        failure: REFUSAL,
      }),
    ).toBe(true);
    expect(isDeleteDeviceStoriesOutcome({ results: [], failure: null })).toBe(
      true,
    );
  });

  it("rejects an unknown outcome, a malformed pack or a refusal that is not an AppError", () => {
    expect(
      isDeleteDeviceStoriesOutcome({
        results: [{ packUuid: PACK_UUID, outcome: "vanished" }],
        failure: null,
      }),
    ).toBe(false);
    expect(
      isDeleteDeviceStoriesOutcome({
        results: [{ packUuid: "nope", outcome: "deleted" }],
        failure: null,
      }),
    ).toBe(false);
    expect(
      isDeleteDeviceStoriesOutcome({
        results: [{ packUuid: PACK_UUID, outcome: "deleted" }],
        failure: "it broke",
      }),
    ).toBe(false);
    expect(
      isDeleteDeviceStoriesOutcome({
        results: [{ packUuid: PACK_UUID, outcome: "deleted" }],
      }),
    ).toBe(false);
  });

  it("rejects an unknown key at either level", () => {
    expect(
      isDeleteDeviceStoriesOutcome({
        results: [],
        failure: null,
        family: "lunii",
      }),
    ).toBe(false);
    expect(
      isDeleteDeviceStoriesOutcome({
        results: [
          { packUuid: PACK_UUID, outcome: "deleted", path: "/mnt/lunii" },
        ],
        failure: null,
      }),
    ).toBe(false);
  });
});
