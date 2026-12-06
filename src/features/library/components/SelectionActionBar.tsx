import type React from "react";
import { useId } from "react";

import { Button, Icon, type IconName } from "../../../shared/ui";

import "./SelectionActionBar.css";

export interface SelectionBarAction {
  label: string;
  onClick: () => void;
  icon?: IconName;
  disabled?: boolean;
  disabledReason?: string;
}

export interface SelectionActionBarProps {
  selectedCount: number;
  primaryAction?: SelectionBarAction;
  onDelete?: () => void;
  deleteLabel?: string;
  deleteDisabled?: boolean;
  deleteDisabledReason?: string;
  onClearSelection: () => void;
  clearDisabled?: boolean;
  clearDisabledReason?: string;
  onDetails?: () => void;
  /** While an operation runs, keep its selection and mutation actions stable.
   * Details remain reachable so the user can inspect the live operation. */
  busy?: boolean;
  busyLabel?: string;
  /** Real progress or outcome supplied by the owner; never a simulated timer. */
  progress?: React.ReactNode;
}

/** The collection layout owns anchoring and reserves the bar's measured height
 * so final cards remain reachable. This component only renders the pill and
 * never takes focus on selection; the owner restores focus when clearing a
 * selection removes the bar. */
export function SelectionActionBar({
  selectedCount,
  primaryAction,
  onDelete,
  deleteLabel = "Supprimer la sélection",
  deleteDisabled = false,
  deleteDisabledReason,
  onClearSelection,
  clearDisabled = false,
  clearDisabledReason,
  onDetails,
  busy = false,
  busyLabel = "Opération en cours…",
  progress,
}: SelectionActionBarProps): React.JSX.Element | null {
  const primaryReasonId = useId();
  const deleteReasonId = useId();
  const clearReasonId = useId();
  const progressId = useId();

  if (selectedCount <= 0) return null;

  // A reason the busy line already says is not said again beside it.
  const shown = (reason?: string): string | undefined =>
    busy && reason === busyLabel ? undefined : reason;
  // The reason of each action, in the order the actions are laid out.
  const reasons = [
    {
      id: primaryReasonId,
      text: shown(
        primaryAction?.disabled ? primaryAction.disabledReason : undefined,
      ),
    },
    {
      id: deleteReasonId,
      text: shown(
        onDelete && deleteDisabled ? deleteDisabledReason : undefined,
      ),
    },
    {
      id: clearReasonId,
      text: shown(clearDisabled ? clearDisabledReason : undefined),
    },
  ];
  // ONE line per DISTINCT reason: two actions disabled for the same reason
  // (an operation in flight gates the send AND the delete) say it once, and
  // both actions are described by that one line.
  const reasonLines = reasons.filter(
    (reason, index) =>
      reason.text !== undefined &&
      reasons.findIndex((other) => other.text === reason.text) === index,
  );
  const lineIdOf = (index: number): string | undefined => {
    const text = reasons[index]!.text;
    return text === undefined
      ? undefined
      : reasons.find((other) => other.text === text)!.id;
  };
  const hasProgress =
    progress !== undefined && progress !== null && progress !== false;
  const describe = (reasonId?: string): string | undefined =>
    [reasonId, busy ? progressId : undefined].filter(Boolean).join(" ") ||
    undefined;

  return (
    <section
      className="selection-action-bar"
      aria-label="Actions pour la sélection"
    >
      <div className="selection-action-bar__row">
        <p
          className="selection-action-bar__count"
          role="status"
          aria-atomic="true"
        >
          {selectedCount} sélectionnée{selectedCount > 1 ? "s" : ""}
        </p>
        {primaryAction && (
          <Button
            variant="primary"
            className="selection-action-bar__primary"
            onClick={primaryAction.onClick}
            aria-disabled={busy || primaryAction.disabled || undefined}
            aria-busy={busy || undefined}
            aria-describedby={describe(lineIdOf(0))}
          >
            <Icon name={primaryAction.icon ?? "upload"} size={17} />
            <span>{primaryAction.label}</span>
          </Button>
        )}
        {onDetails && (
          <Button
            variant="quiet"
            className="selection-action-bar__details"
            onClick={onDetails}
          >
            Détails
          </Button>
        )}
        {onDelete && (
          <Button
            variant="quiet"
            className="selection-action-bar__icon selection-action-bar__delete"
            onClick={onDelete}
            aria-label={deleteLabel}
            title={deleteLabel}
            aria-disabled={busy || deleteDisabled || undefined}
            aria-describedby={describe(lineIdOf(1))}
          >
            <Icon name="trash" size={18} />
          </Button>
        )}
        <Button
          variant="quiet"
          className="selection-action-bar__icon"
          onClick={onClearSelection}
          aria-label="Effacer la sélection"
          title="Effacer la sélection"
          aria-disabled={busy || clearDisabled || undefined}
          aria-describedby={describe(lineIdOf(2))}
        >
          <Icon name="close" size={18} />
        </Button>
      </div>
      {(reasonLines.length > 0 || busy || hasProgress) && (
        <div className="selection-action-bar__feedback">
          {reasonLines.map((reason) => (
            <p key={reason.id} id={reason.id}>
              {reason.text}
            </p>
          ))}
          {(busy || hasProgress) && (
            <div
              id={progressId}
              className="selection-action-bar__progress"
              role="status"
              aria-atomic="true"
            >
              {busy && <p>{busyLabel}</p>}
              {progress}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
