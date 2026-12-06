import { isAppError, type AppError } from "../errors/app-error";

/**
 * Wire contract for the `delete_device_story` and `delete_device_stories`
 * Tauri commands. Mirror of `src-tauri/src/ipc/dto/device_delete.rs`.
 *
 * Input: exactly the two identifiers the frontend legitimately holds (opaque
 * hashed `deviceIdentifier`, canonical `packUuid`). No path, no short id —
 * Rust re-resolves everything itself and refuses unknown fields.
 *
 * Outcome: the deleted pack UUID + whether it was actually present.
 * `wasPresent = false` is an idempotent no-op (a re-issued delete, or a stale
 * selection), NOT an error. Family-neutral: no family/cohort on the wire.
 */

export interface DeleteDeviceStoryInput {
  /** 32 lowercase hex chars — mirrors `compute_device_identifier`. */
  deviceIdentifier: string;
  /** Canonical lowercase hyphenated pack UUID (8-4-4-4-12). */
  packUuid: string;
}

export interface DeleteDeviceStoryOutcome {
  /** The canonical pack UUID the delete targeted. */
  packUuid: string;
  /** `true` when the pack was listed and has been delisted; `false` when it
   *  was already absent (idempotent no-op). */
  wasPresent: boolean;
}

/** Upper bound on the packs of one batch delete — mirrors the Rust bound. */
export const MAX_DELETE_PACKS = 4096;

/**
 * Input of `delete_device_stories`: the device the user looked at and the
 * packs to delete from it, in the order they are listed (the order they are
 * deleted in). Identifiers only, like the single delete.
 */
export interface DeleteDeviceStoriesInput {
  /** 32 lowercase hex chars — mirrors `compute_device_identifier`. */
  deviceIdentifier: string;
  /** 1 to {@link MAX_DELETE_PACKS} canonical pack UUIDs, no repeat. */
  packUuids: string[];
}

/** What became of one pack of a batch delete. `failed` is the pack the
 *  batch stopped on (the device refused the write, or it is the last story
 *  the device lists, which stays); `notAttempted` the packs after it. */
export type DeviceStoryDeletion =
  | "deleted"
  | "notPresent"
  | "failed"
  | "notAttempted";

export interface DeletedDevicePack {
  packUuid: string;
  outcome: DeviceStoryDeletion;
}

/**
 * Outcome of a settled `delete_device_stories`: one entry per requested
 * pack, in the order given. `failure` is the refusal that stopped the batch
 * before its last pack, `null` when every pack settled. The packs deleted
 * before a stop STAY deleted — which is why a stop is part of the outcome
 * and not a rejection.
 */
export interface DeleteDeviceStoriesOutcome {
  results: DeletedDevicePack[];
  failure: AppError | null;
}

const ALLOWED_INPUT_KEYS: ReadonlySet<string> = new Set([
  "deviceIdentifier",
  "packUuid",
]);

const ALLOWED_BATCH_INPUT_KEYS: ReadonlySet<string> = new Set([
  "deviceIdentifier",
  "packUuids",
]);

const ALLOWED_BATCH_OUTCOME_KEYS: ReadonlySet<string> = new Set([
  "results",
  "failure",
]);

const ALLOWED_DELETED_PACK_KEYS: ReadonlySet<string> = new Set([
  "packUuid",
  "outcome",
]);

const DELETIONS: ReadonlySet<string> = new Set([
  "deleted",
  "notPresent",
  "failed",
  "notAttempted",
]);

const ALLOWED_OUTCOME_KEYS: ReadonlySet<string> = new Set([
  "packUuid",
  "wasPresent",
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

/** Runtime guard for a [`DeleteDeviceStoryInput`] — refused client-side
 *  BEFORE the round-trip, mirroring the strict Rust-side validation. */
export function isDeleteDeviceStoryInput(
  value: unknown,
): value is DeleteDeviceStoryInput {
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;
  if (!hasOnlyAllowedKeys(c, ALLOWED_INPUT_KEYS)) return false;
  if (
    typeof c.deviceIdentifier !== "string" ||
    !DEVICE_IDENTIFIER_PATTERN.test(c.deviceIdentifier)
  ) {
    return false;
  }
  if (typeof c.packUuid !== "string" || !CANONICAL_UUID_PATTERN.test(c.packUuid)) {
    return false;
  }
  return true;
}

/** Runtime guard for a [`DeleteDeviceStoryOutcome`] — closed keys, canonical
 *  UUID, boolean flag. */
export function isDeleteDeviceStoryOutcome(
  value: unknown,
): value is DeleteDeviceStoryOutcome {
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;
  if (!hasOnlyAllowedKeys(c, ALLOWED_OUTCOME_KEYS)) return false;
  if (typeof c.packUuid !== "string" || !CANONICAL_UUID_PATTERN.test(c.packUuid)) {
    return false;
  }
  if (typeof c.wasPresent !== "boolean") return false;
  return true;
}

/** Runtime guard for a [`DeleteDeviceStoriesInput`] — refused client-side
 *  BEFORE the round-trip, mirroring the strict Rust-side validation: a
 *  bounded, non-empty list of canonical pack UUIDs with no repeat. */
export function isDeleteDeviceStoriesInput(
  value: unknown,
): value is DeleteDeviceStoriesInput {
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;
  if (!hasOnlyAllowedKeys(c, ALLOWED_BATCH_INPUT_KEYS)) return false;
  if (
    typeof c.deviceIdentifier !== "string" ||
    !DEVICE_IDENTIFIER_PATTERN.test(c.deviceIdentifier)
  ) {
    return false;
  }
  if (!Array.isArray(c.packUuids)) return false;
  if (c.packUuids.length === 0 || c.packUuids.length > MAX_DELETE_PACKS) {
    return false;
  }
  const seen = new Set<string>();
  for (const uuid of c.packUuids) {
    if (typeof uuid !== "string" || !CANONICAL_UUID_PATTERN.test(uuid)) {
      return false;
    }
    if (seen.has(uuid)) return false;
    seen.add(uuid);
  }
  return true;
}

/** Runtime guard for a [`DeleteDeviceStoriesOutcome`] — closed keys, each
 *  pack a canonical UUID with a known outcome, and a refusal that is an
 *  `AppError` or `null`. */
export function isDeleteDeviceStoriesOutcome(
  value: unknown,
): value is DeleteDeviceStoriesOutcome {
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;
  if (!hasOnlyAllowedKeys(c, ALLOWED_BATCH_OUTCOME_KEYS)) return false;
  if (!Array.isArray(c.results)) return false;
  for (const entry of c.results) {
    if (typeof entry !== "object" || entry === null) return false;
    const pack = entry as Record<string, unknown>;
    if (!hasOnlyAllowedKeys(pack, ALLOWED_DELETED_PACK_KEYS)) return false;
    if (
      typeof pack.packUuid !== "string" ||
      !CANONICAL_UUID_PATTERN.test(pack.packUuid)
    ) {
      return false;
    }
    if (typeof pack.outcome !== "string" || !DELETIONS.has(pack.outcome)) {
      return false;
    }
  }
  if (c.failure !== null && !isAppError(c.failure)) return false;
  return true;
}
