import { useCallback, useEffect, useRef, useState } from "react";

import { sendPackToDevice } from "../../../ipc/commands/device-send";
import { toAppError, type AppError } from "../../../shared/errors/app-error";
import type {
  SendPackPhase,
  SendPackToDeviceOutcome,
} from "../../../shared/ipc-contracts/device-send";

/** What the item in progress of a batch is doing: a phase of its send, or
 *  `adding` — it is first added to the library, before it is sent. */
export type BulkSendPhase = SendPackPhase | "adding";

/** One tick of the item in progress: its integer percent (`null` while it
 *  has none to give) and what it is doing. */
export interface BulkSendProgress {
  percent: number | null;
  phase: BulkSendPhase;
}

/** How ONE item of a batch reaches the device: it is handed the identifier
 *  the device answers to at its turn and a way to say where it stands, and
 *  resolves to the outcome of its send — or rejects with why it has none. */
export type BulkSendRun = (
  deviceIdentifier: string,
  onProgress: (progress: BulkSendProgress) => void,
) => Promise<SendPackToDeviceOutcome>;

/** One story of a batch send, as the caller names it. */
export interface BulkSendStory {
  /** The key of its row. For a library story sent as such, its id. */
  id: string;
  title: string;
  /** How it is sent. Absent: `id` names a story of the library, sent as
   *  every selected story is (`sendPackToDevice`). */
  run?: BulkSendRun;
}

/** What became of one story of the batch. */
export type BulkSendResult =
  | { kind: "sent"; story: BulkSendStory; packUuid: string }
  /** Nothing was written: the device already held this exact story. */
  | { kind: "upToDate"; story: BulkSendStory; packUuid: string }
  | { kind: "failed"; story: BulkSendStory; error: AppError }
  /** Never attempted: the batch stopped before reaching it. */
  | { kind: "notSent"; story: BulkSendStory };

/** Why a batch stopped before its last story: the user asked for it, or the
 *  device is no longer the one the batch was started on (unplugged,
 *  swapped) — nothing more can be sent to it without a fresh detection. */
export type BulkSendStop = "stopRequested" | "deviceLost";

export type DevicePackBulkSendStatus =
  | { kind: "idle" }
  | {
      kind: "sending";
      total: number;
      /** Stories already settled (sent or failed). */
      done: number;
      /** The story being sent. */
      current: BulkSendStory;
      /** Its integer percent (0..99), `null` before its first tick. */
      progress: number | null;
      /** What it is doing: `adding` (to the library, for an item that
       *  enters it first), `preparing`, `comparing` with the device
       *  (nothing written), then `writing` once Rust says it writes. */
      phase: BulkSendPhase;
      sent: number;
      /** Stories the device already held as they are: not sent again. */
      upToDate: number;
      failed: number;
      /** The user asked to stop once the story in progress is settled. */
      stopRequested: boolean;
    }
  | {
      kind: "done";
      total: number;
      sent: number;
      /** Stories the device already held as they are: not sent again. */
      upToDate: number;
      failed: number;
      /** Stories the batch never attempted. */
      notSent: number;
      /** One result per story, in the order they were given. */
      results: BulkSendResult[];
      stoppedBy: BulkSendStop | null;
    };

export interface UseDevicePackBulkSend {
  status: DevicePackBulkSendStatus;
  /** Send every story to the device, ONE AFTER THE OTHER. A story's own
   *  failure never aborts the batch; a device that is gone stops it (the
   *  next stories could only fail the same way). Re-entrant calls are
   *  swallowed while a batch is in flight. Resolves when the batch
   *  settles. */
  start(
    deviceIdentifier: string,
    stories: readonly BulkSendStory[],
  ): Promise<void>;
  /** Ask the running batch to stop once the story in progress is settled —
   *  a send in flight is never interrupted. */
  requestStop(): void;
  /** Dismiss the settled batch back to idle. No-op while sending. */
  dismiss(): void;
}

export interface UseDevicePackBulkSendOptions {
  /** Called once after the batch settles (whatever the tally), while the
   *  hook is still mounted. The route uses it to re-read the device and its
   *  inventory a SINGLE time, not once per story. */
  onCompleted?: () => void;
}

/** True for the Rust refusal of a send whose device is no longer the one it
 *  named: gone, swapped, or no longer a single supported device. */
function isDeviceLost(error: AppError): boolean {
  return (
    error.code === "DEVICE_WRITE_FAILED" &&
    typeof error.details === "object" &&
    error.details !== null &&
    (error.details as Record<string, unknown>).source === "device_changed"
  );
}

