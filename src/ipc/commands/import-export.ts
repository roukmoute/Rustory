import { Channel, invoke } from "@tauri-apps/api/core";

import { toAppError } from "../../shared/errors/app-error";
import type {
  AcceptArchiveCreationInput,
  AcceptArtifactImportInput,
  AcceptStructuredCreationInput,
  AnalyzeArchiveAtInput,
  ArchiveCreationAnalysis,
  ContentSourcePolicy,
  DropAnalysis,
  ExportStoryArchiveOutcome,
  ExportStoryDialogInput,
  ExportStoryDialogOutcome,
  ImportArtifactAnalysis,
  OsOpenAnalysis,
  RssCreationOutcome,
  RssItemRef,
  RssPreview,
  WebCreationOutcome,
  WebPreview,
  StructuredCreationAnalysis,
} from "../../shared/ipc-contracts/import-export";
import {
  isArchiveCreationAnalysis,
  isContentSourcePolicy,
  isDropAnalysis,
  isExportStoryArchiveOutcome,
  isExportStoryDialogOutcome,
  isImportArtifactAnalysis,
  isImportFinding,
  isOsOpenAnalysis,
  isRssPreview,
  isWebPreview,
  isStructuredCreationAnalysis,
} from "../../shared/ipc-contracts/import-export";
import type { StoryCardDto } from "../../shared/ipc-contracts/library";
import { isStoryCardDto } from "../../shared/ipc-contracts/library";

/**
 * Error thrown when `export_story_with_save_dialog` returns a payload
 * that does not match the wire contract. The raw response is attached
 * to `raw` so production debugging surfaces the shape that drifted
 * (instead of "something broke" without context).
 */
export class ExportStoryContractDriftError extends Error {
  readonly raw: unknown;
  constructor(raw: unknown) {
    super(
      "export_story_with_save_dialog returned a payload that does not match the contract",
    );
    this.name = "ExportStoryContractDriftError";
    this.raw = raw;
  }
}

/**
 * Open the native save dialog and, if the user confirms a destination,
 * persist the currently stored story as a `.rustory` artifact there.
 * The Rust side owns the dialog, the validation, and the disk I/O — the
 * frontend never sees (or constructs) the absolute filesystem path.
 *
 * A cancelled dialog resolves with `{ kind: "cancelled" }`; the caller
 * MUST treat that as a silent no-op (no alert, no chip). Unrecoverable
 * failures (permissions, I/O, consistency) reject with a normalized
 * `AppError`.
 *
 * The response is validated via [`isExportStoryDialogOutcome`]; a shape
 * mismatch rejects with [`ExportStoryContractDriftError`] so the UI
 * never renders against an arbitrary object.
 *
 * Components MUST NOT call `invoke` directly — go through this facade so
 * the wire contract stays owned by `src/ipc/`.
 */
export async function exportStoryWithSaveDialog(
  input: ExportStoryDialogInput,
): Promise<ExportStoryDialogOutcome> {
  const raw = await invoke<unknown>("export_story_with_save_dialog", {
    input,
  });
  if (!isExportStoryDialogOutcome(raw)) {
    throw new ExportStoryContractDriftError(raw);
  }
  return raw;
}

/**
 * Error thrown when `export_story_archive_with_save_dialog` returns a
 * payload that does not match the wire contract. The raw response is
 * attached to `raw` for debugging.
 */
export class ExportStoryArchiveContractDriftError extends Error {
  readonly raw: unknown;
  constructor(raw: unknown) {
    super(
      "export_story_archive_with_save_dialog returned a payload that does not match the contract",
    );
    this.name = "ExportStoryArchiveContractDriftError";
    this.raw = raw;
  }
}

