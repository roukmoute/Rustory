import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type {
  ArchiveBatchItem,
  ArchiveBatchStatus,
} from "../hooks/use-archive-batch-creation";
import { SendDroppedArchivesDialog } from "./SendDroppedArchivesDialog";

type Shown = Extract<ArchiveBatchStatus, { kind: "analyzing" | "review" }>;

function analyzed(index: number, name: string, title: string | null): ArchiveBatchItem {
  return {
    index,
    archiveName: name,
    archivePath: `/packs/${name}`,
    step: {
      kind: "analyzed",
      verdict: {
        kind: "analyzed",
        quality: title === null ? "unusable" : "clean",
        state: title === null ? "blocked" : "recognized",
        findings:
          title === null
            ? [
                {
                  aspect: "envelope",
                  category: "blocking",
                  message: "L'archive ne contient pas de pack lisible.",
                },
              ]
            : [],
        ...(title === null
          ? {}
          : {
              creatableSummary: {
                title,
                nodeCount: 3,
                retainedMedia: ["a.mp3", "b.bmp"],
                discardedMedia: [],
              },
            }),
        archiveName: name,
        archivePath: `/packs/${name}`,
      },
    },
  };
}

function renderDialog(
  status: Shown,
  extra: { unavailableReason?: string } = {},
) {
  const onAnswer = vi.fn();
  const onAbandon = vi.fn();
  render(
    <SendDroppedArchivesDialog
      status={status}
      onAnswer={onAnswer}
      onAbandon={onAbandon}
      {...extra}
    />,
  );
  return { onAnswer, onAbandon };
}

