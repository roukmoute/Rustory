import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../ipc/commands/device-delete", () => ({
  deleteDeviceStories: vi.fn(),
}));

import { deleteDeviceStories } from "../../../ipc/commands/device-delete";
import type { DeleteDeviceStoriesOutcome } from "../../../shared/ipc-contracts/device-delete";
import {
  useDeviceStoryBulkDelete,
  type BulkDeleteStory,
} from "./use-device-story-bulk-delete";

const DEVICE = "00000000000000000000000000000000";
const STORIES: BulkDeleteStory[] = [
  { uuid: "abababab-abab-abab-abab-00000000000a", label: "La première" },
  { uuid: "abababab-abab-abab-abab-00000000000b", label: "La deuxième" },
  { uuid: "abababab-abab-abab-abab-00000000000c", label: "La troisième" },
];

const LAST_STORY = {
  code: "DEVICE_DELETE_FAILED" as const,
  message: "Suppression impossible: c'est la dernière histoire de l'appareil.",
  userAction:
    "Ajoute une autre histoire à l'appareil avant de supprimer celle-ci.",
  details: { source: "last_story" },
};

const DEVICE_CHANGED = {
  code: "DEVICE_DELETE_FAILED" as const,
  message: "Suppression impossible: l'appareil connecté a changé.",
  userAction: "Rebranche l'appareil souhaité puis réessaie la suppression.",
  details: { source: "device_changed", cause: "identifier_mismatch" },
};