/**
 * Open the native save dialog and, if the user confirms a destination,
 * export the story as a shareable story archive there — `story.json`,
 * `assets/` and `thumbnail.png`, zipped, with every media already in the
 * format a device plays. Another Rustory library imports it as is.
 *
 * Rust owns the whole boundary (the dialog, the path validation, the media
 * conversion, the atomic write) and needs NO device: nothing is read from or
 * written to one. A story that cannot become an archive rejects BEFORE the
 * dialog opens.
 *
 * A cancelled dialog resolves with `{ kind: "cancelled" }` — a silent
 * no-op. Failures reject with a normalized `AppError`; a drifted payload
 * rejects with [`ExportStoryArchiveContractDriftError`].
 *
 * `onProgress`, when given, receives the export's integer percent (0..99)
 * as the media are converted and stored — a SIGNAL only, over a Tauri
 * channel; the settled outcome is the resolved value. A malformed or
 * out-of-range tick is clamped/ignored, never surfaced.
 *
 * Components MUST NOT call `invoke` directly — go through this facade so
 * the wire contract stays owned by `src/ipc/`.
 */
export async function exportStoryArchiveWithSaveDialog(
  input: ExportStoryDialogInput,
  onProgress?: (percent: number) => void,
): Promise<ExportStoryArchiveOutcome> {
  const channel = new Channel<number>();
  if (onProgress) {
    channel.onmessage = (percent) => {
      if (typeof percent === "number" && Number.isFinite(percent)) {
        onProgress(Math.max(0, Math.min(99, Math.round(percent))));
      }
    };
  }
  let raw: unknown;
  try {
    raw = await invoke<unknown>("export_story_archive_with_save_dialog", {
      input,
      onProgress: channel,
    });
  } catch (err) {
    throw toAppError(err);
  }
  if (!isExportStoryArchiveOutcome(raw)) {
    throw new ExportStoryArchiveContractDriftError(raw);
  }
  return raw;
}

/**
 * Error thrown when a local-artifact import command returns a payload that
 * does not match the wire contract. The raw response is attached to `raw`
 * so production debugging surfaces the shape that drifted.
 */
export class ImportArtifactContractDriftError extends Error {
  readonly raw: unknown;
  constructor(command: string, raw: unknown) {
    super(`${command} returned a payload that does not match the contract`);
    this.name = "ImportArtifactContractDriftError";
    this.raw = raw;
  }
}

/**
 * Open the native file picker and analyze the chosen `.rustory` artifact
 * (phase 1, NO mutation). Rust owns the dialog, the bounded read and the
 * recognition verdict — the frontend never sees (or constructs) the
 * absolute filesystem path.
 *
 * A cancelled dialog resolves with `{ kind: "cancelled" }`; the caller MUST
 * treat that as a silent no-op. A TRANSPORT failure (file unreadable,
 * dialog backend) rejects with a normalized `AppError`. The functional
 * verdict (bad version, corruption, normalized title) is the resolved value,
 * never a rejection.
 *
 * Components MUST NOT call `invoke` directly — go through this facade so the
 * wire contract stays owned by `src/ipc/`.
 */
export async function analyzeArtifactForImport(): Promise<ImportArtifactAnalysis> {
  let raw: unknown;
  try {
    raw = await invoke<unknown>("analyze_artifact_for_import");
  } catch (err) {
    throw toAppError(err);
  }
  if (!isImportArtifactAnalysis(raw)) {
    throw new ImportArtifactContractDriftError("analyze_artifact_for_import", raw);
  }
  return raw;
}

/**
 * Commit a recognized artifact (phase 2). Sends the validated content from a
 * prior analysis; Rust re-validates it from zero before the canonical commit
 * and returns the created local Story Card. A failure rejects with a
 * normalized `AppError`.
 */
export async function acceptArtifactImport(
  input: AcceptArtifactImportInput,
): Promise<StoryCardDto> {
  let raw: unknown;
  try {
    raw = await invoke<unknown>("accept_artifact_import", { input });
  } catch (err) {
    throw toAppError(err);
  }
  if (!isStoryCardDto(raw)) {
    throw new ImportArtifactContractDriftError("accept_artifact_import", raw);
  }
  return raw;
}

