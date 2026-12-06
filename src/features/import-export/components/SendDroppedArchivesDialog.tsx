import type React from "react";
import { useEffect, useId, useRef } from "react";

import { Button, Dialog, ProgressIndicator } from "../../../shared/ui";
import type { SupportedFamilyDto } from "../../../shared/ipc-contracts/device";
import type {
  ArchiveBatchItem,
  ArchiveBatchStatus,
} from "../hooks/use-archive-batch-creation";
import { BatchList, isCreatable } from "./CreateFromArchivesSurface";

import "./CreateFromArchiveSurface.css";
import "./CreateFromArchivesSurface.css";
import "./SendDroppedArchivesDialog.css";

export interface SendDroppedArchivesDialogProps {
  /** The pack archives dropped on the device's screen: being analyzed, or
   *  analyzed and waiting for the answer. */
  status: Extract<ArchiveBatchStatus, { kind: "analyzing" | "review" }>;
  /** Family of the device they are bound for — it only words the copy. */
  deviceFamily?: SupportedFamilyDto | null;
  /** Why the stories cannot be sent right now (the device is gone, another
   *  operation runs on it), as a sentence. Absent: they can. */
  unavailableReason?: string;
  /** The answer to the question: send the stories, and put them in the
   *  library too (`true`) or leave them on the device only (`false`). */
  onAnswer: (keepInLibrary: boolean) => void;
  /** The cross, a click outside, Escape: nothing is sent. */
  onAbandon: () => void;
}

/** The title of the story an analyzed archive holds. */
function storyTitle(item: ArchiveBatchItem): string | null {
  return item.step.kind === "analyzed"
    ? (item.step.verdict.creatableSummary?.title ?? null)
    : null;
}

/**
 * The question asked when pack archives are dropped on the device's screen:
 * the stories go to the device — are they to be put in the library too?
 *
 * Answering "no" keeps the computer's disk free: the stories are sent
 * straight from the dropped files and nothing of them stays in the library.
 * The dialog says so, and what it costs (the files are then the only way
 * to send the stories again). It is left like every dialog — the cross, a
 * click outside, Escape — and leaving it sends nothing.
 */
export function SendDroppedArchivesDialog({
  status,
  deviceFamily,
  unavailableReason,
  onAnswer,
  onAbandon,
}: SendDroppedArchivesDialogProps): React.JSX.Element {
  const questionId = useId();
  const reasonId = useId();
  const keepRef = useRef<HTMLButtonElement | null>(null);
  const flam = deviceFamily === "flam";
  const onDevice = flam ? "sur l'appareil" : "sur la Lunii";
  const title = flam ? "Ajouter à l'appareil" : "Ajouter à la Lunii";

  // The dialog focuses its first answer when it OPENS on the question. A
  // batch opens on its analysis instead, where only the cross can be
  // focused: the first answer takes the focus as the question appears.
  const asking = status.kind === "review";
  useEffect(() => {
    if (asking) keepRef.current?.focus();
  }, [asking]);

  if (status.kind === "analyzing") {
    const total = status.items.length;
    return (
      <Dialog
        open
        title={title}
        onClose={onAbandon}
        closeLabel="Fermer sans rien envoyer"
      >
        <div className="send-dropped-archives" aria-live="polite">
          {total > 1 ? (
            <ProgressIndicator
              mode="determinate"
              label={`Analyse des archives… ${status.analyzed} / ${total}`}
              value={Math.round((status.analyzed / total) * 100)}
            />
          ) : (
            <ProgressIndicator
              mode="indeterminate"
              label="Analyse de l'archive…"
            />
          )}
        </div>
      </Dialog>
    );
  }

  const items = status.items;
  const sendable = items.filter(isCreatable);
  const refused = items.length - sendable.length;
  const several = sendable.length > 1;
  const onlyTitle = sendable.length === 1 ? storyTitle(sendable[0]!) : null;
  const disabled = unavailableReason !== undefined;

  return (
    <Dialog
      open
      title={title}
      onClose={onAbandon}
      closeLabel="Fermer sans rien envoyer"
      initialFocusRef={sendable.length > 0 ? keepRef : undefined}
      ariaDescribedBy={sendable.length > 0 ? questionId : undefined}
    >
      <div className="send-dropped-archives">
        <p
          className="send-dropped-archives__summary"
          role={sendable.length > 0 ? undefined : "alert"}
        >
          {sendable.length === 0
            ? items.length > 1
              ? `Aucune de ces archives ne peut être envoyée ${onDevice}.`
              : `Cette archive ne peut pas être envoyée ${onDevice}.`
            : several
              ? `${sendable.length} histoires seront envoyées ${onDevice}.`
              : `« ${onlyTitle} » sera envoyée ${onDevice}.`}
          {sendable.length > 0 && refused > 0
            ? ` ${refused} ${refused > 1 ? "archives ne peuvent pas être envoyées" : "archive ne peut pas être envoyée"}.`
            : ""}
        </p>
        <BatchList items={items} />
        {sendable.length > 0 ? (
          <>
            <p id={questionId} className="send-dropped-archives__question">
              {several
                ? "Les mettre aussi dans ta bibliothèque ?"
                : "La mettre aussi dans ta bibliothèque ?"}
            </p>
            <p className="send-dropped-archives__help">
              {several
                ? "Sans copie dans la bibliothèque, elles n'occupent pas de place sur ton ordinateur une fois l'envoi terminé. Garde alors tes fichiers : ce sont eux qui permettront de les renvoyer."
                : "Sans copie dans la bibliothèque, elle n'occupe pas de place sur ton ordinateur une fois l'envoi terminé. Garde alors ton fichier : c'est lui qui permettra de la renvoyer."}
            </p>
            {/* Why the answers are held back is ANNOUNCED through a region
                mounted with the question — empty while they are not — and
                READ beside them. The answers stay reachable by keyboard
                (`aria-disabled`, never the native attribute): the reason is
                theirs to read, and the focus is not thrown away when the
                device goes. */}
            <div
              className="send-dropped-archives__live"
              role="status"
              aria-atomic="true"
            >
              {unavailableReason ?? ""}
            </div>
            {disabled ? (
              <p id={reasonId} className="send-dropped-archives__unavailable">
                {unavailableReason}
              </p>
            ) : null}
            <div className="send-dropped-archives__actions">
              <Button
                variant="primary"
                buttonRef={keepRef}
                aria-disabled={disabled ? "true" : undefined}
                aria-describedby={disabled ? reasonId : questionId}
                onClick={() => onAnswer(true)}
              >
                Oui, aussi dans la bibliothèque
              </Button>
              <Button
                variant="secondary"
                aria-disabled={disabled ? "true" : undefined}
                aria-describedby={disabled ? reasonId : questionId}
                onClick={() => onAnswer(false)}
              >
                {`Non, seulement ${onDevice}`}
              </Button>
            </div>
          </>
        ) : null}
      </div>
    </Dialog>
  );
}
