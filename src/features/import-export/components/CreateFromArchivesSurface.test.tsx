import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { CreateFromArchivesSurface } from "./CreateFromArchivesSurface";
import type {
  ArchiveBatchItem,
  ArchiveBatchItemStep,
  ArchiveBatchStatus,
} from "../hooks/use-archive-batch-creation";

const NO_PACK =
  "L'archive ne contient pas de pack lisible : ni descripteur story.json, ni fichiers de pack en clair. Corrige l'archive puis relance l'analyse.";
const TITLE_FROM_NAME =
  "Le titre a été complété ou normalisé à la création (titre absent du pack ou espaces ajustés).";

function analyzed(
  title: string | null,
  extraFindings: { aspect: string; category: string; message: string }[] = [],
): ArchiveBatchItemStep {
  return {
    kind: "analyzed",
    verdict: {
      kind: "analyzed",
      quality: title === null ? "unusable" : extraFindings.length > 0 ? "partial" : "clean",
      state: title === null ? "blocked" : "recognized",
      findings: [
        ...(title === null
          ? []
          : [
              {
                aspect: "envelope",
                category: "recognized",
                message: "Le pack de l'archive est présent et lisible.",
              },
            ]),
        ...extraFindings,
      ],
      ...(title === null
        ? {}
        : {
            creatableSummary: {
              title,
              nodeCount: 8,
              retainedMedia: ["a.bmp", "b.mp3", "c.mp3"],
              discardedMedia: [],
            },
          }),
      archiveName: "ignored.zip",
      archivePath: "/home/moi/secret/ignored.zip",
    } as never,
  };
}

function item(
  index: number,
  archiveName: string,
  step: ArchiveBatchItemStep,
): ArchiveBatchItem {
  return {
    index,
    archiveName,
    archivePath: `/home/moi/secret/${archiveName}`,
    step,
  };
}

function renderSurface(status: ArchiveBatchStatus) {
  const handlers = {
    onAccept: vi.fn(),
    onAbandon: vi.fn(),
    onStop: vi.fn(),
    onDismiss: vi.fn(),
  };
  const view = render(<CreateFromArchivesSurface status={status} {...handlers} />);
  return { ...view, ...handlers };
}

/** The row of the list that names `archiveName`. */
function row(archiveName: string): HTMLElement {
  const name = screen.getByText(archiveName);
  const li = name.closest("li");
  if (!li) throw new Error(`no row for ${archiveName}`);
  return li;
}

const REVIEWED: ArchiveBatchItem[] = [
  item(0, "Le premier.zip", analyzed("Le premier")),
  item(1, "Le pack du grenier.7z", analyzed("Le pack du grenier", [
    { aspect: "title", category: "ambiguous", message: TITLE_FROM_NAME },
  ])),
  item(2, "photos.zip", analyzed(null, [
    { aspect: "envelope", category: "blocking", message: NO_PACK },
  ])),
  item(3, "parti.zip", {
    kind: "unreadable",
    message: "Import impossible: fichier illisible.",
  }),
];