/**
 * Error thrown when an OS-open command returns a payload that does not
 * match the wire contract. A payload outside the contract NEVER renders a
 * screen — the raw response is attached for debugging.
 */
export class OsOpenContractDriftError extends Error {
  readonly raw: unknown;
  constructor(command: string, raw: unknown) {
    super(`${command} returned a payload that does not match the contract`);
    this.name = "OsOpenContractDriftError";
    this.raw = raw;
  }
}

/**
 * Analyze the pending OS-open intent (phase 1, NO mutation, NO dialog —
 * `ui-states.md#OS Open Contract`). Called once at library mount (covers a
 * cold start) and on each `os-open:requested` signal. Rust owns the intent,
 * the bounded read and the recognition verdict — the frontend never sees
 * the absolute filesystem path, only the file's `sourceName`.
 *
 * `{ kind: "none" }` is a TOTAL silent no-op (no pending intent — also the
 * harmless second answer of a StrictMode double-effect, the intent being
 * consumed one-shot Rust-side). `{ kind: "multipleFiles" }` carries the
 * Rust-frozen calm-limit copy to render verbatim. A TRANSPORT failure (the
 * file became unreadable) rejects with a normalized `AppError` and the
 * intent STAYS pending Rust-side — a retry replays it. A drifted payload
 * rejects with [`OsOpenContractDriftError`].
 *
 * Components MUST NOT call `invoke` directly — go through this facade so
 * the wire contract stays owned by `src/ipc/`.
 */
export async function analyzeOsOpenRequest(): Promise<OsOpenAnalysis> {
  let raw: unknown;
  try {
    raw = await invoke<unknown>("analyze_os_open_request");
  } catch (err) {
    throw toAppError(err);
  }
  if (!isOsOpenAnalysis(raw)) {
    throw new OsOpenContractDriftError("analyze_os_open_request", raw);
  }
  return raw;
}

/**
 * Drop the pending OS-open intent, if any (idempotent). Called when the
 * user closes a failed OS-open read (`Fermer`) or when the library declines
 * an intent because a flow is already in flight. A transport failure
 * rejects with a normalized `AppError`; the callers treat it best-effort.
 */
export async function discardOsOpenRequest(): Promise<void> {
  try {
    await invoke<unknown>("discard_os_open_request");
  } catch (err) {
    throw toAppError(err);
  }
}

/**
 * Error thrown when a drop-channel command returns a payload that does not
 * match the wire contract. A payload outside the contract NEVER renders a
 * screen — the raw response is attached for debugging.
 */
export class DropContractDriftError extends Error {
  readonly raw: unknown;
  constructor(command: string, raw: unknown) {
    super(`${command} returned a payload that does not match the contract`);
    this.name = "DropContractDriftError";
    this.raw = raw;
  }
}

/**
 * Analyze the pending drop intent (phase 1, NO mutation, NO dialog —
 * `ui-states.md#Drop Intent Contract`). Called once at library mount (a
 * dormant intent) and on each `drop:requested` signal. Rust owns the
 * intent, the classification (file vs folder), the bounded reads and the
 * recognition verdicts — the frontend never sees the absolute filesystem
 * path (the `folder` kind's `folderPath` is the folder-creation
 * round-trip pointer, never rendered).
 *
 * `{ kind: "none" }` is a TOTAL silent no-op (no pending intent — also the
 * harmless second answer of a StrictMode double-effect, the intent being
 * consumed one-shot Rust-side). `{ kind: "multipleItems" }` carries the
 * Rust-frozen calm-limit copy to render verbatim. An `artifact` verdict
 * feeds the import review machine, a `folder` verdict the folder-creation
 * one. A TRANSPORT failure (the element became unreadable) rejects with a
 * normalized `AppError` and the intent STAYS pending Rust-side — a retry
 * replays it. A drifted payload rejects with [`DropContractDriftError`].
 *
 * Components MUST NOT call `invoke` directly — go through this facade so
 * the wire contract stays owned by `src/ipc/`.
 */
