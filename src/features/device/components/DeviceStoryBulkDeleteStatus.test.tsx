import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { DeviceStoryBulkDeleteStatus as Status } from "../hooks/use-device-story-bulk-delete";
import {
  DeviceStoryBulkDeleteStatus,
  bulkDeleteOutcomeLabel,
} from "./DeviceStoryBulkDeleteStatus";

type Done = Extract<Status, { kind: "done" }>;

function done(partial: Partial<Done>): Done {
  return {
    kind: "done",
    total: 3,
    deleted: 3,
    alreadyAbsent: 0,
    remaining: [],
    failure: null,
    ...partial,
  };
}

const LAST_STORY = {
  code: "DEVICE_DELETE_FAILED" as const,
  message: "Suppression impossible: c'est la dernière histoire de l'appareil.",
  userAction:
    "Ajoute une autre histoire à l'appareil avant de supprimer celle-ci.",
  details: { source: "last_story" },
};

describe("bulkDeleteOutcomeLabel", () => {
  it("counts what was deleted, singular and plural", () => {
    expect(bulkDeleteOutcomeLabel(done({ deleted: 3 }))).toBe(
      "3 histoires supprimées de l'appareil",
    );
    expect(bulkDeleteOutcomeLabel(done({ deleted: 1 }))).toBe(
      "1 histoire supprimée de l'appareil",
    );
    expect(bulkDeleteOutcomeLabel(done({ deleted: 0 }))).toBe(
      "Aucune histoire supprimée de l'appareil",
    );
  });

  it("adds what was already absent and what is still there, only when they apply", () => {
    expect(
      bulkDeleteOutcomeLabel(done({ deleted: 2, alreadyAbsent: 1 })),
    ).toBe("2 histoires supprimées de l'appareil, 1 déjà absente");
    expect(
      bulkDeleteOutcomeLabel(
        done({
          deleted: 1,
          alreadyAbsent: 2,
          remaining: [
            { uuid: "u1", label: "La lune" },
            { uuid: "u2", label: "Le soleil" },
          ],
        }),
      ),
    ).toBe(
      "1 histoire supprimée de l'appareil, 2 déjà absentes, 2 non supprimées",
    );
    expect(
      bulkDeleteOutcomeLabel(
        done({ deleted: 2, remaining: [{ uuid: "u1", label: "La lune" }] }),
      ),
    ).toBe("2 histoires supprimées de l'appareil, 1 non supprimée");
  });
});

describe("<DeviceStoryBulkDeleteStatus />", () => {
  it("renders nothing while idle", () => {
    const { container } = render(
      <DeviceStoryBulkDeleteStatus
        status={{ kind: "idle" }}
        onDismiss={() => {}}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("shows one bar for the batch while it runs, with nothing to dismiss", () => {
    render(
      <DeviceStoryBulkDeleteStatus
        status={{ kind: "deleting", total: 4, done: 1 }}
        onDismiss={() => {}}
      />,
    );
    const bar = screen.getByRole("progressbar", {
      name: "Suppression de l'appareil en cours… 1 / 4",
    });
    expect(bar).toHaveAttribute("aria-valuenow", "25");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("says in one line what a batch that ran to its end deleted", () => {
    const onDismiss = vi.fn();
    render(
      <DeviceStoryBulkDeleteStatus
        status={done({ deleted: 3 })}
        onDismiss={onDismiss}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "3 histoires supprimées de l'appareil",
    );
    expect(screen.queryByText(/sur l'appareil :/)).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Fermer le compte rendu de suppression",
      }),
    );
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("gives the refusal that stopped a batch in Rust's words and names the stories still on the device", () => {
    render(
      <DeviceStoryBulkDeleteStatus
        status={done({
          deleted: 2,
          remaining: [{ uuid: "u3", label: "La troisième" }],
          failure: LAST_STORY,
        })}
        onDismiss={() => {}}
      />,
    );
    const report = screen.getByRole("status");
    expect(report).toHaveTextContent(
      "2 histoires supprimées de l'appareil, 1 non supprimée",
    );
    expect(report).toHaveTextContent(
      "Suppression impossible: c'est la dernière histoire de l'appareil. Ajoute une autre histoire à l'appareil avant de supprimer celle-ci.",
    );
    expect(report).toHaveTextContent("Reste sur l'appareil :");
    expect(screen.getByRole("listitem")).toHaveTextContent("La troisième");
  });

  it("uses the plural for several stories still on the device", () => {
    render(
      <DeviceStoryBulkDeleteStatus
        status={done({
          deleted: 1,
          remaining: [
            { uuid: "u2", label: "La deuxième" },
            { uuid: "u3", label: "La troisième" },
          ],
          failure: LAST_STORY,
        })}
        onDismiss={() => {}}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Restent sur l'appareil :",
    );
    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent),
    ).toEqual(["La deuxième", "La troisième"]);
  });

  it("alerts on a refusal before anything was deleted", () => {
    const onDismiss = vi.fn();
    render(
      <DeviceStoryBulkDeleteStatus
        status={{
          kind: "failed",
          error: {
            code: "DEVICE_DELETE_FAILED",
            message: "Suppression impossible: l'appareil connecté a changé.",
            userAction:
              "Rebranche l'appareil souhaité puis réessaie la suppression.",
            details: null,
          },
        }}
        onDismiss={onDismiss}
      />,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Suppression impossible");
    expect(alert).toHaveTextContent(
      "Suppression impossible: l'appareil connecté a changé. Rebranche l'appareil souhaité puis réessaie la suppression.",
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Fermer l'erreur de suppression" }),
    );
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