describe("<CreateFromArchivesSurface />", () => {
  it("renders nothing while idle", () => {
    const { container } = renderSurface({ kind: "idle" });
    expect(container).toBeEmptyDOMElement();
  });

  it("counts the archives analyzed so far and lets the batch be abandoned", async () => {
    const { onAbandon } = renderSurface({
      kind: "analyzing",
      items: [
        item(0, "a.zip", analyzed("A")),
        item(1, "b.zip", { kind: "waiting" }),
        item(2, "c.zip", { kind: "waiting" }),
      ],
      analyzed: 1,
    });
    expect(
      screen.getByRole("region", {
        name: "Création depuis plusieurs archives de pack",
      }),
    ).toBeInTheDocument();
    const bar = screen.getByRole("progressbar", {
      name: "Analyse des archives… 1 / 3",
    });
    expect(bar).toHaveAttribute("aria-valuenow", "33");
    await userEvent.click(screen.getByRole("button", { name: "Abandonner" }));
    expect(onAbandon).toHaveBeenCalledTimes(1);
  });

  it("reviews the batch archive by archive, with ONE acceptance for all that can be created", async () => {
    const { onAccept, onAbandon } = renderSurface({
      kind: "review",
      items: REVIEWED,
    });
    expect(
      screen.getByText(
        "2 histoires seront créées. 2 archives ne peuvent pas être importées.",
      ),
    ).toBeInTheDocument();

    // A clean archive: what it will create.
    const clean = within(row("Le premier.zip"));
    expect(clean.getByText("Propre")).toBeInTheDocument();
    expect(
      clean.getByText("Titre : Le premier · 8 nœuds · 3 médias"),
    ).toBeInTheDocument();
    // A partial one: the point of attention is said under its name.
    const partial = within(row("Le pack du grenier.7z"));
    expect(partial.getByText("Partiellement exploitable")).toBeInTheDocument();
    expect(partial.getByText(TITLE_FROM_NAME)).toBeInTheDocument();
    // An archive without a pack: why nothing comes of it.
    const blocked = within(row("photos.zip"));
    expect(blocked.getByText("Inexploitable")).toBeInTheDocument();
    expect(blocked.getByText(NO_PACK)).toBeInTheDocument();
    // A file that could not be read at all.
    const unreadable = within(row("parti.zip"));
    expect(unreadable.getByText("illisible")).toBeInTheDocument();
    expect(
      unreadable.getByText("Import impossible: fichier illisible."),
    ).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: "Créer les 2 histoires" }),
    );
    expect(onAccept).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: "Abandonner" }));
    expect(onAbandon).toHaveBeenCalledTimes(1);
    // A reviewable batch is a calm report, never an alert.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("words the acceptance and the summary in the singular for one story", () => {
    renderSurface({
      kind: "review",
      items: [REVIEWED[0]!, REVIEWED[2]!],
    });
    expect(
      screen.getByText(
        "1 histoire sera créée. 1 archive ne peut pas être importée.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Créer l'histoire" }),
    ).toBeInTheDocument();
  });

  it("says nothing about refused archives when every one can be created", () => {
    renderSurface({ kind: "review", items: [REVIEWED[0]!, REVIEWED[1]!] });
    expect(screen.getByText("2 histoires seront créées.")).toBeInTheDocument();
  });

  it("alerts when no archive of the batch can become a story, and offers only to abandon", () => {
    renderSurface({ kind: "review", items: [REVIEWED[2]!, REVIEWED[3]!] });
    const alert = screen.getByRole("alert");
    expect(
      within(alert).getByText(
        "Aucune de ces archives ne peut devenir une histoire.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Créer/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Abandonner" })).toBeInTheDocument();
  });

  it("shows which archive is in progress, which are done and which wait, and lets the batch be stopped", async () => {
    const { onStop } = renderSurface({
      kind: "creating",
      items: [
        item(0, "Le premier.zip", {
          kind: "created",
          story: { id: "s-1", title: "Le premier" } as never,
        }),
        item(1, "Le second.zip", analyzed("Le second")),
        item(2, "Le troisième.zip", analyzed("Le troisième")),
        REVIEWED[2]!,
      ],
      currentIndex: 1,
      done: 1,
      total: 3,
      progress: 40,
      stopRequested: false,
    });
    // One bar for the batch: one story done, 40 % of the second of three.
    const bar = screen.getByRole("progressbar", {
      name: "Import en cours… 1 / 3",
    });
    expect(bar).toHaveAttribute("aria-valuenow", "47");
    expect(within(row("Le premier.zip")).getByText("créée")).toBeInTheDocument();
    expect(
      within(row("Le second.zip")).getByText("en cours… 40 %"),
    ).toBeInTheDocument();
    expect(
      within(row("Le troisième.zip")).getByText("en attente"),
    ).toBeInTheDocument();
    // An archive that creates nothing keeps the word of its analysis.
    expect(within(row("photos.zip")).getByText("Inexploitable")).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: "Arrêter après cette histoire" }),
    );
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("acknowledges a requested stop and no longer offers it", () => {
    renderSurface({
      kind: "creating",
      items: [item(0, "a.zip", analyzed("A")), item(1, "b.zip", analyzed("B"))],
      currentIndex: 0,
      done: 0,
      total: 2,
      progress: null,
      stopRequested: true,
    });
    expect(within(row("a.zip")).getByText("en cours…")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Arrêt après cette histoire…" }),
    ).toBeDisabled();
  });

  it("sums up a batch that went through, and announces it", async () => {
    const { onDismiss, container } = renderSurface({
      kind: "done",
      items: [
        item(0, "a.zip", {
          kind: "created",
          story: { id: "s-1", title: "Le premier" } as never,
        }),
        item(1, "b.zip", {
          kind: "created",
          story: { id: "s-2", title: "Le second" } as never,
        }),
      ],
      created: 2,
      failed: 0,
      notProcessed: 0,
    });
    const label = "2 histoires créées dans ta bibliothèque";
    // The chip and the polite live region carry the same words.
    expect(screen.getAllByText(label)).toHaveLength(2);
    expect(container.querySelector('[aria-live="polite"]')).toHaveTextContent(
      label,
    );
    expect(within(row("b.zip")).getByText("Titre : Le second")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Fermer" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("names what failed and what a stop left untouched", () => {
    renderSurface({
      kind: "done",
      items: [
        item(0, "a.zip", {
          kind: "created",
          story: { id: "s-1", title: "Le premier" } as never,
        }),
        item(1, "b.zip", {
          kind: "failed",
          error: {
            code: "IMPORT_FAILED",
            message: "Création impossible: l'archive est illisible.",
            userAction: "Vérifie le fichier puis réessaie.",
            details: null,
          } as never,
        }),
        item(2, "c.zip", analyzed("Le troisième")),
        item(3, "d.zip", analyzed("Le quatrième")),
      ],
      created: 1,
      failed: 1,
      notProcessed: 2,
    });
    expect(
      screen.getAllByText(
        "1 histoire créée dans ta bibliothèque, 1 en échec, 2 archives non traitées",
      ),
    ).toHaveLength(2);
    const failed = within(row("b.zip"));
    expect(failed.getByText("échec")).toBeInTheDocument();
    expect(
      failed.getByText(
        "Création impossible: l'archive est illisible. Vérifie le fichier puis réessaie.",
      ),
    ).toBeInTheDocument();
  });

  it("never renders the path of an archive", () => {
    const { container } = renderSurface({ kind: "review", items: REVIEWED });
    expect(container.textContent).not.toContain("/home/moi/secret");
  });
});
