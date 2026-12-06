import { useCallback, useEffect, useRef, useState } from "react";

import { deleteDeviceStories } from "../../../ipc/commands/device-delete";
import { toAppError, type AppError } from "../../../shared/errors/app-error";
import type { DeleteDeviceStoriesOutcome } from "../../../shared/ipc-contracts/device-delete";

/** One device story of a batch delete, as the caller names it. */
export interface BulkDeleteStory {
  uuid: string;
  /** The name the device screen shows for it. */
  label: string;
}

export type DeviceStoryBulkDeleteStatus =
  | { kind: "idle" }
  | {
      kind: "deleting";
      total: number;
      /** Stories settled so far. */
      done: number;
    }
  | {
      kind: "done";
      total: number;
      /** Stories delisted and removed from the device. */
      deleted: number;
      /** Stories that were already absent: nothing to delete. */
      alreadyAbsent: number;
      /** Stories still on the device: the one the batch stopped on and the
       *  ones it never reached, in the order they were given. */
      remaining: BulkDeleteStory[];
      /** The refusal that stopped the batch, `null` when it ran to its end. */
      failure: AppError | null;
    }
  /** Refused before anything was deleted (device changed, profile that may
   *  not delete, transport failure). */
  | { kind: "failed"; error: AppError };

export interface UseDeviceStoryBulkDelete {
  status: DeviceStoryBulkDeleteStatus;
  /** Delete every story from the device in ONE engagement, in the order
   *  given. Re-entrant calls are swallowed while a batch is in flight.
   *  Resolves when the batch settles. */
  start(
    deviceIdentifier: string,
    stories: readonly BulkDeleteStory[],
  ): Promise<void>;
  /** Dismiss the settled batch back to idle. No-op while deleting. */
  dismiss(): void;
}

export interface UseDeviceStoryBulkDeleteOptions {
  /** Called once after the batch settles — whatever it deleted, and after a
   *  refusal too (a refused device is one worth re-reading) — while the hook
   *  is still mounted. The route uses it to re-detect the device and re-read
   *  its inventory. */
  onSettled?: () => void;
}

function summarize(
  stories: readonly BulkDeleteStory[],
  outcome: DeleteDeviceStoriesOutcome,
): Extract<DeviceStoryBulkDeleteStatus, { kind: "done" }> {
  const byUuid = new Map(outcome.results.map((r) => [r.packUuid, r.outcome]));
  let deleted = 0;
  let alreadyAbsent = 0;
  const remaining: BulkDeleteStory[] = [];
  for (const story of stories) {
    const settled = byUuid.get(story.uuid);
    if (settled === "deleted") deleted += 1;
    else if (settled === "notPresent") alreadyAbsent += 1;
    // `failed`, `notAttempted`, or a pack the outcome does not name: it is
    // not known to be gone, so it is counted as still there.
    else remaining.push(story);
  }
  return {
    kind: "done",
    total: stories.length,
    deleted,
    alreadyAbsent,
    remaining,
    failure: outcome.failure,
  };
}

/**
 * Orchestrates the delete of SEVERAL device stories through ONE Rust-owned
 * command. The device's identifier follows its pack index, so the batch is
 * not a loop of single deletes: Rust detects and gates the device once, then
 * deletes pack after pack, and says what became of each.
 *
 * Structural sibling of `useDeviceStoryDelete`: the same StrictMode-safe
 * mount flag and synchronous re-entrancy guard. The confirmation is the
 * caller's concern; the hook starts at once.
 */
export function useDeviceStoryBulkDelete(
  options?: UseDeviceStoryBulkDeleteOptions,
): UseDeviceStoryBulkDelete {
  const [status, setStatus] = useState<DeviceStoryBulkDeleteStatus>({
    kind: "idle",
  });

  const onSettledRef = useRef<UseDeviceStoryBulkDeleteOptions["onSettled"]>(
    options?.onSettled,
  );
  onSettledRef.current = options?.onSettled;

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const inFlightRef = useRef(false);

  const start = useCallback(
    async (
      deviceIdentifier: string,
      stories: readonly BulkDeleteStory[],
    ): Promise<void> => {
      if (inFlightRef.current) return;
      if (stories.length === 0) return;
      inFlightRef.current = true;
      const total = stories.length;
      try {
        if (mountedRef.current) setStatus({ kind: "deleting", total, done: 0 });
        let settled: DeviceStoryBulkDeleteStatus;
        try {
          const outcome = await deleteDeviceStories(
            { deviceIdentifier, packUuids: stories.map((s) => s.uuid) },
            (done) => {
              if (!mountedRef.current) return;
              // A late tick never resurrects "deleting" nor moves it back.
              setStatus((prev) =>
                prev.kind === "deleting" && done > prev.done
                  ? { ...prev, done }
                  : prev,
              );
            },
          );
          settled = summarize(stories, outcome);
        } catch (err) {
          settled = { kind: "failed", error: toAppError(err) };
        }
        // The device may have changed either way: one authoritative re-read
        // by the route, and never let a throwing callback reclassify what
        // was deleted.
        try {
          onSettledRef.current?.();
        } catch {
          // Deliberately swallowed.
        }
        if (mountedRef.current) setStatus(settled);
      } finally {
        inFlightRef.current = false;
      }
    },
    [],
  );

  const dismiss = useCallback((): void => {
    if (inFlightRef.current) return;
    setStatus((prev) => (prev.kind === "idle" ? prev : { kind: "idle" }));
  }, []);

  return { status, start, dismiss };
}
