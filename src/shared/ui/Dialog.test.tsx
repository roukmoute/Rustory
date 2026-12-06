import { useRef } from "react";

import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { Button } from "./Button";
import { Dialog } from "./Dialog";

// happy-dom does not implement HTMLDialogElement.showModal by default —
// spy on the prototype (restored in afterAll) so this file never leaks
// into sibling tests via a permanent prototype patch.
const showModalSpy = vi.spyOn(
  HTMLDialogElement.prototype,
  "showModal" as never,
);
const closeSpy = vi.spyOn(HTMLDialogElement.prototype, "close" as never);

beforeAll(() => {
  showModalSpy.mockImplementation(function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  });
  closeSpy.mockImplementation(function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  });
});

afterAll(() => {
  showModalSpy.mockRestore();
  closeSpy.mockRestore();
});

/** The box the dialog occupies on screen. happy-dom lays nothing out, so a
 *  test that presses "outside" or "inside" hands the dialog this one. */
const BOX = { left: 100, top: 100, right: 500, bottom: 400 };
const INSIDE = { clientX: 300, clientY: 250 };
const OUTSIDE = { clientX: 20, clientY: 20 };

function giveBox(dialog: HTMLElement): void {
  vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue({
    ...BOX,
    x: BOX.left,
    y: BOX.top,
    width: BOX.right - BOX.left,
    height: BOX.bottom - BOX.top,
    toJSON: () => ({}),
  } as DOMRect);
}

/** Press then release the primary button on the dialog element itself —
 *  what the browser dispatches for the backdrop and for the dialog's own
 *  border alike. */
function pressAndRelease(
  dialog: HTMLElement,
  down: { clientX: number; clientY: number },
  up: { clientX: number; clientY: number } = down,
): void {
  fireEvent.mouseDown(dialog, down);
  fireEvent.click(dialog, up);
}