/** A promise settled from outside, to hold a batch in flight. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function outcome(
  kinds: DeleteDeviceStoriesOutcome["results"][number]["outcome"][],
  failure: DeleteDeviceStoriesOutcome["failure"] = null,
): DeleteDeviceStoriesOutcome {
  return {
    results: kinds.map((kind, index) => ({
      packUuid: STORIES[index]!.uuid,
      outcome: kind,
    })),
    failure,
  };
}

beforeEach(() => {
  vi.mocked(deleteDeviceStories).mockReset();
});

describe("useDeviceStoryBulkDelete", () => {
  it("starts idle", () => {
    const { result } = renderHook(() => useDeviceStoryBulkDelete());
    expect(result.current.status).toEqual({ kind: "idle" });
  });

  it("deletes the whole selection in ONE command, in the order given", async () => {
    vi.mocked(deleteDeviceStories).mockResolvedValueOnce(
      outcome(["deleted", "notPresent", "deleted"]),
    );
    const onSettled = vi.fn();
    const { result } = renderHook(() =>
      useDeviceStoryBulkDelete({ onSettled }),
    );

    await act(async () => {
      await result.current.start(DEVICE, STORIES);
    });

    expect(deleteDeviceStories).toHaveBeenCalledTimes(1);
    expect(vi.mocked(deleteDeviceStories).mock.calls[0]![0]).toEqual({
      deviceIdentifier: DEVICE,
      packUuids: STORIES.map((s) => s.uuid),
    });
    expect(result.current.status).toEqual({
      kind: "done",
      total: 3,
      deleted: 2,
      alreadyAbsent: 1,
      remaining: [],
      failure: null,
    });
    // The route re-reads the device ONCE, when the batch settled.
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it("shows how many stories are settled while the batch runs", async () => {
    const pending = deferred<DeleteDeviceStoriesOutcome>();
    let tick: ((settled: number) => void) | undefined;
    vi.mocked(deleteDeviceStories).mockImplementationOnce(
      (_input, onProgress) => {
        tick = onProgress;
        return pending.promise;
      },
    );
    const { result } = renderHook(() => useDeviceStoryBulkDelete());

    let done!: Promise<void>;
    act(() => {
      done = result.current.start(DEVICE, STORIES);
    });
    expect(result.current.status).toEqual({
      kind: "deleting",
      total: 3,
      done: 0,
    });
    act(() => tick?.(2));
    expect(result.current.status).toMatchObject({ done: 2 });
    // A tick that arrives out of order never moves the count back.
    act(() => tick?.(1));
    expect(result.current.status).toMatchObject({ done: 2 });

    await act(async () => {
      pending.resolve(outcome(["deleted", "deleted", "deleted"]));
      await done;
    });
    // A late tick never resurrects "deleting".
    act(() => tick?.(3));
    expect(result.current.status.kind).toBe("done");
  });

  it("names the stories still on the device when a refusal stopped the batch", async () => {
    vi.mocked(deleteDeviceStories).mockResolvedValueOnce(
      outcome(["deleted", "failed", "notAttempted"], LAST_STORY),
    );
    const onSettled = vi.fn();
    const { result } = renderHook(() =>
      useDeviceStoryBulkDelete({ onSettled }),
    );

    await act(async () => {
      await result.current.start(DEVICE, STORIES);
    });

    expect(result.current.status).toEqual({
      kind: "done",
      total: 3,
      deleted: 1,
      alreadyAbsent: 0,
      remaining: [STORIES[1], STORIES[2]],
      failure: LAST_STORY,
    });
    // What was deleted changed the device: it is re-read all the same.
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it("counts a story the outcome does not name as still on the device", async () => {
    vi.mocked(deleteDeviceStories).mockResolvedValueOnce({
      results: [{ packUuid: STORIES[0]!.uuid, outcome: "deleted" }],
      failure: null,
    });
    const { result } = renderHook(() => useDeviceStoryBulkDelete());

    await act(async () => {
      await result.current.start(DEVICE, STORIES);
    });
    expect(result.current.status).toMatchObject({
      deleted: 1,
      remaining: [STORIES[1], STORIES[2]],
    });
  });

  it("reports a refusal before the first write as a failure, and still asks for a re-read", async () => {
    vi.mocked(deleteDeviceStories).mockRejectedValueOnce(DEVICE_CHANGED);
    const onSettled = vi.fn();
    const { result } = renderHook(() =>
      useDeviceStoryBulkDelete({ onSettled }),
    );

    await act(async () => {
      await result.current.start(DEVICE, STORIES);
    });
    expect(result.current.status).toEqual({
      kind: "failed",
      error: DEVICE_CHANGED,
    });
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it("never lets a throwing re-read reclassify what was deleted", async () => {
    vi.mocked(deleteDeviceStories).mockResolvedValueOnce(
      outcome(["deleted", "deleted", "deleted"]),
    );
    const { result } = renderHook(() =>
      useDeviceStoryBulkDelete({
        onSettled: () => {
          throw new Error("re-read failed");
        },
      }),
    );

    await act(async () => {
      await result.current.start(DEVICE, STORIES);
    });
    expect(result.current.status).toMatchObject({ kind: "done", deleted: 3 });
  });

  it("swallows a re-entrant start and cannot be dismissed while deleting", async () => {
    const pending = deferred<DeleteDeviceStoriesOutcome>();
    vi.mocked(deleteDeviceStories).mockImplementationOnce(
      () => pending.promise,
    );
    const { result } = renderHook(() => useDeviceStoryBulkDelete());

    let done!: Promise<void>;
    act(() => {
      done = result.current.start(DEVICE, STORIES);
    });
    await act(async () => {
      await result.current.start(DEVICE, STORIES.slice(0, 1));
    });
    expect(deleteDeviceStories).toHaveBeenCalledTimes(1);
    act(() => result.current.dismiss());
    expect(result.current.status.kind).toBe("deleting");

    await act(async () => {
      pending.resolve(outcome(["deleted", "deleted", "deleted"]));
      await done;
    });
    act(() => result.current.dismiss());
    expect(result.current.status).toEqual({ kind: "idle" });
  });

  it("does nothing for an empty selection", async () => {
    const { result } = renderHook(() => useDeviceStoryBulkDelete());
    await act(async () => {
      await result.current.start(DEVICE, []);
    });
    expect(deleteDeviceStories).not.toHaveBeenCalled();
    expect(result.current.status).toEqual({ kind: "idle" });
  });
});
