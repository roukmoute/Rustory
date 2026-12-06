import { Channel, invoke } from "@tauri-apps/api/core";

import { toAppError } from "../../shared/errors/app-error";
import type {
  SendArchiveFileToDeviceInput,
  SendPackProgress,
  SendPackToDeviceInput,
  SendPackToDeviceOutcome,
} from "../../shared/ipc-contracts/device-send";
import {
  isSendArchiveFileToDeviceInput,
  isSendPackToDeviceInput,
  isSendPackToDeviceOutcome,
  parseSendPackProgress,
} from "../../shared/ipc-contracts/device-send";

/**
 * Error thrown when `send_pack_to_device` resolves with a payload that does
 * not match the wire contract. The raw response is attached for debugging.
 */
export class SendPackToDeviceContractDriftError extends Error {
  readonly raw: unknown;
  constructor(raw: unknown, command = "send_pack_to_device") {
    super(`${command} returned a payload that does not match the contract`);
    this.name = "SendPackToDeviceContractDriftError";
    this.raw = raw;
  }
}

/**
 * Send the SELECTED local story identified by `storyId` to the connected
 * device identified by `deviceIdentifier` — the V3 branch of the single
 * "Envoyer vers la Lunii" gesture. Rust owns the whole boundary: it resolves
 * the story's RETAINED source archive itself (no path crosses IPC, no
 * picker), re-scans, gates on the dedicated `send_archive` capability, then
 * transcodes + ciphers for the target device and writes atomically.
 *
 * The input is validated client-side BEFORE the round-trip (both identifiers
 * come from Rust DTOs, so a malformed input is a frontend bug). Transport
 * rejections are normalized through `toAppError`.
 *
 * `onProgress`, when given, receives the send's integer percent (0..99) and
 * the phase it is in — `preparing` (the pack is read and converted),
 * `comparing` (the device's media are read back and compared: nothing is
 * written) then `writing` — a SIGNAL only, over a Tauri channel; the settled
 * outcome is the resolved value, never reconstructed from progress. A
 * malformed or out-of-range tick is clamped/ignored, never surfaced.
 *
 * Components MUST NOT call `invoke` directly — go through this facade so the
 * wire contract stays owned by `src/ipc/`.
 */
export async function sendPackToDevice(
  input: SendPackToDeviceInput,
  onProgress?: (progress: SendPackProgress) => void,
): Promise<SendPackToDeviceOutcome> {
  if (!isSendPackToDeviceInput(input)) {
    throw new TypeError(
      "send_pack_to_device input rejected client-side: deviceIdentifier must be 32 lowercase hex chars and storyId a canonical lowercase UUID",
    );
  }
  const channel = new Channel<unknown>();
  if (onProgress) {
    channel.onmessage = (tick) => {
      const progress = parseSendPackProgress(tick);
      if (progress !== null) onProgress(progress);
    };
  }
  let raw: unknown;
  try {
    raw = await invoke<unknown>("send_pack_to_device", {
      input,
      onProgress: channel,
    });
  } catch (err) {
    throw toAppError(err);
  }
  if (!isSendPackToDeviceOutcome(raw)) {
    throw new SendPackToDeviceContractDriftError(raw);
  }
  return raw;
}

/**
 * Send the pack archive FILE at `archivePath` to the connected device
 * WITHOUT adding it to the library: the story ends up on the device only.
 * Rust reads the file where it is (an archive of another shape is written
 * as the documented one for the time of the send, then removed), runs the
 * very engine of `sendPackToDevice` — the device is compared with the pack
 * before anything is written — and keeps nothing on the computer but the
 * pack's title.
 *
 * `archivePath` is the pointer the drop analysis handed back: it is
 * round-tripped here ONLY. `onProgress` receives the same ticks as
 * `sendPackToDevice`; the settled outcome is the resolved value.
 */
export async function sendArchiveFileToDevice(
  input: SendArchiveFileToDeviceInput,
  onProgress?: (progress: SendPackProgress) => void,
): Promise<SendPackToDeviceOutcome> {
  if (!isSendArchiveFileToDeviceInput(input)) {
    throw new TypeError(
      "send_archive_file_to_device input rejected client-side: deviceIdentifier must be 32 lowercase hex chars and archivePath a non-empty pointer",
    );
  }
  const channel = new Channel<unknown>();
  if (onProgress) {
    channel.onmessage = (tick) => {
      const progress = parseSendPackProgress(tick);
      if (progress !== null) onProgress(progress);
    };
  }
  let raw: unknown;
  try {
    raw = await invoke<unknown>("send_archive_file_to_device", {
      input,
      onProgress: channel,
    });
  } catch (err) {
    throw toAppError(err);
  }
  if (!isSendPackToDeviceOutcome(raw)) {
    throw new SendPackToDeviceContractDriftError(
      raw,
      "send_archive_file_to_device",
    );
  }
  return raw;
}