export async function analyzeDropRequest(): Promise<DropAnalysis> {
  let raw: unknown;
  try {
    raw = await invoke<unknown>("analyze_drop_request");
  } catch (err) {
    throw toAppError(err);
  }
  if (!isDropAnalysis(raw)) {
    throw new DropContractDriftError("analyze_drop_request", raw);
  }
  return raw;
}

/**
 * Drop the pending drop intent, if any (idempotent). Called when the user
 * closes a failed drop read (`Fermer`), abandons a dropped element's
 * review, or when the library declines an intent because a flow is already
 * in flight. A transport failure rejects with a normalized `AppError`; the
 * callers treat it best-effort.
 */
export async function discardDropRequest(): Promise<void> {
  try {
    await invoke<unknown>("discard_drop_request");
  } catch (err) {
    throw toAppError(err);
  }
}

/**
 * Error thrown when a structured-folder creation command returns a payload
 * that does not match the wire contract. A payload outside the contract
 * NEVER renders a screen — the raw response is attached for debugging.
 */
export class StructuredCreationContractDriftError extends Error {
  readonly raw: unknown;
  constructor(command: string, raw: unknown) {
    super(`${command} returned a payload that does not match the contract`);
    this.name = "StructuredCreationContractDriftError";
    this.raw = raw;
  }
}

/**
 * Open the native FOLDER picker and analyze the chosen structured folder
 * (phase 1, NO mutation). Rust owns the dialog, the bounded reads and the
 * recognition verdict; the returned `folderPath` exists only to be passed
 * back to [`acceptStructuredCreation`] — never rendered, never persisted,
 * never logged.
 *
 * A cancelled dialog resolves with `{ kind: "cancelled" }` (silent no-op).
 * A TRANSPORT failure rejects with a normalized `AppError`; the functional
 * verdict (manifest absent, media missing…) is the resolved value, never a
 * rejection. A drifted payload rejects with
 * [`StructuredCreationContractDriftError`].
 *
 * Components MUST NOT call `invoke` directly — go through this facade so
 * the wire contract stays owned by `src/ipc/`.
 */
export async function analyzeStructuredFolderForCreation(): Promise<StructuredCreationAnalysis> {
  let raw: unknown;
  try {
    raw = await invoke<unknown>("analyze_structured_folder_for_creation");
  } catch (err) {
    throw toAppError(err);
  }
  if (!isStructuredCreationAnalysis(raw)) {
    throw new StructuredCreationContractDriftError(
      "analyze_structured_folder_for_creation",
      raw,
    );
  }
  return raw;
}

/**
 * Commit an analyzed structured folder (phase 2). Sends the folder pointer
 * back; Rust RE-ANALYZES the disk from zero (the wire is never an
 * authority) and returns the created local Story Card. A failure rejects
 * with a normalized `AppError`; a drifted payload rejects with
 * [`StructuredCreationContractDriftError`].
 */
export async function acceptStructuredCreation(
  input: AcceptStructuredCreationInput,
  onProgress?: (percent: number) => void,
): Promise<StoryCardDto> {
  const channel = new Channel<number>();
  if (onProgress) {
    channel.onmessage = (percent) => {
      if (typeof percent === "number" && Number.isFinite(percent)) {
        onProgress(Math.max(0, Math.min(99, Math.round(percent))));
      }
    };
  }
  let raw: unknown;
  try {
    raw = await invoke<unknown>("accept_structured_creation", {
      input,
      onProgress: channel,
    });
  } catch (err) {
    throw toAppError(err);
  }
  if (!isStoryCardDto(raw)) {
    throw new StructuredCreationContractDriftError(
      "accept_structured_creation",
      raw,
    );
  }
  return raw;
}

