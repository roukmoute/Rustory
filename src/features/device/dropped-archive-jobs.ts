import { sendArchiveFileToDevice, sendPackToDevice } from "../../ipc/commands/device-send";
import { acceptStructuredArchiveCreation } from "../../ipc/commands/import-export";
import type { ArchiveBatchItem } from "../import-export/hooks/use-archive-batch-creation";
import type {
  BulkSendResult,
  BulkSendRun,
  BulkSendStory,
} from "./hooks/use-device-pack-bulk-send";

/**
 * The sends that pack archives dropped on the device's screen become, once
 * the user answered whether the stories are to be put in the library too.
 * One job per archive that holds a pack — the others are left out, as the
 * question said they would be.
 *
 * - `keepInLibrary`: the archive first becomes a story of the library (the
 *   very creation a drop on the library does), then that story is sent like
 *   any other. `onStoryAdded` is told, with the job's id, as each story
 *   lands — whatever becomes of its send afterwards.
 * - otherwise the FILE is sent as it is: nothing of it enters the library,
 *   and what the send had to write on the computer is removed by Rust.
 */
export function droppedArchiveSendJobs(
  items: readonly ArchiveBatchItem[],
  keepInLibrary: boolean,
  onStoryAdded: (jobId: string) => void,
): BulkSendStory[] {
  return items.flatMap((item) => {
    if (item.step.kind !== "analyzed" || item.archivePath === null) return [];
    const summary = item.step.verdict.creatableSummary;
    if (summary === undefined) return [];
    const archivePath = item.archivePath;
    const id = `dropped-archive-${item.index}`;
    const run: BulkSendRun = keepInLibrary
      ? async (deviceIdentifier, onProgress) => {
          onProgress({ percent: null, phase: "adding" });
          let adding = true;
          const story = await acceptStructuredArchiveCreation(
            { archivePath },
            (percent) => {
              // A tick that lands after the creation settled would call a
              // send in progress an addition: it is dropped.
              if (adding) onProgress({ percent, phase: "adding" });
            },
          );
          adding = false;
          onStoryAdded(id);
          // The story is in the library whatever becomes of its send.
          onProgress({ percent: null, phase: "preparing" });
          return sendPackToDevice(
            { deviceIdentifier, storyId: story.id },
            onProgress,
          );
        }
      : (deviceIdentifier, onProgress) =>
          sendArchiveFileToDevice({ deviceIdentifier, archivePath }, onProgress);
    return [{ id, title: summary.title, run }];
  });
}

/**
 * What is said under the outcome of a batch of dropped archives: what the
 * library holds of it — COUNTED from the stories that did enter it (`added`,
 * the ids `onStoryAdded` was told), never assumed from the answer: a story
 * that could not be created, or that the batch never reached, added
 * nothing. A story that entered the library but whose send failed can be
 * sent again from there, and the note says so.
 */
export function droppedArchiveOutcomeNote(
  results: readonly BulkSendResult[],
  added: ReadonlySet<string>,
): string {
  const kept = results.filter((result) => added.has(result.story.id));
  if (kept.length === 0) return "Rien n'a été ajouté à ta bibliothèque.";
  const where =
    kept.length === 1
      ? "1 histoire a été ajoutée à ta bibliothèque."
      : `${kept.length} histoires ont été ajoutées à ta bibliothèque.`;
  const toSendAgain = kept.filter((result) => result.kind === "failed").length;
  if (toSendAgain === 0) return where;
  return toSendAgain === 1
    ? `${where} Relance depuis la bibliothèque l'envoi qui a échoué.`
    : `${where} Relance depuis la bibliothèque les envois qui ont échoué.`;
}

/**
 * Why the stories of the question cannot be sent right now, as a sentence
 * shown with the two answers held back — or `undefined`: they can. The
 * device first: without it there is nothing to wait for. "No device that
 * receives packs" covers every way there is none: unplugged, swapped for
 * one that takes no pack, no longer readable.
 */
export function droppedArchiveUnavailableReason(
  deviceReceivesPacks: boolean,
  deviceBusy: boolean,
): string | undefined {
  if (!deviceReceivesPacks) {
    return "Aucun appareil ne peut recevoir l'envoi pour l'instant : rebranche le tien pour pouvoir répondre.";
  }
  if (deviceBusy) {
    return "Une opération est en cours sur l'appareil : attends qu'elle se termine.";
  }
  return undefined;
}
