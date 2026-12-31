import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../ipc/commands/story-transfer", async () => {
  const actual = await vi.importActual<
    typeof import("../../../ipc/commands/story-transfer")
  >("../../../ipc/commands/story-transfer");
  return {
    ...actual,
    startTransferStory: vi.fn(),
    readTransferState: vi.fn(),
    readTransferOutcome: vi.fn(),
    discardTransferOutcome: vi.fn(),
  };
});

vi.mock("../../../ipc/events/job-events", () => ({
  subscribeJobEvents: vi.fn(),
}));

import {
  discardTransferOutcome,
  readTransferOutcome,
  readTransferState,
  startTransferStory,
  TransferContractDriftError,
} from "../../../ipc/commands/story-transfer";
import { subscribeJobEvents } from "../../../ipc/events/job-events";
import type { JobSubscription } from "../../../ipc/events/job-events";
import { useJobShell } from "../../../shell/state/job-shell-store";

import { useStoryTransfer } from "./use-story-transfer";

const STORY = "0197a5d0-0000-7000-8000-000000000000";
const DEVICE = "0123456789abcdef0123456789abcdef";

let subscriptions: JobSubscription[] = [];
let unsubscribeSpies: Array<() => void> = [];

function lastSubscription(): JobSubscription {
  const sub = subscriptions[subscriptions.length - 1];
  if (!sub) throw new Error("no subscription captured");
  return sub;
}

function lastUnsubscribe(): () => void {
  const fn = unsubscribeSpies[unsubscribeSpies.length - 1];
  if (!fn) throw new Error("no unsubscribe captured");
  return fn;
}

const progress = (
  phase: "preflight" | "transfer" | "verify",
  sequence: number,
) => ({
  jobId: "j1",
  jobType: "transfer_story",
  targetStoryId: STORY,
  phase,
  progress: null,
  sequence,
  message: null,
});

const completed = (sequence: number) => ({
  jobId: "j1",
  jobType: "transfer_story",
  targetStoryId: STORY,
  sequence,
});

const failed = (sequence: number) => ({
  jobId: "j1",
  jobType: "transfer_story",
  targetStoryId: STORY,
  sequence,
  errorCode: "TRANSFER_FAILED",
  errorMessage: "Transfert interrompu : l'appareil connecté a changé.",
  userAction: "Rebranche la Lunii puis relance l'envoi.",
});

// A `job:failed` whose device-mutation signal marks the write as having STARTED
// (AC2 — the device may hold a partial copy).
const failedIncomplete = (sequence: number) => ({
  ...failed(sequence),
  errorMessage: "L'appareil peut contenir une copie partielle.",
  userAction: "Relance l'envoi pour rétablir un état sûr.",
  completeness: "incomplete" as const,
  cause: "writeRejected" as const,
});

// A `job:failed` carrying the verify `partial` verdict (état partiel) — distinct
// from a write-phase `incomplete`.
const failedPartial = (sequence: number) => ({
  ...failed(sequence),
  errorMessage:
    "Envoi dans un état partiel : certains éléments n'ont pas pu être confirmés sur la Lunii.",
  userAction: "Relance l'envoi pour rétablir un état sûr.",
  verifyVerdict: "partial" as const,
});

// The AC2 summary lines, composed in Rust (here scripted as ready-made strings).
const SUMMARY = {
  changed: "« Mon histoire » est maintenant sur la Lunii.",
  unchanged: "2 autres histoires de l'appareil restent inchangées.",
};

// A transfer `job:completed` carrying the verified summary ON the terminal (F1).
const completedVerified = (sequence: number) => ({
  ...completed(sequence),
  summary: SUMMARY,
});

// The authoritative re-read confirming the verify success, carrying the AC2
// summary lines (used by the catch-up / standalone re-read path).
const verifiedState = {
  kind: "verified" as const,
  deviceIdentifier: DEVICE,
  story: { id: STORY, title: "Mon histoire" },
  summary: SUMMARY,
};

