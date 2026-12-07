import type React from "react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { LibraryErrorBanner } from "../../library/components/LibraryErrorBanner";
import {
  Button,
  Field,
  Icon,
  ProgressIndicator,
  StateChip,
  SurfacePanel,
} from "../../../shared/ui";
import type { AppError } from "../../../shared/errors/app-error";
import type { DeviceStoryDto } from "../../../shared/ipc-contracts/device-library";
import {
  selectionIntentOfClick,
  type ItemSelectionMode,
} from "../../../shared/selection/collection-selection";
import { useCollectionSelection } from "../../../shared/selection/use-collection-selection";
import {
  movePackUuid,
  placePackUuid,
} from "../../../shared/ipc-contracts/device-reorder";
import type { DeviceLibraryState } from "../hooks/use-device-library";
import { usePackCover } from "../hooks/use-pack-cover";
import {
  titleProvenanceChip,
  titleProvenancePhrase,
} from "../title-provenance";

import "./DeviceStoryCollection.css";

/** How a selection gesture changes the current set: `replace` collapses it to
 *  the one story (single inspection); `toggle` adds/removes it (multi). Mirror
 *  of the local library's `StoryCardSelectionMode`. */
export type DeviceStorySelectionMode = "replace" | "toggle";

const EMPTY_UUIDS: ReadonlySet<string> = new Set();

/** How far the pointer travels before a press on a story becomes a drag:
 *  under it, the press stays the click that selects the story. */
const DRAG_THRESHOLD_PX = 6;
/** Within this distance of the top or bottom of the scrolled area, a drag
 *  scrolls it, so a story can be carried further than the screen shows. */
const AUTO_SCROLL_EDGE_PX = 56;
const AUTO_SCROLL_STEP_PX = 14;

/** The nearest ancestor of `node` that scrolls vertically, else the page. */
function scrollParentOf(node: HTMLElement): HTMLElement | null {
  for (let el = node.parentElement; el !== null; el = el.parentElement) {
    const overflowY = getComputedStyle(el).overflowY;
    if (
      (overflowY === "auto" || overflowY === "scroll") &&
      el.scrollHeight > el.clientHeight
    ) {
      return el;
    }
  }
  return document.scrollingElement as HTMLElement | null;
}

export interface DeviceStoryCollectionProps {
  state: DeviceLibraryState;
  /** The enclosing device screen already supplies the page heading. */
  hideHeading?: boolean;
  /** Controlled by the persistent route to retain the display on return. */
  query?: string;
  onQueryChange?: (query: string) => void;
  view?: "grid" | "list";
  onViewChange?: (view: "grid" | "list") => void;
  /** True while a re-read runs on top of an already-displayed snapshot. */
  isRefreshing: boolean;
  /** Human label of the connected device (e.g. "Lunii V3"), shown in the
   *  section heading so the provenance is explicit. */
  deviceLabel?: string;
  /** UUIDs currently selected. Exactly one → single inspection; several →
   *  the bulk surface. Only meaningful when `onSelectStory` is wired. */
  selectedUuids?: ReadonlySet<string>;
  /** Select a device story. `replace` collapses the selection to this one
   *  (inspection); `toggle` adds/removes it (multi-selection for a bulk
   *  action). When omitted, the cards stay non-interactive — listing only,
   *  the pre-inspection behavior. */
  onSelectStory?: (uuid: string, mode: DeviceStorySelectionMode) => void;
  /** Select SEVERAL device stories at once — a range between two clicks, or
   *  every story shown: `replace` makes them the selection, `add` adds them
   *  to it. Absent: the range gestures and Ctrl+A do nothing. */
  onSelectStories?: (uuids: readonly string[], mode: "replace" | "add") => void;
  /** Empty the selection (Escape). Absent: Escape does nothing. */
  onClearSelection?: () => void;
  /** Ask to delete the selection from the device (the Delete key) — the
   *  parent confirms before anything goes. Absent: the device's profile
   *  deletes nothing, and the key does nothing. */
  onDeleteSelection?: () => void;
  /** Re-run the device-library read (recovery action on the error state). */
  onRetry: () => void;
  /** Write a new wheel order: the COMPLETE list of the device's visible
   *  stories, in the order asked for. Called once per move — a story dragged
   *  to its new place, or stepped with the keyboard. Wired by the route only
   *  when the `reorderStories` capability is open; absent → the stories
   *  cannot be moved. */
  onReorder?: (orderedVisibleUuids: string[]) => void;
  /** Another device operation is running: stories cannot be moved for now. */
  reorderLocked?: boolean;
  /** An order is being written to the device (said to assistive tech; the
   *  list already shows the order asked for). */
  reorderSaving?: boolean;
  /** A refused move (the device changed, or refused the write): worded
   *  inline with the Rust message + next gesture, dismissable. */
  moveError?: AppError | null;
  onDismissMoveError?: () => void;
}

