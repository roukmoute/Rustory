/**
 * Wire contract for the `import_device_story` Tauri command. Mirror of
 * `src-tauri/src/ipc/dto/device_import.rs`.
 *
 * Input: exactly the two identifiers the frontend legitimately holds —
 * the opaque hashed `deviceIdentifier` from detection and the canonical
 * `packUuid` from the inventory. No path, no short id: Rust re-resolves
 * everything else itself, and the Rust DTO refuses unknown fields.
 *
 * Outcome: the created local story card + the opaque short id + the
 * import timestamp. The card is ALWAYS a device-pack card — Rust builds
 * it with `StoryCardDto::device_pack`, whose wire shape is exactly
 * `{ id, title, transferable: true, sendBlocker: "devicePack" }`
 * (pinned on the Rust side by
 * `a_device_pack_card_says_why_it_cannot_be_sent_to_a_v3`).
 * Cross-stack contract tests keep the shape symmetric.
 */

import type { StoryCardDto } from "./library";

export interface ImportDeviceStoryInput {
  /** 32 lowercase hex chars — mirrors `compute_device_identifier`. */
  deviceIdentifier: string;
  /** Canonical lowercase hyphenated pack UUID (8-4-4-4-12). */
  packUuid: string;
}

export interface ImportDeviceStoryOutcome {
  /** The freshly created local story ("Histoire de ma Lunii (XXXXXXXX)"). */
  story: StoryCardDto;
  /** Uppercase last 8 hex characters of the pack UUID. */
  packShortId: string;
  /** ISO-8601 UTC millisecond timestamp of the import. */
  importedAt: string;
}

const ALLOWED_INPUT_KEYS: ReadonlySet<string> = new Set([
  "deviceIdentifier",
  "packUuid",
]);

const ALLOWED_OUTCOME_KEYS: ReadonlySet<string> = new Set([
  "story",
  "packShortId",
  "importedAt",
]);

/** The EXACT wire shape of the device-pack card Rust always returns for
 *  an import (`StoryCardDto::device_pack`): the bare `{ id, title }` plus
 *  `transferable: true` (the story owns its writeback pack) and
 *  `sendBlocker: "devicePack"` (the closed reason). `sendable`,
 *  `importState`, `importReport` and `coverAssetId` are skipped on the
 *  wire by the Rust serde attributes for this card. */
const ALLOWED_STORY_KEYS: ReadonlySet<string> = new Set([
  "id",
  "title",
  "transferable",
  "sendBlocker",
]);

/** 32 lowercase hex chars — mirrors `compute_device_identifier`. */
const DEVICE_IDENTIFIER_PATTERN = /^[0-9a-f]{32}$/;

/** Canonical lowercase hyphenated UUID (8-4-4-4-12) — the exact shape
 *  `format_pack_uuid` emits for packs and `Uuid::now_v7().to_string()`
 *  emits for local story ids. */
const CANONICAL_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Uppercase 8-hex — the `.content` folder name shape. */
const SHORT_ID_PATTERN = /^[0-9A-F]{8}$/;

/** ISO-8601 UTC at millisecond precision (`YYYY-MM-DDTHH:MM:SS.sssZ`). */
const ISO_UTC_MS_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function hasOnlyAllowedKeys(
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): boolean {
  for (const k of Object.keys(value)) {
    if (!allowed.has(k)) return false;
  }
  return true;
}

/**
 * Runtime guard for an [`ImportDeviceStoryInput`] payload. Both values
 * originate from Rust itself (detection + inventory DTOs), so a
 * malformed input is a frontend bug — refused client-side BEFORE the
 * IPC round-trip, mirroring the strict Rust-side boundary validation.
 */
export function isImportDeviceStoryInput(
  value: unknown,
): value is ImportDeviceStoryInput {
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

/**
 * Runtime guard for an [`ImportDeviceStoryOutcome`] payload. Rust is
 * authoritative, but the success surface must never render against an
 * arbitrary object — closed keys, canonical story id, exact shortId
 * and timestamp shapes. The story card is validated as the device-pack
 * shape Rust ALWAYS returns for an import (see `ALLOWED_STORY_KEYS`): a
 * bare `{ id, title }` card would be a native story — one this command
 * never creates.
 */
export function isImportDeviceStoryOutcome(
  value: unknown,
): value is ImportDeviceStoryOutcome {
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;
  if (!hasOnlyAllowedKeys(c, ALLOWED_OUTCOME_KEYS)) return false;

  if (typeof c.story !== "object" || c.story === null) return false;
  const story = c.story as Record<string, unknown>;
  if (!hasOnlyAllowedKeys(story, ALLOWED_STORY_KEYS)) return false;
  // The created id is always a Rust-generated canonical UUID — the route
  // feeds it to `/story/:id/edit`, so a malformed id is a drift, not a
  // tolerable quirk.
  if (typeof story.id !== "string" || !CANONICAL_UUID_PATTERN.test(story.id)) {
    return false;
  }
  if (typeof story.title !== "string" || story.title.trim().length === 0) {
    return false;
  }
  // The device-pack card shape, verbatim: `transferable` present and
  // `true` (the story owns its writeback pack), `sendBlocker` the closed
  // "devicePack" reason. Rust builds every import outcome with
  // `StoryCardDto::device_pack` — any other card is a shape drift.
  if (story.transferable !== true) {
    return false;
  }
  if (story.sendBlocker !== "devicePack") {
    return false;
  }

  if (typeof c.packShortId !== "string" || !SHORT_ID_PATTERN.test(c.packShortId)) {
    return false;
  }
  if (typeof c.importedAt !== "string" || !ISO_UTC_MS_PATTERN.test(c.importedAt)) {
    return false;
  }
  return true;
}
