import type React from "react";
import { useEffect, useId, useRef } from "react";

import { Button } from "./Button";
import { Icon } from "./Icon";

import "./Dialog.css";

export interface DialogProps {
  open: boolean;
  /** Called when the user leaves the dialog: the cross, a click outside or
   *  Escape. The caller owns `open`. */
  onClose: () => void;
  title: string;
  eyebrow?: React.ReactNode;
  /** `false` locks every way out (the cross, a click outside, Escape) while
   *  an operation that must not be left is in flight. */
  dismissible?: boolean;
  /** Accessible name and tooltip of the cross. Never a bare `Fermer`: the
   *  content of a dialog often carries a `Fermer` action of its own. */
  closeLabel?: string;
  /** The element focused when the dialog opens. Without it the browser
   *  focuses the first focusable element: the cross. */
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  ariaDescribedBy?: string;
  children?: React.ReactNode;
}

/** True when a mouse event dispatched to the dialog element itself lands
 *  outside its box, on the backdrop. The backdrop has no element of its own:
 *  a press on it reaches the dialog exactly like a press on the dialog's own
 *  border, and only the pointer position tells them apart. */
function isOnBackdrop(event: React.MouseEvent<HTMLDialogElement>): boolean {
  if (event.target !== event.currentTarget) return false;
  const box = event.currentTarget.getBoundingClientRect();
  return (
    event.clientX < box.left ||
    event.clientX > box.right ||
    event.clientY < box.top ||
    event.clientY > box.bottom
  );
}

/**
 * Modal dialog built on the native `<dialog>` element — the browser provides
 * the focus trap, Escape-to-close and the modal semantics for free.
 *
 * Every dialog is left the same three ways: the cross at its top right, a
 * click outside it, Escape. Its content therefore carries no close button of
 * its own.
 */
export function Dialog({
  open,
  onClose,
  title,
  eyebrow,
  dismissible = true,
  closeLabel = "Fermer la fenêtre",
  initialFocusRef,
  ariaDescribedBy,
  children,
}: DialogProps): React.JSX.Element {
  const ref = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  // True while a primary press that STARTED on the backdrop is held. A click
  // closes only when it both started and ended there: releasing outside a
  // press that began inside (a text selection dragged past the edge) is not
  // a wish to leave.
  const pressedOnBackdrop = useRef(false);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (open && !node.open) {
      node.showModal();
      initialFocusRef?.current?.focus();
    } else if (!open && node.open) {
      node.close();
    }
  }, [open, initialFocusRef]);

  const dismiss = (): void => {
    if (dismissible) onClose();
  };

  return (
    <dialog
      ref={ref}
      className="ds-dialog"
      aria-labelledby={titleId}
      aria-describedby={ariaDescribedBy}
      onCancel={(event) => {
        if (!dismissible) event.preventDefault();
      }}
      onClose={onClose}
      onMouseDown={(event) => {
        pressedOnBackdrop.current = event.button === 0 && isOnBackdrop(event);
      }}
      onClick={(event) => {
        const startedOnBackdrop = pressedOnBackdrop.current;
        pressedOnBackdrop.current = false;
        if (startedOnBackdrop && isOnBackdrop(event)) dismiss();
      }}
    >
      <div className="ds-dialog__header">
        <div className="ds-dialog__heading">
          {eyebrow != null ? (
            <p className="ds-dialog__eyebrow">{eyebrow}</p>
          ) : null}
          <h2 id={titleId} className="ds-dialog__title">
            {title}
          </h2>
        </div>
        <Button
          variant="quiet"
          className="ds-dialog__close"
          aria-label={closeLabel}
          title={closeLabel}
          aria-disabled={!dismissible || undefined}
          onClick={dismiss}
        >
          <Icon name="close" size={18} />
        </Button>
      </div>
      <div className="ds-dialog__body">{children}</div>
    </dialog>
  );
}
