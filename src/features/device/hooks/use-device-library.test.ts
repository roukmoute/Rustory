import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

vi.mock("../../../ipc/commands/device-library", async () => {
  const actual = await vi.importActual<
    typeof import("../../../ipc/commands/device-library")
  >("../../../ipc/commands/device-library");
  return {
    ...actual,
    readDeviceLibrary: vi.fn(),
  };
});

import {
  readDeviceLibrary,
  ReadDeviceLibraryContractDriftError,
} from "../../../ipc/commands/device-library";

import {
  invalidateDeviceLibraryCache,
  seedDeviceLibraryCache,
  useDeviceLibrary,
} from "./use-device-library";

const ID_A = "0123456789abcdef0123456789abcdef";
const ID_B = "fedcba9876543210fedcba9876543210";

const readable = (shortId: string) => ({
  kind: "readable" as const,
  deviceIdentifier: ID_A,
  stories: [{ uuid: `uuid-${shortId}`, shortId, hidden: false, contentPresent: true }],
});

function mockHandle(promise: Promise<unknown>): {
  promise: Promise<unknown>;
  cancel: () => void;
} {
  return { promise, cancel: vi.fn() };
}

describe("useDeviceLibrary", () => {
  beforeEach(() => {
    vi.mocked(readDeviceLibrary).mockReset();
    invalidateDeviceLibraryCache();
  });

  afterEach(() => {
    cleanup();
    invalidateDeviceLibraryCache();
  });

  it("stays idle and issues no IPC when there is no readable device", () => {
    const { result } = renderHook(() => useDeviceLibrary(null));
    act(() => invalidateDeviceLibraryCache());
    expect(result.current.state.kind).toBe("idle");
    expect(readDeviceLibrary).not.toHaveBeenCalled();
  });

  it("loads then transitions to ready with the device stories", async () => {
    vi.mocked(readDeviceLibrary).mockReturnValueOnce(
      mockHandle(Promise.resolve(readable("0000ABCD"))) as never,
    );
    const { result } = renderHook(() => useDeviceLibrary(ID_A));
    expect(result.current.state.kind).toBe("loading");
    await waitFor(() => expect(result.current.state.kind).toBe("ready"));
    if (result.current.state.kind === "ready") {
      expect(result.current.state.stories).toHaveLength(1);
      expect(result.current.state.stories[0].shortId).toBe("0000ABCD");
    }
  });

  it("loads a FLAM inventory exactly like a Lunii one (real wire, family-neutral hook)", async () => {
    // What the FLAM reader actually emits: a full lowercase story UUID
    // from the text index, its uppercase tail as shortId, hidden from
    // list.hidden. The hook has no family code — it must pass through.
    const flamReadable = {
      kind: "readable" as const,
      deviceIdentifier: ID_B,
      stories: [
        {
          uuid: "12345678-9abc-def0-1122-334455667788",
          shortId: "55667788",
          hidden: true,
          contentPresent: true,
          alreadyImported: false,
          title: null,
          titleSource: null,
          thumbnail: null,
        },
      ],
    };
    vi.mocked(readDeviceLibrary).mockReturnValueOnce(
      mockHandle(Promise.resolve(flamReadable)) as never,
    );
    const { result } = renderHook(() => useDeviceLibrary(ID_B));
    await waitFor(() => expect(result.current.state.kind).toBe("ready"));
    if (result.current.state.kind === "ready") {
      expect(result.current.state.stories).toHaveLength(1);
      expect(result.current.state.stories[0].uuid).toBe(
        "12345678-9abc-def0-1122-334455667788",
      );
      expect(result.current.state.stories[0].hidden).toBe(true);
    }
  });

  it("maps a none payload to idle (device gone between detection and read)", async () => {
    vi.mocked(readDeviceLibrary).mockReturnValueOnce(
      mockHandle(Promise.resolve({ kind: "none" })) as never,
    );
    const { result } = renderHook(() => useDeviceLibrary(ID_A));
    await waitFor(() => expect(result.current.state.kind).toBe("idle"));
  });

  it("maps an unsupported payload to idle", async () => {
    vi.mocked(readDeviceLibrary).mockReturnValueOnce(
      mockHandle(
        Promise.resolve({
          kind: "unsupported",
          reason: "metadataUnsupported",
          firmwareHint: null,
        }),
      ) as never,
    );
    const { result } = renderHook(() => useDeviceLibrary(ID_A));
    await waitFor(() => expect(result.current.state.kind).toBe("idle"));
  });

  it("surfaces a recoverable error when the read rejects (mid-read disconnect)", async () => {
    const err = {
      code: "DEVICE_SCAN_FAILED",
      message: "Lecture indisponible.",
      userAction: "Réessaie.",
      details: { source: "fs_read", kind: "not_found" },
    };
    vi.mocked(readDeviceLibrary).mockReturnValueOnce(
      mockHandle(Promise.reject(err)) as never,
    );
    const { result } = renderHook(() => useDeviceLibrary(ID_A));
    await waitFor(() => expect(result.current.state.kind).toBe("error"));
    if (result.current.state.kind === "error") {
      expect(result.current.state.error.code).toBe("DEVICE_SCAN_FAILED");
    }
  });

  it("keeps the displayed snapshot on a transient device_changed refusal (post-mutation identifier)", async () => {
    // A send/delete rewrites `.pi`, which CHANGES the content-derived
    // identifier: the route's immediate refresh still carries the old one
    // and Rust refuses with `device_changed`. That window self-heals (the
    // detection poll re-keys this hook), so the hook must NOT paint the
    // scary error over the user's own successful action.
    vi.mocked(readDeviceLibrary)
      .mockReturnValueOnce(mockHandle(Promise.resolve(readable("0000ABCD"))) as never)
      // Build the rejected promise AT CALL TIME (not eagerly), so the hook
      // attaches its `.catch` in the same tick — an eagerly-constructed
      // `Promise.reject` sitting through the `await waitFor` below would fire
      // as an unhandled rejection (which vitest fails the run on).
      .mockImplementationOnce(
        () =>
          mockHandle(
            Promise.reject({
              code: "DEVICE_SCAN_FAILED",
              message:
                "Lecture de la bibliothèque appareil indisponible: l'appareil connecté a changé.",
              userAction:
                "Rebranche l'appareil souhaité puis réessaie la lecture de la bibliothèque.",
              details: { source: "device_changed" },
            }),
          ) as never,
      );
    const { result } = renderHook(() => useDeviceLibrary(ID_A));
    await waitFor(() => expect(result.current.state.kind).toBe("ready"));

    act(() => {
      result.current.refresh();
    });
    // The refusal settles the refresh WITHOUT an error state: the ready
    // snapshot stays on screen.
    await waitFor(() => expect(result.current.isRefreshing).toBe(false));
    expect(result.current.state.kind).toBe("ready");
    if (result.current.state.kind === "ready") {
      expect(result.current.state.stories[0].shortId).toBe("0000ABCD");
    }
  });

  it("converts a drift error into a typed DEVICE_SCAN_FAILED AppError", async () => {
    vi.mocked(readDeviceLibrary).mockReturnValueOnce(
      mockHandle(
        Promise.reject(new ReadDeviceLibraryContractDriftError("nope", { raw: {} })),
      ) as never,
    );
    const { result } = renderHook(() => useDeviceLibrary(ID_A));
    await waitFor(() => expect(result.current.state.kind).toBe("error"));
    if (result.current.state.kind === "error") {
      expect(result.current.state.error.code).toBe("DEVICE_SCAN_FAILED");
    }
  });

  it("refresh() re-reads the current device", async () => {
    vi.mocked(readDeviceLibrary)
      .mockReturnValueOnce(mockHandle(Promise.resolve(readable("0000ABCD"))) as never)
      .mockReturnValueOnce(mockHandle(Promise.resolve(readable("0000BEEF"))) as never);
    const { result } = renderHook(() => useDeviceLibrary(ID_A));
    await waitFor(() => expect(result.current.state.kind).toBe("ready"));

    act(() => {
      result.current.refresh();
    });
    await waitFor(() => {
      expect(
        result.current.state.kind === "ready" &&
          result.current.state.stories[0].shortId === "0000BEEF",
      ).toBe(true);
    });
  });

  it("re-reads when the deviceIdentifier changes (another Lunii plugged)", async () => {
    vi.mocked(readDeviceLibrary).mockReturnValue(
      mockHandle(Promise.resolve(readable("0000ABCD"))) as never,
    );
    const { rerender } = renderHook(({ id }) => useDeviceLibrary(id), {
      initialProps: { id: ID_A as string | null },
    });
    await waitFor(() =>
      expect(vi.mocked(readDeviceLibrary).mock.calls.length).toBeGreaterThan(0),
    );
    const callsAfterFirst = vi.mocked(readDeviceLibrary).mock.calls.length;
    rerender({ id: ID_B });
    await waitFor(() =>
      expect(vi.mocked(readDeviceLibrary).mock.calls.length).toBeGreaterThan(
        callsAfterFirst,
      ),
    );
    expect(vi.mocked(readDeviceLibrary).mock.lastCall?.[0]).toBe(ID_B);
  });

  it("shows a seeded inventory at once when the same device comes back under another identifier, and reads on top of it", async () => {
    // First identifier: read normally.
    vi.mocked(readDeviceLibrary).mockReturnValueOnce(
      mockHandle(Promise.resolve(readable("0000ABCD"))) as never,
    );
    const { result, rerender } = renderHook(({ id }) => useDeviceLibrary(id), {
      initialProps: { id: ID_A as string | null },
    });
    await waitFor(() => expect(result.current.state.kind).toBe("ready"));

    // An operation rewrote the device's index: it now answers to ID_B, and
    // the caller knows what it lists there.
    const seeded = [
      {
        uuid: "uuid-0000BEEF",
        shortId: "0000BEEF",
        hidden: false,
        contentPresent: true,
      },
    ] as never;
    seedDeviceLibraryCache(ID_B, seeded);
    // The read under the new identifier is held.
    let settle!: (dto: unknown) => void;
    vi.mocked(readDeviceLibrary).mockReturnValueOnce(
      mockHandle(
        new Promise((resolve) => {
          settle = resolve;
        }),
      ) as never,
    );
    rerender({ id: ID_B });

    // No "loading" in between: the seeded stories show at once, while the
    // device is read on top of them.
    expect(result.current.state).toEqual({
      kind: "ready",
      stories: seeded,
      deviceIdentifier: ID_B,
    });
    expect(result.current.isRefreshing).toBe(true);
    expect(vi.mocked(readDeviceLibrary).mock.lastCall?.[0]).toBe(ID_B);

    // The device stays the authority: what it answers replaces the seed.
    await act(async () => {
      settle({ ...readable("0000F00D"), deviceIdentifier: ID_B });
    });
    expect(result.current.state).toMatchObject({
      kind: "ready",
      deviceIdentifier: ID_B,
      stories: [{ shortId: "0000F00D" }],
    });
    expect(result.current.isRefreshing).toBe(false);
  });

  it("clears to idle when the device identifier goes null", async () => {
    vi.mocked(readDeviceLibrary).mockReturnValue(
      mockHandle(Promise.resolve(readable("0000ABCD"))) as never,
    );
    const { result, rerender } = renderHook(({ id }) => useDeviceLibrary(id), {
      initialProps: { id: ID_A as string | null },
    });
    await waitFor(() => expect(result.current.state.kind).toBe("ready"));
    rerender({ id: null });
    expect(result.current.state.kind).toBe("idle");
  });

  it("cancels the in-flight read on unmount", () => {
    const cancel = vi.fn();
    vi.mocked(readDeviceLibrary).mockReturnValueOnce({
      promise: new Promise(() => undefined),
      cancel,
    } as never);
    const { unmount } = renderHook(() => useDeviceLibrary(ID_A));
    unmount();
    expect(cancel).toHaveBeenCalled();
    invalidateDeviceLibraryCache();
    expect(readDeviceLibrary).toHaveBeenCalledTimes(1);
  });

  it("ignores a stale response from a superseded read", async () => {
    let resolveFirst: ((v: unknown) => void) | undefined;
    vi.mocked(readDeviceLibrary)
      .mockReturnValueOnce(
        mockHandle(
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
        ) as never,
      )
      .mockReturnValueOnce(mockHandle(Promise.resolve(readable("0000BEEF"))) as never);

    const { result } = renderHook(() => useDeviceLibrary(ID_A));
    act(() => {
      result.current.refresh();
    });
    await waitFor(() => {
      expect(
        result.current.state.kind === "ready" &&
          result.current.state.stories[0].shortId === "0000BEEF",
      ).toBe(true);
    });

    // Late resolve of the superseded first read MUST be ignored.
    act(() => {
      resolveFirst?.(readable("0000ABCD"));
    });
    expect(
      result.current.state.kind === "ready" &&
        result.current.state.stories[0].shortId === "0000BEEF",
    ).toBe(true);
  });

  it("renders the cached snapshot immediately on remount (SWR)", async () => {
    vi.mocked(readDeviceLibrary).mockReturnValue(
      mockHandle(Promise.resolve(readable("0000ABCD"))) as never,
    );
    const first = renderHook(() => useDeviceLibrary(ID_A));
    await waitFor(() => expect(first.result.current.state.kind).toBe("ready"));
    first.unmount();

    const second = renderHook(() => useDeviceLibrary(ID_A));
    expect(second.result.current.state.kind).toBe("ready");
    expect(second.result.current.isRefreshing).toBe(true);
    await waitFor(() => expect(second.result.current.isRefreshing).toBe(false));
  });

  it("invalidateDeviceLibraryCache clears the SWR snapshot", async () => {
    vi.mocked(readDeviceLibrary).mockReturnValue(
      mockHandle(Promise.resolve(readable("0000ABCD"))) as never,
    );
    const first = renderHook(() => useDeviceLibrary(ID_A));
    await waitFor(() => expect(first.result.current.state.kind).toBe("ready"));
    first.unmount();

    invalidateDeviceLibraryCache();

    const second = renderHook(() => useDeviceLibrary(ID_A));
    expect(second.result.current.state.kind).toBe("loading");
    await waitFor(() => expect(second.result.current.state.kind).toBe("ready"));
  });

  it("re-reads mounted consumers when the catalog invalidates the inventory cache", async () => {
    vi.mocked(readDeviceLibrary).mockReturnValue(
      mockHandle(Promise.resolve(readable("0000ABCD"))) as never,
    );
    const first = renderHook(() => useDeviceLibrary(ID_A));
    const second = renderHook(() => useDeviceLibrary(ID_A));
    await waitFor(() => {
      expect(first.result.current.state.kind).toBe("ready");
      expect(second.result.current.state.kind).toBe("ready");
    });
    vi.mocked(readDeviceLibrary).mockReturnValue(
      mockHandle(Promise.resolve(readable("0000BEEF"))) as never,
    );

    act(() => invalidateDeviceLibraryCache());

    await waitFor(() => {
      for (const hook of [first, second]) {
        expect(hook.result.current.state).toMatchObject({
          kind: "ready",
          stories: [{ shortId: "0000BEEF" }],
        });
      }
    });
    expect(readDeviceLibrary).toHaveBeenCalledTimes(4);
  });

  it("prevents a pre-invalidation response from replacing the new inventory or its cache", async () => {
    let resolveOld!: (value: ReturnType<typeof readable>) => void;
    const oldRead = mockHandle(new Promise<ReturnType<typeof readable>>((resolve) => {
      resolveOld = resolve;
    }));
    vi.mocked(readDeviceLibrary)
      .mockReturnValueOnce(oldRead as never)
      .mockReturnValueOnce(mockHandle(Promise.resolve(readable("0000BEEF"))) as never)
      .mockReturnValue(mockHandle(new Promise(() => {})) as never);
    const first = renderHook(() => useDeviceLibrary(ID_A));

    act(() => invalidateDeviceLibraryCache());
    expect(oldRead.cancel).toHaveBeenCalledOnce();
    await waitFor(() => expect(first.result.current.state).toMatchObject({
      kind: "ready",
      stories: [{ shortId: "0000BEEF" }],
    }));
    await act(async () => resolveOld(readable("0000ABCD")));
    expect(first.result.current.state).toMatchObject({
      kind: "ready",
      stories: [{ shortId: "0000BEEF" }],
    });

    first.unmount();
    const second = renderHook(() => useDeviceLibrary(ID_A));
    expect(second.result.current.state).toMatchObject({
      kind: "ready",
      stories: [{ shortId: "0000BEEF" }],
    });
  });
});