/**
 * Pick + analyze a pack ARCHIVE (a zip or a 7z: the community pack, or a
 * device pack in the clear) for creation (phase 1). Same discipline as the
 * folder flow: transport rejects, functional verdicts resolve, drift
 * rejects.
 */
export async function analyzeStructuredArchiveForCreation(): Promise<ArchiveCreationAnalysis> {
  let raw: unknown;
  try {
    raw = await invoke<unknown>("analyze_structured_archive_for_creation");
  } catch (err) {
    throw toAppError(err);
  }
  if (!isArchiveCreationAnalysis(raw)) {
    throw new StructuredCreationContractDriftError(
      "analyze_structured_archive_for_creation",
      raw,
    );
  }
  return raw;
}

/**
 * Analyze ONE archive of a batch — several archives picked, dropped or
 * opened in one gesture — named by the pointer its batch entry carried.
 * The picker's analysis without its dialog: it resolves to the `analyzed`
 * verdict and nothing else (a `cancelled` or `archives` answer is a
 * contract drift). An element that is not a readable file rejects with a
 * normalized `AppError`, which the batch shows on that element alone.
 */
export async function analyzeStructuredArchiveAt(
  input: AnalyzeArchiveAtInput,
): Promise<Extract<ArchiveCreationAnalysis, { kind: "analyzed" }>> {
  let raw: unknown;
  try {
    raw = await invoke<unknown>("analyze_structured_archive_at", { input });
  } catch (err) {
    throw toAppError(err);
  }
  if (!isArchiveCreationAnalysis(raw) || raw.kind !== "analyzed") {
    throw new StructuredCreationContractDriftError(
      "analyze_structured_archive_at",
      raw,
    );
  }
  return raw;
}

/**
 * Commit an analyzed structured archive (phase 2). Sends the archive
 * pointer back; Rust RE-ANALYZES the archive from zero and returns the
 * created local Story Card.
 *
 * `onProgress`, when given, receives the import's integer percent (0..99)
 * as the archive is extracted then its media promoted — a SIGNAL only, over
 * a Tauri channel; the created card is the resolved value. Out-of-range or
 * non-finite ticks are clamped/ignored.
 */
export async function acceptStructuredArchiveCreation(
  input: AcceptArchiveCreationInput,
  onProgress?: (percent: number) => void,
): Promise<StoryCardDto> {
  const channel = new Channel<number>();
  if (onProgress) {
    channel.onmessage = (percent) => {
      if (typeof percent === "number" && Number.isFinite(percent)) {
        onProgress(Math.max(0, Math.min(99, Math.round(percent))));
      }
    };
  }
  let raw: unknown;
  try {
    raw = await invoke<unknown>("accept_structured_archive_creation", {
      input,
      onProgress: channel,
    });
  } catch (err) {
    throw toAppError(err);
  }
  if (!isStoryCardDto(raw)) {
    throw new StructuredCreationContractDriftError(
      "accept_structured_archive_creation",
      raw,
    );
  }
  return raw;
}

/**
 * Error thrown when an RSS external-source command returns a payload that
 * does not match the wire contract. A payload outside the contract NEVER
 * renders a screen — the raw response is attached for debugging.
 */
export class RssCreationContractDriftError extends Error {
  readonly raw: unknown;
  constructor(command: string, raw: unknown) {
    super(`${command} returned a payload that does not match the contract`);
    this.name = "RssCreationContractDriftError";
    this.raw = raw;
  }
}

/**
 * Fetch + analyze a user-provided RSS feed (phase 1, NO mutation, NO DB —
 * the preview is pure). The ONLY networked action of the flow, on the
 * explicit `Récupérer le flux` click. Rust owns the address validation,
 * the bounded fetch and the bounded parse.
 *
 * A feed-CONTENT problem (unreadable XML, a non-RSS root, zero exploitable
 * item) is the resolved BLOCKED verdict, never a rejection; only TRANSPORT
 * (invalid address, unreachable source, over-cap response) rejects with a
 * normalized `AppError`. A drifted payload rejects with
 * [`RssCreationContractDriftError`].
 *
 * Components MUST NOT call `invoke` directly — go through this facade so
 * the wire contract stays owned by `src/ipc/`.
 */
