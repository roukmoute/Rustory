import { beforeEach, describe, expect, it, vi } from "vitest";

// A fake Channel matching the shape the facade uses (`new Channel()` +
// `.onmessage = fn`). The mocked `invoke` reaches into the passed channel and
// drives its `onmessage` to simulate the Rust-side progress stream. Defined
// INSIDE the factory since `vi.mock` is hoisted above module-scope bindings.
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  Channel: class {
    onmessage: ((msg: number) => void) | null = null;
  },
}));

/** Structural view of the fake channel the mocked `invoke` receives. */
type ChannelLike = { onmessage?: ((msg: number) => void) | null };

import { invoke } from "@tauri-apps/api/core";

import {
  DeleteDeviceStoriesContractDriftError,
  deleteDeviceStories,
} from "./device-delete";

const FIRST = "abababab-abab-abab-abab-ababfac5562d";
const SECOND = "cdcdcdcd-cdcd-cdcd-cdcd-cdcdcdcd0002";
const THIRD = "efefefef-efef-efef-efef-efefefef0003";
const VALID_INPUT = {
  deviceIdentifier: "0123456789abcdef0123456789abcdef",
  packUuids: [FIRST, SECOND, THIRD],
};
const VALID_OUTCOME = {
  results: [
    { packUuid: FIRST, outcome: "deleted" },
    { packUuid: SECOND, outcome: "notPresent" },
    { packUuid: THIRD, outcome: "deleted" },
  ],
  failure: null,
};

describe("deleteDeviceStories", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
  });

  it("hands Rust the device and the packs, in order, and resolves the validated outcome", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(VALID_OUTCOME);
    await expect(deleteDeviceStories(VALID_INPUT)).resolves.toEqual(
      VALID_OUTCOME,
    );
    expect(invoke).toHaveBeenCalledTimes(1);
    const [command, args] = vi.mocked(invoke).mock.calls[0]!;
    expect(command).toBe("delete_device_stories");
    expect((args as { input: unknown }).input).toEqual(VALID_INPUT);
  });

  it("forwards how many packs are settled, clamped to the batch and dropping non-finite ticks", async () => {
    vi.mocked(invoke).mockImplementationOnce(async (_cmd, args) => {
      const channel = (args as { onProgress?: ChannelLike } | undefined)
        ?.onProgress;
      channel?.onmessage?.(1);
      channel?.onmessage?.(Number.NaN); // non-finite → dropped
      channel?.onmessage?.(2);
      channel?.onmessage?.(9); // more than the batch holds → clamped to 3
      return VALID_OUTCOME;
    });
    const seen: number[] = [];
    await deleteDeviceStories(VALID_INPUT, (settled) => seen.push(settled));
    expect(seen).toEqual([1, 2, 3]);
  });

  it("resolves a batch a refusal stopped, with the refusal", async () => {
    const stopped = {
      results: [
        { packUuid: FIRST, outcome: "deleted" },
        { packUuid: SECOND, outcome: "failed" },
        { packUuid: THIRD, outcome: "notAttempted" },
      ],
      failure: {
        code: "DEVICE_DELETE_FAILED",
        message: "Suppression impossible: l'appareil a refusé l'écriture.",
        userAction: "Vérifie que l'appareil est bien connecté puis réessaie.",
        details: { source: "delete_rejected", cause: "write_rejected" },
      },
    };
    vi.mocked(invoke).mockResolvedValueOnce(stopped);
    await expect(deleteDeviceStories(VALID_INPUT)).resolves.toEqual(stopped);
  });

  it("normalizes a rejection before the first write into an AppError", async () => {
    const refusal = {
      code: "DEVICE_DELETE_FAILED",
      message: "Suppression impossible: l'appareil connecté a changé.",
      userAction: "Rebranche l'appareil souhaité puis réessaie la suppression.",
      details: { source: "device_changed", cause: "identifier_mismatch" },
    };
    vi.mocked(invoke).mockRejectedValueOnce(refusal);
    await expect(deleteDeviceStories(VALID_INPUT)).rejects.toEqual(refusal);
  });

  it("rejects a malformed input client-side before any round-trip", async () => {
    await expect(
      deleteDeviceStories({
        deviceIdentifier: VALID_INPUT.deviceIdentifier,
        packUuids: [],
      }),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(
      deleteDeviceStories({
        deviceIdentifier: VALID_INPUT.deviceIdentifier,
        packUuids: [FIRST, FIRST],
      }),
    ).rejects.toBeInstanceOf(TypeError);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("throws a drift error on a payload that does not match the contract", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({
      results: [{ packUuid: FIRST, outcome: "vanished" }],
      failure: null,
    });
    await expect(deleteDeviceStories(VALID_INPUT)).rejects.toBeInstanceOf(
      DeleteDeviceStoriesContractDriftError,
    );
  });
});