/**
 * Device-side library, rendered as a DISTINCT section inside the center
 * column — never merged into the local collection, never in the right
 * decision panel. The section heading + provenance chip keep "appareil"
 * vs "bibliothèque locale" readable at all times (AC1).
 *
 * Titles and covers come from the authoritative inventory and local cache;
 * genuinely unknown entries keep their opaque identity. When `onSelectStory`
 * is wired, each entry becomes selectable: a plain click selects exactly one
 * (single inspection), Ctrl/Cmd+click toggles it into a multi-selection for a
 * bulk action (see ui-states.md#Device Story Inspection Contract). The whole
 * gesture set mirrors the local library so the two collections feel alike.
 *
 * States map 1-to-1 to the hook:
 * - `idle`    → nothing to show (no readable device): render nothing.
 * - `loading` → calm in-context progress ("état non encore chargé").
 * - `ready`   → the list, or a distinct "aucune histoire" empty state.
 * - `error`   → recoverable in-context banner with a retry (never a toast,
 *               and the LOCAL library — a separate hook — stays intact).
 */
export function DeviceStoryCollection({
  state,
  hideHeading = false,
  query: controlledQuery,
  onQueryChange,
  view: controlledView,
  onViewChange,
  isRefreshing,
  deviceLabel,
  selectedUuids = EMPTY_UUIDS,
  onSelectStory,
  onSelectStories,
  onClearSelection,
  onDeleteSelection,
  onRetry,
  onReorder,
  reorderLocked = false,
  reorderSaving = false,
  moveError = null,
  onDismissMoveError,
}: DeviceStoryCollectionProps): React.JSX.Element | null {
  const searchId = useId();
  const [localQuery, setLocalQuery] = useState("");
  const [localView, setLocalView] = useState<"grid" | "list">("grid");
  const query = controlledQuery ?? localQuery;
  const setQuery = onQueryChange ?? setLocalQuery;
  const view = controlledView ?? localView;
  const setView = onViewChange ?? setLocalView;
  const sectionRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusedCardRef = useRef<HTMLElement | null>(null);
  const listRef = useRef<HTMLUListElement>(null);

  // ===== Moving a story: drag it to its place, or step it with the keyboard =====
  //
  // Pointer events, not the browser's drag-and-drop: the application's
  // window takes file drops, which turns the browser's own drag-and-drop off
  // on some platforms. A press that travels becomes a drag; one that does
  // not stays the click that selects the story.
  /** The press in progress: its story, where it started, and whether it
   *  has travelled far enough to be a drag. */
  const pressRef = useRef<{
    uuid: string;
    pointerId: number;
    startX: number;
    startY: number;
    dragging: boolean;
    lastX: number;
    lastY: number;
  } | null>(null);
  /** The drag as the list renders it: the story carried, and the gap of the
   *  visible order it would be dropped in (`0` before the first story). */
  const [drag, setDrag] = useState<{ uuid: string; gap: number } | null>(null);
  /** The click that ends a drag is not a selection. */
  const swallowClickRef = useRef(false);
  /** The story to give the focus back to once a keyboard move re-rendered. */
  const refocusUuidRef = useRef<string | null>(null);
  const [moveAnnouncement, setMoveAnnouncement] = useState("");
  const scrollRef = useRef<{
    container: HTMLElement | null;
    direction: -1 | 0 | 1;
    frame: number | null;
  }>({ container: null, direction: 0, frame: null });

  const stopAutoScroll = (): void => {
    const scroll = scrollRef.current;
    scroll.direction = 0;
    if (scroll.frame !== null) {
      cancelAnimationFrame(scroll.frame);
      scroll.frame = null;
    }
  };
  // A drag never outlives the list it started in.
  useEffect(() => stopAutoScroll, []);

  // After a keyboard move the story's node may have been moved in the page,
  // which drops the focus: hand it back, so the next key moves it again.
  useLayoutEffect(() => {
    const uuid = refocusUuidRef.current;
    if (uuid === null) return;
    refocusUuidRef.current = null;
    const items = listRef.current?.querySelectorAll<HTMLElement>(
      "[data-device-story]",
    );
    for (const item of items ?? []) {
      if (item.dataset.deviceStory === uuid) {
        item.querySelector<HTMLElement>('[role="button"]')?.focus();
        break;
      }
    }
  });

  const normalizedQuery = normalizeSearch(query.trim());
  const hasSearch = normalizedQuery.length > 0;
  // Filtering only: the device's physical wheel order remains authoritative.
  const shownEntries =
    state.kind === "ready"
      ? state.stories
          .map((story, index) => ({ story, index }))
          .filter(
            ({ story }) =>
              !hasSearch ||
              normalizeSearch(story.title ?? "").includes(normalizedQuery) ||
              normalizeSearch(story.shortId).includes(normalizedQuery),
          )
      : [];
  // The gestures of a file manager over the stories SHOWN, in the order
  // they are shown: a range between two clicks, Ctrl+A, Escape, the arrows
  // from one story to the next, Delete. A search narrows them all — what
  // it hides is never selected.
  const selection = useCollectionSelection({
    order: shownEntries.map(({ story }) => story.uuid),
    selectedCount: selectedUuids.size,
    onSelectOne: onSelectStory,
    onSelectMany: onSelectStories,
    onClear: onClearSelection,
    onDelete: onDeleteSelection,
    itemSelector: ".device-story-card__focusable",
  });
  // The list is this component's (the drag, the keyboard move) and the
  // selection's (the arrows, the focus) alike.
  const attachSelectionList = selection.listProps.ref;
  const attachList = useCallback(
    (node: HTMLUListElement | null): void => {
      listRef.current = node;
      attachSelectionList(node);
    },
    [attachSelectionList],
  );

  // Rescue keyboard focus when the focused card is removed from the DOM — e.g.
  // its entry was deleted, or purged after a re-read that no longer lists it.
  // Without this, focus falls to <body> and the keyboard user loses their
  // place. The story that took its place has it already when one did (the
  // selection hook above saw to it, and this effect runs after its own);
  // with no story left to take it, the heading does. We keep
  // `focusedCardRef` on a blur with no relatedTarget (the focused node was
  // removed, or focus fell to <body>) precisely so the removal is detectable
  // here; an intentional move to another element clears it (see handleListBlur).
  useLayoutEffect(() => {
    const node = focusedCardRef.current;
    if (node && !document.contains(node)) {
      focusedCardRef.current = null;
      const active = document.activeElement;
      if (active === null || active === document.body) {
        (headingRef.current ?? sectionRef.current)?.focus();
      }
    }
  });

  // (Every hook above this line: nothing below is one.)
  if (state.kind === "idle") {
    return null;
  }

  const handleListFocus = (event: React.FocusEvent<HTMLUListElement>): void => {
    focusedCardRef.current = event.target as HTMLElement;
  };
  const handleListBlur = (event: React.FocusEvent<HTMLUListElement>): void => {
    // Clear only on an intentional move to another real element; a blur with no
    // relatedTarget means the focused card was removed (or focus fell to
    // <body>) — keep the ref so the layout effect can rescue the focus.
    if (event.relatedTarget) {
      focusedCardRef.current = null;
    }
  };

  const heading = deviceLabel
    ? `Histoires sur l'appareil — ${deviceLabel}`
    : "Histoires sur l'appareil";

  // The wheel order is the order of the VISIBLE entries only: hidden entries
  // live in another device file and never move here.
  const visibleUuids =
    state.kind === "ready"
      ? state.stories.filter((s) => !s.hidden).map((s) => s.uuid)
      : [];
  // A story can be moved when the route wired the reorder, nothing else is
  // writing the device, and the list shows the whole wheel: filtered
  // neighbors are not adjacent on the physical device.
  const canReorder = onReorder !== undefined && !reorderLocked && !hasSearch;
  const titleOf = (uuid: string): string => {
    const story =
      state.kind === "ready"
        ? state.stories.find((s) => s.uuid === uuid)
        : undefined;
    return story?.title ?? `Histoire non reconnue, identifiant ${story?.shortId ?? ""}`;
  };
  /** Hand the route a new order, and say where the story now sits. */
  const commitOrder = (uuid: string, next: string[]): void => {
    if (onReorder === undefined) return;
    if (next.every((entry, index) => entry === visibleUuids[index])) return;
    setMoveAnnouncement(
      `« ${titleOf(uuid)} » : place ${next.indexOf(uuid) + 1} sur ${next.length}`,
    );
    onReorder(next);
  };

  /** The gap of the visible order the point (x, y) falls in: before or
   *  after the nearest story, along the axis the stories are laid out on. */
  const gapAt = (x: number, y: number): number => {
    const items = Array.from(
      listRef.current?.querySelectorAll<HTMLElement>("[data-reorderable]") ??
        [],
    );
    let nearest = Number.POSITIVE_INFINITY;
    let gap = 0;
    items.forEach((item, index) => {
      const box = item.getBoundingClientRect();
      const dx = x < box.left ? box.left - x : x > box.right ? x - box.right : 0;
      const dy = y < box.top ? box.top - y : y > box.bottom ? y - box.bottom : 0;
      const distance = Math.hypot(dx, dy);
      if (distance < nearest) {
        nearest = distance;
        const after =
          view === "list"
            ? y > box.top + box.height / 2
            : x > box.left + box.width / 2;
        gap = after ? index + 1 : index;
      }
    });
    return gap;
  };

  /** Scroll while the pointer stays near an edge of the scrolled area. */
  const autoScroll = (y: number): void => {
    const scroll = scrollRef.current;
    const container = scroll.container;
    if (container === null) return;
    const page = container === document.scrollingElement;
    const top = page ? 0 : container.getBoundingClientRect().top;
    const bottom = page
      ? window.innerHeight
      : container.getBoundingClientRect().bottom;
    scroll.direction =
      y < top + AUTO_SCROLL_EDGE_PX
        ? -1
        : y > bottom - AUTO_SCROLL_EDGE_PX
          ? 1
          : 0;
    if (scroll.direction === 0 || scroll.frame !== null) return;
    const step = (): void => {
      const press = pressRef.current;
      if (scroll.direction === 0 || press === null || !press.dragging) {
        scroll.frame = null;
        return;
      }
      container.scrollBy(0, scroll.direction * AUTO_SCROLL_STEP_PX);
      // The stories moved under a still pointer: the gap follows.
      setDrag({ uuid: press.uuid, gap: gapAt(press.lastX, press.lastY) });
      scroll.frame = requestAnimationFrame(step);
    };
    scroll.frame = requestAnimationFrame(step);
  };

  const handlePointerDown = (
    event: React.PointerEvent<HTMLUListElement>,
  ): void => {
    if (!canReorder || event.button !== 0 || !event.isPrimary) return;
    const item = (event.target as HTMLElement).closest<HTMLElement>(
      "[data-reorderable]",
    );
    const uuid = item?.dataset.deviceStory;
    if (!item || uuid === undefined) return;
    pressRef.current = {
      uuid,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      dragging: false,
      lastX: event.clientX,
      lastY: event.clientY,
    };
  };

  const handlePointerMove = (
    event: React.PointerEvent<HTMLUListElement>,
  ): void => {
    const press = pressRef.current;
    if (press === null || event.pointerId !== press.pointerId) return;
    press.lastX = event.clientX;
    press.lastY = event.clientY;
    if (!press.dragging) {
      const travelled = Math.hypot(
        event.clientX - press.startX,
        event.clientY - press.startY,
      );
      if (travelled < DRAG_THRESHOLD_PX) return;
      press.dragging = true;
      // Keep receiving the pointer wherever it goes, and know what scrolls.
      event.currentTarget.setPointerCapture?.(event.pointerId);
      scrollRef.current.container = scrollParentOf(event.currentTarget);
    }
    event.preventDefault();
    setDrag({ uuid: press.uuid, gap: gapAt(event.clientX, event.clientY) });
    autoScroll(event.clientY);
  };

  /** End the press: drop the story in the gap under the pointer, or — a
   *  cancelled gesture — leave everything where it was. */
  const endPress = (
    event: React.PointerEvent<HTMLUListElement>,
    drop: boolean,
  ): void => {
    const press = pressRef.current;
    if (press === null || event.pointerId !== press.pointerId) return;
    pressRef.current = null;
    stopAutoScroll();
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!press.dragging) return; // a plain click: it selects the story
    setDrag(null);
    // The click the browser dispatches after this release is the end of a
    // drag, never a selection.
    swallowClickRef.current = true;
    window.setTimeout(() => {
      swallowClickRef.current = false;
    }, 0);
    if (!drop) return;
    commitOrder(
      press.uuid,
      placePackUuid(
        visibleUuids,
        press.uuid,
        gapAt(event.clientX, event.clientY),
      ),
    );
  };

  /** Alt + an arrow steps the focused story one place along the wheel:
   *  the way to move a story without a pointer. */
  const handleKeyDown = (event: React.KeyboardEvent<HTMLUListElement>): void => {
    if (event.key === "Escape" && pressRef.current?.dragging) {
      // Give up the drag in progress: nothing moves — and the key is spent,
      // it does not also empty the selection.
      event.preventDefault();
      pressRef.current = null;
      stopAutoScroll();
      setDrag(null);
      return;
    }
    if (!canReorder || !event.altKey) return;
    const direction =
      event.key === "ArrowLeft" || event.key === "ArrowUp"
        ? -1
        : event.key === "ArrowRight" || event.key === "ArrowDown"
          ? 1
          : null;
    if (direction === null) return;
    const uuid = (event.target as HTMLElement).closest<HTMLElement>(
      "[data-reorderable]",
    )?.dataset.deviceStory;
    if (uuid === undefined) return;
    event.preventDefault();
    refocusUuidRef.current = uuid;
    commitOrder(uuid, movePackUuid(visibleUuids, uuid, direction));
  };

  return (
    <section
      className="device-story-collection"
      aria-label="Bibliothèque de l'appareil"
      ref={sectionRef}
      tabIndex={-1}
    >
      <header className="device-story-collection__header">
        {!hideHeading && (
          <div className="device-story-collection__heading-row">
            <h2
              className="device-story-collection__title"
              ref={headingRef}
              tabIndex={-1}
            >
              <Icon name="device" />
              {heading}
            </h2>
            <StateChip tone="info" label="Sur l'appareil" />
          </div>
        )}
        <div className="device-story-collection__controls">
          <div className="device-story-collection__search">
            <Icon name="search" />
            <Field
              id={searchId}
              label="Rechercher une histoire sur l'appareil"
              type="search"
              value={query}
              onChange={setQuery}
              placeholder="Chercher un titre ou un identifiant…"
            />
          </div>
          <div
            className="device-story-collection__view"
            role="group"
            aria-label="Affichage"
          >
            <button
              type="button"
              aria-label="Affichage en cartes"
              aria-pressed={view === "grid"}
              onClick={() => setView("grid")}
            >
              <Icon name="grid" />
            </button>
            <button
              type="button"
              aria-label="Affichage en liste"
              aria-pressed={view === "list"}
              onClick={() => setView("list")}
            >
              <Icon name="list" />
            </button>
          </div>
        </div>
        {moveError !== null && (
          <div className="device-story-collection__move-error" role="alert">
            <span>
              {moveError.message}
              {moveError.userAction ? ` ${moveError.userAction}` : ""}
            </span>
            {onDismissMoveError && (
              <Button variant="quiet" onClick={onDismissMoveError}>
                Fermer
              </Button>
            )}
          </div>
        )}
      </header>

      {state.kind === "loading" ? (
        <div
          className="device-story-collection__pending"
          role="status"
          aria-live="polite"
        >
          <ProgressIndicator
            mode="indeterminate"
            label="Lecture de la bibliothèque de l'appareil…"
          />
        </div>
      ) : null}

      {state.kind === "error" ? (
        <LibraryErrorBanner
          error={state.error}
          onRetry={onRetry}
          title="Bibliothèque de l'appareil indisponible"
        />
      ) : null}

      {state.kind === "ready" && state.stories.length === 0 ? (
        <section
          className="device-story-collection__empty"
          role="status"
          aria-live="polite"
        >
          <h3 className="device-story-collection__empty-title">
            Aucune histoire sur l'appareil
          </h3>
          <p className="device-story-collection__empty-hint">
            L'appareil connecté ne contient aucune histoire lisible.
          </p>
        </section>
      ) : null}

      {state.kind === "ready" && state.stories.length > 0 ? (
        <>
          <p
            className="device-story-collection__counter"
            role={shownEntries.length > 0 ? "status" : undefined}
            aria-live={shownEntries.length > 0 ? "polite" : undefined}
          >
            {isRefreshing
              ? "Actualisation…"
              : countLabel(
                  state.stories.length,
                  shownEntries.length,
                  selectedUuids.size,
                )}
          </p>
          {onSelectStory !== undefined || onReorder !== undefined ? (
            <details className="device-story-collection__selection-help">
              <summary>
                {onReorder !== undefined
                  ? "Sélectionner et déplacer des histoires"
                  : "Sélectionner plusieurs histoires"}
              </summary>
              {onSelectStory !== undefined ? (
                <p className="device-story-collection__selection-hint">
                  Clique une histoire pour l'inspecter.{" "}
                  <kbd className="device-story-collection__kbd">Ctrl</kbd>
                  <span aria-hidden="true">+</span>clic (ou{" "}
                  <kbd className="device-story-collection__kbd">Cmd</kbd>
                  <span aria-hidden="true">+</span>clic sur macOS) pour en
                  ajouter ou en retirer une.{" "}
                  <kbd className="device-story-collection__kbd">Maj</kbd>
                  <span aria-hidden="true">+</span>clic (ou{" "}
                  <kbd className="device-story-collection__kbd">Alt</kbd>
                  <span aria-hidden="true">+</span>clic) pour sélectionner
                  toutes les histoires entre deux clics.{" "}
                  <kbd className="device-story-collection__kbd">Ctrl</kbd>
                  <span aria-hidden="true">+</span>
                  <kbd className="device-story-collection__kbd">A</kbd> pour
                  sélectionner toutes les histoires affichées,{" "}
                  <kbd className="device-story-collection__kbd">Échap</kbd>{" "}
                  pour tout désélectionner. Plusieurs histoires sélectionnées
                  se copient ou se suppriment en une fois.
                </p>
              ) : null}
              {onSelectStory !== undefined ? (
                <p className="device-story-collection__selection-hint">
                  Au clavier, les flèches passent d'une histoire à l'autre et
                  la sélectionnent.{" "}
                  <kbd className="device-story-collection__kbd">Maj</kbd>
                  <span aria-hidden="true">+</span>flèche étend la sélection,{" "}
                  <kbd className="device-story-collection__kbd">Ctrl</kbd>
                  <span aria-hidden="true">+</span>flèche se déplace sans la
                  changer.
                  {onDeleteSelection !== undefined ? (
                    <>
                      {" "}
                      <kbd className="device-story-collection__kbd">Suppr</kbd>{" "}
                      supprime la sélection de l'appareil, après confirmation.
                    </>
                  ) : null}
                </p>
              ) : null}
              {onReorder !== undefined ? (
                <p className="device-story-collection__selection-hint">
                  Fais glisser une histoire pour changer sa place sur
                  l'appareil. Au clavier :{" "}
                  <kbd className="device-story-collection__kbd">Alt</kbd>
                  <span aria-hidden="true">+</span>flèche sur l'histoire. Une
                  recherche en cours doit être effacée pour déplacer une
                  histoire.
                </p>
              ) : null}
            </details>
          ) : null}
          {onReorder !== undefined ? (
            // Said, never shown: the list already shows the order asked for.
            <p
              className="device-story-collection__visually-hidden"
              role="status"
              aria-live="polite"
            >
              {reorderSaving
                ? `${moveAnnouncement}${moveAnnouncement ? " — " : ""}enregistrement de l'ordre sur l'appareil…`
                : moveAnnouncement}
            </p>
          ) : null}
          {shownEntries.length === 0 ? (
            <section className="device-story-collection__empty" role="status">
              <h3 className="device-story-collection__empty-title">
                Aucun résultat
              </h3>
              <p className="device-story-collection__empty-hint">
                Aucune histoire sur l'appareil ne correspond à ta recherche.
              </p>
              <Button variant="secondary" onClick={() => setQuery("")}>
                Effacer la recherche
              </Button>
            </section>
          ) : (
            <ul
              ref={attachList}
              className={[
                "device-story-collection__list",
                view === "list" ? "device-story-collection__list--rows" : "",
                drag !== null ? "device-story-collection__list--reordering" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              onFocus={(event) => {
                handleListFocus(event);
                selection.listProps.onFocus(event);
              }}
              onBlur={(event) => {
                handleListBlur(event);
                selection.listProps.onBlur(event);
              }}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={(event) => endPress(event, true)}
              onPointerCancel={(event) => endPress(event, false)}
              onKeyDown={(event) => {
                // A drag given up, a story stepped along the wheel: the
                // list's own keys first — what they took is not an arrow
                // between the stories.
                handleKeyDown(event);
                selection.listProps.onKeyDown(event);
              }}
              onKeyUp={selection.listProps.onKeyUp}
              onClickCapture={(event) => {
                if (!swallowClickRef.current) return;
                swallowClickRef.current = false;
                event.preventDefault();
                event.stopPropagation();
              }}
              // Never the browser's own drag of a cover image.
              onDragStart={(event) => event.preventDefault()}
            >
              {shownEntries.map(({ story, index }) => {
                const visibleIndex = visibleUuids.indexOf(story.uuid);
                const reorderable = canReorder && visibleIndex !== -1;
                // Where the carried story would land: a mark before the
                // story that follows the gap, or after the last one. No mark
                // on either side of the carried story itself — dropped
                // there, it does not move.
                const carried =
                  drag !== null ? visibleUuids.indexOf(drag.uuid) : -1;
                const marksGap = (gap: number): boolean =>
                  drag !== null &&
                  drag.gap === gap &&
                  gap !== carried &&
                  gap !== carried + 1;
                const dropBefore = reorderable && marksGap(visibleIndex);
                const dropAfter =
                  reorderable &&
                  visibleIndex === visibleUuids.length - 1 &&
                  marksGap(visibleUuids.length);
                return (
                  <li
                    // A pack the device lists twice keeps a key of its own.
                    key={
                      state.stories.filter((s) => s.uuid === story.uuid)
                        .length > 1
                        ? `${story.uuid}::${index}`
                        : story.uuid
                    }
                    className={[
                      "device-story-collection__item",
                      reorderable ? "device-story-collection__item--movable" : "",
                      drag?.uuid === story.uuid
                        ? "device-story-collection__item--carried"
                        : "",
                      dropBefore ? "device-story-collection__item--drop-before" : "",
                      dropAfter ? "device-story-collection__item--drop-after" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    data-device-story={story.uuid}
                    data-reorderable={reorderable ? "" : undefined}
                  >
                    <DeviceStoryCard
                      story={story}
                      isSelected={
                        onSelectStory !== undefined &&
                        selectedUuids.has(story.uuid)
                      }
                      selectionSize={selectedUuids.size}
                      onSelect={
                        onSelectStory !== undefined
                          ? selection.select
                          : undefined
                      }
                    />
                  </li>
                );
              })}
            </ul>
          )}
        </>
      ) : null}
    </section>
  );
}

interface DeviceStoryCardProps {
  story: DeviceStoryDto;
  isSelected: boolean;
  /** Size of the whole selection, so a plain click can preserve a
   *  multi-selection (never silently collapse it) exactly like the local
   *  library's card. */
  selectionSize: number;
  /** When provided, the card is an interactive selection control; when
   *  omitted, it renders as a static, listing-only entry. It is told what
   *  the gesture asked for — the gestures of a file manager. */
  onSelect?: (uuid: string, mode: ItemSelectionMode) => void;
}

/**
 * One device-story entry. When a local index recognizes the pack, the card
 * shows the real title + a provenance chip (officiel / non-officiel / saisi);
 * otherwise it falls back to "Histoire non reconnue" — reserved for genuinely
 * unknown packs (AC1). With `onSelect`, the card is a `role="button"
 * aria-pressed` focus stop: plain click / Enter select exactly this one,
 * Ctrl/Cmd+click / Space toggle it into a multi-selection. The state is
 * signaled redundantly (border + visible `✓` prefix + `aria-pressed`) so it
 * survives grayscale and color-blindness. There is no open/edit affordance
 * here; naming happens in the inspector.
 */
function DeviceStoryCard({
  story,
  isSelected,
  selectionSize,
  onSelect,
}: DeviceStoryCardProps): React.JSX.Element {
  const interactive = onSelect !== undefined;

  // Reserve "Histoire non reconnue" for genuinely unknown packs: a resolved
  // title is shown verbatim with its provenance chip.
  const recognized = story.title !== null;
  const displayTitle = recognized ? story.title : "Histoire non reconnue";
  const provenance = story.titleSource
    ? titleProvenanceChip(story.titleSource)
    : null;
  const nameForAria =
    recognized && story.titleSource
      ? `${story.title}, ${titleProvenancePhrase(story.titleSource)}`
      : "Histoire non reconnue";
  // Cover, two sources, both offline. Preferred: the DEVICE-extracted cover
  // (custom packs — the entry image already deciphered + decoded by Rust,
  // rendered directly). Fallback: the official-catalog cache via the
  // `read_pack_cover` command (recognized commercial packs). A custom pack
  // has no `thumbnail`, so the two never compete. Decorative — the title
  // carries the accessible name, so the image is aria-hidden.
  const catalogCover = usePackCover(story.uuid, story.thumbnail !== null);
  const coverUrl = story.coverDataUrl ?? catalogCover;

  const handleClick = (event: React.MouseEvent<HTMLDivElement>): void => {
    const intent = selectionIntentOfClick(event);
    if (intent === "range" || intent === "addRange") {
      // Every story from the last one picked to this one: the collection
      // knows the order they are shown in, and draws the range.
      event.preventDefault();
      onSelect?.(story.uuid, intent);
      return;
    }
    if (intent === "toggle") {
      onSelect?.(story.uuid, "toggle");
      return;
    }
    // On the already-selected card within a multi-selection, a plain click is
    // a no-op so it never silently collapses the set to this one.
    if (isSelected && selectionSize > 1) return;
    // On the only selected card, a plain click toggles it off — a click should
    // be the inverse of itself without forcing the Ctrl shortcut.
    if (isSelected && selectionSize === 1) {
      onSelect?.(story.uuid, "toggle");
      return;
    }
    onSelect?.(story.uuid, "replace");
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    // Swallow OS-level key auto-repeat so a held Space / Enter does not
    // flicker the selection.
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
    // Space toggles this card into/out of the selection (multi); Enter selects
    // exactly this one (single inspection), or takes it back when it is the
    // only one selected — the keyboard mirror of plain vs Ctrl+click.
    if (event.key === " " || event.key === "Spacebar") {
      event.preventDefault();
      // Shift+Space is the keyboard's Shift+click: the range up to here.
      onSelect?.(story.uuid, event.shiftKey ? "range" : "toggle");
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      onSelect?.(
        story.uuid,
        isSelected && selectionSize === 1 ? "toggle" : "replace",
      );
    }
  };

  const focusableClass = [
    "device-story-card__focusable",
    isSelected ? "device-story-card__focusable--selected" : null,
  ]
    .filter(Boolean)
    .join(" ");

  // Fold the structural flags into the accessible name: a screen-reader user
  // navigating by buttons must also hear "masquée" / "contenu incomplet" /
  // "dans ta bibliothèque" — an explicit aria-label otherwise shadows the
  // chip text inside the card.
  const flagText = [
    story.alreadyImported ? "dans ta bibliothèque" : null,
    story.hidden ? "masquée" : null,
    !story.contentPresent ? "contenu incomplet" : null,
  ]
    .filter(Boolean)
    .join(", ");
  const ariaLabel = flagText
    ? `${nameForAria}, identifiant ${story.shortId}, ${flagText}`
    : `${nameForAria}, identifiant ${story.shortId}`;

  const interactiveProps = interactive
    ? {
        role: "button" as const,
        tabIndex: 0,
        "aria-pressed": isSelected,
        "aria-label": ariaLabel,
        onClick: handleClick,
        onKeyDown: handleKeyDown,
      }
    : {};

  return (
    <SurfacePanel elevation={1} as="article" className="device-story-card">
      <div className={focusableClass} {...interactiveProps}>
        {isSelected ? (
          <span className="device-story-card__marker" aria-hidden="true">
            ✓
          </span>
        ) : null}
        <div className="device-story-card__artwork" aria-hidden="true">
          {coverUrl ? (
            <img
              className="device-story-card__cover"
              src={coverUrl}
              alt=""
              aria-hidden="true"
            />
          ) : (
            <span className="device-story-card__placeholder">
              <Icon name="book" />
            </span>
          )}
          <span className="device-story-card__device-mark">
            <Icon name="device" />
          </span>
        </div>
        <h3 className="device-story-card__title">{displayTitle}</h3>
        <p className="device-story-card__id">
          <span className="device-story-card__id-label">
            Identifiant&nbsp;:
          </span>{" "}
          <code className="device-story-card__id-value">{story.shortId}</code>
        </p>
        <div className="device-story-card__flags">
          {provenance ? (
            <StateChip tone={provenance.tone} label={provenance.label} />
          ) : null}
          {story.alreadyImported ? (
            <StateChip tone="success" label="Dans ta bibliothèque" />
          ) : null}
          {story.hidden ? <StateChip tone="neutral" label="Masquée" /> : null}
          {!story.contentPresent ? (
            <StateChip tone="warning" label="Contenu incomplet" />
          ) : null}
        </div>
      </div>
    </SurfacePanel>
  );
}

function normalizeSearch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

function countLabel(
  count: number,
  shownCount: number,
  selectedCount: number,
): string {
  const countText =
    shownCount === count ? `${count}` : `${shownCount} sur ${count}`;
  const base = `${countText} histoire${count > 1 ? "s" : ""} sur l'appareil`;
  if (selectedCount === 0) return base;
  const selectedClause =
    selectedCount === 1
      ? " — 1 sélectionnée"
      : ` — ${selectedCount} sélectionnées`;
  return `${base}${selectedClause}`;
}