export async function fetchRssSourcePreview(
  feedUrl: string,
): Promise<RssPreview> {
  let raw: unknown;
  try {
    raw = await invoke<unknown>("fetch_rss_source_preview", { feedUrl });
  } catch (err) {
    throw toAppError(err);
  }
  if (!isRssPreview(raw)) {
    throw new RssCreationContractDriftError("fetch_rss_source_preview", raw);
  }
  return raw;
}

/** The validated accept outcome: the created card, or the honest
 *  `sourceChanged` refusal (nothing was created). */
export type RssStoryCreationOutcome = RssCreationOutcome<StoryCardDto>;

function isRssStoryCreationOutcome(
  value: unknown,
): value is RssStoryCreationOutcome {
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;
  if (c.kind === "sourceChanged") {
    return Object.keys(c).length === 1;
  }
  if (c.kind !== "created") return false;
  if (!isStoryCardDto(c.story)) return false;
  return Array.isArray(c.report) && c.report.every(isImportFinding);
}

/**
 * Commit the previewed feed's accepted items into ONE canonical local
 * story (phase 2): one episode node per reference, in the given order.
 * Sends the feed address + the item references back; Rust RE-FETCHES and
 * re-parses the feed from zero (the source is the authority — the wire
 * carries pointers + proofs, never content) and downloads every episode.
 * A diverged source resolves with the typed `{ kind: "sourceChanged" }`
 * refusal (nothing created); only transport rejects with a normalized
 * `AppError`. A drifted payload rejects with
 * [`RssCreationContractDriftError`]. `onProgress`, when given, receives
 * the integer percent (0..99) of episodes settled.
 */
export async function acceptRssStoryCreation(
  feedUrl: string,
  itemRefs: readonly RssItemRef[],
  onProgress?: (percent: number) => void,
): Promise<RssStoryCreationOutcome> {
  const channel = new Channel<number>();
  if (onProgress) {
    channel.onmessage = (percent) => {
      if (typeof percent === "number" && Number.isFinite(percent)) {
        onProgress(Math.max(0, Math.min(99, Math.round(percent))));
      }
    };
  }
  let raw: unknown;
  try {
    raw = await invoke<unknown>("accept_rss_story_creation", {
      feedUrl,
      itemRefs,
      onProgress: channel,
    });
  } catch (err) {
    throw toAppError(err);
  }
  if (!isRssStoryCreationOutcome(raw)) {
    throw new RssCreationContractDriftError("accept_rss_story_creation", raw);
  }
  return raw;
}

/**
 * Error thrown when a web external-source command returns a payload that
 * does not match the wire contract. A payload outside the contract NEVER
 * renders a screen — the raw response is attached for debugging.
 */
export class WebCreationContractDriftError extends Error {
  readonly raw: unknown;
  constructor(command: string, raw: unknown) {
    super(`${command} returned a payload that does not match the contract`);
    this.name = "WebCreationContractDriftError";
    this.raw = raw;
  }
}

/**
 * Fetch + analyze a user-provided web podcast page (phase 1, NO
 * mutation, NO DB — the preview is pure). The ONLY networked action of
 * the flow, on the explicit `Récupérer la page` click. Rust owns the
 * address validation (strict http(s) guard, no network dispatch before),
 * the bounded fetch and the bounded parse.
 *
 * A page PROBLEM (unreachable page, HTTP error, zero exploitable episode)
 * is NEVER a resolved verdict — it rejects with the motivated
 * `AppError` (`RSS_SOURCE_UNREACHABLE` for the transport, `IMPORT_FAILED`
 * for the no-audio-media page). A drifted payload rejects with
 * [`WebCreationContractDriftError`].
 *
 * Components MUST NOT call `invoke` directly — go through this facade so
 * the wire contract stays owned by `src/ipc/`.
 */
