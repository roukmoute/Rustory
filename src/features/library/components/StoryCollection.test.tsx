import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import {
  DEFAULT_LIBRARY_SORT,
} from "../../../shell/state/library-shell-store";
import type { LibrarySortKey } from "../hooks/use-library-collection";
import { StoryCollection } from "./StoryCollection";

const sampleStories = [
  { id: "s1", title: "Le soleil d'Éloi" },
  { id: "s2", title: "La lune des chats" },
  { id: "s3", title: "Étoile filante" },
];

interface HarnessProps {
  variant?: "library" | "drafts";
  stories?: typeof sampleStories;
  isLoading?: boolean;
  initialQuery?: string;
  initialSort?: LibrarySortKey;
  selectedStoryIds?: ReadonlySet<string>;
  onSelectStory?: (id: string, mode: "replace" | "toggle") => void;
  onSelectStories?: (ids: readonly string[], mode: "replace" | "add") => void;
  onClearSelection?: () => void;
  onDeleteSelection?: () => void;
  onOpenStory?: (id: string) => void;
  onCreateStoryRequest?: () => void;
  onImportArtifactRequest?: () => void;
  onImportRequest?: () => void;
  onCatalogRequest?: () => void;
  catalogCount?: number;
  isImportBusy?: boolean;
  onDeviceStoryIds?: ReadonlySet<string>;
  deviceStampLabel?: string;
}

/** Testing harness that owns query/sort state locally so existing
 *  user-event-driven assertions keep working against a controlled collection. */
function Harness(props: HarnessProps) {
  const [query, setQuery] = useState(props.initialQuery ?? "");
  const [sort, setSort] = useState<LibrarySortKey>(
    props.initialSort ?? DEFAULT_LIBRARY_SORT,
  );
  return (
    <StoryCollection
      variant={props.variant}
      stories={props.stories ?? sampleStories}
      isLoading={props.isLoading ?? false}
      query={query}
      sort={sort}
      onQueryChange={setQuery}
      onSortChange={setSort}
      onResetFilters={() => {
        setQuery("");
        setSort(DEFAULT_LIBRARY_SORT);
      }}
      selectedStoryIds={props.selectedStoryIds}
      onSelectStory={props.onSelectStory}
      onSelectStories={props.onSelectStories}
      onClearSelection={props.onClearSelection}
      onDeleteSelection={props.onDeleteSelection}
      onOpenStory={props.onOpenStory}
      onCreateStoryRequest={props.onCreateStoryRequest}
      onImportArtifactRequest={props.onImportArtifactRequest}
      onImportRequest={props.onImportRequest}
      onCatalogRequest={props.onCatalogRequest}
      catalogCount={props.catalogCount}
      isImportBusy={props.isImportBusy}
      onDeviceStoryIds={props.onDeviceStoryIds}
      deviceStampLabel={props.deviceStampLabel}
    />
  );
}

