import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../ipc/commands/device-send", () => ({
  sendPackToDevice: vi.fn(),
}));

import { sendPackToDevice } from "../../../ipc/commands/device-send";
import type { SendPackProgress } from "../../../shared/ipc-contracts/device-send";
import {
  useDevicePackBulkSend,
  type BulkSendProgress,
  type BulkSendRun,
  type BulkSendStory,
} from "./use-device-pack-bulk-send";

const DEVICE_0 = "00000000000000000000000000000000";
const DEVICE_1 = "11111111111111111111111111111111";
const DEVICE_2 = "22222222222222222222222222222222";

const STORIES: BulkSendStory[] = [
  { id: "0197a5d0-0000-7000-8000-00000000000a", title: "La première" },
  { id: "0197a5d0-0000-7000-8000-00000000000b", title: "La deuxième" },
  { id: "0197a5d0-0000-7000-8000-00000000000c", title: "La troisième" },
];

function sentOutcome(pack: string, deviceIdentifier: string | null) {
  return {
    packUuid: `abababab-abab-abab-abab-00000000000${pack}`,
    imageCount: 1,
    audioCount: 2,
    alreadyUpToDate: false,
    deviceIdentifier,
  };
}

const NO_AUDIO = {
  code: "DEVICE_WRITE_FAILED" as const,
  message: "Envoi impossible: cette histoire n'a aucun épisode.",
  userAction: "Ajoute un épisode puis relance l'envoi.",
  details: { source: "story_pack", cause: "empty" },
};

const DEVICE_GONE = {
  code: "DEVICE_WRITE_FAILED" as const,
  message: "Envoi impossible: l'appareil connecté a changé.",
  userAction: "Rebranche la Lunii puis relance l'envoi.",
  details: { source: "device_changed", cause: "device_absent" },
};