describe("<SendDroppedArchivesDialog />", () => {
  it("asks whether ONE dropped story is to be put in the library too, and takes the answer", async () => {
    const user = userEvent.setup();
    const { onAnswer, onAbandon } = renderDialog({
      kind: "review",
      items: [analyzed(0, "renard.zip", "Le renard et la lune")],
    });
    const dialog = screen.getByRole("dialog", { name: "Ajouter à la Lunii" });
    expect(
      within(dialog).getByText(
        "« Le renard et la lune » sera envoyée sur la Lunii.",
      ),
    ).toBeInTheDocument();
    // The question, and what answering no costs.
    expect(
      within(dialog).getByText("La mettre aussi dans ta bibliothèque ?"),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        "Sans copie dans la bibliothèque, elle n'occupe pas de place sur ton ordinateur une fois l'envoi terminé. Garde alors ton fichier : c'est lui qui permettra de la renvoyer.",
      ),
    ).toBeInTheDocument();
    // The question describes the dialog, and the safe answer has the focus.
    const keep = within(dialog).getByRole("button", {
      name: "Oui, aussi dans la bibliothèque",
    });
    expect(keep).toHaveFocus();
    expect(dialog).toHaveAccessibleDescription(
      "La mettre aussi dans ta bibliothèque ?",
    );

    await user.click(
      within(dialog).getByRole("button", { name: "Non, seulement sur la Lunii" }),
    );
    expect(onAnswer).toHaveBeenLastCalledWith(false);
    await user.click(keep);
    expect(onAnswer).toHaveBeenLastCalledWith(true);
    expect(onAbandon).not.toHaveBeenCalled();
  });

  it("is left by its cross without answering, and carries no close button of its own", async () => {
    const user = userEvent.setup();
    const { onAnswer, onAbandon } = renderDialog({
      kind: "review",
      items: [analyzed(0, "renard.zip", "Le renard")],
    });
    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).queryByRole("button", { name: /^(fermer|annuler|abandonner)$/i }),
    ).not.toBeInTheDocument();
    await user.click(
      within(dialog).getByRole("button", { name: "Fermer sans rien envoyer" }),
    );
    expect(onAbandon).toHaveBeenCalledTimes(1);
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it("counts SEVERAL stories, names the archives left out, and asks once for all", () => {
    renderDialog({
      kind: "review",
      items: [
        analyzed(0, "renard.zip", "Le renard"),
        analyzed(1, "photos.zip", null),
        analyzed(2, "lune.7z", "La lune"),
        {
          index: 3,
          archiveName: "perdue.pk",
          archivePath: null,
          step: { kind: "unreadable", message: "Fichier introuvable." },
        },
      ],
    });
    const dialog = screen.getByRole("dialog", { name: "Ajouter à la Lunii" });
    expect(
      within(dialog).getByText(
        "2 histoires seront envoyées sur la Lunii. 2 archives ne peuvent pas être envoyées.",
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText("Les mettre aussi dans ta bibliothèque ?"),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        "Sans copie dans la bibliothèque, elles n'occupent pas de place sur ton ordinateur une fois l'envoi terminé. Garde alors tes fichiers : ce sont eux qui permettront de les renvoyer.",
      ),
    ).toBeInTheDocument();
    // Every archive is listed with what the analysis said of it.
    const rows = within(dialog).getAllByRole("listitem");
    expect(rows).toHaveLength(4);
    expect(within(rows[0]!).getByText("renard.zip")).toBeInTheDocument();
    expect(within(rows[0]!).getByText(/Titre : Le renard/)).toBeInTheDocument();
    expect(
      within(rows[1]!).getByText("L'archive ne contient pas de pack lisible."),
    ).toBeInTheDocument();
    expect(within(rows[3]!).getByText("Fichier introuvable.")).toBeInTheDocument();
  });

  it("says one archive is left out in the singular", () => {
    renderDialog({
      kind: "review",
      items: [
        analyzed(0, "renard.zip", "Le renard"),
        analyzed(1, "lune.zip", "La lune"),
        analyzed(2, "photos.zip", null),
      ],
    });
    expect(
      screen.getByText(
        "2 histoires seront envoyées sur la Lunii. 1 archive ne peut pas être envoyée.",
      ),
    ).toBeInTheDocument();
  });

  it("asks nothing when no archive holds a story, and says so as an alert", () => {
    const { onAnswer } = renderDialog({
      kind: "review",
      items: [analyzed(0, "photos.zip", null), analyzed(1, "notes.zip", null)],
    });
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "Aucune de ces archives ne peut être envoyée sur la Lunii.",
    );
    expect(within(dialog).queryByText(/dans ta bibliothèque \?/)).toBeNull();
    expect(within(dialog).queryByRole("button", { name: /^Oui/ })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: /^Non/ })).toBeNull();
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it("says ONE archive that holds no story cannot be sent", () => {
    renderDialog({ kind: "review", items: [analyzed(0, "photos.zip", null)] });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Cette archive ne peut pas être envoyée sur la Lunii.",
    );
  });

  it("holds the answers back, with the reason, when the stories cannot be sent right now", async () => {
    const user = userEvent.setup();
    const reason =
      "Aucun appareil ne peut recevoir l'envoi pour l'instant : rebranche le tien pour pouvoir répondre.";
    const { onAnswer } = renderDialog(
      { kind: "review", items: [analyzed(0, "renard.zip", "Le renard")] },
      { unavailableReason: reason },
    );
    const dialog = screen.getByRole("dialog");
    // Announced through the status region, and read beside the answers.
    expect(within(dialog).getByRole("status")).toHaveTextContent(reason);
    expect(within(dialog).getAllByText(reason)).toHaveLength(2);
    const keep = within(dialog).getByRole("button", { name: /^Oui/ });
    const only = within(dialog).getByRole("button", { name: /^Non/ });
    // Held back, never unreachable: a keyboard user gets to the answers and
    // reads why they do nothing.
    for (const answer of [keep, only]) {
      expect(answer).toHaveAttribute("aria-disabled", "true");
      expect(answer).not.toHaveAttribute("disabled");
      expect(answer).toHaveAccessibleDescription(reason);
    }
    await user.click(only);
    await user.click(keep);
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it("mounts the status region empty with the question, and describes the answers by the question", () => {
    renderDialog({
      kind: "review",
      items: [analyzed(0, "renard.zip", "Le renard")],
    });
    const dialog = screen.getByRole("dialog");
    // Mounted before there is anything to say: a region inserted already
    // filled is not announced reliably.
    expect(within(dialog).getByRole("status")).toBeEmptyDOMElement();
    for (const name of [/^Oui/, /^Non/]) {
      const answer = within(dialog).getByRole("button", { name });
      expect(answer).not.toHaveAttribute("aria-disabled");
      expect(answer).toHaveAccessibleDescription(
        "La mettre aussi dans ta bibliothèque ?",
      );
    }
  });

  it("shows the analysis of the dropped archives while it runs, and can be left then too", async () => {
    const user = userEvent.setup();
    const { onAbandon } = renderDialog({
      kind: "analyzing",
      analyzed: 1,
      items: [
        analyzed(0, "renard.zip", "Le renard"),
        {
          index: 1,
          archiveName: "lune.7z",
          archivePath: "/packs/lune.7z",
          step: { kind: "waiting" },
        },
      ],
    });
    const dialog = screen.getByRole("dialog", { name: "Ajouter à la Lunii" });
    expect(
      within(dialog).getByRole("progressbar", {
        name: "Analyse des archives… 1 / 2",
      }),
    ).toHaveAttribute("aria-valuenow", "50");
    expect(within(dialog).queryByText(/dans ta bibliothèque \?/)).toBeNull();
    await user.click(
      within(dialog).getByRole("button", { name: "Fermer sans rien envoyer" }),
    );
    expect(onAbandon).toHaveBeenCalledTimes(1);
  });

  it("gives the focus to the first answer when the analysis of a batch ends on the question", () => {
    const analyzing: Shown = {
      kind: "analyzing",
      analyzed: 1,
      items: [
        analyzed(0, "renard.zip", "Le renard"),
        {
          index: 1,
          archiveName: "lune.7z",
          archivePath: "/packs/lune.7z",
          step: { kind: "waiting" },
        },
      ],
    };
    const props = { onAnswer: vi.fn(), onAbandon: vi.fn() };
    const { rerender } = render(
      <SendDroppedArchivesDialog status={analyzing} {...props} />,
    );
    // Only the cross can be focused while the archives are analyzed.
    expect(
      screen.queryByRole("button", { name: "Oui, aussi dans la bibliothèque" }),
    ).not.toBeInTheDocument();

    rerender(
      <SendDroppedArchivesDialog
        status={{
          kind: "review",
          items: [
            analyzed(0, "renard.zip", "Le renard"),
            analyzed(1, "lune.7z", "La lune"),
          ],
        }}
        {...props}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Oui, aussi dans la bibliothèque" }),
    ).toHaveFocus();
  });

  it("words the FLAM's send like the Lunii's: the family no longer enters the copy", () => {
    // The send copy is flat across families on purpose: a drop on the
    // FLAM's screen shows the SAME dialog as a drop on a Lunii's.
    renderDialog({ kind: "review", items: [analyzed(0, "renard.zip", "Le renard")] });
    const dialog = screen.getByRole("dialog", { name: "Ajouter à la Lunii" });
    expect(
      within(dialog).getByText("« Le renard » sera envoyée sur la Lunii."),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Non, seulement sur la Lunii" }),
    ).toBeInTheDocument();
  });
});