describe("<StoryCollection />", () => {
  it("renders all cards and announces the total count", () => {
    render(<Harness />);

    expect(
      screen.getByRole("heading", { name: /le soleil d'éloi/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: /la lune des chats/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: /étoile filante/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/^3 histoires$/)).toBeInTheDocument();
  });

  it("stamps only the stories listed as on the device, with the given label", () => {
    render(
      <Harness
        onDeviceStoryIds={new Set(["s2"])}
        deviceStampLabel="Sur la Lunii"
      />,
    );
    expect(
      screen.getByRole("button", { name: "La lune des chats, Sur la Lunii" }),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Sur la Lunii")).toHaveLength(1);
    expect(
      screen.getByRole("button", { name: "Le soleil d'Éloi" }),
    ).toBeInTheDocument();
  });

  it("filters by search query and narrows the counter to 'X sur Y'", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const search = screen.getByLabelText(/rechercher une histoire/i);
    await user.type(search, "soleil");

    expect(
      screen.getByRole("heading", { name: /le soleil d'éloi/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: /la lune des chats/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByText(/^1 sur 3$/)).toBeInTheDocument();
  });

  it("shows the filtered-empty state with a Réinitialiser les filtres button when a query matches nothing", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.type(
      screen.getByLabelText(/rechercher une histoire/i),
      "xyz-nope",
    );

    expect(
      screen.getByRole("heading", { name: /aucun résultat/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/^0 sur 3$/)).toBeInTheDocument();

    const reset = screen.getByRole("button", {
      name: /réinitialiser les filtres/i,
    });
    await user.click(reset);

    expect(
      screen.getByRole("heading", { name: /le soleil d'éloi/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/^3 histoires$/)).toBeInTheDocument();
  });

  it("shows the loaded-empty state with a disabled create CTA and its reason when the collection is really empty", () => {
    render(<Harness stories={[]} />);

    expect(
      screen.getByRole("heading", { name: "Par quoi veux-tu commencer ?" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Ta bibliothèque est vide");

    const create = screen.getByRole("button", {
      name: /créer une histoire/i,
    });
    expect(create).not.toBeDisabled();
    expect(create).toHaveAttribute("aria-disabled", "true");

    const reasonId = create.getAttribute("aria-describedby");
    expect(reasonId).toBeTruthy();
    const reason = document.getElementById(reasonId as string);
    expect(reason).toHaveTextContent(/création d'histoire indisponible/i);
  });

  it("shows the pending state with a progress indicator while loading", () => {
    render(<Harness stories={[]} isLoading={true} />);

    expect(screen.getByRole("progressbar")).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Par quoi veux-tu commencer ?" }),
    ).not.toBeInTheDocument();
  });

  it("sorts alphabetically ascending by default and descending when toggled", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const headingsAsc = screen
      .getAllByRole("heading", { level: 3 })
      .map((h) => h.textContent);
    expect(headingsAsc).toEqual([
      "Étoile filante",
      "La lune des chats",
      "Le soleil d'Éloi",
    ]);

    const select = screen.getByLabelText(/trier par/i);
    await user.selectOptions(select, "titre-desc");

    const headingsDesc = screen
      .getAllByRole("heading", { level: 3 })
      .map((h) => h.textContent);
    expect(headingsDesc).toEqual([
      "Le soleil d'Éloi",
      "La lune des chats",
      "Étoile filante",
    ]);
  });

  it("does not put aria-live on the counter (status regions announce enough; avoids double-announce on keystroke)", () => {
    render(<Harness />);
    const counter = screen.getByText(/^3 histoires$/);
    expect(counter).not.toHaveAttribute("aria-live");
  });

  it("switches to a list without losing the selected story or search", async () => {
    const user = userEvent.setup();
    render(<Harness initialQuery="soleil" selectedStoryIds={new Set(["s1"])} />);
    await user.click(screen.getByRole("button", { name: "Affichage en liste" }));
    expect(screen.getByRole("button", { name: "Affichage en liste" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Le soleil d'Éloi" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText(/rechercher une histoire/i)).toHaveValue("soleil");
    expect(screen.getByText("1 sur 3 — 1 sélectionnée")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Affichage en cartes" }));
    expect(screen.getByRole("button", { name: "Affichage en cartes" })).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps search, sort and both view controls reachable in keyboard order", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.tab();
    expect(screen.getByLabelText(/rechercher une histoire/i)).toHaveFocus();
    await user.tab();
    expect(screen.getByLabelText(/trier par/i)).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Affichage en cartes" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Affichage en liste" })).toHaveFocus();
  });

  it("resets both the query and the sort when Réinitialiser les filtres is pressed", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.selectOptions(
      screen.getByLabelText(/trier par/i),
      "titre-desc",
    );
    await user.type(
      screen.getByLabelText(/rechercher une histoire/i),
      "xyz-nope",
    );

    await user.click(
      screen.getByRole("button", { name: /réinitialiser les filtres/i }),
    );

    expect(screen.getByLabelText(/trier par/i)).toHaveValue("titre-asc");
    const headings = screen
      .getAllByRole("heading", { level: 3 })
      .map((h) => h.textContent);
    expect(headings).toEqual([
      "Étoile filante",
      "La lune des chats",
      "Le soleil d'Éloi",
    ]);
  });

  it("announces loaded-empty, filtered-empty and pending states as polite status regions", async () => {
    const user = userEvent.setup();

    const { rerender } = render(<Harness stories={[]} isLoading={true} />);
    const pending = screen.getAllByRole("status");
    expect(
      pending.some((node) => node.getAttribute("aria-live") === "polite"),
    ).toBe(true);

    rerender(<Harness stories={[]} isLoading={false} />);
    const emptyStatuses = screen.getAllByRole("status");
    expect(
      emptyStatuses.some((node) =>
        node.textContent?.includes("Ta bibliothèque est vide"),
      ),
    ).toBe(true);

    rerender(<Harness stories={sampleStories} isLoading={false} />);
    await user.type(
      screen.getByLabelText(/rechercher une histoire/i),
      "xyz-nope",
    );
    const filteredStatuses = screen.getAllByRole("status");
    expect(
      filteredStatuses.some((node) =>
        node.textContent?.includes("Aucun résultat"),
      ),
    ).toBe(true);
  });

  it("is controlled by props: initial query/sort are honored and change callbacks fire", async () => {
    const user = userEvent.setup();
    const onQueryChange = vi.fn();
    const onSortChange = vi.fn();
    render(
      <StoryCollection
        stories={sampleStories}
        isLoading={false}
        query="soleil"
        sort="titre-desc"
        onQueryChange={onQueryChange}
        onSortChange={onSortChange}
        onResetFilters={vi.fn()}
      />,
    );

    expect(screen.getByLabelText(/rechercher une histoire/i)).toHaveValue(
      "soleil",
    );
    expect(screen.getByLabelText(/trier par/i)).toHaveValue("titre-desc");
    // Only the filtered story renders.
    expect(
      screen.getByRole("heading", { name: /le soleil d'éloi/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: /la lune/i }),
    ).not.toBeInTheDocument();

    await user.type(screen.getByLabelText(/rechercher une histoire/i), "X");
    expect(onQueryChange).toHaveBeenCalled();

    await user.selectOptions(
      screen.getByLabelText(/trier par/i),
      "titre-asc",
    );
    expect(onSortChange).toHaveBeenCalledWith("titre-asc");
  });

  // --- Selection wiring ---

  it("renders a card as selected when its id is in selectedStoryIds", () => {
    render(<Harness selectedStoryIds={new Set(["s1"])} />);

    const selected = screen.getByRole("button", { name: /le soleil d'éloi/i });
    expect(selected).toHaveAttribute("aria-pressed", "true");
    const other = screen.getByRole("button", { name: /étoile filante/i });
    expect(other).toHaveAttribute("aria-pressed", "false");
  });

  it("click on a card calls onSelectStory with replace", async () => {
    const user = userEvent.setup();
    const onSelectStory = vi.fn();
    render(<Harness onSelectStory={onSelectStory} />);

    await user.click(screen.getByRole("button", { name: /la lune des chats/i }));
    expect(onSelectStory).toHaveBeenCalledWith("s2", "replace");
  });

  it("Ctrl+click on a card calls onSelectStory with toggle", async () => {
    const user = userEvent.setup();
    const onSelectStory = vi.fn();
    render(
      <Harness
        selectedStoryIds={new Set(["s1"])}
        onSelectStory={onSelectStory}
      />,
    );

    await user.keyboard("{Control>}");
    await user.click(
      screen.getByRole("button", { name: /la lune des chats/i }),
    );
    await user.keyboard("{/Control}");
    expect(onSelectStory).toHaveBeenCalledWith("s2", "toggle");
  });

  // ----- The gestures of a file manager -----
  //
  // Shown by title: Étoile filante (s3), La lune des chats (s2), Le soleil
  // d'Éloi (s1).

  const card = (name: RegExp) => screen.getByRole("button", { name });

  it("Shift+click selects every story from the last one picked to this one, in the order shown", () => {
    const onSelectStory = vi.fn();
    const onSelectStories = vi.fn();
    render(
      <Harness onSelectStory={onSelectStory} onSelectStories={onSelectStories} />,
    );
    fireEvent.click(card(/étoile filante/i));
    expect(onSelectStory).toHaveBeenLastCalledWith("s3", "replace");
    fireEvent.click(card(/le soleil d'éloi/i), { shiftKey: true });
    expect(onSelectStories).toHaveBeenLastCalledWith(
      ["s3", "s2", "s1"],
      "replace",
    );
    // The range is drawn again from the same place, whichever way.
    fireEvent.click(card(/la lune des chats/i), { shiftKey: true });
    expect(onSelectStories).toHaveBeenLastCalledWith(["s3", "s2"], "replace");
    expect(onSelectStory).toHaveBeenCalledTimes(1);
  });

  it("Alt+click selects the same range, for those who reach for that key", () => {
    const onSelectStories = vi.fn();
    render(<Harness onSelectStory={vi.fn()} onSelectStories={onSelectStories} />);
    fireEvent.click(card(/le soleil d'éloi/i));
    fireEvent.click(card(/étoile filante/i), { altKey: true });
    expect(onSelectStories).toHaveBeenLastCalledWith(
      ["s3", "s2", "s1"],
      "replace",
    );
  });

  it("Ctrl+Shift+click adds the range to what is selected", () => {
    const onSelectStories = vi.fn();
    render(<Harness onSelectStory={vi.fn()} onSelectStories={onSelectStories} />);
    fireEvent.click(card(/la lune des chats/i), { ctrlKey: true });
    fireEvent.click(card(/le soleil d'éloi/i), { ctrlKey: true, shiftKey: true });
    expect(onSelectStories).toHaveBeenLastCalledWith(["s2", "s1"], "add");
  });

  it("draws a range only over what a search still shows", async () => {
    const user = userEvent.setup();
    const onSelectStories = vi.fn();
    render(
      <Harness
        stories={[
          ...sampleStories,
          { id: "s4", title: "La mer des lunes" },
        ]}
        onSelectStory={vi.fn()}
        onSelectStories={onSelectStories}
      />,
    );
    // Shown: Étoile filante, La lune des chats, La mer des lunes, Le soleil.
    fireEvent.click(card(/étoile filante/i));
    await user.type(screen.getByRole("searchbox"), "l");
    // "Étoile filante" and the three others all hold an "l"; narrow further.
    await user.clear(screen.getByRole("searchbox"));
    await user.type(screen.getByRole("searchbox"), "lune");
    // Shown now: La lune des chats, La mer des lunes — the anchor is hidden.
    fireEvent.click(card(/la mer des lunes/i), { shiftKey: true });
    expect(onSelectStories).toHaveBeenLastCalledWith(["s4"], "replace");
    fireEvent.click(card(/la lune des chats/i), { shiftKey: true });
    expect(onSelectStories).toHaveBeenLastCalledWith(["s2", "s4"], "replace");
  });

  it("Ctrl+A selects every story shown, and only those", async () => {
    const user = userEvent.setup();
    const onSelectStories = vi.fn();
    render(<Harness onSelectStory={vi.fn()} onSelectStories={onSelectStories} />);
    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    expect(onSelectStories).toHaveBeenLastCalledWith(
      ["s3", "s2", "s1"],
      "replace",
    );
    await user.type(screen.getByRole("searchbox"), "lune");
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    expect(onSelectStories).toHaveBeenLastCalledWith(["s2"], "replace");
  });

  it("leaves Ctrl+A to the search field while the user types in it", async () => {
    const user = userEvent.setup();
    const onSelectStories = vi.fn();
    render(<Harness onSelectStory={vi.fn()} onSelectStories={onSelectStories} />);
    const search = screen.getByRole("searchbox");
    await user.type(search, "lune");
    fireEvent.keyDown(search, { key: "a", ctrlKey: true });
    expect(onSelectStories).not.toHaveBeenCalled();
  });

  it("Escape empties the selection, and does nothing without one", () => {
    const onClearSelection = vi.fn();
    const { rerender } = render(
      <Harness onSelectStory={vi.fn()} onClearSelection={onClearSelection} />,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClearSelection).not.toHaveBeenCalled();
    rerender(
      <Harness
        selectedStoryIds={new Set(["s1", "s2"])}
        onSelectStory={vi.fn()}
        onClearSelection={onClearSelection}
      />,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClearSelection).toHaveBeenCalledTimes(1);
  });

  it("selects nothing on Ctrl+A while the stories are still loading", () => {
    const onSelectStories = vi.fn();
    render(
      <Harness
        isLoading
        onSelectStory={vi.fn()}
        onSelectStories={onSelectStories}
      />,
    );
    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    expect(onSelectStories).not.toHaveBeenCalled();
  });

  it("says in its help how several stories are selected", () => {
    render(<Harness />);
    const help = screen
      .getByText("Sélectionner plusieurs histoires")
      .closest("details")!;
    expect(help).toHaveTextContent(
      "Maj+clic (ou Alt+clic) pour sélectionner toutes les histoires entre deux clics.",
    );
    expect(help).toHaveTextContent(
      "Ctrl+A pour sélectionner toutes les histoires affichées, Échap pour tout désélectionner.",
    );
  });

  it("takes the focus from card to card with the arrows, and selects the card reached", () => {
    const onSelectStory = vi.fn();
    render(<Harness onSelectStory={onSelectStory} />);
    card(/étoile filante/i).focus();
    fireEvent.keyDown(card(/étoile filante/i), { key: "ArrowRight" });
    expect(card(/la lune des chats/i)).toHaveFocus();
    expect(onSelectStory).toHaveBeenLastCalledWith("s2", "replace");
    fireEvent.keyDown(card(/la lune des chats/i), { key: "End" });
    expect(card(/le soleil d'éloi/i)).toHaveFocus();
    expect(onSelectStory).toHaveBeenLastCalledWith("s1", "replace");
    fireEvent.keyDown(card(/le soleil d'éloi/i), { key: "ArrowLeft" });
    expect(card(/la lune des chats/i)).toHaveFocus();
    expect(onSelectStory).toHaveBeenCalledTimes(3);
  });

  it("extends the selection with Shift and an arrow, moves alone with Ctrl", () => {
    const onSelectStory = vi.fn();
    const onSelectStories = vi.fn();
    render(
      <Harness onSelectStory={onSelectStory} onSelectStories={onSelectStories} />,
    );
    fireEvent.click(card(/étoile filante/i));
    card(/étoile filante/i).focus();
    fireEvent.keyDown(card(/étoile filante/i), {
      key: "ArrowRight",
      shiftKey: true,
    });
    expect(onSelectStories).toHaveBeenLastCalledWith(["s3", "s2"], "replace");
    fireEvent.keyDown(card(/la lune des chats/i), {
      key: "ArrowRight",
      shiftKey: true,
    });
    expect(onSelectStories).toHaveBeenLastCalledWith(
      ["s3", "s2", "s1"],
      "replace",
    );
    fireEvent.keyDown(card(/le soleil d'éloi/i), {
      key: "Home",
      ctrlKey: true,
    });
    expect(card(/étoile filante/i)).toHaveFocus();
    // One click, two ranges: the Ctrl move selected nothing.
    expect(onSelectStory).toHaveBeenCalledTimes(1);
    expect(onSelectStories).toHaveBeenCalledTimes(2);
  });

  it("follows with the arrows only what a search still shows", async () => {
    const user = userEvent.setup();
    const onSelectStory = vi.fn();
    render(
      <Harness
        stories={[...sampleStories, { id: "s4", title: "La mer des lunes" }]}
        onSelectStory={onSelectStory}
      />,
    );
    await user.type(screen.getByRole("searchbox"), "lune");
    // Shown now: La lune des chats, La mer des lunes.
    card(/la lune des chats/i).focus();
    fireEvent.keyDown(card(/la lune des chats/i), { key: "End" });
    expect(card(/la mer des lunes/i)).toHaveFocus();
    expect(onSelectStory).toHaveBeenLastCalledWith("s4", "replace");
  });

  it("leaves the arrows of the search field and of the sort to them", async () => {
    const user = userEvent.setup();
    const onSelectStory = vi.fn();
    render(<Harness onSelectStory={onSelectStory} />);
    const search = screen.getByRole("searchbox");
    await user.type(search, "e");
    expect(fireEvent.keyDown(search, { key: "ArrowLeft" })).toBe(true);
    expect(fireEvent.keyDown(search, { key: "Home" })).toBe(true);
    expect(search).toHaveFocus();
    expect(onSelectStory).not.toHaveBeenCalled();
  });

  it("asks to delete the selection on Delete, and only where there is one", async () => {
    const user = userEvent.setup();
    const onDeleteSelection = vi.fn();
    const { rerender } = render(
      <Harness onSelectStory={vi.fn()} onDeleteSelection={onDeleteSelection} />,
    );
    fireEvent.keyDown(window, { key: "Delete" });
    expect(onDeleteSelection).not.toHaveBeenCalled();
    rerender(
      <Harness
        selectedStoryIds={new Set(["s1", "s2"])}
        onSelectStory={vi.fn()}
        onDeleteSelection={onDeleteSelection}
      />,
    );
    // In the search field the key deletes a letter, never a story.
    const search = screen.getByRole("searchbox");
    await user.type(search, "lune");
    fireEvent.keyDown(search, { key: "Delete" });
    expect(onDeleteSelection).not.toHaveBeenCalled();
    search.blur();
    fireEvent.keyDown(window, { key: "Delete" });
    expect(onDeleteSelection).toHaveBeenCalledTimes(1);
  });

  it("says in its help what the arrows do, and Delete only where it deletes", () => {
    const { rerender } = render(<Harness />);
    const help = (): HTMLElement =>
      screen.getByText("Sélectionner plusieurs histoires").closest("details")!;
    expect(help()).toHaveTextContent(
      "Au clavier, les flèches passent d'une histoire à l'autre et la sélectionnent. Maj+flèche étend la sélection, Ctrl+flèche se déplace sans la changer.",
    );
    expect(help()).not.toHaveTextContent("Suppr");
    rerender(<Harness onDeleteSelection={vi.fn()} />);
    expect(help()).toHaveTextContent(
      "Suppr supprime la sélection, après confirmation.",
    );
  });

  it("double-click on a card calls onOpenStory", async () => {
    const user = userEvent.setup();
    const onOpenStory = vi.fn();
    render(<Harness onOpenStory={onOpenStory} />);

    await user.dblClick(
      screen.getByRole("button", { name: /étoile filante/i }),
    );
    expect(onOpenStory).toHaveBeenCalledWith("s3");
  });

  it("counter appends '— X sélectionnée(s)' when the selection is non-empty", () => {
    const { rerender } = render(<Harness selectedStoryIds={new Set(["s1"])} />);
    expect(
      screen.getByText(/^3 histoires — 1 sélectionnée$/),
    ).toBeInTheDocument();

    rerender(<Harness selectedStoryIds={new Set(["s1", "s2"])} />);
    expect(
      screen.getByText(/^3 histoires — 2 sélectionnées$/),
    ).toBeInTheDocument();
  });

  it("counter shows 'X sur Y' without selected-clause when selection is empty", async () => {
    const user = userEvent.setup();
    render(<Harness selectedStoryIds={new Set()} />);

    await user.type(
      screen.getByLabelText(/rechercher une histoire/i),
      "soleil",
    );

    expect(screen.getByText(/^1 sur 3$/)).toBeInTheDocument();
    expect(screen.queryByText(/sélectionnée/)).not.toBeInTheDocument();
  });

  it("filtered-empty counter keeps the '— X sélectionnée(s)' clause so the selection stays visible", async () => {
    const user = userEvent.setup();
    render(<Harness selectedStoryIds={new Set(["s1"])} />);

    await user.type(
      screen.getByLabelText(/rechercher une histoire/i),
      "xyz-nope",
    );

    expect(
      screen.getByText(/^0 sur 3 — 1 sélectionnée$/),
    ).toBeInTheDocument();
  });

  // --- Create story CTA wiring ---

  it("does not render the header Créer CTA when no handler is provided", () => {
    render(<Harness />);
    // In loaded state, only the filter placeholder button and the story
    // cards are focusable — no Créer CTA appears.
    const createButtons = screen
      .queryAllByRole("button", { name: /créer une histoire/i });
    expect(createButtons).toHaveLength(0);
  });

  it("renders a header Créer CTA that calls onCreateStoryRequest", async () => {
    const user = userEvent.setup();
    const onCreateStoryRequest = vi.fn();
    render(<Harness onCreateStoryRequest={onCreateStoryRequest} />);

    const create = screen.getByRole("button", {
      name: /créer une histoire/i,
    });
    await user.click(create);
    expect(onCreateStoryRequest).toHaveBeenCalledTimes(1);
  });

  it("promotes the empty-state Créer CTA to active (no disabled reason) when a handler is provided", async () => {
    const user = userEvent.setup();
    const onCreateStoryRequest = vi.fn();
    render(
      <Harness stories={[]} onCreateStoryRequest={onCreateStoryRequest} />,
    );

    // The welcome screen has one clear creation entry, in its dedicated card.
    const creates = screen.getAllByRole("button", {
      name: /créer une histoire/i,
    });
    expect(creates).toHaveLength(1);
    for (const btn of creates) {
      expect(btn).not.toHaveAttribute("aria-disabled", "true");
    }
    expect(
      screen.queryByText(/création d'histoire indisponible/i),
    ).not.toBeInTheDocument();

    await user.click(creates[0]);
    expect(onCreateStoryRequest).toHaveBeenCalledTimes(1);
  });

  it("offers an 'Importer une histoire' CTA that fires the request", async () => {
    const user = userEvent.setup();
    const onImportArtifactRequest = vi.fn();
    render(<Harness onImportArtifactRequest={onImportArtifactRequest} />);
    const button = screen.getByRole("button", {
      name: "Importer une histoire",
    });
    await user.click(button);
    expect(onImportArtifactRequest).toHaveBeenCalledTimes(1);
  });

  it("disables the import CTA while an import is in flight", () => {
    render(
      <Harness onImportArtifactRequest={vi.fn()} isImportBusy={true} />,
    );
    const button = screen.getByRole("button", {
      name: "Importer une histoire",
    });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
  });

  it("hides the import CTA when no handler is provided", () => {
    render(<Harness />);
    expect(
      screen.queryByRole("button", { name: "Importer une histoire" }),
    ).not.toBeInTheDocument();
  });

  it("offers three real starting actions with the known catalogue metadata count", async () => {
    const user = userEvent.setup();
    const onCatalogRequest = vi.fn();
    const onImportArtifactRequest = vi.fn();
    const onCreateStoryRequest = vi.fn();
    render(
      <Harness
        stories={[]}
        onCatalogRequest={onCatalogRequest}
        catalogCount={42}
        onImportArtifactRequest={onImportArtifactRequest}
        onCreateStoryRequest={onCreateStoryRequest}
      />,
    );

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Par quoi veux-tu commencer ?",
    );
    expect(screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual([
      "Catalogue officiel", "Importer", "Écrire la mienne",
    ]);
    expect(screen.getByText("42 titres référencés")).toBeInTheDocument();
    expect(screen.getByText("Retrouve les titres et les images des histoires officielles.")).toBeInTheDocument();
    expect(screen.getByText("Ajoute une histoire depuis un fichier .rustory.")).toBeInTheDocument();
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Voir le catalogue" }));
    await user.click(screen.getByRole("button", { name: "Importer une histoire" }));
    await user.click(screen.getByRole("button", { name: "Créer une histoire" }));
    expect(onCatalogRequest).toHaveBeenCalledTimes(1);
    expect(onImportArtifactRequest).toHaveBeenCalledTimes(1);
    expect(onCreateStoryRequest).toHaveBeenCalledTimes(1);
  });

  it("does not invent a catalogue count or claim that its metadata is playable content", () => {
    const { rerender } = render(<Harness stories={[]} onCatalogRequest={vi.fn()} />);
    expect(screen.queryByText(/titres? référencés?/)).not.toBeInTheDocument();
    expect(screen.queryByText(/587|prêtes? à écouter/i)).not.toBeInTheDocument();
    rerender(<Harness stories={[]} onCatalogRequest={vi.fn()} catalogCount={0} />);
    expect(screen.getByText("0 titres référencés")).toBeInTheDocument();
  });

  it("uses the broader import chooser when supplied and keeps the busy gate on the welcome card", async () => {
    const user = userEvent.setup();
    const onImportRequest = vi.fn();
    const onImportArtifactRequest = vi.fn();
    const { rerender } = render(
      <Harness stories={[]} onImportRequest={onImportRequest} onImportArtifactRequest={onImportArtifactRequest} />,
    );
    expect(screen.getByText("Depuis un fichier, un dossier ou un lien.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Importer une histoire" }));
    expect(onImportRequest).toHaveBeenCalledTimes(1);
    expect(onImportArtifactRequest).not.toHaveBeenCalled();

    rerender(<Harness stories={[]} onImportRequest={onImportRequest} isImportBusy />);
    const button = screen.getByRole("button", { name: "Importer une histoire" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    await user.click(button);
    expect(onImportRequest).toHaveBeenCalledTimes(1);
  });

  it("shows local drafts with a direct writing action and no invented modification dates", async () => {
    const user = userEvent.setup();
    const onOpenStory = vi.fn();
    const onSelectStory = vi.fn();
    render(<Harness variant="drafts" onOpenStory={onOpenStory} onSelectStory={onSelectStory} />);

    expect(screen.getByRole("heading", { level: 1, name: "Mes brouillons" })).toBeInTheDocument();
    expect(screen.getByText("Tes histoires créées ici, à retrouver pour continuer à écrire.")).toBeInTheDocument();
    expect(screen.getByText("3 brouillons · enregistrés sur cet ordinateur")).toBeInTheDocument();
    expect(screen.queryByText(/modifié|hier|aujourd'hui/i)).not.toBeInTheDocument();
    const draft = screen.getByRole("button", { name: "Le soleil d'Éloi" }).closest("article");
    expect(draft).not.toBeNull();
    await user.click(within(draft!).getByRole("button", { name: "Continuer à écrire" }));
    expect(onOpenStory).toHaveBeenCalledWith("s1");
    expect(onSelectStory).not.toHaveBeenCalled();
  });

  it("keeps drafts searchable and sortable in either view with the selected count visible", async () => {
    const user = userEvent.setup();
    render(<Harness variant="drafts" selectedStoryIds={new Set(["s1"])} />);
    await user.selectOptions(screen.getByRole("combobox", { name: "Trier par" }), "titre-desc");
    expect(screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent)).toEqual([
      "Le soleil d'Éloi", "La lune des chats", "Étoile filante",
    ]);
    await user.type(screen.getByRole("searchbox", { name: "Rechercher une histoire" }), "soleil");
    await user.click(screen.getByRole("button", { name: "Affichage en liste" }));
    expect(screen.getByRole("button", { name: "Affichage en liste" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Le soleil d'Éloi" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("1 sur 3 brouillons · enregistrés sur cet ordinateur — 1 sélectionné")).toBeInTheDocument();
    await user.clear(screen.getByRole("searchbox"));
    await user.type(screen.getByRole("searchbox"), "aucune correspondance");
    await user.click(screen.getByRole("button", { name: "Réinitialiser les filtres" }));
    expect(screen.getByRole("combobox", { name: "Trier par" })).toHaveValue("titre-asc");
    expect(screen.getAllByRole("button", { name: "Continuer à écrire" })).toHaveLength(3);
  });

  it("gives empty drafts a creation action without library import or catalogue choices", async () => {
    const user = userEvent.setup();
    const onCreateStoryRequest = vi.fn();
    render(
      <Harness variant="drafts" stories={[]} onCreateStoryRequest={onCreateStoryRequest} onImportArtifactRequest={vi.fn()} onCatalogRequest={vi.fn()} />,
    );
    expect(screen.getByRole("heading", { level: 1, name: "Mes brouillons" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Aucun brouillon pour l'instant" })).toBeInTheDocument();
    expect(screen.getByText("0 brouillons · enregistrés sur cet ordinateur")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Importer une histoire" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Voir le catalogue" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Créer une histoire" }));
    expect(onCreateStoryRequest).toHaveBeenCalledTimes(1);
  });
});