/** A promise settled from outside, to hold a send in flight. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.mocked(sendPackToDevice).mockReset();
});

describe("useDevicePackBulkSend", () => {
  it("starts idle", () => {
    const { result } = renderHook(() => useDevicePackBulkSend());
    expect(result.current.status).toEqual({ kind: "idle" });
  });

  it("sends each story in order, presenting the identifier the previous send handed back", async () => {
    vi.mocked(sendPackToDevice)
      .mockResolvedValueOnce(sentOutcome("a", DEVICE_1))
      .mockResolvedValueOnce(sentOutcome("b", DEVICE_2))
      // A pack that was already there is replaced: the identifier stays.
      .mockResolvedValueOnce(sentOutcome("c", DEVICE_2));
    const onCompleted = vi.fn();
    const { result } = renderHook(() => useDevicePackBulkSend({ onCompleted }));

    await act(async () => {
      await result.current.start(DEVICE_0, STORIES);
    });

    expect(
      vi.mocked(sendPackToDevice).mock.calls.map(([input]) => input),
    ).toEqual([
      { deviceIdentifier: DEVICE_0, storyId: STORIES[0]!.id },
      { deviceIdentifier: DEVICE_1, storyId: STORIES[1]!.id },
      { deviceIdentifier: DEVICE_2, storyId: STORIES[2]!.id },
    ]);
    const status = result.current.status;
    if (status.kind !== "done") throw new Error("done expected");
    expect(status).toMatchObject({
      total: 3,
      sent: 3,
      upToDate: 0,
      failed: 0,
      notSent: 0,
      stoppedBy: null,
    });
    expect(status.results.map((r) => [r.kind, r.story.title])).toEqual([
      ["sent", "La première"],
      ["sent", "La deuxième"],
      ["sent", "La troisième"],
    ]);
    // The route re-reads the device ONCE, when the batch settled.
    expect(onCompleted).toHaveBeenCalledTimes(1);
  });

  it("shows the story in progress, its percent and its phase", async () => {
    const first = deferred<ReturnType<typeof sentOutcome>>();
    let tick: ((progress: SendPackProgress) => void) | undefined;
    vi.mocked(sendPackToDevice)
      .mockImplementationOnce((_input, onProgress) => {
        tick = onProgress;
        return first.promise;
      })
      .mockResolvedValueOnce(sentOutcome("b", DEVICE_2));
    const { result } = renderHook(() => useDevicePackBulkSend());

    let done!: Promise<void>;
    act(() => {
      done = result.current.start(DEVICE_0, STORIES.slice(0, 2));
    });
    expect(result.current.status).toEqual({
      kind: "sending",
      total: 2,
      done: 0,
      current: STORIES[0],
      progress: null,
      phase: "preparing",
      sent: 0,
      upToDate: 0,
      failed: 0,
      stopRequested: false,
    });
    act(() => tick?.({ percent: 40, phase: "preparing" }));
    expect(result.current.status).toMatchObject({
      progress: 40,
      phase: "preparing",
    });
    act(() => tick?.({ percent: 60, phase: "writing" }));
    expect(result.current.status).toMatchObject({
      progress: 60,
      phase: "writing",
    });

    await act(async () => {
      first.resolve(sentOutcome("a", DEVICE_1));
      await done;
    });
    // A late tick of the first story never resurrects "sending".
    act(() => tick?.({ percent: 90, phase: "writing" }));
    expect(result.current.status.kind).toBe("done");
  });

  it("lets an item say how it is sent, hands it the device at its turn and follows what it says it does", async () => {
    // Two dropped archives around a story of the library: each item of its
    // own kind reaches the device its own way, in the one batch.
    const first = deferred<ReturnType<typeof sentOutcome>>();
    let tick: ((progress: BulkSendProgress) => void) | undefined;
    const runFirst = vi.fn<BulkSendRun>((_device, onProgress) => {
      tick = onProgress;
      return first.promise;
    });
    const runThird = vi.fn<BulkSendRun>(async () => sentOutcome("c", DEVICE_2));
    vi.mocked(sendPackToDevice).mockResolvedValueOnce(sentOutcome("b", DEVICE_1));
    const { result } = renderHook(() => useDevicePackBulkSend());

    let done!: Promise<void>;
    act(() => {
      done = result.current.start(DEVICE_0, [
        { id: "dropped-archive-0", title: "Le renard", run: runFirst },
        STORIES[1]!,
        { id: "dropped-archive-2", title: "La lune", run: runThird },
      ]);
    });
    expect(runFirst).toHaveBeenCalledWith(DEVICE_0, expect.any(Function));
    // What the item says it is doing — adding to the library included.
    act(() => tick?.({ percent: null, phase: "adding" }));
    expect(result.current.status).toMatchObject({
      kind: "sending",
      current: { id: "dropped-archive-0", title: "Le renard" },
      progress: null,
      phase: "adding",
    });
    act(() => tick?.({ percent: 30, phase: "adding" }));
    expect(result.current.status).toMatchObject({ progress: 30, phase: "adding" });
    act(() => tick?.({ percent: 60, phase: "writing" }));
    expect(result.current.status).toMatchObject({ progress: 60, phase: "writing" });

    await act(async () => {
      first.resolve(sentOutcome("a", DEVICE_1));
      await done;
    });
    // The library story is sent as every selected story is, to the device
    // as the first item left it; the third item gets the device after it.
    expect(sendPackToDevice).toHaveBeenCalledWith(
      { deviceIdentifier: DEVICE_1, storyId: STORIES[1]!.id },
      expect.any(Function),
    );
    expect(runThird).toHaveBeenCalledWith(DEVICE_1, expect.any(Function));
    const status = result.current.status;
    if (status.kind !== "done") throw new Error("done expected");
    expect(status).toMatchObject({ total: 3, sent: 3, failed: 0, notSent: 0 });
    expect(status.results.map((r) => [r.kind, r.story.title])).toEqual([
      ["sent", "Le renard"],
      ["sent", "La deuxième"],
      ["sent", "La lune"],
    ]);
  });

  it("counts an item whose own way fails as a failure, with its reason, and goes on", async () => {
    const refusal = {
      code: "IMPORT_FAILED" as const,
      message: "Création impossible: un fichier de l'archive n'a pas pu être lu.",
      userAction: "Vérifie le contenu de l'archive puis réessaie.",
      details: { source: "file_read", stage: "entry_read" },
    };
    const failing = vi.fn<BulkSendRun>(async () => {
      throw refusal;
    });
    const working = vi.fn<BulkSendRun>(async () => sentOutcome("b", DEVICE_1));
    const { result } = renderHook(() => useDevicePackBulkSend());
    await act(async () => {
      await result.current.start(DEVICE_0, [
        { id: "dropped-archive-0", title: "Le renard", run: failing },
        { id: "dropped-archive-1", title: "La lune", run: working },
      ]);
    });
    // The device did not move for the next item.
    expect(working).toHaveBeenCalledWith(DEVICE_0, expect.any(Function));
    const status = result.current.status;
    if (status.kind !== "done") throw new Error("done expected");
    expect(status).toMatchObject({ sent: 1, failed: 1, notSent: 0 });
    expect(status.results[0]).toMatchObject({
      kind: "failed",
      error: { message: refusal.message },
    });
  });

  it("counts apart a story the device already held, and goes on with the same device", async () => {
    vi.mocked(sendPackToDevice)
      .mockResolvedValueOnce(sentOutcome("a", DEVICE_1))
      // Rust found the device already holding the second story as it is:
      // nothing written, the pack index did not move.
      .mockResolvedValueOnce({
        ...sentOutcome("b", DEVICE_1),
        alreadyUpToDate: true,
      })
      .mockResolvedValueOnce(sentOutcome("c", DEVICE_2));
    const { result } = renderHook(() => useDevicePackBulkSend());

    await act(async () => {
      await result.current.start(DEVICE_0, STORIES);
    });

    expect(
      vi.mocked(sendPackToDevice).mock.calls.map(([input]) => input.deviceIdentifier),
    ).toEqual([DEVICE_0, DEVICE_1, DEVICE_1]);
    const status = result.current.status;
    if (status.kind !== "done") throw new Error("done expected");
    expect(status).toMatchObject({
      total: 3,
      sent: 2,
      upToDate: 1,
      failed: 0,
      notSent: 0,
      stoppedBy: null,
    });
    expect(status.results.map((r) => [r.kind, r.story.title])).toEqual([
      ["sent", "La première"],
      ["upToDate", "La deuxième"],
      ["sent", "La troisième"],
    ]);
  });

  it("never aborts the batch on one story's own refusal, and keeps the same device", async () => {
    vi.mocked(sendPackToDevice)
      .mockRejectedValueOnce(NO_AUDIO)
      .mockResolvedValueOnce(sentOutcome("b", DEVICE_1))
      .mockResolvedValueOnce(sentOutcome("c", DEVICE_2));
    const { result } = renderHook(() => useDevicePackBulkSend());

    await act(async () => {
      await result.current.start(DEVICE_0, STORIES);
    });
    // A refused send wrote nothing: the device still answers to the
    // identifier it had.
    expect(
      vi.mocked(sendPackToDevice).mock.calls.map(([input]) => input.deviceIdentifier),
    ).toEqual([DEVICE_0, DEVICE_0, DEVICE_1]);
    const status = result.current.status;
    if (status.kind !== "done") throw new Error("done expected");
    expect(status).toMatchObject({ sent: 2, failed: 1, notSent: 0, stoppedBy: null });
    expect(status.results[0]).toMatchObject({
      kind: "failed",
      error: { message: "Envoi impossible: cette histoire n'a aucun épisode." },
    });
  });

  it("stops when the device is gone: the next stories could only fail the same way", async () => {
    vi.mocked(sendPackToDevice)
      .mockResolvedValueOnce(sentOutcome("a", DEVICE_1))
      .mockRejectedValueOnce(DEVICE_GONE);
    const onCompleted = vi.fn();
    const { result } = renderHook(() => useDevicePackBulkSend({ onCompleted }));

    await act(async () => {
      await result.current.start(DEVICE_0, STORIES);
    });
    expect(sendPackToDevice).toHaveBeenCalledTimes(2);
    const status = result.current.status;
    if (status.kind !== "done") throw new Error("done expected");
    expect(status).toMatchObject({
      sent: 1,
      upToDate: 0,
      failed: 1,
      notSent: 1,
      stoppedBy: "deviceLost",
    });
    expect(status.results.map((r) => r.kind)).toEqual([
      "sent",
      "failed",
      "notSent",
    ]);
    expect(onCompleted).toHaveBeenCalledTimes(1);
  });

  it("stops after a story that was written to a device it could not read back", async () => {
    vi.mocked(sendPackToDevice).mockResolvedValueOnce(sentOutcome("a", null));
    const { result } = renderHook(() => useDevicePackBulkSend());

    await act(async () => {
      await result.current.start(DEVICE_0, STORIES);
    });
    // The story IS on the device; nothing more is sent blind.
    expect(sendPackToDevice).toHaveBeenCalledTimes(1);
    expect(result.current.status).toMatchObject({
      kind: "done",
      sent: 1,
      upToDate: 0,
      failed: 0,
      notSent: 2,
      stoppedBy: "deviceLost",
    });
  });

  it("lets the story in progress finish on a requested stop and sends nothing more", async () => {
    const first = deferred<ReturnType<typeof sentOutcome>>();
    vi.mocked(sendPackToDevice).mockImplementationOnce(() => first.promise);
    const { result } = renderHook(() => useDevicePackBulkSend());

    let done!: Promise<void>;
    act(() => {
      done = result.current.start(DEVICE_0, STORIES);
    });
    act(() => result.current.requestStop());
    expect(result.current.status).toMatchObject({
      kind: "sending",
      stopRequested: true,
    });
    await act(async () => {
      first.resolve(sentOutcome("a", DEVICE_1));
      await done;
    });
    expect(sendPackToDevice).toHaveBeenCalledTimes(1);
    const status = result.current.status;
    if (status.kind !== "done") throw new Error("done expected");
    expect(status).toMatchObject({
      sent: 1,
      upToDate: 0,
      failed: 0,
      notSent: 2,
      stoppedBy: "stopRequested",
    });
    expect(status.results.map((r) => r.kind)).toEqual([
      "sent",
      "notSent",
      "notSent",
    ]);
  });

  it("swallows a re-entrant start and cannot be dismissed while sending", async () => {
    const first = deferred<ReturnType<typeof sentOutcome>>();
    vi.mocked(sendPackToDevice).mockImplementationOnce(() => first.promise);
    const { result } = renderHook(() => useDevicePackBulkSend());

    let done!: Promise<void>;
    act(() => {
      done = result.current.start(DEVICE_0, STORIES.slice(0, 1));
    });
    await act(async () => {
      await result.current.start(DEVICE_0, STORIES);
    });
    expect(sendPackToDevice).toHaveBeenCalledTimes(1);
    act(() => result.current.dismiss());
    expect(result.current.status.kind).toBe("sending");

    await act(async () => {
      first.resolve(sentOutcome("a", DEVICE_1));
      await done;
    });
    expect(result.current.status.kind).toBe("done");
    act(() => result.current.dismiss());
    expect(result.current.status).toEqual({ kind: "idle" });
  });

  it("does nothing for an empty selection", async () => {
    const { result } = renderHook(() => useDevicePackBulkSend());
    await act(async () => {
      await result.current.start(DEVICE_0, []);
    });
    expect(sendPackToDevice).not.toHaveBeenCalled();
    expect(result.current.status).toEqual({ kind: "idle" });
  });
});