describe("<Dialog />", () => {
  it("renders title and children when open", () => {
    render(
      <Dialog open title="Confirmer la suppression" onClose={() => {}}>
        <p>Êtes-vous sûr&nbsp;?</p>
      </Dialog>,
    );
    expect(
      screen.getByRole("heading", { name: /confirmer la suppression/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/êtes-vous sûr/i)).toBeInTheDocument();
    expect(
      screen.getByRole("dialog").querySelector(".ds-dialog__eyebrow"),
    ).toBeNull();
  });

  it("places the optional eyebrow before the heading without changing the accessible name", () => {
    render(
      <Dialog
        open
        title="Que veux-tu faire ?"
        eyebrow={
          <>
            Étape <strong>1</strong> sur 2
          </>
        }
        onClose={() => {}}
      >
        body
      </Dialog>,
    );
    const heading = screen.getByRole("heading", {
      name: "Que veux-tu faire ?",
    });
    expect(heading.previousElementSibling).toHaveClass("ds-dialog__eyebrow");
    expect(heading.previousElementSibling).toHaveTextContent("Étape 1 sur 2");
    expect(screen.getByRole("dialog")).toHaveAccessibleName(
      "Que veux-tu faire ?",
    );
  });

  it("prevents native Escape dismissal only while dismissal is locked", () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <Dialog open title="Créer" onClose={onClose} dismissible={false} />,
    );
    const dialog = screen.getByRole("dialog");
    expect(fireEvent(dialog, new Event("cancel", { cancelable: true }))).toBe(
      false,
    );
    expect(onClose).not.toHaveBeenCalled();
    rerender(<Dialog open title="Créer" onClose={onClose} />);
    expect(fireEvent(dialog, new Event("cancel", { cancelable: true }))).toBe(
      true,
    );
  });

  it("is not open initially when open=false", () => {
    const { container } = render(
      <Dialog open={false} title="X" onClose={() => {}}>
        body
      </Dialog>,
    );
    const el = container.querySelector("dialog") as HTMLDialogElement;
    expect(el.hasAttribute("open")).toBe(false);
  });

  it("wires the title as the dialog's accessible name via aria-labelledby", () => {
    const { container } = render(
      <Dialog open title="Confirmer la suppression" onClose={() => {}}>
        body
      </Dialog>,
    );
    const el = container.querySelector("dialog") as HTMLDialogElement;
    const labelId = el.getAttribute("aria-labelledby");
    expect(labelId).toBeTruthy();
    const titleNode = document.getElementById(labelId as string);
    expect(titleNode).toHaveTextContent(/confirmer la suppression/i);
  });

  it("forwards aria-describedby to the dialog element", () => {
    const { container } = render(
      <Dialog open title="X" ariaDescribedBy="dialog-desc" onClose={() => {}}>
        body
      </Dialog>,
    );
    const el = container.querySelector("dialog") as HTMLDialogElement;
    expect(el).toHaveAttribute("aria-describedby", "dialog-desc");
  });

  describe("the cross", () => {
    it("sits in the header, after the heading and ahead of the content, and asks to close", () => {
      const onClose = vi.fn();
      render(
        <Dialog open title="Détails" onClose={onClose}>
          <button type="button">Une action du contenu</button>
        </Dialog>,
      );
      const dialog = screen.getByRole("dialog");
      const cross = within(dialog).getByRole("button", {
        name: "Fermer la fenêtre",
      });
      // The same words on hover: the control shows a glyph, never a text.
      expect(cross).toHaveAttribute("title", "Fermer la fenêtre");
      expect(cross).toHaveTextContent("");
      expect(cross.closest(".ds-dialog__header")).not.toBeNull();
      expect(
        within(dialog)
          .getAllByRole("button")
          .map((button) => button.getAttribute("aria-label") ?? button.textContent),
      ).toEqual(["Fermer la fenêtre", "Une action du contenu"]);
      const heading = within(dialog).getByRole("heading", { name: "Détails" });
      expect(
        heading.compareDocumentPosition(cross) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();

      fireEvent.click(cross);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("takes the name its dialog gives it", () => {
      render(
        <Dialog
          open
          title="Détails de la sélection"
          closeLabel="Fermer les détails"
          onClose={() => {}}
        />,
      );
      const cross = screen.getByRole("button", { name: "Fermer les détails" });
      expect(cross).toHaveAttribute("title", "Fermer les détails");
      expect(
        screen.queryByRole("button", { name: "Fermer la fenêtre" }),
      ).not.toBeInTheDocument();
    });

    it("stays reachable but does nothing while the dialog cannot be left", () => {
      const onClose = vi.fn();
      const { rerender } = render(
        <Dialog open title="Créer" onClose={onClose} dismissible={false} />,
      );
      const cross = screen.getByRole("button", { name: "Fermer la fenêtre" });
      expect(cross).toHaveAttribute("aria-disabled", "true");
      expect(cross).not.toBeDisabled();
      fireEvent.click(cross);
      expect(onClose).not.toHaveBeenCalled();

      rerender(<Dialog open title="Créer" onClose={onClose} />);
      expect(cross).not.toHaveAttribute("aria-disabled");
      fireEvent.click(cross);
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  describe("a click outside", () => {
    it.each([
      ["to the left", { clientX: 99, clientY: 250 }],
      ["to the right", { clientX: 501, clientY: 250 }],
      ["above", { clientX: 300, clientY: 99 }],
      ["below", { clientX: 300, clientY: 401 }],
    ])("closes the dialog when it lands %s of its box", (_side, point) => {
      const onClose = vi.fn();
      render(
        <Dialog open title="Détails" onClose={onClose}>
          body
        </Dialog>,
      );
      const dialog = screen.getByRole("dialog");
      giveBox(dialog);
      pressAndRelease(dialog, point);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("leaves the dialog open for a click on its own box or on its content", () => {
      const onClose = vi.fn();
      render(
        <Dialog open title="Détails" onClose={onClose}>
          <p>body</p>
        </Dialog>,
      );
      const dialog = screen.getByRole("dialog");
      giveBox(dialog);
      // The dialog's own border: dispatched to the dialog like the
      // backdrop, but inside the box — its four edges included.
      pressAndRelease(dialog, INSIDE);
      pressAndRelease(dialog, { clientX: BOX.left, clientY: BOX.top });
      pressAndRelease(dialog, { clientX: BOX.right, clientY: BOX.bottom });
      // The content: never the dialog element itself, wherever the event
      // claims to be.
      const body = screen.getByText("body");
      fireEvent.mouseDown(body, OUTSIDE);
      fireEvent.click(body, OUTSIDE);
      fireEvent.mouseDown(screen.getByRole("heading"), OUTSIDE);
      fireEvent.click(screen.getByRole("heading"), OUTSIDE);
      expect(onClose).not.toHaveBeenCalled();
    });

    it("leaves the dialog open when the press started inside and was released outside", () => {
      // A text selection dragged past the edge of the dialog: the browser
      // dispatches the click to the dialog, at a point outside its box.
      const onClose = vi.fn();
      render(
        <Dialog open title="Détails" onClose={onClose}>
          <p>body</p>
        </Dialog>,
      );
      const dialog = screen.getByRole("dialog");
      giveBox(dialog);
      fireEvent.mouseDown(screen.getByText("body"), INSIDE);
      fireEvent.click(dialog, OUTSIDE);
      pressAndRelease(dialog, INSIDE, OUTSIDE);
      expect(onClose).not.toHaveBeenCalled();
    });

    it("leaves the dialog open when the press started outside and was released inside, and forgets that press", () => {
      const onClose = vi.fn();
      render(
        <Dialog open title="Détails" onClose={onClose}>
          body
        </Dialog>,
      );
      const dialog = screen.getByRole("dialog");
      giveBox(dialog);
      pressAndRelease(dialog, OUTSIDE, INSIDE);
      // A release with no press of its own never closes on the strength of
      // the previous one.
      fireEvent.click(dialog, OUTSIDE);
      expect(onClose).not.toHaveBeenCalled();
    });

    it("ignores a press of another mouse button", () => {
      const onClose = vi.fn();
      render(
        <Dialog open title="Détails" onClose={onClose}>
          body
        </Dialog>,
      );
      const dialog = screen.getByRole("dialog");
      giveBox(dialog);
      fireEvent.mouseDown(dialog, { ...OUTSIDE, button: 2 });
      fireEvent.click(dialog, OUTSIDE);
      expect(onClose).not.toHaveBeenCalled();
    });

    it("does nothing while the dialog cannot be left", () => {
      const onClose = vi.fn();
      const { rerender } = render(
        <Dialog open title="Créer" onClose={onClose} dismissible={false} />,
      );
      const dialog = screen.getByRole("dialog");
      giveBox(dialog);
      pressAndRelease(dialog, OUTSIDE);
      expect(onClose).not.toHaveBeenCalled();

      rerender(<Dialog open title="Créer" onClose={onClose} />);
      pressAndRelease(dialog, OUTSIDE);
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it("opens on the element its caller names instead of the cross", () => {
    function Confirmation(): React.JSX.Element {
      const confirm = useRef<HTMLButtonElement | null>(null);
      return (
        <Dialog
          open
          title="Supprimer l'histoire ?"
          onClose={() => {}}
          initialFocusRef={confirm}
        >
          <Button buttonRef={confirm}>Confirmer la suppression</Button>
          <Button variant="quiet">Annuler</Button>
        </Dialog>
      );
    }
    render(<Confirmation />);
    expect(
      screen.getByRole("button", { name: "Confirmer la suppression" }),
    ).toHaveFocus();
  });
});
