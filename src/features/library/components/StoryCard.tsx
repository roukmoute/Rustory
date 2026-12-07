import type React from "react";
import { useId } from "react";

import type { StoryCardDto } from "../../../shared/ipc-contracts/library";
import type {
  ImportFinding,
  ImportState,
} from "../../../shared/ipc-contracts/import-export";
import {
  selectionIntentOfClick,
  type ItemSelectionMode,
} from "../../../shared/selection/collection-selection";
import { Button, Icon, StateChip, SurfacePanel } from "../../../shared/ui";
import { useStoryCover } from "../hooks/use-story-cover";

import "./StoryCard.css";

/** What a gesture on a card asks of the selection — the gestures of a file
 *  manager (see `shared/selection/collection-selection.ts`). */
export type StoryCardSelectionMode = ItemSelectionMode;

/** Preparation / transfer state reflected as a discreet card badge (AC2 —
 *  "éléments prêts/bloquants"). Derived from the transfer flow /
 *  `useStoryTransfer`, never a new source of truth; the authoritative surface
 *  stays the decision panel. */
export type StoryPreparationBadge =
  | "preparing"
  | "retryable"
  | "transferring"
  | "incomplete"
  | "verified"
  | "partial";

export interface StoryCardProps {
  story: StoryCardDto;
  /** The drafts collection offers a direct continuation of local writing. */
  isDraft?: boolean;
  isSelected: boolean;
  /** Total number of selected cards in the collection. Needed so a plain
   *  click on the single selected card can deselect it, while preserving
   *  the no-op behavior when a multi-selection is in play (avoids a
   *  multi-select collapse on the first click of a double-click). */
  selectionSize?: number;
  /** Discreet preparation badge for this card. Omitted ⇒ no badge. */
  preparationBadge?: StoryPreparationBadge;
  /** The stamp saying this story is already on the connected device, as
   *  its family-correct label (`Sur la Lunii` / `Sur l'appareil`).
   *  Omitted ⇒ no stamp (no device read, or the story is not on it). */
  deviceStamp?: string;
  onSelect: (id: string, mode: StoryCardSelectionMode) => void;
  onOpen: (id: string) => void;
  /** Right-click on the card: the parent opens a context menu of actions at
   *  the cursor. When omitted, the default browser menu is left alone. */
  onContextMenu?: (id: string, x: number, y: number) => void;
}

/**
 * Interactive library card. Click replaces the selection, Ctrl/Cmd+click
 * toggles the id in/out of the current multi-selection, Shift+click (or
 * Alt+click) asks for the range from the last card picked to this one,
 * double-click opens the edit route. Keyboard: Space toggles selection,
 * Shift+Space asks for the range, Enter opens the draft.
 *
 * The selected state is signaled redundantly (border + visible prefix glyph +
 * `aria-pressed`) so the affordance survives grayscale and color-blindness
 * checks — never color-only.
 */
