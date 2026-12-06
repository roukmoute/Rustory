import { Channel, invoke } from "@tauri-apps/api/core";

import { toAppError } from "../../shared/errors/app-error";
import type {
  DeleteDeviceStoriesInput,
  DeleteDeviceStoriesOutcome,
  DeleteDeviceStoryInput,
  DeleteDeviceStoryOutcome,
} from "../../shared/ipc-contracts/device-delete";
import {
  isDeleteDeviceStoriesInput,
  isDeleteDeviceStoriesOutcome,
  isDeleteDeviceStoryInput,
  isDeleteDeviceStoryOutcome,
} from "../../shared/ipc-contracts/device-delete";

/**
 * Error thrown when `delete_device_story` resolves with a payload that does
 * not match the wire contract. The raw response is attached for debugging.
 */
export class DeleteDeviceStoryContractDriftError extends Error {
  readonly raw: unknown;
  constructor(raw: unknown) {
    super(
      "delete_device_story returned a payload that does not match the contract",
    );
    this.name = "DeleteDeviceStoryContractDriftError";
    this.raw = raw;
  }
}

/**
 * Delete the device story identified by `packUuid` from the connected device
 * identified by `deviceIdentifier` ("Supprimer de l'appareil"). Rust owns the
 * whole boundary: authoritative re-scan, `delete_story` capability gate,
 * atomic `.pi` delist then content removal. The frontend never sees a path.
 *
 * The input is validated client-side BEFORE the round-trip (both values come
 * from Rust DTOs, so a malformed input is a frontend bug). Transport
 * rejections are normalized through `toAppError`.
 *
 * Components MUST NOT call `invoke` directly — go through this facade so the
 * wire contract stays owned by `src/ipc/`.
 */
export async function deleteDeviceStory(
  input: DeleteDeviceStoryInput,
): Promise<DeleteDeviceStoryOutcome> {
  if (!isDeleteDeviceStoryInput(input)) {
    throw new TypeError(
      "delete_device_story input rejected client-side: deviceIdentifier must be 32 lowercase hex chars and packUuid a canonical lowercase UUID",
    );
  }
  let raw: unknown;
  try {
    raw = await invoke<unknown>("delete_device_story", { input });
  } catch (err) {
    throw toAppError(err);
  }
  if (!isDeleteDeviceStoryOutcome(raw)) {
    throw new DeleteDeviceStoryContractDriftError(raw);
  }
  return raw;
}

/**
 * Error thrown when `delete_device_stories` resolves with a payload that
 * does not match the wire contract. The raw response is attached for
 * debugging.
 */
export class DeleteDeviceStoriesContractDriftError extends Error {
  readonly raw: unknown;
  constructor(raw: unknown) {
    super(
      "delete_device_stories returned a payload that does not match the contract",
    );
    this.name = "DeleteDeviceStoriesContractDriftError";
    this.raw = raw;
  }
}

/**
 * Delete SEVERAL device stories — `packUuids`, in the order listed — from
 * the connected device identified by `deviceIdentifier`, in one gesture.
 * Rust owns the whole boundary and makes it ONE engagement: one
 * authoritative re-scan, one `delete_story` capability gate, then each pack
 * delisted and its content removed, one after the other. The device's
 * identifier follows its pack index, so this is the only way to delete
 * several packs without re-detecting the device between two of them.
 *
 * A refusal before the first write REJECTS (nothing was deleted). A pack
 * refused mid-batch stops it and RESOLVES: the outcome says what became of
 * each pack and carries the refusal — the packs already deleted stay
 * deleted.
 *
 * `onProgress`, when given, receives how many packs are settled so far — a
 * SIGNAL only, over a Tauri channel; the settled outcome is the resolved
 * value. A malformed tick is ignored, never surfaced.
 *
 * Components MUST NOT call `invoke` directly — go through this facade so the
 * wire contract stays owned by `src/ipc/`.
 */
export async function deleteDeviceStories(
  input: DeleteDeviceStoriesInput,
  onProgress?: (settled: number) => void,
): Promise<DeleteDeviceStoriesOutcome> {
  if (!isDeleteDeviceStoriesInput(input)) {
    throw new TypeError(
      "delete_device_stories input rejected client-side: deviceIdentifier must be 32 lowercase hex chars and packUuids a non-empty list of distinct canonical lowercase UUIDs",
    );
  }
  const total = input.packUuids.length;
  const channel = new Channel<number>();
  if (onProgress) {
    channel.onmessage = (settled) => {
      if (typeof settled === "number" && Number.isFinite(settled)) {
        onProgress(Math.max(0, Math.min(total, Math.round(settled))));
      }
    };
  }
  let raw: unknown;
  try {
    raw = await invoke<unknown>("delete_device_stories", {
      input,
      onProgress: channel,
    });
  } catch (err) {
    throw toAppError(err);
  }
  if (!isDeleteDeviceStoriesOutcome(raw)) {
    throw new DeleteDeviceStoriesContractDriftError(raw);
  }
  return raw;
}
