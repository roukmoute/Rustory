/**
 * Wire contract for the `send_pack_to_device` Tauri command. Mirror of
 * `src-tauri/src/ipc/dto/device_send.rs`.
 *
 * Input: EXACTLY the two identifiers the frontend legitimately holds — the
 * opaque hashed `deviceIdentifier` and the local `storyId` selected in the
 * library. Rust resolves the story's RETAINED source archive itself (by
 * convention from the story id), so no path ever crosses the IPC boundary; it
 * refuses unknown fields. This is the V3 branch of the SINGLE "Envoyer vers la
 * Lunii" gesture — there is no file picker.
 *
 * Outcome: the pack facts the UI echoes, whether anything was written at
 * all (a story the device already holds as it is, is not sent again), and
 * the identifier the device answers to once the send settled.
 * Family-neutral (no family/cohort on the wire). There is no `cancelled`
 * variant — the gesture is a single CTA click, like the delete flow.
 *
 * Progress: while the send runs, ticks arrive over a channel — the integer
 * percent of the whole work and the PHASE the send is in, in this order:
 * `preparing` (the pack is read and converted), `comparing` (the device
 * seems to hold the very pack: its media are read back and compared byte
 * for byte — skipped otherwise), `writing` (the device write). Nothing is
 * written before `writing`, and a send that finds the story on the device
 * never reaches it.
 */

/** The phase of a running send. */
export type SendPackPhase = "preparing" | "comparing" | "writing";

/** One tick of a running send. */
export interface SendPackProgress {
  /** Integer percent of the whole work, 0..99 (100 is the settled outcome). */
  percent: number;
  phase: SendPackPhase;
}

/** Normalize a raw progress tick: the percent rounded and clamped to 0..99,
 *  the phase one of the two known. `null` for anything else — a tick is a
 *  signal, a malformed one is dropped, never surfaced. */
export function parseSendPackProgress(value: unknown): SendPackProgress | null {
  if (typeof value !== "object" || value === null) return null;
  const c = value as Record<string, unknown>;
  if (typeof c.percent !== "number" || !Number.isFinite(c.percent)) return null;
  if (
    c.phase !== "preparing" &&
    c.phase !== "comparing" &&
    c.phase !== "writing"
  ) {
    return null;
  }
  return {
    percent: Math.max(0, Math.min(99, Math.round(c.percent))),
    phase: c.phase,
  };
}

export interface SendPackToDeviceInput {
  /** 32 lowercase hex chars — mirrors `compute_device_identifier`. */
  deviceIdentifier: string;
  /** The selected local story id (canonical lowercase UUID). */
  storyId: string;
}

export interface SendPackToDeviceOutcome {
  /** Canonical lowercase hyphenated pack UUID (8-4-4-4-12). */
  packUuid: string;
  /** Distinct image assets written with the pack. */
  imageCount: number;
  /** Distinct audio assets written with the pack. */
  audioCount: number;
  /** `true` when NOTHING was written: the device already held this exact
   *  story — a send the library remembered, or the device's own files
   *  compared with the pack about to be written. Rust decides it at the
   *  moment of the send, whatever the screen said before the click. */
  alreadyUpToDate: boolean;
  /** The identifier the device answers to NOW that the pack is written: it
   *  follows the device's pack index, which a pack ADDED to the device
   *  changes. It is what the next send of a batch must present. `null`
   *  when the device could no longer be read after the write — the pack is
   *  there, but nothing more can be sent without a fresh detection. */
  deviceIdentifier: string | null;
}

/**
 * Input of `send_archive_file_to_device`: a pack archive FILE sent to the
 * device WITHOUT entering the library. `archivePath` is the pointer the
 * drop analysis handed back — round-tripped here ONLY, never rendered,
 * persisted or logged; Rust analyzes the archive from zero. The outcome and
 * the progress ticks are the ones of `send_pack_to_device`.
 */
export interface SendArchiveFileToDeviceInput {
  /** 32 lowercase hex chars — mirrors `compute_device_identifier`. */
  deviceIdentifier: string;
  /** The dropped archive's pointer, verbatim. */
  archivePath: string;
}

const ALLOWED_INPUT_KEYS: ReadonlySet<string> = new Set([
  "deviceIdentifier",
  "storyId",
]);

const ALLOWED_ARCHIVE_FILE_INPUT_KEYS: ReadonlySet<string> = new Set([
  "deviceIdentifier",
  "archivePath",
]);

const ALLOWED_OUTCOME_KEYS: ReadonlySet<string> = new Set([
  "packUuid",
  "imageCount",
  "audioCount",
  "alreadyUpToDate",
  "deviceIdentifier",
]);

const DEVICE_IDENTIFIER_PATTERN = /^[0-9a-f]{32}$/;
const CANONICAL_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function hasOnlyAllowedKeys(
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): boolean {
  for (const k of Object.keys(value)) {
    if (!allowed.has(k)) return false;
  }
  return true;
}

/** Runtime guard for a [`SendPackToDeviceInput`] — refused client-side
 *  BEFORE the round-trip, mirroring the strict Rust-side validation. */
export function isSendPackToDeviceInput(
  value: unknown,
): value is SendPackToDeviceInput {
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;
  if (!hasOnlyAllowedKeys(c, ALLOWED_INPUT_KEYS)) return false;
  if (
    typeof c.deviceIdentifier !== "string" ||
    !DEVICE_IDENTIFIER_PATTERN.test(c.deviceIdentifier)
  ) {
    return false;
  }
  return typeof c.storyId === "string" && CANONICAL_UUID_PATTERN.test(c.storyId);
}

/** Runtime guard for a [`SendArchiveFileToDeviceInput`] — refused
 *  client-side BEFORE the round-trip: closed keys, a device identifier of
 *  the right shape, a pointer that is not empty. */
export function isSendArchiveFileToDeviceInput(
  value: unknown,
): value is SendArchiveFileToDeviceInput {
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;
  if (!hasOnlyAllowedKeys(c, ALLOWED_ARCHIVE_FILE_INPUT_KEYS)) return false;
  if (
    typeof c.deviceIdentifier !== "string" ||
    !DEVICE_IDENTIFIER_PATTERN.test(c.deviceIdentifier)
  ) {
    return false;
  }
  return typeof c.archivePath === "string" && c.archivePath.length > 0;
}

/** Runtime guard for a [`SendPackToDeviceOutcome`] — closed keys, canonical
 *  UUID, non-negative integer counts, and the device identifier after the
 *  write: 32 lowercase hex chars, or an explicit `null`. */
export function isSendPackToDeviceOutcome(
  value: unknown,
): value is SendPackToDeviceOutcome {
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;
  if (!hasOnlyAllowedKeys(c, ALLOWED_OUTCOME_KEYS)) return false;
  if (typeof c.packUuid !== "string" || !CANONICAL_UUID_PATTERN.test(c.packUuid)) {
    return false;
  }
  if (
    c.deviceIdentifier !== null &&
    (typeof c.deviceIdentifier !== "string" ||
      !DEVICE_IDENTIFIER_PATTERN.test(c.deviceIdentifier))
  ) {
    return false;
  }
  if (typeof c.alreadyUpToDate !== "boolean") return false;
  return (
    typeof c.imageCount === "number" &&
    Number.isInteger(c.imageCount) &&
    c.imageCount >= 0 &&
    typeof c.audioCount === "number" &&
    Number.isInteger(c.audioCount) &&
    c.audioCount >= 0
  );
}
