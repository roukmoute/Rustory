import type React from "react";

import { Button, ProgressIndicator, StateChip } from "../../../shared/ui";
import type { DeviceStoryBulkDeleteStatus as BulkDeleteStatus } from "../hooks/use-device-story-bulk-delete";

import "./DeviceStoryBulkDeleteStatus.css";

export interface DeviceStoryBulkDeleteStatusProps {
  status: BulkDeleteStatus;
  /** Dismiss the settled batch (`Fermer le compte rendu de suppression`). */
  onDismiss: () => void;
}

/** The outcome of a settled batch, in one line: what was deleted, what was
 *  already absent, what is still on the device. */
export function bulkDeleteOutcomeLabel(
  status: Extract<BulkDeleteStatus, { kind: "done" }>,
): string {
  const parts = [
    status.deleted === 0
      ? "Aucune histoire supprimée de l'appareil"
      : status.deleted === 1
        ? "1 histoire supprimée de l'appareil"
        : `${status.deleted} histoires supprimées de l'appareil`,
  ];
  if (status.alreadyAbsent > 0) {
    parts.push(
      `${status.alreadyAbsent} déjà ${status.alreadyAbsent > 1 ? "absentes" : "absente"}`,
    );
  }
  if (status.remaining.length > 0) {
    parts.push(
      `${status.remaining.length} non ${status.remaining.length > 1 ? "supprimées" : "supprimée"}`,
    );
  }
  return parts.join(", ");
}

/**
 * The delete of SEVERAL device stories, as the device screen shows it: one
 * bar while it runs, then one line of outcome, the refusal that stopped it
 * in the words Rust gave it, and the stories still on the device. Renders
 * nothing while idle.
 */
export function DeviceStoryBulkDeleteStatus({
  status,
  onDismiss,
}: DeviceStoryBulkDeleteStatusProps): React.JSX.Element | null {
  if (status.kind === "idle") return null;

  if (status.kind === "deleting") {
    return (
      <div className="device-bulk-delete" role="status" aria-live="polite">
        <ProgressIndicator
          mode="determinate"
          label={`Suppression de l'appareil en cours… ${status.done} / ${status.total}`}
          value={Math.round((status.done / status.total) * 100)}
        />
      </div>
    );
  }

  if (status.kind === "failed") {
    return (
      <div className="device-bulk-delete" role="alert">
        <StateChip tone="error" label="Suppression impossible" />
        <p className="device-bulk-delete__note">
          {status.error.message}
          {status.error.userAction ? ` ${status.error.userAction}` : ""}
        </p>
        <Button variant="quiet" onClick={onDismiss}>
          Fermer l'erreur de suppression
        </Button>
      </div>
    );
  }

  return (
    <div className="device-bulk-delete" role="status" aria-live="polite">
      <StateChip
        tone={status.remaining.length > 0 ? "warning" : "success"}
        label={bulkDeleteOutcomeLabel(status)}
      />
      {status.failure ? (
        <p className="device-bulk-delete__note">
          {status.failure.message}
          {status.failure.userAction ? ` ${status.failure.userAction}` : ""}
        </p>
      ) : null}
      {status.remaining.length > 0 ? (
        <>
          <p className="device-bulk-delete__note">
            {status.remaining.length > 1
              ? "Restent sur l'appareil :"
              : "Reste sur l'appareil :"}
          </p>
          <ul className="device-bulk-delete__list">
            {status.remaining.map((story) => (
              <li key={story.uuid}>{story.label}</li>
            ))}
          </ul>
        </>
      ) : null}
      <Button variant="quiet" onClick={onDismiss}>
        Fermer le compte rendu de suppression
      </Button>
    </div>
  );
}
