import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../ipc/commands/device-reorder", () => ({
  reorderDeviceStories: vi.fn(),
}));

import { reorderDeviceStories } from "../../../ipc/commands/device-reorder";
import type { ReorderDeviceStoriesOutcome } from "../../../shared/ipc-contracts/device-reorder";

import { useDeviceStoryReorder } from "./use-device-story-reorder";

const DEVICE_0 = "00000000000000000000000000000000";
const DEVICE_1 = "11111111111111111111111111111111";
const DEVICE_2 = "22222222222222222222222222222222";
const A = "11111111-1111-1111-1111-1111aaaaaaaa";
const B = "22222222-2222-2222-2222-2222bbbbbbbb";
const C = "33333333-3333-3333-3333-3333cccccccc";

function written(deviceIdentifier: string | null): ReorderDeviceStoriesOutcome {
  return { count: 3, changed: true, deviceIdentifier };
}

const REFUSED = {
  code: "DEVICE_WRITE_FAILED" as const,
  message: "Réorganisation impossible: l'appareil a refusé l'écriture.",
  userAction: "Vérifie que l'appareil est bien connecté puis réessaie.",
  details: { source: "reorder_rejected", cause: "write_rejected" },
};

/** A promise settled from outside, to hold a write in flight. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function calls() {
  return vi.mocked(reorderDeviceStories).mock.calls.map(([input]) => input);
}

describe("useDeviceStoryReorder", () => {
  beforeEach(() => {
    vi.mocked(reorderDeviceStories).mockReset();
  });

  it("starts idle, with nothing pending", () => {
    const { result } = renderHook(() => useDeviceStoryReorder());
    expect(result.current.status).toEqual({ kind: "idle" });
    expect(result.current.pendingOrder).toBeNull();
  });

  it("writes the order asked for and reports the identifier the device then answers to", async () => {
    vi.mocked(reorderDeviceStories).mockResolvedValueOnce(written(DEVICE_1));
    const onReordered = vi.fn();
    const { result } = renderHook(() => useDeviceStoryReorder({ onReordered }));

    act(() => result.current.reorder(DEVICE_0, [A, C, B]));
    // The order asked for is what the screen shows at once.
    expect(result.current.pendingOrder).toEqual([A, C, B]);
    expect(result.current.status).toEqual({ kind: "saving" });

    await waitFor(() => expect(result.current.status).toEqual({ kind: "idle" }));
    expect(calls()).toEqual([
      { deviceIdentifier: DEVICE_0, orderedPackUuids: [A, C, B] },
    ]);
    expect(onReordered).toHaveBeenCalledTimes(1);
    expect(onReordered).toHaveBeenCalledWith({
      deviceIdentifier: DEVICE_1,
      order: [A, C, B],
    });
    // Still shown until the screen says it read the device again.
    expect(result.current.pendingOrder).toEqual([A, C, B]);
    act(() => result.current.acknowledge());
    expect(result.current.pendingOrder).toBeNull();
  });

  it("makes a move wait for the write in flight, presenting the identifier that write hands back", async () => {
    const first = deferred<ReorderDeviceStoriesOutcome>();
    vi.mocked(reorderDeviceStories)
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce(written(DEVICE_2));
    const onReordered = vi.fn();
    const { result } = renderHook(() => useDeviceStoryReorder({ onReordered }));

    act(() => result.current.reorder(DEVICE_0, [B, A, C]));
    // A second move while the first is being written: never refused, and
    // shown at once.
    act(() => result.current.reorder(DEVICE_0, [B, C, A]));
    expect(result.current.pendingOrder).toEqual([B, C, A]);
    expect(reorderDeviceStories).toHaveBeenCalledTimes(1);
    // Nothing is acknowledged while an order is being written.
    act(() => result.current.acknowledge());
    expect(result.current.pendingOrder).toEqual([B, C, A]);

    await act(async () => {
      first.resolve(written(DEVICE_1));
    });
    await waitFor(() => expect(result.current.status).toEqual({ kind: "idle" }));
    // The waiting order names the device by the identifier the first write
    // returned — the one the caller gave is stale by then.
    expect(calls()).toEqual([
      { deviceIdentifier: DEVICE_0, orderedPackUuids: [B, A, C] },
      { deviceIdentifier: DEVICE_1, orderedPackUuids: [B, C, A] },
    ]);
    // ONE report, for the last order written.
    expect(onReordered).toHaveBeenCalledTimes(1);
    expect(onReordered).toHaveBeenCalledWith({
      deviceIdentifier: DEVICE_2,
      order: [B, C, A],
    });
  });

  it("writes only the latest of the orders that waited", async () => {
    const first = deferred<ReorderDeviceStoriesOutcome>();
    vi.mocked(reorderDeviceStories)
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce(written(DEVICE_2));
    const { result } = renderHook(() => useDeviceStoryReorder());

    act(() => result.current.reorder(DEVICE_0, [B, A, C]));
    act(() => result.current.reorder(DEVICE_0, [B, C, A]));
    act(() => result.current.reorder(DEVICE_0, [C, B, A]));
    await act(async () => {
      first.resolve(written(DEVICE_1));
    });
    await waitFor(() => expect(result.current.status).toEqual({ kind: "idle" }));
    expect(calls().map((input) => input.orderedPackUuids)).toEqual([
      [B, A, C],
      [C, B, A],
    ]);
    expect(result.current.pendingOrder).toEqual([C, B, A]);
  });

  it("names the same device by its new identifier when the caller's detection lags behind", async () => {
    vi.mocked(reorderDeviceStories)
      .mockResolvedValueOnce(written(DEVICE_1))
      .mockResolvedValueOnce(written(DEVICE_2))
      .mockResolvedValueOnce(written(DEVICE_2));
    const { result } = renderHook(() => useDeviceStoryReorder());

    act(() => result.current.reorder(DEVICE_0, [B, A, C]));
    await waitFor(() => expect(result.current.status).toEqual({ kind: "idle" }));
    // The caller still holds the identifier from BEFORE the first write.
    act(() => result.current.reorder(DEVICE_0, [B, C, A]));
    await waitFor(() => expect(reorderDeviceStories).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.status).toEqual({ kind: "idle" }));
    // …and again, two writes behind.
    act(() => result.current.reorder(DEVICE_0, [C, B, A]));
    await waitFor(() => expect(reorderDeviceStories).toHaveBeenCalledTimes(3));
    expect(calls().map((input) => input.deviceIdentifier)).toEqual([
      DEVICE_0,
      DEVICE_1,
      DEVICE_2,
    ]);
  });

  it("presents the identifier the device answers to when an order it listed before comes back", async () => {
    // An identifier is a digest of the index: the order of the start,
    // written again, brings the first identifier back.
    vi.mocked(reorderDeviceStories)
      .mockResolvedValueOnce(written(DEVICE_1))
      .mockResolvedValueOnce(written(DEVICE_2))
      .mockResolvedValueOnce(written(DEVICE_0))
      .mockResolvedValueOnce(written(DEVICE_1));
    const { result } = renderHook(() => useDeviceStoryReorder());

    // Three moves, the caller reading the device again after each one.
    act(() => result.current.reorder(DEVICE_0, [B, A, C]));
    await waitFor(() => expect(result.current.status).toEqual({ kind: "idle" }));
    act(() => result.current.acknowledge());
    act(() => result.current.reorder(DEVICE_1, [B, C, A]));
    await waitFor(() => expect(reorderDeviceStories).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.status).toEqual({ kind: "idle" }));
    act(() => result.current.acknowledge());
    act(() => result.current.reorder(DEVICE_2, [A, B, C]));
    await waitFor(() => expect(reorderDeviceStories).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(result.current.status).toEqual({ kind: "idle" }));
    act(() => result.current.acknowledge());

    // The device answers to its first identifier again, and so does the
    // caller: that is the one presented, not one it replaced earlier.
    act(() => result.current.reorder(DEVICE_0, [A, C, B]));
    await waitFor(() => expect(reorderDeviceStories).toHaveBeenCalledTimes(4));
    expect(calls().map((input) => input.deviceIdentifier)).toEqual([
      DEVICE_0,
      DEVICE_1,
      DEVICE_2,
      DEVICE_0,
    ]);
  });

  it("follows an identifier that comes back while the caller's detection lags behind", async () => {
    vi.mocked(reorderDeviceStories)
      .mockResolvedValueOnce(written(DEVICE_1))
      .mockResolvedValueOnce(written(DEVICE_2))
      .mockResolvedValueOnce(written(DEVICE_0))
      .mockResolvedValueOnce(written(DEVICE_1));
    const { result } = renderHook(() => useDeviceStoryReorder());

    // The caller never reads the device in between: it names the identifier
    // of the start all along.
    for (const [index, order] of [
      [B, A, C],
      [B, C, A],
      [A, B, C],
      [A, C, B],
    ].entries()) {
      act(() => result.current.reorder(DEVICE_0, order));
      await waitFor(() =>
        expect(reorderDeviceStories).toHaveBeenCalledTimes(index + 1),
      );
      await waitFor(() =>
        expect(result.current.status).toEqual({ kind: "idle" }),
      );
    }
    expect(calls().map((input) => input.deviceIdentifier)).toEqual([
      DEVICE_0,
      DEVICE_1,
      DEVICE_2,
      // Back to the first identifier after the third write: presented as
      // the one the device answers to, not as one to look a successor up for.
      DEVICE_0,
    ]);
  });

  it("trusts the identifier the caller names once it has read the device again", async () => {
    vi.mocked(reorderDeviceStories)
      .mockResolvedValueOnce(written(DEVICE_1))
      .mockResolvedValueOnce(written(DEVICE_1));
    const { result } = renderHook(() => useDeviceStoryReorder());

    act(() => result.current.reorder(DEVICE_0, [B, A, C]));
    await waitFor(() => expect(result.current.status).toEqual({ kind: "idle" }));
    act(() => result.current.acknowledge());

    // Something else changed the device since (a story sent, another device
    // plugged in): the caller's identifier is the only one that stands.
    act(() => result.current.reorder(DEVICE_2, [B, C, A]));
    await waitFor(() => expect(reorderDeviceStories).toHaveBeenCalledTimes(2));
    expect(calls().map((input) => input.deviceIdentifier)).toEqual([
      DEVICE_0,
      DEVICE_2,
    ]);
  });

  it("trusts the identifier the caller names after a refusal", async () => {
    vi.mocked(reorderDeviceStories)
      .mockResolvedValueOnce(written(DEVICE_1))
      .mockRejectedValueOnce(REFUSED)
      .mockResolvedValueOnce(written(DEVICE_1));
    const { result } = renderHook(() => useDeviceStoryReorder());

    act(() => result.current.reorder(DEVICE_0, [B, A, C]));
    await waitFor(() => expect(result.current.status).toEqual({ kind: "idle" }));
    // Not read again yet: the identifier the first write returned stands…
    act(() => result.current.reorder(DEVICE_0, [B, C, A]));
    await waitFor(() => expect(result.current.status.kind).toBe("failed"));
    // …until a refusal: nothing is known of the device anymore.
    act(() => result.current.reorder(DEVICE_2, [C, B, A]));
    await waitFor(() => expect(reorderDeviceStories).toHaveBeenCalledTimes(3));
    expect(calls().map((input) => input.deviceIdentifier)).toEqual([
      DEVICE_0,
      DEVICE_1,
      DEVICE_2,
    ]);
  });

  it("drops the pending order on a refusal and asks for a re-read", async () => {
    vi.mocked(reorderDeviceStories).mockRejectedValueOnce(REFUSED);
    const onReordered = vi.fn();
    const onFailed = vi.fn();
    const { result } = renderHook(() =>
      useDeviceStoryReorder({ onReordered, onFailed }),
    );

    act(() => result.current.reorder(DEVICE_0, [A, C, B]));
    await waitFor(() => expect(result.current.status.kind).toBe("failed"));
    expect(result.current.status).toEqual({ kind: "failed", error: REFUSED });
    // The screen falls back to what the device lists.
    expect(result.current.pendingOrder).toBeNull();
    expect(onFailed).toHaveBeenCalledTimes(1);
    expect(onReordered).not.toHaveBeenCalled();

    act(() => result.current.dismissStatus());
    expect(result.current.status).toEqual({ kind: "idle" });
  });

  it("drops the orders that waited behind a refused write", async () => {
    const first = deferred<ReorderDeviceStoriesOutcome>();
    vi.mocked(reorderDeviceStories).mockImplementationOnce(() => first.promise);
    const onFailed = vi.fn();
    const { result } = renderHook(() => useDeviceStoryReorder({ onFailed }));

    act(() => result.current.reorder(DEVICE_0, [B, A, C]));
    act(() => result.current.reorder(DEVICE_0, [B, C, A]));
    await act(async () => {
      first.reject(REFUSED);
    });
    await waitFor(() => expect(result.current.status.kind).toBe("failed"));
    expect(reorderDeviceStories).toHaveBeenCalledTimes(1);
    expect(result.current.pendingOrder).toBeNull();
    expect(onFailed).toHaveBeenCalledTimes(1);

    // The next move starts afresh.
    vi.mocked(reorderDeviceStories).mockResolvedValueOnce(written(DEVICE_1));
    act(() => result.current.reorder(DEVICE_0, [C, A, B]));
    await waitFor(() => expect(result.current.status).toEqual({ kind: "idle" }));
    expect(reorderDeviceStories).toHaveBeenCalledTimes(2);
  });

  it("refuses an order that waited behind a write after which the device could not be read back", async () => {
    const first = deferred<ReorderDeviceStoriesOutcome>();
    vi.mocked(reorderDeviceStories).mockImplementationOnce(() => first.promise);
    const { result } = renderHook(() => useDeviceStoryReorder());

    act(() => result.current.reorder(DEVICE_0, [B, A, C]));
    act(() => result.current.reorder(DEVICE_0, [B, C, A]));
    await act(async () => {
      // Written, but the device is gone: nothing names it anymore.
      first.resolve(written(null));
    });
    await waitFor(() => expect(result.current.status.kind).toBe("failed"));
    expect(reorderDeviceStories).toHaveBeenCalledTimes(1);
    const status = result.current.status;
    if (status.kind !== "failed") throw new Error("failed expected");
    expect(status.error.message).toBe(
      "Réorganisation impossible: l'appareil connecté a changé.",
    );
    expect(status.error.details).toMatchObject({ source: "device_changed" });
  });

  it("reports a single write after which the device could not be read back as a success without an identifier", async () => {
    vi.mocked(reorderDeviceStories).mockResolvedValueOnce(written(null));
    const onReordered = vi.fn();
    const { result } = renderHook(() => useDeviceStoryReorder({ onReordered }));

    act(() => result.current.reorder(DEVICE_0, [A, C, B]));
    await waitFor(() => expect(result.current.status).toEqual({ kind: "idle" }));
    expect(onReordered).toHaveBeenCalledWith({
      deviceIdentifier: null,
      order: [A, C, B],
    });
  });

  it("never lets a throwing callback reclassify a written order", async () => {
    vi.mocked(reorderDeviceStories).mockResolvedValueOnce(written(DEVICE_1));
    const { result } = renderHook(() =>
      useDeviceStoryReorder({
        onReordered: () => {
          throw new Error("re-read failed");
        },
      }),
    );
    act(() => result.current.reorder(DEVICE_0, [A, C, B]));
    await waitFor(() => expect(result.current.status).toEqual({ kind: "idle" }));
    expect(result.current.pendingOrder).toEqual([A, C, B]);
  });
});