/**
 * Orchestrates the send of SEVERAL selected stories to a Lunii through the
 * same Rust-owned boundary as a single one (`sendPackToDevice`), driven
 * sequentially: the sends share one USB volume, and each one is atomic.
 *
 * A device's identifier follows its pack index, which a pack ADDED to the
 * device changes. So each send hands back the identifier the device answers
 * to once written, and the next send presents THAT one — the batch never
 * re-detects on its own, and a device swapped in mid-batch is refused by
 * Rust as another device.
 */
export function useDevicePackBulkSend(
  options?: UseDevicePackBulkSendOptions,
): UseDevicePackBulkSend {
  const [status, setStatus] = useState<DevicePackBulkSendStatus>({
    kind: "idle",
  });

  const statusRef = useRef<DevicePackBulkSendStatus>(status);
  statusRef.current = status;

  const onCompletedRef = useRef<UseDevicePackBulkSendOptions["onCompleted"]>(
    options?.onCompleted,
  );
  onCompletedRef.current = options?.onCompleted;

  // StrictMode-safe mount flag.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const inFlightRef = useRef(false);
  const stopRequestedRef = useRef(false);

  const start = useCallback(
    async (
      deviceIdentifier: string,
      stories: readonly BulkSendStory[],
    ): Promise<void> => {
      if (inFlightRef.current) return;
      if (stories.length === 0) return;
      inFlightRef.current = true;
      stopRequestedRef.current = false;

      const total = stories.length;
      const results: BulkSendResult[] = [];
      let sent = 0;
      let upToDate = 0;
      let failed = 0;
      let stoppedBy: BulkSendStop | null = null;
      // The identifier the NEXT send presents: the one the device was
      // detected under, then the one each send hands back.
      let currentDevice = deviceIdentifier;

      try {
        for (const story of stories) {
          if (stopRequestedRef.current) {
            stoppedBy = "stopRequested";
            break;
          }
          if (mountedRef.current) {
            setStatus({
              kind: "sending",
              total,
              done: results.length,
              current: story,
              progress: null,
              phase: "preparing",
              sent,
              upToDate,
              failed,
              stopRequested: false,
            });
          }
          try {
            const run: BulkSendRun =
              story.run ??
              ((device, onProgress) =>
                sendPackToDevice(
                  { deviceIdentifier: device, storyId: story.id },
                  onProgress,
                ));
            const outcome = await run(currentDevice, ({ percent, phase }) => {
              if (!mountedRef.current) return;
              // Only the bar of the story in progress — a late tick must
              // never move the next story's bar nor resurrect "sending".
              setStatus((prev) =>
                prev.kind === "sending" && prev.current.id === story.id
                  ? { ...prev, progress: percent, phase }
                  : prev,
              );
            });
            if (outcome.alreadyUpToDate) {
              // Rust found the device already holding this exact story:
              // nothing was written, and the batch moves on at once.
              upToDate += 1;
              results.push({
                kind: "upToDate",
                story,
                packUuid: outcome.packUuid,
              });
            } else {
              sent += 1;
              results.push({ kind: "sent", story, packUuid: outcome.packUuid });
            }
            if (outcome.deviceIdentifier === null) {
              // Written, but the device could not be read back: nothing
              // more can be sent to it without a fresh detection.
              stoppedBy = "deviceLost";
              break;
            }
            currentDevice = outcome.deviceIdentifier;
          } catch (err) {
            const error = toAppError(err);
            failed += 1;
            results.push({ kind: "failed", story, error });
            if (isDeviceLost(error)) {
              stoppedBy = "deviceLost";
              break;
            }
            // Deliberately continue: a refusal of THIS story (no audio, a
            // media that cannot be converted, not enough room for it)
            // says nothing of the next one.
          }
        }

        // Every story the batch never reached is named as such.
        for (const story of stories.slice(results.length)) {
          results.push({ kind: "notSent", story });
        }

        // The batch settled. One authoritative re-read by the route, and
        // never let a throwing callback reclassify what was written.
        try {
          onCompletedRef.current?.();
        } catch {
          // Deliberately swallowed.
        }

        if (mountedRef.current) {
          setStatus({
            kind: "done",
            total,
            sent,
            upToDate,
            failed,
            notSent: total - sent - upToDate - failed,
            results,
            stoppedBy,
          });
        }
      } finally {
        inFlightRef.current = false;
      }
    },
    [],
  );

  const requestStop = useCallback((): void => {
    if (!inFlightRef.current) return;
    stopRequestedRef.current = true;
    setStatus((prev) =>
      prev.kind === "sending" ? { ...prev, stopRequested: true } : prev,
    );
  }, []);

  const dismiss = useCallback((): void => {
    if (inFlightRef.current) return;
    if (statusRef.current.kind !== "idle") {
      setStatus({ kind: "idle" });
    }
  }, []);

  return { status, start, requestStop, dismiss };
}
