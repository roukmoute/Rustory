import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { DevicePackBulkSendStatus } from "./DevicePackBulkSendStatus";
import type { DevicePackBulkSendStatus as Status } from "../hooks/use-device-pack-bulk-send";

const FIRST = { id: "s1", title: "La première" };
const SECOND = { id: "s2", title: "La deuxième" };
const THIRD = { id: "s3", title: "La troisième" };

function renderStatus(status: Status, deviceFamily?: "lunii" | "flam") {
  const onStop = vi.fn();
  const onDismiss = vi.fn();
  const view = render(
    <DevicePackBulkSendStatus
      status={status}
      deviceFamily={deviceFamily}
      onStop={onStop}
      onDismiss={onDismiss}
    />,
  );
  return { ...view, onStop, onDismiss };
}

function row(title: string): HTMLElement {
  const li = screen.getByText(title).closest("li");
  if (!li) throw new Error(`no row for ${title}`);
  return li;
}

describe("<DevicePackBulkSendStatus />", () => {
  it("renders nothing while idle", () => {
    const { container } = renderStatus({ kind: "idle" });
    expect(container).toBeEmptyDOMElement();
  });

  it("shows one bar for the batch, the story in progress, and lets the batch be stopped", async () => {
    const { onStop } = renderStatus({
      kind: "sending",
      total: 4,
      done: 1,
      current: SECOND,
      progress: 50,
      phase: "writing",
      sent: 1,
      upToDate: 0,
      failed: 0,
      stopRequested: false,
    });
    // One story done and half of the second, out of four.
    const bar = screen.getByRole("progressbar", {
      name: "Envoi en cours… 1 / 4",
    });
    expect(bar).toHaveAttribute("aria-valuenow", "38");
    expect(screen.getByText("La deuxième : envoi 50 %")).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Arrêter après cette histoire" }),
    );
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("says a story is being prepared until its send writes to the device", () => {
    const { unmount } = renderStatus({
      kind: "sending",
      total: 2,
      done: 0,
      current: FIRST,
      progress: 30,
      phase: "preparing",
      sent: 0,
      upToDate: 0,
      failed: 0,
      stopRequested: false,
    });
    // Nothing is written yet: a story the device already holds stops here,
    // and was never said to be sent.
    expect(
      screen.getByText("La première : préparation 30 %"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/envoi \d+ %/)).not.toBeInTheDocument();
    unmount();
    // The device seems to hold the story: it is read back and compared —
    // still nothing written.
    const compared = renderStatus({
      kind: "sending",
      total: 2,
      done: 0,
      current: FIRST,
      progress: 50,
      phase: "comparing",
      sent: 0,
      upToDate: 0,
      failed: 0,
      stopRequested: false,
    });
    expect(
      screen.getByText("La première : comparaison 50 %"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/envoi \d+ %/)).not.toBeInTheDocument();
    compared.unmount();
    renderStatus({
      kind: "sending",
      total: 2,
      done: 0,
      current: FIRST,
      progress: 70,
      phase: "writing",
      sent: 0,
      upToDate: 0,
      failed: 0,
      stopRequested: false,
    });
    expect(screen.getByText("La première : envoi 70 %")).toBeInTheDocument();
  });

  it("says a dropped story is first added to the library when it is to be kept there", () => {
    renderStatus({
      kind: "sending",
      total: 2,
      done: 0,
      current: FIRST,
      progress: 40,
      phase: "adding",
      sent: 0,
      upToDate: 0,
      failed: 0,
      stopRequested: false,
    });
    expect(
      screen.getByText("La première : ajout à la bibliothèque 40 %"),
    ).toBeInTheDocument();
  });

  it("adds what the caller knows of a settled batch under its results, and nothing while it runs", () => {
    const done: Status = {
      kind: "done",
      total: 1,
      sent: 1,
      upToDate: 0,
      failed: 0,
      notSent: 0,
      results: [{ kind: "sent", story: FIRST, packUuid: "p1" }],
      stoppedBy: null,
    };
    const { unmount } = render(
      <DevicePackBulkSendStatus
        status={done}
        onStop={vi.fn()}
        note="Rien n'a été ajouté à ta bibliothèque."
      />,
    );
    expect(
      screen.getByText("Rien n'a été ajouté à ta bibliothèque."),
    ).toBeInTheDocument();
    unmount();
    render(
      <DevicePackBulkSendStatus
        status={{
          kind: "sending",
          total: 1,
          done: 0,
          current: FIRST,
          progress: null,
          phase: "preparing",
          sent: 0,
          upToDate: 0,
          failed: 0,
          stopRequested: false,
        }}
        onStop={vi.fn()}
        note="Rien n'a été ajouté à ta bibliothèque."
      />,
    );
    expect(
      screen.queryByText("Rien n'a été ajouté à ta bibliothèque."),
    ).not.toBeInTheDocument();
  });

  it("names the story and its preparation before its first tick, and acknowledges a requested stop", () => {
    renderStatus({
      kind: "sending",
      total: 2,
      done: 0,
      current: FIRST,
      progress: null,
      phase: "preparing",
      sent: 0,
      upToDate: 0,
      failed: 0,
      stopRequested: true,
    });
    expect(screen.getByText("La première : préparation")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Arrêt après cette histoire…" }),
    ).toBeDisabled();
  });

  it("sums up a batch that went through and lets it be dismissed", async () => {
    const { onDismiss } = renderStatus({
      kind: "done",
      total: 2,
      sent: 2,
      upToDate: 0,
      failed: 0,
      notSent: 0,
      results: [
        { kind: "sent", story: FIRST, packUuid: "p1" },
        { kind: "sent", story: SECOND, packUuid: "p2" },
      ],
      stoppedBy: null,
    });
    expect(screen.getByText("2 envoyées sur la Lunii")).toBeInTheDocument();
    expect(within(row("La première")).getByText("envoyée")).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Fermer le compte rendu de transfert" }),
    );
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("carries no close button when the window that shows it is its reading", () => {
    render(
      <DevicePackBulkSendStatus
        status={{
          kind: "done",
          total: 1,
          sent: 1,
          upToDate: 0,
          failed: 0,
          notSent: 0,
          results: [{ kind: "sent", story: FIRST, packUuid: "p1" }],
          stoppedBy: null,
        }}
        onStop={vi.fn()}
      />,
    );
    expect(screen.getByText("1 envoyée sur la Lunii")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("counts apart the stories the device already held, each with its own chip", () => {
    renderStatus({
      kind: "done",
      total: 3,
      sent: 1,
      upToDate: 2,
      failed: 0,
      notSent: 0,
      results: [
        { kind: "upToDate", story: FIRST, packUuid: "p1" },
        { kind: "sent", story: SECOND, packUuid: "p2" },
        { kind: "upToDate", story: THIRD, packUuid: "p3" },
      ],
      stoppedBy: null,
    });
    // Not a failure: the outcome stays a success, and says what was skipped.
    expect(
      screen.getByText("1 envoyée sur la Lunii, 2 déjà à jour"),
    ).toBeInTheDocument();
    expect(
      within(row("La première")).getByText("déjà à jour"),
    ).toBeInTheDocument();
    expect(within(row("La deuxième")).getByText("envoyée")).toBeInTheDocument();
    expect(
      within(row("La troisième")).getByText("déjà à jour"),
    ).toBeInTheDocument();
  });

  it("says it plainly when every story was already there", () => {
    renderStatus({
      kind: "done",
      total: 1,
      sent: 0,
      upToDate: 1,
      failed: 0,
      notSent: 0,
      results: [{ kind: "upToDate", story: FIRST, packUuid: "p1" }],
      stoppedBy: null,
    });
    // What the device holds, never a "0 envoyée" that reads like a failure.
    expect(screen.getByText("1 déjà à jour sur la Lunii")).toBeInTheDocument();
    expect(screen.queryByText(/0 envoyée/)).not.toBeInTheDocument();
  });

  it("opens on what the device already held when nothing had to be sent, then says the rest", () => {
    renderStatus(
      {
        kind: "done",
        total: 4,
        sent: 0,
        upToDate: 2,
        failed: 1,
        notSent: 1,
        results: [
          { kind: "upToDate", story: FIRST, packUuid: "p1" },
          { kind: "upToDate", story: SECOND, packUuid: "p2" },
        ],
        stoppedBy: null,
      },
      "flam",
    );
    expect(
      screen.getByText(
        "2 déjà à jour sur l'appareil, 1 en échec, 1 non envoyée",
      ),
    ).toBeInTheDocument();
  });

  it("keeps the count of sent stories first when nothing was sent and nothing was there", () => {
    renderStatus({
      kind: "done",
      total: 2,
      sent: 0,
      upToDate: 0,
      failed: 2,
      notSent: 0,
      results: [],
      stoppedBy: null,
    });
    expect(
      screen.getByText("0 envoyée sur la Lunii, 2 en échec"),
    ).toBeInTheDocument();
  });

  it("names what failed with the refusal Rust worded, and what was never attempted", () => {
    renderStatus({
      kind: "done",
      total: 3,
      sent: 1,
      upToDate: 0,
      failed: 1,
      notSent: 1,
      results: [
        { kind: "sent", story: FIRST, packUuid: "p1" },
        {
          kind: "failed",
          story: SECOND,
          error: {
            code: "DEVICE_WRITE_FAILED",
            message:
              "Envoi impossible: il manque 12 Mo d'espace libre sur l'appareil.",
            userAction: "Supprime une histoire de l'appareil puis relance l'envoi.",
            details: { source: "device_space" },
          },
        },
        { kind: "notSent", story: THIRD },
      ],
      stoppedBy: "stopRequested",
    });
    expect(
      screen.getByText("1 envoyée sur la Lunii, 1 en échec, 1 non envoyée"),
    ).toBeInTheDocument();
    const failed = within(row("La deuxième"));
    expect(failed.getByText("échec")).toBeInTheDocument();
    expect(
      failed.getByText(
        "Envoi impossible: il manque 12 Mo d'espace libre sur l'appareil. Supprime une histoire de l'appareil puis relance l'envoi.",
      ),
    ).toBeInTheDocument();
    expect(
      within(row("La troisième")).getByText("non envoyée"),
    ).toBeInTheDocument();
    // A stop the user asked for needs no explanation.
    expect(screen.queryByText(/n'est plus celui/)).not.toBeInTheDocument();
  });

  it("says why the batch stopped when the device is no longer the same", () => {
    renderStatus({
      kind: "done",
      total: 2,
      sent: 1,
      upToDate: 0,
      failed: 0,
      notSent: 1,
      results: [
        { kind: "sent", story: FIRST, packUuid: "p1" },
        { kind: "notSent", story: SECOND },
      ],
      stoppedBy: "deviceLost",
    });
    expect(
      screen.getByText(
        "L'appareil n'est plus celui sur lequel l'envoi a commencé. Rebranche la Lunii puis relance l'envoi des histoires restantes.",
      ),
    ).toBeInTheDocument();
  });

  it("words the device for another family", () => {
    renderStatus(
      {
        kind: "done",
        total: 1,
        sent: 1,
        upToDate: 0,
        failed: 0,
        notSent: 0,
        results: [{ kind: "sent", story: FIRST, packUuid: "p1" }],
        stoppedBy: null,
      },
      "flam",
    );
    expect(screen.getByText("1 envoyée sur l'appareil")).toBeInTheDocument();
  });
});
