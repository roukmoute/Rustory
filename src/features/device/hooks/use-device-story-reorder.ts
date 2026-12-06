import { useCallback, useEffect, useRef, useState } from "react";

import { reorderDeviceStories } from "../../../ipc/commands/device-reorder";
import { toAppError, type AppError } from "../../../shared/errors/app-error";

export type DeviceStoryReorderStatus =
  | { kind: "idle" }
  /** An order is being written (others may be waiting behind it). */
  | { kind: "saving" }
  | { kind: "failed"; error: AppError };

/** What a settled reorder leaves: the order the device now lists, and the
 *  identifier it answers to (`null` when it could not be read back). */
export interface ReorderedDeviceStories {
  deviceIdentifier: string | null;
  order: readonly string[];
}

export interface UseDeviceStoryReorder {
  status: DeviceStoryReorderStatus;
  /** The order asked for and not yet acknowledged: the one being written,
   *  waiting to be, or just written. The screen shows it in place of the
   *  order it last read, so a move never jumps back while the device is
   *  written and re-read. `null` when the screen may trust what it read. */
  pendingOrder: readonly string[] | null;
  /** Write `nextOrder` — the COMPLETE list of the device's visible packs —
   *  to the device. Never refused for being busy: while a write is in
   *  flight the order WAITS for it, and replaces any order already waiting
   *  (only the latest is worth writing). */
  reorder(deviceIdentifier: string, nextOrder: readonly string[]): void;
  /** The screen read the device again and shows what it lists: stop
   *  showing the pending order, and trust again the identifier the caller
   *  names. No-op while an order is being written. */
  acknowledge(): void;
  dismissStatus(): void;
}

export interface UseDeviceStoryReorderOptions {
  /** Called once the LAST waiting order is written. The route seeds the
   *  inventory under the new identifier and re-detects the device. */
  onReordered?: (result: ReorderedDeviceStories) => void;
  /** Called when a write is refused (the orders waiting behind it are
   *  dropped). The route re-reads the device: an earlier order of the same
   *  burst may have been written. */
  onFailed?: () => void;
}

/** The refusal of an order that waited behind a write after which the device
 *  could not be read back: nothing names the device anymore. Worded like the
 *  Rust `device_changed` refusal of a reorder. */
const DEVICE_UNREADABLE_AFTER_WRITE: AppError = {
  code: "DEVICE_WRITE_FAILED",
  message: "Réorganisation impossible: l'appareil connecté a changé.",
  userAction: "Rebranche l'appareil souhaité puis réessaie.",
  details: { source: "device_changed", cause: "unreadable_after_write" },
};

/**
 * Orchestrates the reorder of a device's stories through the Rust-owned
 * boundary, one write at a time, without ever making the user wait to move
 * again.
 *
 * A device's identifier follows its pack index, which a reorder rewrites.
 * So each write hands back the identifier the device answers to afterwards,
 * and the next one presents THAT: a burst of moves needs no detection in
 * between. The caller's own detection lags behind a write by the time of a
 * scan, so from a write until the caller acknowledges having read the
 * device again, the identifier that write handed back is the one presented
 * — whatever the caller still names. Nothing is inferred from identifiers
 * seen earlier: an identifier is a digest of the index, so an order the
 * device listed before brings its identifier back.
 *
 * The device stays the single truth: `pendingOrder` is what was ASKED, shown
 * until the caller acknowledges having read the device again; a refusal
 * drops it, and the screen falls back to what the device lists.
 */
export function useDeviceStoryReorder(
  options?: UseDeviceStoryReorderOptions,
): UseDeviceStoryReorder {
  const [status, setStatus] = useState<DeviceStoryReorderStatus>({
    kind: "idle",
  });
  const [pendingOrder, setPendingOrder] = useState<readonly string[] | null>(
    null,
  );
  const onReorderedRef = useRef(options?.onReordered);
  onReorderedRef.current = options?.onReordered;
  const onFailedRef = useRef(options?.onFailed);
  onFailedRef.current = options?.onFailed;
  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  /** The order waiting behind the write in flight (the latest wins). */
  const waitingRef = useRef<string[] | null>(null);
  /** The identifier the device answers to since the last order written
   *  here, for as long as the caller has not read the device again
   *  (`acknowledge`). `null`: the caller's own identifier is the one to
   *  present — nothing was written since it last read the device, the
   *  device could not be read back, or a write was refused. */
  const writtenIdentifierRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const reorder = useCallback<UseDeviceStoryReorder["reorder"]>(
    (deviceIdentifier, nextOrder) => {
      const order = [...nextOrder];
      setPendingOrder(order);
      if (inFlightRef.current) {
        waitingRef.current = order;
        return;
      }
      inFlightRef.current = true;
      setStatus({ kind: "saving" });

      // The identifier the device answers to NOW: the one our last write
      // handed back while the caller has not read the device again — its
      // own is from before that write — and the caller's otherwise.
      let identifier = writtenIdentifierRef.current ?? deviceIdentifier;

      void (async () => {
        let current = order;
        try {
          for (;;) {
            const outcome = await reorderDeviceStories({
              deviceIdentifier: identifier,
              orderedPackUuids: current,
            });
            writtenIdentifierRef.current = outcome.deviceIdentifier;
            const next = waitingRef.current;
            waitingRef.current = null;
            if (next === null) {
              inFlightRef.current = false;
              if (!mountedRef.current) return;
              setStatus({ kind: "idle" });
              try {
                onReorderedRef.current?.({
                  deviceIdentifier: outcome.deviceIdentifier,
                  order: current,
                });
              } catch {
                // A throwing callback never reclassifies a written order.
              }
              return;
            }
            if (outcome.deviceIdentifier === null) {
              throw DEVICE_UNREADABLE_AFTER_WRITE;
            }
            identifier = outcome.deviceIdentifier;
            current = next;
          }
        } catch (err) {
          // Nothing is known of the device after a refusal: the caller
          // detects it again, and its identifier is the one to trust.
          writtenIdentifierRef.current = null;
          waitingRef.current = null;
          inFlightRef.current = false;
          if (!mountedRef.current) return;
          setPendingOrder(null);
          setStatus({ kind: "failed", error: toAppError(err) });
          try {
            onFailedRef.current?.();
          } catch {
            // Deliberately swallowed.
          }
        }
      })();
    },
    [],
  );

  const acknowledge = useCallback((): void => {
    if (inFlightRef.current) return;
    // The caller read the device again: its identifier is current.
    writtenIdentifierRef.current = null;
    setPendingOrder((prev) => (prev === null ? prev : null));
  }, []);

  const dismissStatus = useCallback(
    () => setStatus((prev) => (prev.kind === "failed" ? { kind: "idle" } : prev)),
    [],
  );

  return { status, pendingOrder, reorder, acknowledge, dismissStatus };
}
