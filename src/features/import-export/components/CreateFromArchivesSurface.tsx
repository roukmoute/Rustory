import type React from "react";

import { Button, Icon, ProgressIndicator, StateChip } from "../../../shared/ui";
import type { StateChipTone } from "../../../shared/ui/StateChip";
import { qualityLabel, qualityTone } from "../lib/recognition-labels";
import type {
  ArchiveBatchItem,
  ArchiveBatchStatus,
} from "../hooks/use-archive-batch-creation";

import "./CreateFromArchiveSurface.css";
import "./CreateFromArchivesSurface.css";
import "./ImportSurface.css";

export interface CreateFromArchivesSurfaceProps {
  status: ArchiveBatchStatus;
  /** Create every creatable archive (`Créer les N histoires`). */
  onAccept: () => void;
  /** Abandon the batch while it is analyzed or reviewed (no mutation). */
  onAbandon: () => void;
  /** Stop once the archive in progress is settled. */
  onStop: () => void;
  /** Dismiss the settled batch back to idle (`Fermer`). */
  onDismiss: () => void;
}

const SURFACE_TITLE = "Création depuis plusieurs archives de pack";

/** `1 histoire` / `3 histoires`. */
function stories(count: number): string {
  return `${count} ${count > 1 ? "histoires" : "histoire"}`;
}

/** `1 archive` / `3 archives`. */
function archives(count: number): string {
  return `${count} ${count > 1 ? "archives" : "archive"}`;
}

/** Whether accepting the batch creates a story from this archive — which
 *  is also whether the archive holds a pack a device can be sent. */
export function isCreatable(item: ArchiveBatchItem): boolean {
  return (
    item.step.kind === "analyzed" &&
    item.step.verdict.creatableSummary !== undefined
  );
}

/**
 * In-context surface for the creation of SEVERAL stories from a batch of
 * pack archives — the single-archive surface's discipline, applied to a
 * list: never a toast for a problem, never a modal, ONE explicit
 * acceptance for the whole batch, `role="alert"` when nothing can be
 * created, a polite live region for the progress and the outcome. Renders
 * nothing while idle. An archive's absolute path NEVER renders — only its
 * basename does.
 */
export function CreateFromArchivesSurface({
  status,
  onAccept,
  onAbandon,
  onStop,
  onDismiss,
}: CreateFromArchivesSurfaceProps): React.JSX.Element | null {
  if (status.kind === "idle") return null;

  return (
    <section className="create-from-archive import-flow" aria-label={SURFACE_TITLE}>
      <header className="import-flow__header">
        <span className="import-flow__icon" aria-hidden="true">
          <Icon name="upload" />
        </span>
        <h2 className="import-flow__title">{SURFACE_TITLE}</h2>
      </header>
      {/* Polite region mounted while the surface is shown so AT picks up
          the outcome atomically. */}
      <div
        className="create-from-archive__live"
        aria-live="polite"
        aria-atomic="true"
      >
        {status.kind === "done" ? outcomeLabel(status) : ""}
      </div>

      {status.kind === "analyzing" ? (
        <>
          <div className="create-from-archive__pending">
            <ProgressIndicator
              mode="determinate"
              label={`Analyse des archives… ${status.analyzed} / ${status.items.length}`}
              value={Math.round((status.analyzed / status.items.length) * 100)}
            />
          </div>
          <div className="create-from-archive__actions">
            <Button variant="quiet" onClick={onAbandon}>
              Abandonner
            </Button>
          </div>
        </>
      ) : null}

      {status.kind === "review" ? (
        <BatchReview
          items={status.items}
          onAccept={onAccept}
          onAbandon={onAbandon}
        />
      ) : null}

      {status.kind === "creating" ? (
        <>
          <div className="create-from-archive__pending">
            <ProgressIndicator
              mode="determinate"
              label={`Import en cours… ${status.done} / ${status.total}`}
              value={Math.round(
                ((status.done + (status.progress ?? 0) / 100) / status.total) *
                  100,
              )}
            />
          </div>
          <BatchList items={status.items} current={status} />
          <div className="create-from-archive__actions">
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
        </>
      ) : null}

      {status.kind === "done" ? (
        <div className="create-from-archive__success">
          <StateChip
            tone={status.failed > 0 || status.notProcessed > 0 ? "warning" : "success"}
            label={outcomeLabel(status)}
          />
          <BatchList items={status.items} />
          <Button variant="quiet" onClick={onDismiss}>
            Fermer
          </Button>
        </div>
      ) : null}
    </section>
  );
}

/** The outcome of a settled batch, in one line: what was created, what
 *  failed, what a requested stop left untouched. */
function outcomeLabel(
  status: Extract<ArchiveBatchStatus, { kind: "done" }>,
): string {
  const parts = [
    `${stories(status.created)} ${status.created > 1 ? "créées" : "créée"} dans ta bibliothèque`,
  ];
  if (status.failed > 0) parts.push(`${status.failed} en échec`);
  if (status.notProcessed > 0) {
    parts.push(
      `${archives(status.notProcessed)} non ${status.notProcessed > 1 ? "traitées" : "traitée"}`,
    );
  }
  return parts.join(", ");
}

/** The reviewed batch: what accepting it will do, archive by archive, then
 *  the ONE acceptance (`Créer les N histoires`) and `Abandonner`. A batch
 *  with nothing to create is a `role="alert"` with `Abandonner` only. */