export async function fetchWebPodcastPreview(
  webUrl: string,
): Promise<WebPreview> {
  let raw: unknown;
  try {
    raw = await invoke<unknown>("fetch_web_podcast_preview", { webUrl });
  } catch (err) {
    throw toAppError(err);
  }
  if (!isWebPreview(raw)) {
    throw new WebCreationContractDriftError("fetch_web_podcast_preview", raw);
  }
  return raw;
}

/** The validated accept outcome: the created card, or the honest
 *  `sourceChanged` refusal (nothing was created). */
export type WebStoryCreationOutcome = WebCreationOutcome<StoryCardDto>;

function isWebStoryCreationOutcome(
  value: unknown,
): value is WebStoryCreationOutcome {
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;
  if (c.kind === "sourceChanged") {
    return Object.keys(c).length === 1;
  }
  if (c.kind !== "created") return false;
  if (!isStoryCardDto(c.story)) return false;
  return Array.isArray(c.report) && c.report.every(isImportFinding);
}

/**
 * Commit the FULL previewed page into a canonical local story (phase 2):
 * every extracted episode, in page order — no single-episode selection.
 * Sends the page address + the page checksum back; Rust RE-FETCHES and
 * re-parses the page from zero (the source is the authority — the wire
 * carries a pointer, never content), DOWNLOADS each episode's audio and
 * commits the story + its assets in one transaction. A diverged page
 * resolves with the typed `{ kind: "sourceChanged" }` refusal (nothing
 * created); only transport rejects with a normalized `AppError`. A
 * drifted payload rejects with [`WebCreationContractDriftError`].
 */
export async function acceptWebPodcastCreation(
  webUrl: string,
  pageChecksum: string,
): Promise<WebStoryCreationOutcome> {
  let raw: unknown;
  try {
    raw = await invoke<unknown>("accept_web_podcast_creation", {
      webUrl,
      pageChecksum,
    });
  } catch (err) {
    throw toAppError(err);
  }
  if (!isWebStoryCreationOutcome(raw)) {
    throw new WebCreationContractDriftError("accept_web_podcast_creation", raw);
  }
  return raw;
}

/**
 * Error thrown when `read_content_source_policy` returns a payload that
 * does not match the wire contract. A payload outside the contract NEVER
 * renders a screen — the raw response is attached for debugging.
 */
export class ContentSourcePolicyContractDriftError extends Error {
  readonly raw: unknown;
  constructor(raw: unknown) {
    super(
      "read_content_source_policy returned a payload that does not match the contract",
    );
    this.name = "ContentSourcePolicyContractDriftError";
    this.raw = raw;
  }
}

/**
 * Read the official content-source policy: WHICH additional creation
 * sources this distribution activates, with their frozen labels and
 * disabled-entry reasons (`Content Source Activation Contract`). A PURE
 * read on the Rust side — zero network, zero DB, zero lock.
 *
 * The caller treats ANY failure (rejection, drifted payload) as a failed
 * policy read and falls back to the fail-closed rendering (every
 * external-source entry disabled with the frozen reason) — never
 * active-by-default, never blocking the primary title path.
 *
 * Components MUST NOT call `invoke` directly — go through this facade so
 * the wire contract stays owned by `src/ipc/`.
 */
export async function readContentSourcePolicy(): Promise<ContentSourcePolicy> {
  let raw: unknown;
  try {
    raw = await invoke<unknown>("read_content_source_policy");
  } catch (err) {
    throw toAppError(err);
  }
  if (!isContentSourcePolicy(raw)) {
    throw new ContentSourcePolicyContractDriftError(raw);
  }
  return raw;
}