describe("useStoryTransfer", () => {
  beforeEach(() => {
    subscriptions = [];
    unsubscribeSpies = [];
    vi.mocked(startTransferStory).mockReset();
    vi.mocked(readTransferState).mockReset();
    vi.mocked(readTransferOutcome).mockReset();
    vi.mocked(discardTransferOutcome).mockReset();
    // Defaults: no durable memory, and a purge that succeeds. Individual tests
    // override these to script a remembered terminal or a purge failure.
    vi.mocked(readTransferOutcome).mockResolvedValue(null);
    vi.mocked(discardTransferOutcome).mockResolvedValue(undefined);
    vi.mocked(subscribeJobEvents).mockReset();
    vi.mocked(subscribeJobEvents).mockImplementation((sub) => {
      subscriptions.push(sub);
      const unsubscribe = vi.fn();
      unsubscribeSpies.push(unsubscribe);
      return unsubscribe;
    });
    useJobShell.setState({ activeJobs: new Map() });
    // Default catch-up re-read: idle, so it does not interfere with the live
    // phase progression unless a test scripts a terminal first.
    vi.mocked(readTransferState).mockResolvedValue({ kind: "idle" });
  });

  it("starts idle; send() with an empty id is a no-op", () => {
    const { result } = renderHook(() => useStoryTransfer());
    expect(result.current.state.kind).toBe("idle");
    act(() => result.current.send("", DEVICE));
    act(() => result.current.send(STORY, ""));
    expect(startTransferStory).not.toHaveBeenCalled();
  });

  it("optimistically enters transferring for the targeted story", () => {
    vi.mocked(startTransferStory).mockReturnValue(new Promise(() => undefined));
    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.send(STORY, DEVICE));
    expect(result.current.state).toEqual({
      kind: "transferring",
      storyId: STORY,
      progress: null,
      phase: null,
    });
  });

  it("drives the live phases (incl. verify) then settles verified FROM the completed event (F1)", async () => {
    vi.mocked(startTransferStory).mockResolvedValue({ jobId: "j1", storyId: STORY });
    // The re-read folds to idle (the pre-write identifier no longer resolves the
    // device after `.pi` changed) — yet the success must NOT be lost: it is settled
    // straight from the terminal event's summary.
    vi.mocked(readTransferState).mockResolvedValue({ kind: "idle" });

    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.send(STORY, DEVICE));
    await waitFor(() => expect(subscribeJobEvents).toHaveBeenCalled());

    act(() => lastSubscription().onProgress(progress("preflight", 1)));
    expect(result.current.state.kind).toBe("transferring");
    act(() => lastSubscription().onProgress(progress("transfer", 2)));
    expect(result.current.state.kind).toBe("transferring");
    // The FINAL verify phase stays a transient `transferring` carrying phase=verify
    // (the panel renders the distinct "écriture effectuée — vérification à venir").
    act(() => lastSubscription().onProgress(progress("verify", 3)));
    expect(result.current.state).toMatchObject({
      kind: "transferring",
      phase: "verify",
    });

    act(() => lastSubscription().onCompleted(completedVerified(4)));
    await waitFor(() => expect(result.current.state.kind).toBe("verified"));
    if (result.current.state.kind === "verified") {
      expect(result.current.state.storyId).toBe(STORY);
      // The summary lines are rendered verbatim (composed in Rust).
      expect(result.current.state.summary.changed).toContain("Mon histoire");
      expect(result.current.state.summary.unchanged).toMatch(
        /2 autres histoires/i,
      );
    }
  });

  it("maps a job:failed with verifyVerdict 'partial' to the partial terminal, distinct from incomplete/retryable (AC3)", async () => {
    vi.mocked(startTransferStory).mockResolvedValue({ jobId: "j1", storyId: STORY });
    vi.mocked(readTransferState).mockResolvedValue({ kind: "idle" });

    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.send(STORY, DEVICE));
    await waitFor(() => expect(subscribeJobEvents).toHaveBeenCalled());
    act(() => lastSubscription().onFailed(failedPartial(4)));

    await waitFor(() => expect(result.current.state.kind).toBe("partial"));
    expect(result.current.state.kind).not.toBe("incomplete");
    expect(result.current.state.kind).not.toBe("retryable");
    if (result.current.state.kind === "partial") {
      expect(result.current.state.storyId).toBe(STORY);
      expect(result.current.state.message).toMatch(/état partiel/i);
      expect(result.current.state.userAction).toMatch(/rétablir un état sûr/i);
    }
  });

  it("never claims verified when the completed re-read cannot confirm the device (folds to idle) — honest recoverable instead (F1/AC3)", async () => {
    vi.mocked(startTransferStory).mockResolvedValue({ jobId: "j1", storyId: STORY });
    // Both the catch-up and the onCompleted re-read fold to idle (device gone):
    // the device cannot confirm the write, so success must NOT be claimed.
    vi.mocked(readTransferState).mockResolvedValue({ kind: "idle" });

    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.send(STORY, DEVICE));
    await waitFor(() => expect(subscribeJobEvents).toHaveBeenCalled());
    act(() => lastSubscription().onCompleted(completed(3)));

    await waitFor(() => expect(result.current.state.kind).toBe("retryable"));
    expect(result.current.state.kind).not.toBe("verified");
    if (result.current.state.kind === "retryable") {
      expect(result.current.state.storyId).toBe(STORY);
      // Honest "non confirmé" — never any success vocabulary.
      expect(result.current.state.message).toMatch(/non confirmé/i);
      expect(result.current.state.message).not.toMatch(/transférée et vérifiée/i);
      expect(result.current.state.userAction).toMatch(/relance/i);
    }
  });

  it("the catch-up re-read reconciles to the verified terminal when the event is missed", async () => {
    vi.mocked(startTransferStory).mockResolvedValue({ jobId: "j1", storyId: STORY });
    // The write+verify finished before the subscription registered: NO event fires,
    // but the catch-up re-read still reaches the verified terminal.
    vi.mocked(readTransferState).mockResolvedValue(verifiedState);

    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.send(STORY, DEVICE));
    await waitFor(() => expect(result.current.state.kind).toBe("verified"));
  });

  it("recovers a MISSED job:failed from the durable memory when a fast pre-mutation rejection leaves the device re-read idle (no stuck spinner)", async () => {
    vi.mocked(startTransferStory).mockResolvedValue({ jobId: "j1", storyId: STORY });
    // A write REJECTED before mutating the device: the catch-up device re-read can
    // never prove a terminal (stays idle), and the `job:failed` event fired before the
    // async subscription registered, so it is NEVER delivered here. The recoverable
    // failure must still surface — from the durable memory (persisted before the
    // event, F5) — instead of leaving the panel stuck on "transferring".
    vi.mocked(readTransferState).mockResolvedValue({ kind: "idle" });
    vi.mocked(readTransferOutcome).mockResolvedValue({
      storyId: STORY,
      terminalKind: "retryable",
      cause: "writeRejected",
      message: "Envoi interrompu : la Lunii a refusé l'enregistrement de l'histoire.",
      userAction: "Vérifie l'espace disponible sur la Lunii puis relance l'envoi.",
      // Recorded for THIS attempt (after it started).
      recordedAt: new Date(Date.now() + 60_000).toISOString(),
    });

    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.send(STORY, DEVICE));

    // No live event is ever fired; the panel must still settle the recoverable failure.
    await waitFor(() => expect(result.current.state.kind).toBe("retryable"));
    if (result.current.state.kind === "retryable") {
      expect(result.current.state.storyId).toBe(STORY);
      expect(result.current.state.cause).toBe("writeRejected");
      expect(result.current.state.message).toMatch(/a refusé l'enregistrement/i);
    }
    // The live subscription is torn down once the terminal is recovered.
    await waitFor(() => expect(lastUnsubscribe()).toHaveBeenCalled());
  });

  it("the catch-up never settles from a STALE prior outcome while a fresh (slow) transfer is in flight", async () => {
    vi.mocked(startTransferStory).mockResolvedValue({ jobId: "j1", storyId: STORY });
    vi.mocked(readTransferState).mockResolvedValue({ kind: "idle" });
    // A lingering outcome from a PREVIOUS attempt (recorded long before this one
    // started): the catch-up must ignore it so a genuinely in-flight retry keeps its
    // live phases instead of snapping back to the old failure.
    vi.mocked(readTransferOutcome).mockResolvedValue({
      storyId: STORY,
      terminalKind: "retryable",
      cause: "deviceChanged",
      message: "Envoi interrompu : l'appareil connecté a changé.",
      userAction: "Rebranche la Lunii souhaitée puis relance l'envoi.",
      recordedAt: "2020-01-01T00:00:00.000Z",
    });

    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.send(STORY, DEVICE));
    await waitFor(() => expect(readTransferOutcome).toHaveBeenCalled());
    // Flush the resolved-outcome handler — the stale guard bails without settling.
    await act(async () => {});
    expect(result.current.state.kind).toBe("transferring");

    // The real live terminal still settles it.
    act(() => lastSubscription().onFailed(failed(1)));
    await waitFor(() => expect(result.current.state.kind).toBe("retryable"));
  });

  it("a late progress event never regresses a settled terminal", async () => {
    vi.mocked(startTransferStory).mockResolvedValue({ jobId: "j1", storyId: STORY });
    vi.mocked(readTransferState).mockResolvedValue(verifiedState);

    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.send(STORY, DEVICE));
    await waitFor(() => expect(result.current.state.kind).toBe("verified"));
    expect(lastUnsubscribe()).toHaveBeenCalled();
    act(() => lastSubscription().onProgress(progress("verify", 9)));
    expect(result.current.state.kind).toBe("verified");
  });

  it("pins the authoritative re-read to the targeted device (C1)", async () => {
    vi.mocked(startTransferStory).mockResolvedValue({ jobId: "j1", storyId: STORY });
    vi.mocked(readTransferState).mockResolvedValue({ kind: "idle" });

    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.send(STORY, DEVICE));
    await waitFor(() => expect(readTransferState).toHaveBeenCalled());
    // The re-read must prove the pack on the TARGETED device, not on any
    // writable Lunii connected at the terminal.
    expect(readTransferState).toHaveBeenCalledWith({
      storyId: STORY,
      deviceIdentifier: DEVICE,
    });
  });

  it("ignores a second re-read once the job is settled (C2)", async () => {
    vi.mocked(startTransferStory).mockResolvedValue({ jobId: "j1", storyId: STORY });
    // Catch-up re-read confirms `verified` (settles the job); the later
    // onCompleted re-read folds to idle and MUST be ignored — never flipping the
    // already-settled terminal nor re-running a redundant scan.
    vi.mocked(readTransferState)
      .mockResolvedValueOnce(verifiedState)
      .mockResolvedValue({ kind: "idle" });

    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.send(STORY, DEVICE));
    await waitFor(() => expect(result.current.state.kind).toBe("verified"));

    act(() => lastSubscription().onCompleted(completed(3)));
    await waitFor(() => expect(readTransferState).toHaveBeenCalledTimes(2));
    // The settled terminal is NOT flipped by the second (idle) re-read.
    expect(result.current.state.kind).toBe("verified");
  });

  it("settles a job:failed from the event without a re-read, never flipping to verified (F1/AC2)", async () => {
    vi.mocked(startTransferStory).mockResolvedValue({ jobId: "j1", storyId: STORY });
    // The catch-up re-read returns idle; the failure terminal must come straight
    // from the EVENT — a `job:failed` is never re-read into a false success
    // (a pack present after a post-promote fsync failure is the `incomplete` case).
    vi.mocked(readTransferState).mockResolvedValue({ kind: "idle" });

    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.send(STORY, DEVICE));
    await waitFor(() => expect(subscribeJobEvents).toHaveBeenCalled());
    await waitFor(() => expect(readTransferState).toHaveBeenCalledTimes(1));
    act(() => lastSubscription().onFailed(failed(2)));

    await waitFor(() => expect(result.current.state.kind).toBe("retryable"));
    expect(result.current.state.kind).not.toBe("verified");
    // No extra re-read on the failure path — only the earlier catch-up ran.
    expect(readTransferState).toHaveBeenCalledTimes(1);
    if (result.current.state.kind === "retryable") {
      expect(result.current.state.storyId).toBe(STORY);
      expect(result.current.state.message).toMatch(/l'appareil connecté a changé/i);
    }
  });

  it("preserves the event's failure message when the re-read folds to idle (device gone)", async () => {
    vi.mocked(startTransferStory).mockResolvedValue({ jobId: "j1", storyId: STORY });
    vi.mocked(readTransferState).mockResolvedValue({ kind: "idle" });

    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.send(STORY, DEVICE));
    await waitFor(() => expect(subscribeJobEvents).toHaveBeenCalled());
    act(() => lastSubscription().onFailed(failed(2)));

    await waitFor(() => expect(result.current.state.kind).toBe("retryable"));
    if (result.current.state.kind === "retryable") {
      expect(result.current.state.message).toMatch(/l'appareil connecté a changé/i);
    }
  });

  it("maps a job:failed with completeness 'incomplete' to the incomplete terminal, distinct from retryable (AC2)", async () => {
    vi.mocked(startTransferStory).mockResolvedValue({ jobId: "j1", storyId: STORY });
    vi.mocked(readTransferState).mockResolvedValue({ kind: "idle" });

    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.send(STORY, DEVICE));
    await waitFor(() => expect(subscribeJobEvents).toHaveBeenCalled());
    act(() => lastSubscription().onFailed(failedIncomplete(2)));

    await waitFor(() => expect(result.current.state.kind).toBe("incomplete"));
    expect(result.current.state.kind).not.toBe("retryable");
    if (result.current.state.kind === "incomplete") {
      expect(result.current.state.storyId).toBe(STORY);
      // The structured cause is carried into the current state (F4/AC3).
      expect(result.current.state.cause).toBe("writeRejected");
      expect(result.current.state.message).toMatch(/copie partielle/i);
      expect(result.current.state.userAction).toMatch(/rétablir un état sûr/i);
    }
  });

  it("dismiss() returns to idle while keeping retry() available, draft untouched (AC3)", async () => {
    vi.mocked(startTransferStory).mockResolvedValue({ jobId: "j1", storyId: STORY });
    vi.mocked(readTransferState).mockResolvedValue({ kind: "idle" });

    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.send(STORY, DEVICE));
    await waitFor(() => expect(subscribeJobEvents).toHaveBeenCalled());
    act(() => lastSubscription().onFailed(failedIncomplete(2)));
    await waitFor(() => expect(result.current.state.kind).toBe("incomplete"));

    // Abandonner → back to idle.
    act(() => result.current.dismiss());
    expect(result.current.state.kind).toBe("idle");

    // The last request is preserved, so retry() / send() stay possible afterwards.
    act(() => result.current.retry());
    await waitFor(() => expect(startTransferStory).toHaveBeenCalledTimes(2));
    expect(vi.mocked(startTransferStory).mock.lastCall?.[0]).toEqual({
      storyId: STORY,
      deviceIdentifier: DEVICE,
    });
  });

  it("surfaces an error when start_transfer_story rejects with a drift", async () => {
    vi.mocked(startTransferStory).mockRejectedValue(
      new TransferContractDriftError("nope", { raw: {} }),
    );
    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.send(STORY, DEVICE));
    await waitFor(() => expect(result.current.state.kind).toBe("error"));
    if (result.current.state.kind === "error") {
      expect(result.current.state.error.code).toBe("TRANSFER_FAILED");
      expect(result.current.state.storyId).toBe(STORY);
    }
  });

  it("surfaces a normalized error when start_transfer_story rejects with an AppError", async () => {
    vi.mocked(startTransferStory).mockRejectedValue({
      code: "DEVICE_SCAN_FAILED",
      message: "Identifiant d'appareil invalide.",
      userAction: "Relance la détection.",
      details: null,
    });
    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.send(STORY, DEVICE));
    await waitFor(() => expect(result.current.state.kind).toBe("error"));
    if (result.current.state.kind === "error") {
      expect(result.current.state.error.code).toBe("DEVICE_SCAN_FAILED");
    }
  });

  it("unsubscribes from the job events on unmount", async () => {
    vi.mocked(startTransferStory).mockResolvedValue({ jobId: "j1", storyId: STORY });
    const { result, unmount } = renderHook(() => useStoryTransfer());
    act(() => result.current.send(STORY, DEVICE));
    await waitFor(() => expect(subscribeJobEvents).toHaveBeenCalled());
    unmount();
    expect(lastUnsubscribe()).toHaveBeenCalled();
  });

  it("does NOT reset when used across renders (it is not selection-keyed)", () => {
    vi.mocked(startTransferStory).mockReturnValue(new Promise(() => undefined));
    const { result, rerender } = renderHook(() => useStoryTransfer());
    act(() => result.current.send(STORY, DEVICE));
    expect(result.current.state.kind).toBe("transferring");
    rerender();
    expect(result.current.state).toEqual({
      kind: "transferring",
      storyId: STORY,
      progress: null,
      phase: null,
    });
  });

  it("retry() re-runs the last request", async () => {
    vi.mocked(startTransferStory).mockResolvedValue({ jobId: "j1", storyId: STORY });
    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.send(STORY, DEVICE));
    await waitFor(() => expect(startTransferStory).toHaveBeenCalledTimes(1));
    act(() => result.current.retry());
    await waitFor(() => expect(startTransferStory).toHaveBeenCalledTimes(2));
    expect(vi.mocked(startTransferStory).mock.lastCall?.[0]).toEqual({
      storyId: STORY,
      deviceIdentifier: DEVICE,
    });
  });

  it("ignores late events from a superseded transfer", async () => {
    vi.mocked(startTransferStory).mockResolvedValue({ jobId: "j1", storyId: STORY });
    const { result } = renderHook(() => useStoryTransfer());

    act(() => result.current.send(STORY, DEVICE));
    await waitFor(() => expect(subscriptions.length).toBe(1));
    const firstSub = subscriptions[0];

    act(() => result.current.send(STORY, DEVICE));
    await waitFor(() => expect(subscriptions.length).toBe(2));

    // A late progress event from the FIRST (superseded) job must be ignored.
    act(() => firstSub.onProgress(progress("transfer", 9)));
    expect(result.current.state.kind).toBe("transferring");
  });

  // --- Re-hydration of the durable memory (Transfer Resume Contract, AC2/AC3) ---

  const rememberedRetryable = {
    storyId: STORY,
    terminalKind: "retryable" as const,
    cause: "deviceChanged" as const,
    message: "Envoi interrompu : l'appareil connecté a changé.",
    userAction: "Rebranche la Lunii souhaitée puis relance l'envoi.",
    recordedAt: "2026-06-23T00:00:00.000Z",
  };
  const rememberedIncomplete = {
    storyId: STORY,
    terminalKind: "incomplete" as const,
    cause: "writeRejected" as const,
    message: "Envoi incomplet : l'appareil peut contenir une copie partielle.",
    userAction: "Relance l'envoi pour rétablir un état sûr.",
    recordedAt: "2026-06-23T00:00:00.000Z",
  };
  const rememberedPartial = {
    storyId: STORY,
    terminalKind: "partial" as const,
    message:
      "Envoi dans un état partiel : certains éléments n'ont pas pu être confirmés sur la Lunii.",
    userAction: "Relance l'envoi pour rétablir un état sûr.",
    recordedAt: "2026-06-23T00:00:00.000Z",
  };
  const rememberedVerified = {
    storyId: STORY,
    terminalKind: "verified" as const,
    message: SUMMARY.changed,
    userAction: SUMMARY.unchanged,
    summary: SUMMARY,
    recordedAt: "2026-06-23T00:00:00.000Z",
  };

  it("hydrate re-seeds a remembered retryable terminal after a restart (AC2)", async () => {
    vi.mocked(readTransferOutcome).mockResolvedValue(rememberedRetryable);
    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.hydrate(STORY));
    await waitFor(() => expect(result.current.state.kind).toBe("retryable"));
    expect(readTransferOutcome).toHaveBeenCalledWith({ storyId: STORY });
    if (result.current.state.kind === "retryable") {
      expect(result.current.state.storyId).toBe(STORY);
      expect(result.current.state.cause).toBe("deviceChanged");
      expect(result.current.state.message).toMatch(/l'appareil connecté a changé/i);
    }
  });

  it("hydrate re-seeds a remembered incomplete terminal carrying its cause (AC2)", async () => {
    vi.mocked(readTransferOutcome).mockResolvedValue(rememberedIncomplete);
    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.hydrate(STORY));
    await waitFor(() => expect(result.current.state.kind).toBe("incomplete"));
    if (result.current.state.kind === "incomplete") {
      expect(result.current.state.cause).toBe("writeRejected");
      expect(result.current.state.message).toMatch(/copie partielle/i);
    }
  });

  it("hydrate re-seeds a remembered partial terminal (état partiel), no cause (F6)", async () => {
    vi.mocked(readTransferOutcome).mockResolvedValue(rememberedPartial);
    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.hydrate(STORY));
    await waitFor(() => expect(result.current.state.kind).toBe("partial"));
    if (result.current.state.kind === "partial") {
      expect(result.current.state.message).toMatch(/état partiel/i);
    }
  });

  it("hydrate NEVER promotes a remembered verified to a live success (no false success)", async () => {
    // A remembered `verified` + a passive mount (no live proof) must NOT show
    // `transférée et vérifiée`: the live read is the sole authority for a success.
    vi.mocked(readTransferOutcome).mockResolvedValue(rememberedVerified);
    const { result } = renderHook(() => useStoryTransfer());
    await act(async () => {
      result.current.hydrate(STORY);
    });
    expect(result.current.state.kind).toBe("idle");
    expect(result.current.state.kind).not.toBe("verified");
  });

  it("hydrate leaves the panel untouched when there is no durable memory", async () => {
    vi.mocked(readTransferOutcome).mockResolvedValue(null);
    const { result } = renderHook(() => useStoryTransfer());
    await act(async () => {
      result.current.hydrate(STORY);
    });
    expect(result.current.state.kind).toBe("idle");
  });

  it("hydrate degrades to no-op on a memory-read failure (best-effort, §6)", async () => {
    vi.mocked(readTransferOutcome).mockRejectedValue({
      code: "TRANSFER_OUTCOME_UNAVAILABLE",
      message: "Mémoire de transfert indisponible.",
      userAction: "Réessaie.",
      details: null,
    });
    const { result } = renderHook(() => useStoryTransfer());
    await act(async () => {
      result.current.hydrate(STORY);
    });
    // A read failure is "no memory" — it never blocks the panel with an error.
    expect(result.current.state.kind).toBe("idle");
  });

  it("hydrate does NOT disturb an in-flight transfer (the live session wins)", async () => {
    vi.mocked(startTransferStory).mockReturnValue(new Promise(() => undefined));
    vi.mocked(readTransferOutcome).mockResolvedValue(rememberedRetryable);
    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.send(STORY, DEVICE));
    expect(result.current.state.kind).toBe("transferring");
    await act(async () => {
      result.current.hydrate("0197a5d0-0000-7000-8000-0000000000ff");
    });
    // The in-flight write is untouched and the memory was never even read.
    expect(result.current.state.kind).toBe("transferring");
    expect(readTransferOutcome).not.toHaveBeenCalled();
  });

  it("hydrate yields to a live verified when reconciling a remembered non-success (F1/§2)", async () => {
    // The device now proves the pack present + byte-faithful: the live `verified`
    // ALWAYS wins over a remembered failure (no stale failure over a real success).
    vi.mocked(readTransferOutcome).mockResolvedValue(rememberedRetryable);
    vi.mocked(readTransferState).mockResolvedValue(verifiedState);
    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.hydrate(STORY, DEVICE));
    await waitFor(() => expect(result.current.state.kind).toBe("verified"));
    expect(readTransferState).toHaveBeenCalledWith({
      storyId: STORY,
      deviceIdentifier: DEVICE,
    });
  });

  it("hydrate renders a remembered verified when the live device confirms it (F2/§2)", async () => {
    vi.mocked(readTransferOutcome).mockResolvedValue(rememberedVerified);
    vi.mocked(readTransferState).mockResolvedValue(verifiedState);
    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.hydrate(STORY, DEVICE));
    await waitFor(() => expect(result.current.state.kind).toBe("verified"));
    if (result.current.state.kind === "verified") {
      expect(result.current.state.summary.changed).toContain("Mon histoire");
    }
  });

  it("hydrate restores a remembered non-success when the live read is idle", async () => {
    // The device cannot prove the pack (live idle): the remembered failure — which a
    // passive read cannot reproduce — is restored with its Relancer / Abandonner.
    vi.mocked(readTransferOutcome).mockResolvedValue(rememberedRetryable);
    vi.mocked(readTransferState).mockResolvedValue({ kind: "idle" });
    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.hydrate(STORY, DEVICE));
    await waitFor(() => expect(result.current.state.kind).toBe("retryable"));
  });

  it("hydrate never shows a false verified when the live read is idle (device present, F2)", async () => {
    vi.mocked(readTransferOutcome).mockResolvedValue(rememberedVerified);
    vi.mocked(readTransferState).mockResolvedValue({ kind: "idle" });
    const { result } = renderHook(() => useStoryTransfer());
    await act(async () => {
      result.current.hydrate(STORY, DEVICE);
    });
    expect(result.current.state.kind).toBe("idle");
    expect(result.current.state.kind).not.toBe("verified");
  });

  it("hydrate falls back to the memory when the live reconcile read fails", async () => {
    vi.mocked(readTransferOutcome).mockResolvedValue(rememberedRetryable);
    vi.mocked(readTransferState).mockRejectedValue({
      code: "DEVICE_SCAN_FAILED",
      message: "m",
      userAction: "a",
      details: null,
    });
    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.hydrate(STORY, DEVICE));
    await waitFor(() => expect(result.current.state.kind).toBe("retryable"));
  });

  it("dismiss is a no-op while a transfer is in flight (F5 guard)", async () => {
    vi.mocked(startTransferStory).mockReturnValue(new Promise(() => undefined));
    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.send(STORY, DEVICE));
    expect(result.current.state.kind).toBe("transferring");
    act(() => result.current.dismiss());
    // Still transferring — dismiss did not abandon mid-flight, and never purged.
    expect(result.current.state.kind).toBe("transferring");
    expect(discardTransferOutcome).not.toHaveBeenCalled();
  });

  it("hydrate short-circuits a repeat for the same story's terminal (no redundant re-read)", async () => {
    vi.mocked(readTransferOutcome).mockResolvedValue(rememberedRetryable);
    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.hydrate(STORY)); // no device → restore the terminal
    await waitFor(() => expect(result.current.state.kind).toBe("retryable"));
    expect(readTransferOutcome).toHaveBeenCalledTimes(1);
    // A repeat hydrate for the SAME story (e.g. the route effect re-firing on a
    // writableDeviceId change) is a no-op — no re-read, no reconcile read.
    act(() => result.current.hydrate(STORY, DEVICE));
    expect(readTransferOutcome).toHaveBeenCalledTimes(1);
    expect(readTransferState).not.toHaveBeenCalled();
    expect(result.current.state.kind).toBe("retryable");
  });

  it("hydrate re-proves a sticky verified against the connected device and withdraws it when that device lacks the pack", async () => {
    // A success settled from the completed event on device A…
    vi.mocked(startTransferStory).mockResolvedValue({ jobId: "j1", storyId: STORY });
    vi.mocked(readTransferState).mockResolvedValue({ kind: "idle" });
    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.send(STORY, DEVICE));
    await waitFor(() => expect(subscribeJobEvents).toHaveBeenCalled());
    act(() => lastSubscription().onCompleted(completedVerified(1)));
    await waitFor(() => expect(result.current.state.kind).toBe("verified"));

    // …the same device, re-detected under its post-write identifier, proves
    // the pack again: the terminal stays (its summary refreshed from the live read).
    vi.mocked(readTransferState).mockReset();
    vi.mocked(readTransferState).mockResolvedValue(verifiedState);
    const memoryReadsBefore = vi.mocked(readTransferOutcome).mock.calls.length;
    act(() => result.current.hydrate(STORY, "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1"));
    await waitFor(() =>
      expect(readTransferState).toHaveBeenCalledWith({
        storyId: STORY,
        deviceIdentifier: "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1",
      }),
    );
    await waitFor(() => expect(result.current.state.kind).toBe("verified"));
    // The re-proof asks the DEVICE, never the durable memory.
    expect(vi.mocked(readTransferOutcome).mock.calls.length).toBe(memoryReadsBefore);

    // ANOTHER Lunii plugged in: it does not hold the pack — the success was
    // about the first device and is withdrawn, never inherited.
    vi.mocked(readTransferState).mockReset();
    vi.mocked(readTransferState).mockResolvedValue({ kind: "idle" });
    act(() => result.current.hydrate(STORY, "b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2"));
    await waitFor(() => expect(result.current.state.kind).toBe("idle"));
  });

  it("hydrate keeps a sticky verified when the live re-proof fails (proves nothing either way)", async () => {
    vi.mocked(startTransferStory).mockResolvedValue({ jobId: "j1", storyId: STORY });
    vi.mocked(readTransferState).mockResolvedValue({ kind: "idle" });
    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.send(STORY, DEVICE));
    await waitFor(() => expect(subscribeJobEvents).toHaveBeenCalled());
    act(() => lastSubscription().onCompleted(completedVerified(1)));
    await waitFor(() => expect(result.current.state.kind).toBe("verified"));
    vi.mocked(readTransferState).mockReset();
    vi.mocked(readTransferState).mockRejectedValue(new Error("scan failed"));
    act(() => result.current.hydrate(STORY, DEVICE));
    await waitFor(() => expect(readTransferState).toHaveBeenCalledTimes(1));
    expect(result.current.state.kind).toBe("verified");
    // Without a device there is nothing to re-prove against: no read at all.
    act(() => result.current.hydrate(STORY));
    expect(readTransferState).toHaveBeenCalledTimes(1);
    expect(result.current.state.kind).toBe("verified");
  });

  it("a redundant hydrate while a terminal is shown does not swallow a later dismiss purge error (§6)", async () => {
    vi.mocked(readTransferOutcome).mockResolvedValue(rememberedRetryable);
    vi.mocked(discardTransferOutcome).mockRejectedValue({
      code: "TRANSFER_OUTCOME_UNAVAILABLE",
      message: "La mémoire de transfert n'a pas pu être effacée.",
      userAction: "Réessaie.",
      details: null,
    });
    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.hydrate(STORY));
    await waitFor(() => expect(result.current.state.kind).toBe("retryable"));
    // A redundant hydrate (device churn) while the terminal is shown is a no-op,
    // so it does not bump the call id…
    act(() => result.current.hydrate(STORY, DEVICE));
    // …and a subsequent Abandonner's purge failure still surfaces in-context.
    await act(async () => {
      result.current.dismiss();
    });
    await waitFor(() => expect(result.current.state.kind).toBe("error"));
    if (result.current.state.kind === "error") {
      expect(result.current.state.error.code).toBe("TRANSFER_OUTCOME_UNAVAILABLE");
    }
  });

  it("dismiss purges the durable memory then returns to idle (Abandonner)", async () => {
    vi.mocked(readTransferOutcome).mockResolvedValue(rememberedRetryable);
    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.hydrate(STORY));
    await waitFor(() => expect(result.current.state.kind).toBe("retryable"));

    act(() => result.current.dismiss());
    expect(result.current.state.kind).toBe("idle");
    expect(discardTransferOutcome).toHaveBeenCalledWith({ storyId: STORY });
  });

  it("dismiss surfaces a purge failure in-context (§6)", async () => {
    vi.mocked(readTransferOutcome).mockResolvedValue(rememberedRetryable);
    vi.mocked(discardTransferOutcome).mockRejectedValue({
      code: "TRANSFER_OUTCOME_UNAVAILABLE",
      message: "La mémoire de transfert n'a pas pu être effacée.",
      userAction: "Réessaie.",
      details: null,
    });
    const { result } = renderHook(() => useStoryTransfer());
    act(() => result.current.hydrate(STORY));
    await waitFor(() => expect(result.current.state.kind).toBe("retryable"));

    await act(async () => {
      result.current.dismiss();
    });
    await waitFor(() => expect(result.current.state.kind).toBe("error"));
    if (result.current.state.kind === "error") {
      expect(result.current.state.error.code).toBe("TRANSFER_OUTCOME_UNAVAILABLE");
      expect(result.current.state.storyId).toBe(STORY);
    }
  });

  it.each(["verified", "partial", "incomplete", "retryable"] as const)(
    "notifies once when a started job settles %s, using the latest callback",
    async (terminal) => {
      vi.mocked(startTransferStory).mockResolvedValue({ jobId: "j1", storyId: STORY });
      const before = vi.fn();
      const after = vi.fn();
      const { result, rerender } = renderHook(
        ({ onSettled }) => useStoryTransfer({ onSettled }),
        { initialProps: { onSettled: before } },
      );
      act(() => result.current.send(STORY, DEVICE));
      await waitFor(() => expect(subscribeJobEvents).toHaveBeenCalled());
      rerender({ onSettled: after });
      const finish = () => {
        if (terminal === "verified") lastSubscription().onCompleted(completedVerified(2));
        else lastSubscription().onFailed(
          terminal === "partial" ? failedPartial(2)
            : terminal === "incomplete" ? failedIncomplete(2) : failed(2),
        );
      };
      act(finish);
      expect(result.current.state.kind).toBe(terminal);
      act(finish);
      expect(after).toHaveBeenCalledTimes(1);
      expect(before).not.toHaveBeenCalled();
    },
  );

  it("notifies for a caught-up success and does not reclassify it if refresh throws", async () => {
    vi.mocked(startTransferStory).mockResolvedValue({ jobId: "j1", storyId: STORY });
    vi.mocked(readTransferState).mockResolvedValue(verifiedState);
    const onSettled = vi.fn(() => { throw new Error("refresh failed"); });
    const { result } = renderHook(() => useStoryTransfer({ onSettled }));
    act(() => result.current.send(STORY, DEVICE));
    await waitFor(() => expect(result.current.state.kind).toBe("verified"));
    expect(onSettled).toHaveBeenCalledTimes(1);
    act(() => lastSubscription().onCompleted(completedVerified(3)));
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(result.current.state.kind).toBe("verified");
  });

  it.each([rememberedVerified, rememberedPartial, rememberedIncomplete])(
    "never notifies for hydration of $terminalKind or its dismissal",
    async (outcome) => {
      vi.mocked(readTransferOutcome).mockResolvedValue(outcome);
      vi.mocked(readTransferState).mockResolvedValue(
        outcome.terminalKind === "verified" ? verifiedState : { kind: "idle" },
      );
      const onSettled = vi.fn();
      const { result } = renderHook(() => useStoryTransfer({ onSettled }));
      act(() => result.current.hydrate(STORY, DEVICE));
      await waitFor(() => expect(result.current.state.kind).toBe(outcome.terminalKind));
      await act(async () => result.current.dismiss());
      expect(onSettled).not.toHaveBeenCalled();
    },
  );

  it.each([rememberedVerified, rememberedPartial, rememberedIncomplete, rememberedRetryable])(
    "recovers the current $terminalKind outcome without any competing device read",
    async (outcome) => {
      vi.mocked(startTransferStory).mockResolvedValue({ jobId: "j1", storyId: STORY });
      vi.mocked(readTransferOutcome).mockResolvedValue({
        ...outcome,
        recordedAt: new Date(Date.now() + 1000).toISOString(),
      });
      const onSettled = vi.fn();
      const { result } = renderHook(() => useStoryTransfer({
        onSettled,
        readDeviceDuringTransfer: false,
      }));
      act(() => result.current.send(STORY, DEVICE));
      await waitFor(() => expect(result.current.state.kind).toBe(outcome.terminalKind));
      expect(readTransferState).not.toHaveBeenCalled();
      expect(onSettled).toHaveBeenCalledTimes(1);
      expect(lastUnsubscribe()).toHaveBeenCalled();
    },
  );

  it("keeps a ten-minute transfer running and ignores old outcomes without reading the device", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(startTransferStory).mockResolvedValue({ jobId: "j1", storyId: STORY });
      vi.mocked(readTransferOutcome).mockResolvedValue({
        ...rememberedVerified,
        recordedAt: new Date(Date.now() - 10_000).toISOString(),
      });
      const onSettled = vi.fn();
      const { result } = renderHook(() => useStoryTransfer({
        onSettled,
        readDeviceDuringTransfer: false,
      }));
      await act(async () => result.current.send(STORY, DEVICE));
      act(() => lastSubscription().onProgress(progress("transfer", 1)));
      await act(async () => vi.advanceTimersByTimeAsync(10 * 60_000));
      expect(result.current.state).toMatchObject({ kind: "transferring", phase: "transfer" });
      expect(readTransferState).not.toHaveBeenCalled();
      expect(lastUnsubscribe()).not.toHaveBeenCalled();
      expect(onSettled).not.toHaveBeenCalled();

      act(() => lastSubscription().onCompleted(completedVerified(2)));
      expect(result.current.state.kind).toBe("verified");
      expect(onSettled).toHaveBeenCalledTimes(1);
      const reads = vi.mocked(readTransferOutcome).mock.calls.length;
      await act(async () => vi.advanceTimersByTimeAsync(10_000));
      expect(readTransferOutcome).toHaveBeenCalledTimes(reads);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps local outcome reads sequential and stops them on unmount", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(startTransferStory).mockResolvedValue({ jobId: "j1", storyId: STORY });
      let finish!: (value: null) => void;
      vi.mocked(readTransferOutcome).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
      const onSettled = vi.fn();
      const { result, unmount } = renderHook(() => useStoryTransfer({
        onSettled,
        readDeviceDuringTransfer: false,
      }));
      await act(async () => result.current.send(STORY, DEVICE));
      await act(async () => vi.advanceTimersByTimeAsync(10_000));
      expect(readTransferOutcome).toHaveBeenCalledTimes(1);
      unmount();
      await act(async () => finish(null));
      await act(async () => vi.advanceTimersByTimeAsync(10_000));
      expect(readTransferOutcome).toHaveBeenCalledTimes(1);
      expect(readTransferState).not.toHaveBeenCalled();
      expect(onSettled).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not notify when the transfer was rejected before acceptance", async () => {
    vi.mocked(startTransferStory).mockRejectedValue(new Error("unavailable"));
    const onSettled = vi.fn();
    const { result } = renderHook(() => useStoryTransfer({ onSettled }));
    act(() => result.current.send(STORY, DEVICE));
    await waitFor(() => expect(result.current.state.kind).toBe("error"));
    expect(onSettled).not.toHaveBeenCalled();
  });

  it("keeps one local catch-up read when a completion arrives without its summary", async () => {
    vi.mocked(startTransferStory).mockResolvedValue({ jobId: "j1", storyId: STORY });
    const outcome = {
      ...rememberedVerified,
      recordedAt: new Date(Date.now() + 1000).toISOString(),
    };
    let finish!: (value: typeof outcome) => void;
    vi.mocked(readTransferOutcome).mockReturnValue(new Promise((resolve) => {
      finish = resolve;
    }));
    const onSettled = vi.fn();
    const { result } = renderHook(() => useStoryTransfer({
      onSettled,
      readDeviceDuringTransfer: false,
    }));
    act(() => result.current.send(STORY, DEVICE));
    await waitFor(() => expect(readTransferOutcome).toHaveBeenCalledTimes(1));
    act(() => lastSubscription().onCompleted(completed(1)));
    expect(readTransferOutcome).toHaveBeenCalledTimes(1);
    expect(readTransferState).not.toHaveBeenCalled();
    await act(async () => finish(outcome));
    expect(result.current.state.kind).toBe("verified");
    expect(onSettled).toHaveBeenCalledTimes(1);
  });
});