export function StoryCard({
  story,
  isDraft = false,
  isSelected,
  selectionSize = 0,
  preparationBadge,
  deviceStamp,
  onSelect,
  onOpen,
  onContextMenu,
}: StoryCardProps): React.JSX.Element {
  // The story's cover (start-node image), loaded lazily as a data URL.
  const titleId = useId();
  const cover = useStoryCover(story.id, story.coverAssetId);
  const handleContextMenu = (event: React.MouseEvent<HTMLDivElement>): void => {
    if (!onContextMenu) return;
    // Replace the browser's default menu with ours, and make this card the
    // acted-on selection so the menu's actions target it.
    event.preventDefault();
    if (!isSelected) onSelect(story.id, "replace");
    onContextMenu(story.id, event.clientX, event.clientY);
  };
  const handleClick = (event: React.MouseEvent<HTMLDivElement>): void => {
    const intent = selectionIntentOfClick(event);
    if (intent === "range" || intent === "addRange") {
      // Every card from the last one picked to this one: the collection
      // knows the order they are shown in, and draws the range.
      event.preventDefault();
      onSelect(story.id, intent);
      return;
    }
    if (intent === "toggle") {
      onSelect(story.id, "toggle");
      return;
    }
    // Preserve a multi-selection against a stray first click of a
    // double-click sequence: on the already-selected card, a plain click
    // stays a no-op so the pending dblclick can still fire.
    if (isSelected && selectionSize > 1) return;
    // On a single-selected card, a plain click toggles the selection off.
    // Users expect a click to be the inverse of itself — forcing Ctrl+click
    // just to deselect surprises anyone who hasn't learned the shortcut.
    if (isSelected && selectionSize === 1) {
      onSelect(story.id, "toggle");
      return;
    }
    onSelect(story.id, "replace");
  };

  const handleDoubleClick = (event: React.MouseEvent<HTMLDivElement>): void => {
    event.preventDefault();
    onOpen(story.id);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    // Swallow OS-level key auto-repeat so a held Space / Enter does not
    // flicker the selection or navigate repeatedly.
    if (event.repeat) {
      if (
        event.key === " " ||
        event.key === "Spacebar" ||
        event.key === "Enter"
      ) {
        event.preventDefault();
      }
      return;
    }
    if (event.key === " " || event.key === "Spacebar") {
      event.preventDefault();
      // Shift+Space is the keyboard's Shift+click: the range up to here.
      onSelect(story.id, event.shiftKey ? "range" : "toggle");
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      onOpen(story.id);
    }
  };

  const className = [
    "story-card__focusable",
    isSelected ? "story-card__focusable--selected" : null,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <SurfacePanel
      elevation={1}
      as="article"
      className={`story-card${isSelected ? " story-card--selected" : ""}${isDraft ? " story-card--draft" : ""}`}
    >
      <div
        className={className}
        tabIndex={0}
        role="button"
        aria-pressed={isSelected}
        aria-label={
          deviceStamp ? `${story.title}, ${deviceStamp}` : story.title
        }
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        onContextMenu={handleContextMenu}
        onKeyDown={handleKeyDown}
      >
        <span className="story-card__marker" aria-hidden="true">
          {isSelected ? "✓" : null}
        </span>
        <div
          className="story-card__artwork"
          data-color={
            [...story.id].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 6
          }
        >
          {cover ? (
            // Decorative: the accessible name stays the title (aria-label on
            // the button), so the cover never speaks twice.
            <img className="story-card__cover" src={cover} alt="" />
          ) : (
            <div className="story-card__placeholder" aria-hidden="true">
              <span className="story-card__sun" />
              <Icon name="book" size={64} />
              <span className="story-card__spark">✦</span>
            </div>
          )}
        </div>
        <h3 id={titleId} className="story-card__title">
          {story.title}
        </h3>
        {deviceStamp ? (
          // The join of two authoritative reads (the library, the device
          // inventory's `localStoryId`): a verified presence, info tone.
          <StateChip
            tone="info"
            label={deviceStamp}
            className="story-card__device-chip"
          />
        ) : null}
        {preparationBadge ? (
          <StateChip
            tone={badgeTone(preparationBadge)}
            label={badgeLabel(preparationBadge)}
            className="story-card__preparation-chip"
          />
        ) : null}
      </div>
      {onContextMenu ? (
        <button
          type="button"
          className="story-card__more"
          aria-label="Actions de l’histoire"
          aria-describedby={titleId}
          onClick={(event) => {
            if (!isSelected) onSelect(story.id, "replace");
            const bounds = event.currentTarget.getBoundingClientRect();
            onContextMenu(story.id, bounds.left, bounds.bottom);
          }}
        >
          <Icon name="more" size={18} />
        </button>
      ) : null}
      {story.importState ? (
        <ImportProvenance
          state={story.importState}
          report={story.importReport ?? []}
        />
      ) : null}
      <div className="story-card__actions">
        <Button
          variant="quiet"
          onClick={() => onOpen(story.id)}
          aria-describedby={titleId}
        >
          <Icon name="edit" size={15} />
          {isDraft ? "Continuer à écrire" : "Reprendre"}
          {!isDraft ? <Icon name="arrow-right" size={15} /> : null}
        </Button>
      </div>
    </SurfacePanel>
  );
}