function BatchReview({
  items,
  onAccept,
  onAbandon,
}: {
  items: ArchiveBatchItem[];
  onAccept: () => void;
  onAbandon: () => void;
}): React.JSX.Element {
  const creatable = items.filter(isCreatable).length;
  const refused = items.length - creatable;
  return (
    <div
      className="create-from-archive__review"
      role={creatable > 0 ? undefined : "alert"}
      aria-live={creatable > 0 ? "polite" : undefined}
    >
      <p className="create-from-archives__summary">
        {creatable > 0
          ? `${stories(creatable)} ${creatable > 1 ? "seront créées" : "sera créée"}.`
          : "Aucune de ces archives ne peut devenir une histoire."}
        {creatable > 0 && refused > 0
          ? ` ${archives(refused)} ne ${refused > 1 ? "peuvent" : "peut"} pas être ${refused > 1 ? "importées" : "importée"}.`
          : ""}
      </p>
      <BatchList items={items} />
      <div className="create-from-archive__actions">
        {creatable > 0 ? (
          <Button variant="primary" onClick={onAccept}>
            {creatable > 1
              ? `Créer les ${creatable} histoires`
              : "Créer l'histoire"}
          </Button>
        ) : null}
        <Button variant="quiet" onClick={onAbandon}>
          Abandonner
        </Button>
      </div>
    </div>
  );
}

/** The archives of the batch, one row each: its name, where it stands, and
 *  what the analysis or the creation said about it. */
export function BatchList({
  items,
  current,
}: {
  items: ArchiveBatchItem[];
  current?: Extract<ArchiveBatchStatus, { kind: "creating" }>;
}): React.JSX.Element {
  return (
    <ul className="create-from-archives__list">
      {items.map((item) => (
        <BatchRow
          key={item.index}
          item={item}
          inProgress={current?.currentIndex === item.index}
          progress={current?.progress ?? null}
          waitingForCreation={current !== undefined}
        />
      ))}
    </ul>
  );
}

function BatchRow({
  item,
  inProgress,
  progress,
  waitingForCreation,
}: {
  item: ArchiveBatchItem;
  inProgress: boolean;
  progress: number | null;
  /** The batch is being created: a creatable archive not reached yet is
   *  waiting for its turn. */
  waitingForCreation: boolean;
}): React.JSX.Element {
  const chip = rowChip(item, inProgress, progress, waitingForCreation);
  return (
    <li className="create-from-archives__item">
      <div className="create-from-archives__item-head">
        <StateChip
          tone={chip.tone}
          label={chip.label}
          className="create-from-archive__finding-chip"
        />
        <span className="create-from-archives__item-name">
          {item.archiveName}
        </span>
      </div>
      <RowDetail item={item} />
    </li>
  );
}

/** The chip of a row: the creation's word once it spoke, else the
 *  analysis's quality. Never color-only — the chip ships a glyph. */
function rowChip(
  item: ArchiveBatchItem,
  inProgress: boolean,
  progress: number | null,
  waitingForCreation: boolean,
): { tone: StateChipTone; label: string } {
  switch (item.step.kind) {
    case "waiting":
      return { tone: "neutral", label: "en attente d'analyse" };
    case "unreadable":
      return { tone: "error", label: "illisible" };
    case "created":
      return { tone: "success", label: "créée" };
    case "failed":
      return { tone: "error", label: "échec" };
    case "analyzed":
      if (inProgress) {
        return {
          tone: "info",
          label: progress != null ? `en cours… ${progress} %` : "en cours…",
        };
      }
      if (waitingForCreation && isCreatable(item)) {
        return { tone: "neutral", label: "en attente" };
      }
      return {
        tone: qualityTone(item.step.verdict.quality),
        label: qualityLabel(item.step.verdict.quality),
      };
  }
}

/** What is said under a row's name: the story it will create (or created),
 *  the points of attention of its analysis, or why nothing comes of it. */
function RowDetail({ item }: { item: ArchiveBatchItem }): React.JSX.Element | null {
  switch (item.step.kind) {
    case "waiting":
      return null;
    case "unreadable":
      return <p className="create-from-archives__item-line">{item.step.message}</p>;
    case "created":
      return (
        <p className="create-from-archives__item-line">
          Titre : {item.step.story.title}
        </p>
      );
    case "failed":
      return (
        <p className="create-from-archives__item-line">
          {item.step.error.message}
          {item.step.error.userAction ? ` ${item.step.error.userAction}` : ""}
        </p>
      );
    case "analyzed": {
      const { verdict } = item.step;
      const attention = verdict.findings.filter(
        (finding) => finding.category !== "recognized",
      );
      const summary = verdict.creatableSummary;
      return (
        <>
          {summary ? (
            <p className="create-from-archives__item-line">
              Titre : {summary.title} · {summary.nodeCount}{" "}
              {summary.nodeCount > 1 ? "nœuds" : "nœud"} ·{" "}
              {summary.retainedMedia.length}{" "}
              {summary.retainedMedia.length > 1 ? "médias" : "média"}
            </p>
          ) : null}
          {attention.map((finding) => (
            <p
              key={`${finding.aspect}-${finding.category}`}
              className="create-from-archives__item-line"
            >
              {finding.message}
            </p>
          ))}
        </>
      );
    }
  }
}
