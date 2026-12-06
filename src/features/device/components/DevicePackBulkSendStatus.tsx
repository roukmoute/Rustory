import type React from "react";

import { Button, ProgressIndicator, StateChip } from "../../../shared/ui";
import type { StateChipTone } from "../../../shared/ui/StateChip";
import type { SupportedFamilyDto } from "../../../shared/ipc-contracts/device";
import type {
  BulkSendPhase,
  BulkSendResult,
  DevicePackBulkSendStatus as BulkSendStatus,
} from "../hooks/use-device-pack-bulk-send";

import "./DevicePackBulkSendStatus.css";

export interface DevicePackBulkSendStatusProps {
  status: BulkSendStatus;
  /** Family of the device the batch is sent to — it only words the copy. */
  deviceFamily?: SupportedFamilyDto | null;
  /** Stop once the story in progress is settled. */
  onStop: () => void;
  /** Dismiss the settled batch (`Fermer le compte rendu de transfert`).
   *  Absent when closing the window that shows the batch is its reading: a
   *  batch that left nothing to look into. */
  onDismiss?: () => void;
  /** One more sentence under a settled batch — what the caller knows of it
   *  that the tally does not say (where else the stories are). */
  note?: string;
}

/** What the story in progress of a batch is at, in a few words. */
const BULK_PHASE_LABEL: Record<BulkSendPhase, string> = {
  adding: "ajout à la bibliothèque",
  preparing: "préparation",
  comparing: "comparaison",
  writing: "envoi",
};

/** `sur la Lunii` for a Lunii, `sur l'appareil` for another family. */
function onTheDevice(family: SupportedFamilyDto | null | undefined): string {
  return family === "flam" ? "sur l'appareil" : "sur la Lunii";
}

/** The outcome of a settled batch, in one line: what was sent, what the
 *  device already held, what failed, what the batch never attempted. A
 *  batch that had nothing to send because the device held the stories
 *  opens on THAT — never on a `0 envoyée` that reads like a failure. */
export function bulkSendOutcomeLabel(
  status: Extract<BulkSendStatus, { kind: "done" }>,
  family?: SupportedFamilyDto | null,
): string {
  const parts: string[] = [];
  if (status.sent === 0 && status.upToDate > 0) {
    parts.push(`${status.upToDate} déjà à jour ${onTheDevice(family)}`);
  } else {
    parts.push(
      `${status.sent} ${status.sent > 1 ? "envoyées" : "envoyée"} ${onTheDevice(family)}`,
    );
    if (status.upToDate > 0) parts.push(`${status.upToDate} déjà à jour`);
  }
  if (status.failed > 0) parts.push(`${status.failed} en échec`);
  if (status.notSent > 0) {
    parts.push(
      `${status.notSent} non ${status.notSent > 1 ? "envoyées" : "envoyée"}`,
    );
  }
  return parts.join(", ");
}

/**
 * The send of SEVERAL selected stories to the device, as the transfer
 * details show it: one bar for the batch while it runs (and the way to stop
 * it after the story in progress), then one line of outcome and what became
 * of each story. A refusal keeps the words Rust gave it. Renders nothing
 * while idle.
 */
export function DevicePackBulkSendStatus({
  status,
  deviceFamily,
  onStop,
  onDismiss,
  note,
}: DevicePackBulkSendStatusProps): React.JSX.Element | null {
  if (status.kind === "idle") return null;

  if (status.kind === "sending") {
    return (
      <div className="device-bulk-send" role="status" aria-live="polite">
        <ProgressIndicator
          mode="determinate"
          label={`Envoi en cours… ${status.done} / ${status.total}`}
          value={Math.round(
            ((status.done + (status.progress ?? 0) / 100) / status.total) * 100,
          )}
        />
        <p className="device-bulk-send__current">
          {status.current.title}
          {/* What the story in progress is at: neither its preparation
              nor its comparison with the device writes anything — a story
              the device already holds stops there. */}
          {` : ${BULK_PHASE_LABEL[status.phase]}`}
          {status.progress != null ? ` ${status.progress} %` : ""}
        </p>
        <Button
          variant="quiet"
          onClick={onStop}
          disabled={status.stopRequested}
        >
          {status.stopRequested
            ? "Arrêt après cette histoire…"
            : "Arrêter après cette histoire"}
        </Button>
      </div>
    );
  }

  const troubled = status.failed > 0 || status.notSent > 0;
  return (
    <div className="device-bulk-send" role="status" aria-live="polite">
      <StateChip
        tone={troubled ? "warning" : "success"}
        label={bulkSendOutcomeLabel(status, deviceFamily)}
      />
      {status.stoppedBy === "deviceLost" ? (
        <p className="device-bulk-send__note">
          L'appareil n'est plus celui sur lequel l'envoi a commencé. Rebranche
          la Lunii puis relance l'envoi des histoires restantes.
        </p>
      ) : null}
      <ul className="device-bulk-send__list">
        {status.results.map((result) => (
          <ResultRow key={result.story.id} result={result} />
        ))}
      </ul>
      {note ? <p className="device-bulk-send__note">{note}</p> : null}
      {onDismiss ? (
        <Button variant="quiet" onClick={onDismiss}>
          Fermer le compte rendu de transfert
        </Button>
      ) : null}
    </div>
  );
}

function ResultRow({ result }: { result: BulkSendResult }): React.JSX.Element {
  const chip: { tone: StateChipTone; label: string } =
    result.kind === "sent"
      ? { tone: "success", label: "envoyée" }
      : result.kind === "upToDate"
        ? { tone: "info", label: "déjà à jour" }
        : result.kind === "failed"
          ? { tone: "error", label: "échec" }
          : { tone: "neutral", label: "non envoyée" };
  return (
    <li className="device-bulk-send__item">
      <div className="device-bulk-send__item-head">
        <StateChip tone={chip.tone} label={chip.label} />
        <span className="device-bulk-send__item-title">
          {result.story.title}
        </span>
      </div>
      {result.kind === "failed" ? (
        <p className="device-bulk-send__item-reason">
          {result.error.message}
          {result.error.userAction ? ` ${result.error.userAction}` : ""}
        </p>
      ) : null}
    </li>
  );
}