/**
 * Durable file-import provenance + issue marker (AC2), rendered OUTSIDE the
 * focusable selection button so the on-demand report disclosure never nests
 * an interactive element inside the card's `role="button"`. The chip labels
 * (`partiel` / `à revoir`) and warning tone are DEDICATED to the import flow
 * and deliberately distinct from the transfer/verification badge above — the
 * `partial` transfer sense (`état partiel`) is never reused here. The
 * detailed report appears only on demand via a native `<details>` and shows
 * BOTH groups — what Rustory recognized AND the points of attention (§5).
 */
function ImportProvenance({
  state,
  report,
}: {
  state: ImportState;
  report: ImportFinding[];
}): React.JSX.Element {
  const label = importMarkerLabel(state);
  const recognized = report.filter((f) => f.category === "recognized");
  const attention = report.filter((f) => f.category !== "recognized");
  return (
    <div className="story-card__import">
      <span className="story-card__provenance">Importée</span>
      {label ? (
        report.length > 0 ? (
          <details className="story-card__import-report">
            <summary className="story-card__import-summary">
              <StateChip
                tone="warning"
                label={label}
                className="story-card__import-chip"
              />
              <span className="story-card__import-disclose">
                Voir le rapport d'import
              </span>
            </summary>
            <div className="story-card__import-body">
              {recognized.length > 0 ? (
                <FindingGroup
                  heading="Ce que Rustory a reconnu"
                  findings={recognized}
                />
              ) : null}
              {attention.length > 0 ? (
                <FindingGroup
                  heading="Points d'attention"
                  findings={attention}
                />
              ) : null}
            </div>
          </details>
        ) : (
          <StateChip
            tone="warning"
            label={label}
            className="story-card__import-chip"
          />
        )
      ) : null}
    </div>
  );
}

function FindingGroup({
  heading,
  findings,
}: {
  heading: string;
  findings: ImportFinding[];
}): React.JSX.Element {
  return (
    <section className="story-card__import-group">
      <p className="story-card__import-heading">{heading}</p>
      <ul className="story-card__import-issues">
        {findings.map((finding) => (
          <li
            key={`${finding.aspect}-${finding.category}`}
            className="story-card__import-issue"
          >
            {finding.message}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Dedicated import chip label (reserved for the import flow); `recognized`
 *  shows only the `Importée` provenance, with no issue chip (AC3). */
function importMarkerLabel(state: ImportState): string | null {
  switch (state) {
    case "partial":
      return "partiel";
    case "needsReview":
      return "à revoir";
    case "resolved":
      // A SETTLED review renders exactly like a recognized import: the
      // provenance marker only, no chip, no report — the marker's
      // disappearance IS the feedback (the findings trace stays in base,
      // never rendered).
      return null;
    default:
      // `recognized` (and the never-persisted `blocked`) carry no
      // attention chip — only the provenance marker.
      return null;
  }
}

/** Canonical lowercase badge labels, kept in sync with the decision panel and
 *  `docs/architecture/product-language.md` (never color-only). */
function badgeLabel(badge: StoryPreparationBadge): string {
  switch (badge) {
    case "preparing":
      return "en préparation";
    case "transferring":
      return "en transfert";
    case "retryable":
      return "échec récupérable";
    case "incomplete":
      return "transfert incomplet";
    case "verified":
      return "transférée et vérifiée";
    case "partial":
      return "état partiel";
  }
}

/** Non-color-only tone per badge (paired with the distinct label above). */
function badgeTone(
  badge: StoryPreparationBadge,
): "neutral" | "info" | "success" | "warning" | "error" {
  switch (badge) {
    case "verified":
      return "success";
    case "retryable":
      return "error";
    case "incomplete":
    case "partial":
      return "warning";
    case "preparing":
    case "transferring":
      return "neutral";
  }
}
