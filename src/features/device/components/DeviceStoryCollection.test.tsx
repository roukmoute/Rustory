import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

// Covers are resolved from the LOCAL cache via a Tauri command; mock the hook
// so the component test stays offline and deterministic. Honors `hasCover`
// so a pack without a cached cover renders no image.
vi.mock("../hooks/use-pack-cover", () => ({
  usePackCover: (_uuid: string, hasCover: boolean) =>
    hasCover ? "data:image/png;base64,COVER" : null,
}));

import { DeviceStoryCollection } from "./DeviceStoryCollection";
import type { DeviceLibraryState } from "../hooks/use-device-library";
import type { DeviceStoryDto } from "../../../shared/ipc-contracts/device-library";

/** Build a device story with unrecognized-by-default recognition fields, so
 *  each test only states the facts it cares about. */
function makeStory(overrides: Partial<DeviceStoryDto> = {}): DeviceStoryDto {
  return {
    uuid: "u1",
    shortId: "0000ABCD",
    hidden: false,
    contentPresent: true,
    alreadyImported: false,
    upToDate: false,
    title: null,
    titleSource: null,
    thumbnail: null,
    ...overrides,
  };
}

function renderState(
  state: DeviceLibraryState,
  extra: {
    isRefreshing?: boolean;
    deviceLabel?: string;
    onRetry?: () => void;
  } = {},
) {
  return render(
    <DeviceStoryCollection
      state={state}
      isRefreshing={extra.isRefreshing ?? false}
      deviceLabel={extra.deviceLabel}
      onRetry={extra.onRetry ?? (() => {})}
    />,
  );
}

describe("<DeviceStoryCollection />", () => {
  it("renders nothing in the idle state (no readable device)", () => {
    const { container } = renderState({ kind: "idle" });
    expect(container).toBeEmptyDOMElement();
  });

  it("shows a calm in-context progress while loading", () => {
    renderState({ kind: "loading" });
    const region = screen.getByRole("region", {
      name: /bibliothèque de l'appareil/i,
    });
    expect(
      within(region).getByRole("progressbar", {
        name: /lecture de la bibliothèque de l'appareil/i,
      }),
    ).toBeInTheDocument();
  });

  it("lists device stories distinctly, with provenance and opaque identifiers", () => {
    renderState(
      {
        kind: "ready",
        deviceIdentifier: "0123456789abcdef0123456789abcdef",
        stories: [
          makeStory({ uuid: "u1", shortId: "0000ABCD" }),
          makeStory({ uuid: "u2", shortId: "0000BEEF", hidden: true }),
          makeStory({ uuid: "u3", shortId: "0000F00D", contentPresent: false }),
        ],
      },
      { deviceLabel: "Lunii V3" },
    );

    const region = screen.getByRole("region", {
      name: /bibliothèque de l'appareil/i,
    });
    // Provenance is explicit in the section heading + chip.
    expect(
      within(region).getByRole("heading", {
        name: /histoires sur l'appareil — lunii v3/i,
      }),
    ).toBeInTheDocument();
    expect(
      within(region).getAllByText(/sur l'appareil/i).length,
    ).toBeGreaterThan(0);

    // Unrecognized packs keep the opaque "non reconnue" label + identifier.
    expect(within(region).getAllByText(/histoire non reconnue/i)).toHaveLength(
      3,
    );
    expect(within(region).getByText("0000ABCD")).toBeInTheDocument();
    expect(within(region).getByText("0000BEEF")).toBeInTheDocument();

    // Per-entry flags.
    expect(within(region).getByText(/masquée/i)).toBeInTheDocument();
    expect(within(region).getByText(/contenu incomplet/i)).toBeInTheDocument();
  });

  it("shows the real title + provenance chip for recognized packs (AC1)", () => {
    renderState({
      kind: "ready",
      deviceIdentifier: "0123456789abcdef0123456789abcdef",
      stories: [
        makeStory({
          uuid: "u-off",
          shortId: "0000OFFI",
          title: "Suzanne et Gaston",
          titleSource: "official",
        }),
        makeStory({
          uuid: "u-usr",
          shortId: "0000USER",
          title: "Mon histoire",
          titleSource: "user",
        }),
        makeStory({
          uuid: "u-unk",
          shortId: "0000UNKN",
        }),
      ],
    });
    const region = screen.getByRole("region", {
      name: /bibliothèque de l'appareil/i,
    });
    // Real titles surface; the unknown one stays "non reconnue".
    expect(within(region).getByText("Suzanne et Gaston")).toBeInTheDocument();
    expect(within(region).getByText("Mon histoire")).toBeInTheDocument();
    expect(within(region).getAllByText(/histoire non reconnue/i)).toHaveLength(
      1,
    );
    // Provenance is shown honestly and distinctly — official vs saisi.
    expect(within(region).getByText("Titre officiel")).toBeInTheDocument();
    expect(within(region).getByText("Titre saisi")).toBeInTheDocument();
  });

  it("renders the cached cover for a recognized pack that has one", () => {
    const { container } = renderState({
      kind: "ready",
      deviceIdentifier: "0123456789abcdef0123456789abcdef",
      stories: [
        makeStory({
          uuid: "u-cover",
          shortId: "0000COVR",
          title: "Avec couverture",
          titleSource: "official",
          thumbnail: "u-cover.png",
        }),
        makeStory({ uuid: "u-none", shortId: "0000NONE" }),
      ],
    });
    const covers = container.querySelectorAll<HTMLImageElement>(
      ".device-story-card__cover",
    );
    // Exactly the pack with a thumbnail gets a cover, served as a data: URL.
    expect(covers).toHaveLength(1);
    expect(covers[0].src).toContain("data:image/png;base64,COVER");
  });

  it("renders FLAM inventory entries with the same badges as Lunii ones (family-neutral DTO)", () => {
    // Real FLAM wire shapes: full lowercase story UUIDs from the text
    // index, uppercase 8-hex tails. The chips derive from the SAME
    // neutral flags — no family-conditional rendering exists.
    renderState(
      {
        kind: "ready",
        deviceIdentifier: "fedcba9876543210fedcba9876543210",
        stories: [
          makeStory({
            uuid: "12345678-9abc-def0-1122-334455667788",
            shortId: "55667788",
            hidden: true,
          }),
          makeStory({
            uuid: "aaaaaaaa-bbbb-cccc-dddd-eeeeffff0000",
            shortId: "FFFF0000",
            contentPresent: false,
          }),
          makeStory({
            uuid: "bbbbbbbb-cccc-dddd-eeee-ffff00001111",
            shortId: "00001111",
            alreadyImported: true,
          }),
        ],
      },
      { deviceLabel: "FLAM" },
    );
    expect(
      screen.getByRole("heading", { name: /histoires sur l'appareil — flam/i }),
    ).toBeInTheDocument();
    expect(screen.getByText("Masquée")).toBeInTheDocument();
    expect(screen.getByText("Contenu incomplet")).toBeInTheDocument();
    expect(screen.getByText("Dans ta bibliothèque")).toBeInTheDocument();
  });

  it("hints the empty device with the family-neutral copy (never a Lunii-only wording)", () => {
    renderState(
      {
        kind: "ready",
        deviceIdentifier: "fedcba9876543210fedcba9876543210",
        stories: [],
      },
      { deviceLabel: "FLAM" },
    );
    expect(
      screen.getByText(
        /l'appareil connecté ne contient aucune histoire lisible\./i,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/la lunii connectée/i)).toBeNull();
  });

  it("distinguishes the empty device from the not-yet-loaded state", () => {
    renderState({
      kind: "ready",
      deviceIdentifier: "0123456789abcdef0123456789abcdef",
      stories: [],
    });
    expect(
      screen.getByRole("heading", { name: /aucune histoire sur l'appareil/i }),
    ).toBeInTheDocument();
    // Empty is NOT a loading state — no progress bar.
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("surfaces a recoverable error in context (never a toast) and retries", async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    renderState(
      {
        kind: "error",
        error: {
          code: "DEVICE_SCAN_FAILED",
          message: "Lecture de la bibliothèque appareil indisponible.",
          userAction: "Vérifie la connexion de la Lunii puis réessaie.",
          details: null,
        },
      },
      { onRetry },
    );

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(/bibliothèque de l'appareil indisponible/i);
    expect(alert).toHaveTextContent(/vérifie la connexion de la lunii/i);

    await user.click(screen.getByRole("button", { name: /réessayer/i }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("shows an actualisation hint instead of the count during a refresh", () => {
    renderState(
      {
        kind: "ready",
        deviceIdentifier: "0123456789abcdef0123456789abcdef",
        stories: [makeStory({ uuid: "u1", shortId: "0000ABCD" })],
      },
      { isRefreshing: true },
    );
    expect(screen.getByText(/actualisation/i)).toBeInTheDocument();
  });

  // --- Selection for inspection (AC1, AC3) ---

  const readyTwo: DeviceLibraryState = {
    kind: "ready",
    deviceIdentifier: "0123456789abcdef0123456789abcdef",
    stories: [
      makeStory({ uuid: "u1", shortId: "0000ABCD" }),
      makeStory({ uuid: "u2", shortId: "0000BEEF" }),
    ],
  };

  it("entries stay static (no button role) when no selection handler is wired", () => {
    renderState(readyTwo);
    // Listing-only mode preserves the pre-inspection behavior.
    for (const card of screen.getAllByRole("article")) {
      expect(within(card).queryByRole("button")).not.toBeInTheDocument();
    }
    expect(screen.getByText("0000ABCD")).toBeInTheDocument();
  });

  it("a wired card is a role=button focus stop and clicking it reports the uuid", async () => {
    const user = userEvent.setup();
    const onSelectStory = vi.fn();
    render(
      <DeviceStoryCollection
        state={readyTwo}
        isRefreshing={false}
        selectedUuids={new Set()}
        onSelectStory={onSelectStory}
        onRetry={() => {}}
      />,
    );
    const first = screen.getByRole("button", {
      name: /identifiant 0000abcd/i,
    });
    expect(first).toHaveAttribute("aria-pressed", "false");
    await user.click(first);
    // Plain click on an unselected card selects exactly this one.
    expect(onSelectStory).toHaveBeenCalledWith("u1", "replace");
  });

  it("reflects the selected uuid with aria-pressed and a visible non-color marker", () => {
    render(
      <DeviceStoryCollection
        state={readyTwo}
        isRefreshing={false}
        selectedUuids={new Set(["u2"])}
        onSelectStory={() => {}}
        onRetry={() => {}}
      />,
    );
    const selected = screen.getByRole("button", {
      name: /identifiant 0000beef/i,
    });
    expect(selected).toHaveAttribute("aria-pressed", "true");
    expect(within(selected).getByText("✓")).toBeInTheDocument();
    const other = screen.getByRole("button", {
      name: /identifiant 0000abcd/i,
    });
    expect(other).toHaveAttribute("aria-pressed", "false");
  });

  it("Ctrl+click toggles a card into a multi-selection", async () => {
    const user = userEvent.setup();
    const onSelectStory = vi.fn();
    render(
      <DeviceStoryCollection
        state={readyTwo}
        isRefreshing={false}
        selectedUuids={new Set(["u1"])}
        onSelectStory={onSelectStory}
        onRetry={() => {}}
      />,
    );
    await user.keyboard("{Control>}");
    await user.click(
      screen.getByRole("button", { name: /identifiant 0000beef/i }),
    );
    await user.keyboard("{/Control}");
    expect(onSelectStory).toHaveBeenCalledWith("u2", "toggle");
  });

  it("marks every selected card of a multi-selection as pressed", () => {
    render(
      <DeviceStoryCollection
        state={readyTwo}
        isRefreshing={false}
        selectedUuids={new Set(["u1", "u2"])}
        onSelectStory={() => {}}
        onRetry={() => {}}
      />,
    );
    expect(
      screen.getByRole("button", { name: /identifiant 0000abcd/i }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("button", { name: /identifiant 0000beef/i }),
    ).toHaveAttribute("aria-pressed", "true");
    // The counter announces how many are selected.
    expect(screen.getByText(/2 sélectionnées/i)).toBeInTheDocument();
  });

  it("shows the multi-selection hint only when a selection handler is wired", () => {
    const { rerender } = render(
      <DeviceStoryCollection
        state={readyTwo}
        isRefreshing={false}
        onRetry={() => {}}
      />,
    );
    expect(
      screen.queryByText(/pour en ajouter ou en retirer une/i),
    ).not.toBeInTheDocument();
    rerender(
      <DeviceStoryCollection
        state={readyTwo}
        isRefreshing={false}
        selectedUuids={new Set()}
        onSelectStory={() => {}}
        onRetry={() => {}}
      />,
    );
    // Every gesture of a file manager is said where several are selected.
    const hint = screen.getByText(/pour en ajouter ou en retirer une/i);
    expect(hint).toHaveTextContent(
      "Maj+clic (ou Alt+clic) pour sélectionner toutes les histoires entre deux clics.",
    );
    expect(hint).toHaveTextContent(
      "Ctrl+A pour sélectionner toutes les histoires affichées, Échap pour tout désélectionner.",
    );
  });

  // ----- The gestures of a file manager -----

  const readyFive: DeviceLibraryState = {
    kind: "ready",
    deviceIdentifier: "0123456789abcdef0123456789abcdef",
    stories: [
      makeStory({ uuid: "u1", shortId: "0000AAAA", title: "Le renard" }),
      makeStory({ uuid: "u2", shortId: "0000BBBB", title: "La lune" }),
      makeStory({ uuid: "u3", shortId: "0000CCCC", title: "Le loup" }),
      makeStory({ uuid: "u4", shortId: "0000DDDD", title: "La mer" }),
      makeStory({ uuid: "u5", shortId: "0000EEEE", title: "Le renardeau" }),
    ],
  };

  function renderSelectable(
    extra: Partial<React.ComponentProps<typeof DeviceStoryCollection>> = {},
  ) {
    const onSelectStory = vi.fn();
    const onSelectStories = vi.fn();
    const onClearSelection = vi.fn();
    const view = render(
      <DeviceStoryCollection
        state={readyFive}
        isRefreshing={false}
        onRetry={() => {}}
        selectedUuids={new Set()}
        onSelectStory={onSelectStory}
        onSelectStories={onSelectStories}
        onClearSelection={onClearSelection}
        {...extra}
      />,
    );
    return { ...view, onSelectStory, onSelectStories, onClearSelection };
  }

  const cardOf = (shortId: string) =>
    screen.getByRole("button", { name: new RegExp(`identifiant ${shortId}`, "i") });

  it("Shift+click selects every story from the last one picked to this one, in the wheel's order", () => {
    const { onSelectStory, onSelectStories } = renderSelectable();
    fireEvent.click(cardOf("0000BBBB"));
    expect(onSelectStory).toHaveBeenLastCalledWith("u2", "replace");
    fireEvent.click(cardOf("0000DDDD"), { shiftKey: true });
    expect(onSelectStories).toHaveBeenLastCalledWith(
      ["u2", "u3", "u4"],
      "replace",
    );
    // Backwards from the same story.
    fireEvent.click(cardOf("0000AAAA"), { shiftKey: true });
    expect(onSelectStories).toHaveBeenLastCalledWith(["u1", "u2"], "replace");
    expect(onSelectStory).toHaveBeenCalledTimes(1);
  });

  it("Alt+click selects the same range, and Ctrl held with it adds the range", () => {
    const { onSelectStories } = renderSelectable();
    fireEvent.click(cardOf("0000AAAA"));
    fireEvent.click(cardOf("0000CCCC"), { altKey: true });
    expect(onSelectStories).toHaveBeenLastCalledWith(
      ["u1", "u2", "u3"],
      "replace",
    );
    fireEvent.click(cardOf("0000EEEE"), { ctrlKey: true });
    fireEvent.click(cardOf("0000DDDD"), { ctrlKey: true, shiftKey: true });
    expect(onSelectStories).toHaveBeenLastCalledWith(["u4", "u5"], "add");
  });

  it("Shift+Space selects the range from the keyboard", async () => {
    const user = userEvent.setup();
    const { onSelectStories } = renderSelectable();
    cardOf("0000AAAA").focus();
    await user.keyboard(" ");
    cardOf("0000CCCC").focus();
    await user.keyboard("{Shift>} {/Shift}");
    expect(onSelectStories).toHaveBeenLastCalledWith(
      ["u1", "u2", "u3"],
      "replace",
    );
  });

  it("draws a range, and selects everything, only over what a search still shows", async () => {
    const user = userEvent.setup();
    const { onSelectStories } = renderSelectable();
    await user.type(screen.getByRole("searchbox"), "renard");
    (document.activeElement as HTMLElement).blur();
    // Shown: Le renard (u1), Le renardeau (u5).
    fireEvent.click(cardOf("0000AAAA"));
    fireEvent.click(cardOf("0000EEEE"), { shiftKey: true });
    expect(onSelectStories).toHaveBeenLastCalledWith(["u1", "u5"], "replace");
    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    expect(onSelectStories).toHaveBeenLastCalledWith(["u1", "u5"], "replace");
  });

  it("Ctrl+A selects every story shown, and Escape empties the selection", () => {
    const { onSelectStories, onClearSelection, rerender } = renderSelectable();
    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    expect(onSelectStories).toHaveBeenLastCalledWith(
      ["u1", "u2", "u3", "u4", "u5"],
      "replace",
    );
    // Nothing selected yet: Escape has nothing to empty.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClearSelection).not.toHaveBeenCalled();
    rerender(
      <DeviceStoryCollection
        state={readyFive}
        isRefreshing={false}
        onRetry={() => {}}
        selectedUuids={new Set(["u1", "u2"])}
        onSelectStory={vi.fn()}
        onSelectStories={onSelectStories}
        onClearSelection={onClearSelection}
      />,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClearSelection).toHaveBeenCalledTimes(1);
  });

  it("takes the focus from story to story with the arrows, and selects the story reached", () => {
    const { onSelectStory, onSelectStories } = renderSelectable();
    cardOf("0000BBBB").focus();
    fireEvent.keyDown(cardOf("0000BBBB"), { key: "ArrowRight" });
    expect(cardOf("0000CCCC")).toHaveFocus();
    expect(onSelectStory).toHaveBeenLastCalledWith("u3", "replace");
    fireEvent.keyDown(cardOf("0000CCCC"), { key: "Home" });
    expect(cardOf("0000AAAA")).toHaveFocus();
    expect(onSelectStory).toHaveBeenLastCalledWith("u1", "replace");
    // With Shift the range runs from the story picked last.
    fireEvent.keyDown(cardOf("0000AAAA"), { key: "ArrowRight", shiftKey: true });
    expect(onSelectStories).toHaveBeenLastCalledWith(["u1", "u2"], "replace");
    // With Ctrl the focus moves and nothing more is selected.
    fireEvent.keyDown(cardOf("0000BBBB"), { key: "End", ctrlKey: true });
    expect(cardOf("0000EEEE")).toHaveFocus();
    expect(onSelectStory).toHaveBeenCalledTimes(2);
    expect(onSelectStories).toHaveBeenCalledTimes(1);
  });

  it("lets the focus run alone while an arrow is held, and selects where it stops or where it leaves the list", () => {
    const { onSelectStory } = renderSelectable();
    cardOf("0000AAAA").focus();
    fireEvent.keyDown(cardOf("0000AAAA"), { key: "ArrowRight" });
    fireEvent.keyDown(cardOf("0000BBBB"), { key: "ArrowRight", repeat: true });
    fireEvent.keyDown(cardOf("0000CCCC"), { key: "ArrowRight", repeat: true });
    expect(cardOf("0000DDDD")).toHaveFocus();
    expect(onSelectStory.mock.calls).toEqual([["u2", "replace"]]);
    fireEvent.keyUp(cardOf("0000DDDD"), { key: "ArrowRight" });
    expect(onSelectStory).toHaveBeenLastCalledWith("u4", "replace");

    // Held again, and the focus goes to the search before the key is up.
    fireEvent.keyDown(cardOf("0000DDDD"), { key: "ArrowRight", repeat: true });
    expect(onSelectStory).toHaveBeenCalledTimes(2);
    screen.getByRole("searchbox").focus();
    expect(onSelectStory).toHaveBeenLastCalledWith("u5", "replace");
  });

  it("follows with the arrows only the stories a search still shows", async () => {
    const user = userEvent.setup();
    const { onSelectStory } = renderSelectable();
    await user.type(screen.getByRole("searchbox"), "renard");
    // Shown: Le renard (u1), Le renardeau (u5).
    cardOf("0000AAAA").focus();
    fireEvent.keyDown(cardOf("0000AAAA"), { key: "ArrowRight" });
    expect(cardOf("0000EEEE")).toHaveFocus();
    expect(onSelectStory).toHaveBeenLastCalledWith("u5", "replace");
  });

  it("asks to delete the selection from the device on Delete, where its profile deletes", () => {
    const onDeleteSelection = vi.fn();
    const { rerender, onSelectStories } = renderSelectable({
      selectedUuids: new Set(["u1", "u2"]),
      onDeleteSelection,
    });
    fireEvent.keyDown(window, { key: "Delete" });
    expect(onDeleteSelection).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/les flèches passent d'une histoire/i)).toHaveTextContent(
      "Au clavier, les flèches passent d'une histoire à l'autre et la sélectionnent. Maj+flèche étend la sélection, Ctrl+flèche se déplace sans la changer. Suppr supprime la sélection de l'appareil, après confirmation.",
    );
    // A profile that deletes nothing: the key does nothing, and the help
    // does not promise it.
    rerender(
      <DeviceStoryCollection
        state={readyFive}
        isRefreshing={false}
        onRetry={() => {}}
        selectedUuids={new Set(["u1", "u2"])}
        onSelectStory={vi.fn()}
        onSelectStories={onSelectStories}
      />,
    );
    fireEvent.keyDown(window, { key: "Delete" });
    expect(onDeleteSelection).toHaveBeenCalledTimes(1);
    expect(
      screen.getByText(/les flèches passent d'une histoire/i),
    ).not.toHaveTextContent("Suppr");
  });

  it("arms neither key on a list that takes no selection", () => {
    const onSelectStories = vi.fn();
    const onClearSelection = vi.fn();
    render(
      <DeviceStoryCollection
        state={readyFive}
        isRefreshing={false}
        onRetry={() => {}}
        selectedUuids={new Set(["u1"])}
        onSelectStories={onSelectStories}
        onClearSelection={onClearSelection}
      />,
    );
    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onSelectStories).not.toHaveBeenCalled();
    expect(onClearSelection).not.toHaveBeenCalled();
  });

  it("Space toggles the card into the multi-selection from the keyboard", async () => {
    const user = userEvent.setup();
    const onSelectStory = vi.fn();
    render(
      <DeviceStoryCollection
        state={readyTwo}
        isRefreshing={false}
        selectedUuids={new Set()}
        onSelectStory={onSelectStory}
        onRetry={() => {}}
      />,
    );
    screen.getByRole("button", { name: /identifiant 0000abcd/i }).focus();
    await user.keyboard(" ");
    expect(onSelectStory).toHaveBeenCalledWith("u1", "toggle");
  });

  it("Enter selects exactly this one from the keyboard", async () => {
    const user = userEvent.setup();
    const onSelectStory = vi.fn();
    render(
      <DeviceStoryCollection
        state={readyTwo}
        isRefreshing={false}
        selectedUuids={new Set()}
        onSelectStory={onSelectStory}
        onRetry={() => {}}
      />,
    );
    screen.getByRole("button", { name: /identifiant 0000abcd/i }).focus();
    await user.keyboard("{Enter}");
    expect(onSelectStory).toHaveBeenCalledWith("u1", "replace");
  });

  it("Enter takes the selection back from the only card selected, and collapses several to this one", async () => {
    const user = userEvent.setup();
    const onSelectStory = vi.fn();
    const { rerender } = render(
      <DeviceStoryCollection
        state={readyTwo}
        isRefreshing={false}
        selectedUuids={new Set(["u1"])}
        onSelectStory={onSelectStory}
        onRetry={() => {}}
      />,
    );
    screen.getByRole("button", { name: /identifiant 0000abcd/i }).focus();
    await user.keyboard("{Enter}");
    expect(onSelectStory).toHaveBeenLastCalledWith("u1", "toggle");
    rerender(
      <DeviceStoryCollection
        state={readyTwo}
        isRefreshing={false}
        selectedUuids={new Set(["u1", "u2"])}
        onSelectStory={onSelectStory}
        onRetry={() => {}}
      />,
    );
    await user.keyboard("{Enter}");
    expect(onSelectStory).toHaveBeenLastCalledWith("u1", "replace");
  });

  it("ignores OS key auto-repeat so a held Enter/Space does not flicker the selection", () => {
    const onSelectStory = vi.fn();
    render(
      <DeviceStoryCollection
        state={readyTwo}
        isRefreshing={false}
        selectedUuids={new Set()}
        onSelectStory={onSelectStory}
        onRetry={() => {}}
      />,
    );
    const card = screen.getByRole("button", { name: /identifiant 0000abcd/i });
    fireEvent.keyDown(card, { key: "Enter", repeat: true });
    fireEvent.keyDown(card, { key: " ", repeat: true });
    expect(onSelectStory).not.toHaveBeenCalled();
  });

  it("folds the structural flags into the card accessible name", () => {
    render(
      <DeviceStoryCollection
        state={{
          kind: "ready",
          deviceIdentifier: "0123456789abcdef0123456789abcdef",
          stories: [
            makeStory({
              uuid: "u9",
              shortId: "0000F00D",
              hidden: true,
              contentPresent: false,
            }),
          ],
        }}
        isRefreshing={false}
        selectedUuids={new Set()}
        onSelectStory={() => {}}
        onRetry={() => {}}
      />,
    );
    // The flags must be reachable in the accessible name, not only as chips.
    expect(
      screen.getByRole("button", {
        name: /identifiant 0000f00d, masquée, contenu incomplet/i,
      }),
    ).toBeInTheDocument();
  });

  it("folds the recognized title + provenance into the card accessible name", () => {
    render(
      <DeviceStoryCollection
        state={{
          kind: "ready",
          deviceIdentifier: "0123456789abcdef0123456789abcdef",
          stories: [
            makeStory({
              uuid: "u-off",
              shortId: "0000OFFI",
              title: "Le Loup",
              titleSource: "official",
            }),
          ],
        }}
        isRefreshing={false}
        selectedUuids={new Set()}
        onSelectStory={() => {}}
        onRetry={() => {}}
      />,
    );
    expect(
      screen.getByRole("button", {
        name: /le loup, titre officiel, identifiant 0000offi/i,
      }),
    ).toBeInTheDocument();
  });

  it("marks an already-imported entry with the 'Dans ta bibliothèque' chip", () => {
    renderState({
      kind: "ready",
      deviceIdentifier: "0123456789abcdef0123456789abcdef",
      stories: [
        makeStory({ uuid: "u1", shortId: "0000ABCD", alreadyImported: true }),
        makeStory({ uuid: "u2", shortId: "0000BEEF" }),
      ],
    });
    // Exactly one card carries the local-copy marker.
    expect(screen.getAllByText("Dans ta bibliothèque")).toHaveLength(1);
  });

  it("folds the already-imported marker into the card accessible name", () => {
    render(
      <DeviceStoryCollection
        state={{
          kind: "ready",
          deviceIdentifier: "0123456789abcdef0123456789abcdef",
          stories: [
            makeStory({
              uuid: "u8",
              shortId: "0000CAFE",
              alreadyImported: true,
            }),
          ],
        }}
        isRefreshing={false}
        selectedUuids={new Set()}
        onSelectStory={() => {}}
        onRetry={() => {}}
      />,
    );
    expect(
      screen.getByRole("button", {
        name: /identifiant 0000cafe, dans ta bibliothèque/i,
      }),
    ).toBeInTheDocument();
  });

  it("keeps keyboard focus among the stories when the focused card is removed by a re-read, and falls back to the heading when none is left", () => {
    const { rerender } = render(
      <DeviceStoryCollection
        state={readyTwo}
        isRefreshing={false}
        selectedUuids={new Set(["u1"])}
        onSelectStory={() => {}}
        onRetry={() => {}}
      />,
    );
    const card = screen.getByRole("button", { name: /identifiant 0000abcd/i });
    card.focus();
    expect(card).toHaveFocus();

    // The re-read no longer lists u1 (the parent has not purged the selection
    // yet): the focused card unmounts and focus would otherwise fall to
    // <body>. The story that took its place gets it — the arrows keep
    // answering — and nothing is selected by that.
    const onSelectStory = vi.fn();
    rerender(
      <DeviceStoryCollection
        state={{
          kind: "ready",
          deviceIdentifier: "0123456789abcdef0123456789abcdef",
          stories: [makeStory({ uuid: "u2", shortId: "0000BEEF" })],
        }}
        isRefreshing={false}
        selectedUuids={new Set(["u1"])}
        onSelectStory={onSelectStory}
        onRetry={() => {}}
      />,
    );
    expect(
      screen.getByRole("button", { name: /identifiant 0000beef/i }),
    ).toHaveFocus();
    expect(onSelectStory).not.toHaveBeenCalled();

    // That one goes too: no story is left to take the focus.
    rerender(
      <DeviceStoryCollection
        state={{
          kind: "ready",
          deviceIdentifier: "0123456789abcdef0123456789abcdef",
          stories: [],
        }}
        isRefreshing={false}
        selectedUuids={new Set()}
        onSelectStory={onSelectStory}
        onRetry={() => {}}
      />,
    );
    expect(
      screen.getByRole("heading", { name: /histoires sur l'appareil/i }),
    ).toHaveFocus();
  });

  it("leaves the focus to the story that took it even when the list did not hear of it", () => {
    const { rerender } = render(
      <DeviceStoryCollection
        state={readyTwo}
        isRefreshing={false}
        onSelectStory={() => {}}
        onRetry={() => {}}
      />,
    );
    screen.getByRole("button", { name: /identifiant 0000abcd/i }).focus();
    // A window that is not the active one moves its focus without telling:
    // no focus event reaches the list.
    const silence = (event: Event): void => event.stopPropagation();
    document.addEventListener("focusin", silence, true);
    try {
      rerender(
        <DeviceStoryCollection
          state={{ ...readyTwo, stories: readyTwo.stories.slice(1) }}
          isRefreshing={false}
          onSelectStory={() => {}}
          onRetry={() => {}}
        />,
      );
    } finally {
      document.removeEventListener("focusin", silence, true);
    }
    // The story in its place has the focus: the heading does not take it.
    expect(
      screen.getByRole("button", { name: /identifiant 0000beef/i }),
    ).toHaveFocus();
  });

  it("gives the focus to the story before when the last one of the list is removed", () => {
    const three: DeviceLibraryState = {
      kind: "ready",
      deviceIdentifier: "0123456789abcdef0123456789abcdef",
      stories: [
        makeStory({ uuid: "u1", shortId: "0000ABCD" }),
        makeStory({ uuid: "u2", shortId: "0000BEEF" }),
        makeStory({ uuid: "u3", shortId: "0000CAFE" }),
      ],
    };
    const { rerender } = render(
      <DeviceStoryCollection
        state={three}
        isRefreshing={false}
        onSelectStory={() => {}}
        onRetry={() => {}}
      />,
    );
    screen.getByRole("button", { name: /identifiant 0000cafe/i }).focus();
    rerender(
      <DeviceStoryCollection
        state={{ ...three, stories: three.stories.slice(0, 2) }}
        isRefreshing={false}
        onSelectStory={() => {}}
        onRetry={() => {}}
      />,
    );
    expect(
      screen.getByRole("button", { name: /identifiant 0000beef/i }),
    ).toHaveFocus();
  });

  it("leaves the focus where the user took it when a story they had left is removed", () => {
    const { rerender } = render(
      <DeviceStoryCollection
        state={readyTwo}
        isRefreshing={false}
        onSelectStory={() => {}}
        onRetry={() => {}}
      />,
    );
    screen.getByRole("button", { name: /identifiant 0000abcd/i }).focus();
    const search = screen.getByRole("searchbox");
    search.focus();
    rerender(
      <DeviceStoryCollection
        state={{ ...readyTwo, stories: readyTwo.stories.slice(1) }}
        isRefreshing={false}
        onSelectStory={() => {}}
        onRetry={() => {}}
      />,
    );
    expect(search).toHaveFocus();
  });

  it("does not steal focus on mount, nor when a re-read keeps the focused card", () => {
    const { rerender } = render(
      <DeviceStoryCollection
        state={readyTwo}
        isRefreshing={false}
        selectedUuids={new Set()}
        onSelectStory={() => {}}
        onRetry={() => {}}
      />,
    );
    const heading = screen.getByRole("heading", {
      name: /histoires sur l'appareil/i,
    });
    expect(heading).not.toHaveFocus();

    // The focused card survives the re-read (still listed) → focus stays put.
    const card = screen.getByRole("button", { name: /identifiant 0000abcd/i });
    card.focus();
    rerender(
      <DeviceStoryCollection
        state={readyTwo}
        isRefreshing={true}
        selectedUuids={new Set(["u1"])}
        onSelectStory={() => {}}
        onRetry={() => {}}
      />,
    );
    expect(card).toHaveFocus();
    expect(heading).not.toHaveFocus();
  });
});

describe("<DeviceStoryCollection /> — search and display", () => {
  const inventory: DeviceLibraryState = {
    kind: "ready",
    deviceIdentifier: "0123456789abcdef0123456789abcdef",
    stories: [
      makeStory({
        uuid: "u-last",
        shortId: "0000F00D",
        title: "Zoé et les étoiles",
        titleSource: "user",
      }),
      makeStory({
        uuid: "u-first",
        shortId: "0000BEEF",
        title: "À la mer",
        titleSource: "official",
        alreadyImported: true,
      }),
      makeStory({
        uuid: "u-hidden",
        shortId: "0000ABCD",
        hidden: true,
        contentPresent: false,
      }),
    ],
  };

  it("searches real titles and short identifiers without changing the device order", () => {
    render(
      <DeviceStoryCollection
        state={inventory}
        isRefreshing={false}
        onRetry={() => {}}
      />,
    );
    const titles = () =>
      screen
        .getAllByRole("heading", { level: 3 })
        .map((element) => element.textContent);
    expect(titles()).toEqual([
      "Zoé et les étoiles",
      "À la mer",
      "Histoire non reconnue",
    ]);
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    const search = screen.getByRole("searchbox", {
      name: "Rechercher une histoire sur l'appareil",
    });
    fireEvent.change(search, { target: { value: " ZOE " } });
    expect(titles()).toEqual(["Zoé et les étoiles"]);
    expect(
      screen.getByText("1 sur 3 histoires sur l'appareil"),
    ).toBeInTheDocument();
    fireEvent.change(search, { target: { value: "abcd" } });
    expect(titles()).toEqual(["Histoire non reconnue"]);
    expect(screen.getByText("Masquée")).toBeInTheDocument();
    expect(screen.getByText("Contenu incomplet")).toBeInTheDocument();
  });

  it("keeps selections across an empty search and restores the complete inventory on reset", () => {
    const onSelectStory = vi.fn();
    render(
      <DeviceStoryCollection
        state={inventory}
        isRefreshing={false}
        onRetry={() => {}}
        selectedUuids={new Set(["u-first"])}
        onSelectStory={onSelectStory}
      />,
    );
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "introuvable" },
    });
    expect(
      screen.getByRole("heading", { name: "Aucun résultat" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Aucune histoire sur l'appareil"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText("0 sur 3 histoires sur l'appareil — 1 sélectionnée"),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Effacer la recherche" }),
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(
      screen.getByRole("button", { name: /À la mer, titre officiel/ }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(onSelectStory).not.toHaveBeenCalled();
  });

  it("does not let a story be moved during a search, including a search matching every title", () => {
    const onReorder = vi.fn();
    const { container } = render(
      <DeviceStoryCollection
        state={inventory}
        isRefreshing={false}
        onRetry={() => {}}
        onSelectStory={() => {}}
        onReorder={onReorder}
      />,
    );
    const movable = (): string[] =>
      Array.from(
        container.querySelectorAll<HTMLElement>("[data-reorderable]"),
      ).map((item) => item.dataset.deviceStory ?? "");
    // The two visible stories can be moved; the hidden one never.
    expect(movable()).toEqual(["u-last", "u-first"]);

    // Filtered neighbors are not adjacent on the physical device.
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "e" } });
    expect(movable()).toEqual([]);
    fireEvent.keyDown(screen.getByRole("button", { name: /À la mer/ }), {
      key: "ArrowLeft",
      altKey: true,
    });
    expect(onReorder).not.toHaveBeenCalled();

    // A blank search is no search.
    fireEvent.change(search, { target: { value: "  " } });
    expect(movable()).toEqual(["u-last", "u-first"]);
  });

  it("switches to rows with the same factual flags, order and keyboard selection", () => {
    const onSelectStory = vi.fn();
    render(
      <DeviceStoryCollection
        state={inventory}
        isRefreshing={false}
        onRetry={() => {}}
        selectedUuids={new Set(["u-first"])}
        onSelectStory={onSelectStory}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Affichage en liste" }));
    expect(
      screen.getByRole("button", { name: "Affichage en liste" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("list")).toHaveClass(
      "device-story-collection__list--rows",
    );
    const card = screen.getByRole("button", {
      name: /À la mer, titre officiel/,
    });
    expect(card).toHaveAttribute("aria-pressed", "true");
    expect(within(card).getByText("Dans ta bibliothèque")).toBeInTheDocument();
    fireEvent.keyDown(card, { key: " " });
    expect(onSelectStory).toHaveBeenCalledWith("u-first", "toggle");
    fireEvent.click(
      screen.getByRole("button", { name: "Affichage en cartes" }),
    );
    expect(screen.getByRole("list")).not.toHaveClass(
      "device-story-collection__list--rows",
    );
  });

  it("delegates controlled query and view to the persistent route", () => {
    const onQueryChange = vi.fn();
    const onViewChange = vi.fn();
    const collectionProps = {
      state: inventory,
      isRefreshing: false,
      onRetry: vi.fn(),
      query: "beef",
      onQueryChange,
      view: "list" as const,
      onViewChange,
    };
    const { unmount } = render(<DeviceStoryCollection {...collectionProps} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByRole("list")).toHaveClass(
      "device-story-collection__list--rows",
    );
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "zoe" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Affichage en cartes" }),
    );
    expect(onQueryChange).toHaveBeenCalledWith("zoe");
    expect(onViewChange).toHaveBeenCalledWith("grid");
    unmount();
    render(<DeviceStoryCollection {...collectionProps} />);
    expect(screen.getByRole("searchbox")).toHaveValue("beef");
    expect(
      screen.getByRole("button", { name: "Affichage en liste" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("gives the focus back to the stories once the list is read again, after the collection held it meanwhile", () => {
    const props = {
      isRefreshing: false,
      onRetry: vi.fn(),
      onSelectStory: vi.fn(),
      hideHeading: true,
    };
    const { rerender } = render(
      <DeviceStoryCollection {...props} state={inventory} />,
    );
    screen.getByRole("button", { name: /Zoé et les étoiles/ }).focus();
    // A story was deleted: the device is read again, and its list is away.
    rerender(<DeviceStoryCollection {...props} state={{ kind: "loading" }} />);
    const region = screen.getByRole("region", {
      name: "Bibliothèque de l'appareil",
    });
    expect(region).toHaveFocus();
    // The list is back without the story that had the focus: the one in
    // its place takes it, and the arrows answer again.
    rerender(
      <DeviceStoryCollection
        {...props}
        state={{ ...inventory, stories: inventory.stories.slice(1) }}
      />,
    );
    expect(screen.getByRole("button", { name: /À la mer/ })).toHaveFocus();
    expect(props.onSelectStory).not.toHaveBeenCalled();
  });

  it("rescues focus to the named collection when its heading is omitted and no story is left to take it", () => {
    const props = {
      state: inventory,
      isRefreshing: false,
      onRetry: vi.fn(),
      onSelectStory: vi.fn(),
      hideHeading: true,
    };
    const { rerender } = render(<DeviceStoryCollection {...props} />);
    screen.getByRole("button", { name: /Zoé et les étoiles/ }).focus();
    // The focused story is no longer shown, another one is: it takes the
    // focus.
    rerender(<DeviceStoryCollection {...props} query="beef" />);
    expect(screen.getByRole("button", { name: /À la mer/ })).toHaveFocus();
    // No story shown at all: the collection itself takes it.
    rerender(<DeviceStoryCollection {...props} query="introuvable" />);
    expect(
      screen.queryByRole("heading", { name: /Histoires sur l'appareil/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "Bibliothèque de l'appareil" }),
    ).toHaveFocus();
  });
});

describe("<DeviceStoryCollection /> — order on the device", () => {
  const readyThree = {
    kind: "ready" as const,
    deviceIdentifier: "0123456789abcdef0123456789abcdef",
    stories: [
      makeStory({ uuid: "u1", shortId: "0000ABCD", title: "Premier" }),
      makeStory({
        uuid: "u2",
        shortId: "0000BEEF",
        hidden: true,
        title: "Caché",
      }),
      makeStory({ uuid: "u3", shortId: "0000F00D", title: "Dernier" }),
    ],
  };

  // ===== Moving a story on the wheel: dragged to its place, or stepped with
  // the keyboard. No arrows. =====

  const readyFour = {
    kind: "ready" as const,
    deviceIdentifier: "0123456789abcdef0123456789abcdef",
    stories: [
      ...(
        [
          ["u1", "0000AAAA", "Un"],
          ["u2", "0000BBBB", "Deux"],
          ["u3", "0000CCCC", "Trois"],
          ["u4", "0000DDDD", "Quatre"],
        ] as const
      ).map(([uuid, shortId, title]) =>
        // A named story: its card is called by its title.
        makeStory({ uuid, shortId, title, titleSource: "user" }),
      ),
    ],
  };

  /** Lay the movable stories out like the screen would — happy-dom lays
   *  nothing out. Cards: 100 px wide, one row. Rows: 40 px high, one column. */
  function layOut(container: HTMLElement, axis: "cards" | "rows"): void {
    container
      .querySelectorAll<HTMLElement>("[data-reorderable]")
      .forEach((item, index) => {
        const box =
          axis === "cards"
            ? { left: index * 120, top: 0, width: 100, height: 200 }
            : { left: 0, top: index * 50, width: 600, height: 40 };
        vi.spyOn(item, "getBoundingClientRect").mockReturnValue({
          ...box,
          right: box.left + box.width,
          bottom: box.top + box.height,
          x: box.left,
          y: box.top,
          toJSON: () => ({}),
        } as DOMRect);
      });
  }

  /** The middle of the `index`-th card of a row of cards. */
  const onCard = (index: number) => ({ clientX: index * 120 + 50, clientY: 100 });

  function itemOf(container: HTMLElement, uuid: string): HTMLElement {
    const item = container.querySelector<HTMLElement>(
      `[data-device-story="${uuid}"]`,
    );
    if (!item) throw new Error(`no item for ${uuid}`);
    return item;
  }

  /** Press on `from`, travel to `to`, and — unless told not to — release. */
  function drag(
    container: HTMLElement,
    uuid: string,
    from: { clientX: number; clientY: number },
    to: { clientX: number; clientY: number },
    release = true,
  ): void {
    const item = itemOf(container, uuid);
    const pointer = { pointerId: 1, button: 0, isPrimary: true };
    fireEvent.pointerDown(item, { ...pointer, ...from });
    fireEvent.pointerMove(item, { ...pointer, ...to });
    if (release) fireEvent.pointerUp(item, { ...pointer, ...to });
  }

  function renderMovable(
    state: DeviceLibraryState,
    extra: Partial<React.ComponentProps<typeof DeviceStoryCollection>> = {},
  ) {
    const onReorder = vi.fn();
    const onSelectStory = vi.fn();
    const view = render(
      <DeviceStoryCollection
        state={state}
        isRefreshing={false}
        onRetry={() => {}}
        onSelectStory={onSelectStory}
        onReorder={onReorder}
        {...extra}
      />,
    );
    return { ...view, onReorder, onSelectStory };
  }

  it("offers no way to move a story when the device cannot be reordered, and never an arrow", () => {
    const { container } = renderState(readyThree);
    expect(container.querySelector("[data-reorderable]")).toBeNull();

    // Even on a device that can be reordered: the arrows are gone.
    const movable = renderMovable(readyThree);
    expect(
      movable.container.querySelectorAll("[data-reorderable]"),
    ).toHaveLength(2);
    expect(
      screen.queryByRole("button", { name: /^monter/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^descendre/i }),
    ).not.toBeInTheDocument();
  });

  it("drops a dragged story in the gap under the pointer and hands the whole new order", () => {
    const { container, onReorder, onSelectStory } = renderMovable(readyFour);
    layOut(container, "cards");

    // « Un » carried onto the right half of « Trois »: it lands after it.
    drag(container, "u1", onCard(0), { clientX: 2 * 120 + 80, clientY: 100 });
    expect(onReorder).toHaveBeenCalledTimes(1);
    expect(onReorder).toHaveBeenLastCalledWith(["u2", "u3", "u1", "u4"]);

    // « Quatre » carried onto the left half of « Deux »: it lands before it.
    drag(container, "u4", onCard(3), { clientX: 1 * 120 + 20, clientY: 100 });
    expect(onReorder).toHaveBeenLastCalledWith(["u1", "u4", "u2", "u3"]);

    // Past the last card: the end of the wheel.
    drag(container, "u2", onCard(1), { clientX: 900, clientY: 100 });
    expect(onReorder).toHaveBeenLastCalledWith(["u1", "u3", "u4", "u2"]);
    // Before the first card: its start.
    drag(container, "u3", onCard(2), { clientX: -40, clientY: 100 });
    expect(onReorder).toHaveBeenLastCalledWith(["u3", "u1", "u2", "u4"]);

    // A drag is never a selection — not even through the click the browser
    // dispatches when the button is released.
    drag(container, "u1", onCard(0), { clientX: 2 * 120 + 80, clientY: 100 });
    fireEvent.click(screen.getByRole("button", { name: /^Un/ }));
    expect(onSelectStory).not.toHaveBeenCalled();
  });

  it("selects again with a click once a drag is over", async () => {
    const { container, onSelectStory } = renderMovable(readyFour);
    layOut(container, "cards");
    drag(container, "u1", onCard(0), { clientX: 2 * 120 + 80, clientY: 100 });
    // The swallowed click is the one that ENDS the drag, nothing later.
    await new Promise((resolve) => setTimeout(resolve, 0));
    fireEvent.click(screen.getByRole("button", { name: /^Deux/ }));
    expect(onSelectStory).toHaveBeenCalledWith("u2", "replace");
  });

  it("leaves the order alone for a story dropped where it was, and a press that does not travel stays a click", async () => {
    const { container, onReorder, onSelectStory } = renderMovable(readyFour);
    layOut(container, "cards");

    // Dropped on either half of itself, or on the near half of a neighbor.
    drag(container, "u2", onCard(1), { clientX: 1 * 120 + 20, clientY: 130 });
    drag(container, "u2", onCard(1), { clientX: 1 * 120 + 80, clientY: 130 });
    drag(container, "u2", onCard(1), { clientX: 0 * 120 + 80, clientY: 100 });
    drag(container, "u2", onCard(1), { clientX: 2 * 120 + 20, clientY: 100 });
    expect(onReorder).not.toHaveBeenCalled();

    // A press that travels less than the threshold is the click it always
    // was: the story is selected, nothing moves.
    const pointer = { pointerId: 1, button: 0, isPrimary: true };
    const item = itemOf(container, "u2");
    fireEvent.pointerDown(item, { ...pointer, clientX: 170, clientY: 100 });
    fireEvent.pointerMove(item, { ...pointer, clientX: 173, clientY: 102 });
    fireEvent.pointerUp(item, { ...pointer, clientX: 173, clientY: 102 });
    await userEvent.click(screen.getByRole("button", { name: /^Deux/ }));
    expect(onReorder).not.toHaveBeenCalled();
    expect(onSelectStory).toHaveBeenCalledWith("u2", "replace");
  });

  it("marks the gap the carried story would land in, and fades the story it carries", () => {
    const { container } = renderMovable(readyFour);
    layOut(container, "cards");
    const classes = (uuid: string): string => itemOf(container, uuid).className;

    // « Un » over the left half of « Trois »: a mark before « Trois ».
    drag(container, "u1", onCard(0), { clientX: 2 * 120 + 20, clientY: 100 }, false);
    expect(classes("u1")).toContain("device-story-collection__item--carried");
    expect(classes("u3")).toContain("device-story-collection__item--drop-before");
    expect(container.querySelectorAll('[class*="--drop-"]')).toHaveLength(1);

    // Over the right half of the last story: a mark after it.
    fireEvent.pointerMove(itemOf(container, "u1"), {
      pointerId: 1,
      clientX: 3 * 120 + 80,
      clientY: 100,
    });
    expect(classes("u4")).toContain("device-story-collection__item--drop-after");
    expect(classes("u3")).not.toContain("--drop-");

    // Back over itself: dropped there it does not move — no mark.
    fireEvent.pointerMove(itemOf(container, "u1"), {
      pointerId: 1,
      clientX: 30,
      clientY: 100,
    });
    expect(container.querySelector('[class*="--drop-"]')).toBeNull();

    // Released: nothing is carried, nothing is marked.
    fireEvent.pointerUp(itemOf(container, "u1"), {
      pointerId: 1,
      clientX: 30,
      clientY: 100,
    });
    expect(container.querySelector('[class*="--carried"]')).toBeNull();
  });

  it("gives up a drag on Escape or a cancelled gesture: nothing moves", () => {
    const onClearSelection = vi.fn();
    const { container, onReorder } = renderMovable(readyFour, {
      selectedUuids: new Set(["u2", "u3"]),
      onSelectStories: vi.fn(),
      onClearSelection,
    });
    layOut(container, "cards");

    drag(container, "u1", onCard(0), onCard(2), false);
    fireEvent.keyDown(itemOf(container, "u1"), { key: "Escape" });
    expect(container.querySelector('[class*="--carried"]')).toBeNull();
    fireEvent.pointerUp(itemOf(container, "u1"), { pointerId: 1, ...onCard(2) });
    expect(onReorder).not.toHaveBeenCalled();
    // The key was spent on the drag: the selection is left as it was.
    expect(onClearSelection).not.toHaveBeenCalled();

    drag(container, "u1", onCard(0), onCard(2), false);
    fireEvent.pointerCancel(itemOf(container, "u1"), { pointerId: 1, ...onCard(2) });
    expect(container.querySelector('[class*="--carried"]')).toBeNull();
    expect(onReorder).not.toHaveBeenCalled();
  });

  it("ignores a press of another button and a second pointer", () => {
    const { container, onReorder } = renderMovable(readyFour);
    layOut(container, "cards");
    const item = itemOf(container, "u1");

    fireEvent.pointerDown(item, { pointerId: 1, button: 2, isPrimary: true, ...onCard(0) });
    fireEvent.pointerMove(item, { pointerId: 1, ...onCard(2) });
    fireEvent.pointerUp(item, { pointerId: 1, ...onCard(2) });
    expect(onReorder).not.toHaveBeenCalled();

    // The drag follows the pointer that started it, never another one.
    fireEvent.pointerDown(item, { pointerId: 1, button: 0, isPrimary: true, ...onCard(0) });
    fireEvent.pointerMove(item, { pointerId: 2, ...onCard(3) });
    fireEvent.pointerUp(item, { pointerId: 2, ...onCard(3) });
    expect(onReorder).not.toHaveBeenCalled();
    fireEvent.pointerMove(item, { pointerId: 1, ...onCard(1) });
    fireEvent.pointerUp(item, { pointerId: 1, clientX: 1 * 120 + 80, clientY: 100 });
    expect(onReorder).toHaveBeenCalledWith(["u2", "u1", "u3", "u4"]);
  });

  it("reads the gap along the rows when the stories are listed", () => {
    const { container, onReorder } = renderMovable(readyFour, { view: "list" });
    layOut(container, "rows");

    // « Un » carried below the middle of the third row: after « Trois ».
    drag(container, "u1", { clientX: 300, clientY: 20 }, { clientX: 300, clientY: 2 * 50 + 30 });
    expect(onReorder).toHaveBeenLastCalledWith(["u2", "u3", "u1", "u4"]);
    // Above the middle of the second row, whatever the horizontal position.
    drag(container, "u4", { clientX: 300, clientY: 170 }, { clientX: 590, clientY: 1 * 50 + 10 });
    expect(onReorder).toHaveBeenLastCalledWith(["u1", "u4", "u2", "u3"]);
  });

  it("never moves a hidden story, and keeps it where it is listed", () => {
    const { container, onReorder } = renderMovable(readyThree);
    layOut(container, "cards");
    // The hidden entry lives in another file of the device: it cannot be
    // carried, and a press on it starts nothing.
    expect(itemOf(container, "u2").hasAttribute("data-reorderable")).toBe(false);
    drag(container, "u2", { clientX: 400, clientY: 100 }, onCard(0));
    expect(onReorder).not.toHaveBeenCalled();

    // The wheel is the two visible stories: « Dernier » before « Premier ».
    drag(container, "u3", onCard(1), { clientX: 20, clientY: 100 });
    expect(onReorder).toHaveBeenCalledWith(["u3", "u1"]);
  });

  it("steps the focused story along the wheel with Alt and an arrow, and keeps the focus on it", () => {
    const { rerender, onReorder, onSelectStory } = renderMovable(readyFour);
    const card = (name: RegExp) => screen.getByRole("button", { name });
    const step = (name: RegExp, key: string) =>
      fireEvent.keyDown(card(name), { key, altKey: true });

    card(/^Deux/).focus();
    step(/^Deux/, "ArrowRight");
    expect(onReorder).toHaveBeenLastCalledWith(["u1", "u3", "u2", "u4"]);
    step(/^Deux/, "ArrowLeft");
    expect(onReorder).toHaveBeenLastCalledWith(["u2", "u1", "u3", "u4"]);
    // Up and down mean the same, for a list read from top to bottom.
    step(/^Deux/, "ArrowDown");
    expect(onReorder).toHaveBeenLastCalledWith(["u1", "u3", "u2", "u4"]);
    step(/^Deux/, "ArrowUp");
    expect(onReorder).toHaveBeenLastCalledWith(["u2", "u1", "u3", "u4"]);
    expect(onReorder).toHaveBeenCalledTimes(4);

    // Alt held, the arrow carries the story: the focus stays on it.
    expect(card(/^Deux/)).toHaveFocus();

    // No room: the first cannot go earlier, the last cannot go later.
    step(/^Un/, "ArrowLeft");
    step(/^Quatre/, "ArrowRight");
    // Carrying a story selects nothing.
    expect(onSelectStory).not.toHaveBeenCalled();
    // An arrow without Alt is not a move: it goes to the next story.
    fireEvent.keyDown(card(/^Deux/), { key: "ArrowRight" });
    expect(onReorder).toHaveBeenCalledTimes(4);
    expect(card(/^Trois/)).toHaveFocus();
    expect(onSelectStory.mock.calls).toEqual([["u3", "replace"]]);

    // The list re-rendered in the order asked for: the story keeps the
    // focus, so the next key moves it again.
    card(/^Deux/).focus();
    step(/^Deux/, "ArrowRight");
    rerender(
      <DeviceStoryCollection
        state={{
          ...readyFour,
          stories: [
            readyFour.stories[0]!,
            readyFour.stories[2]!,
            readyFour.stories[1]!,
            readyFour.stories[3]!,
          ],
        }}
        isRefreshing={false}
        onRetry={() => {}}
        onSelectStory={() => {}}
        onReorder={onReorder}
      />,
    );
    expect(card(/^Deux/)).toHaveFocus();
  });

  it("says where a moved story now sits, and that the order is being written", () => {
    const { rerender, onReorder } = renderMovable(readyFour);
    const announcement = (): string =>
      screen
        .getAllByRole("status")
        .map((node) => node.textContent ?? "")
        .find((text) => text.includes("place") || text.includes("enregistrement")) ?? "";
    expect(announcement()).toBe("");

    fireEvent.keyDown(screen.getByRole("button", { name: /^Deux/ }), {
      key: "ArrowRight",
      altKey: true,
    });
    expect(announcement()).toBe("« Deux » : place 3 sur 4");

    rerender(
      <DeviceStoryCollection
        state={readyFour}
        isRefreshing={false}
        onRetry={() => {}}
        onSelectStory={() => {}}
        onReorder={onReorder}
        reorderSaving
      />,
    );
    expect(announcement()).toBe(
      "« Deux » : place 3 sur 4 — enregistrement de l'ordre sur l'appareil…",
    );
  });

  it("names an unrecognized story by its identifier when it says where it sits", () => {
    renderMovable({
      ...readyFour,
      stories: [
        makeStory({ uuid: "u1", shortId: "0000AAAA" }),
        makeStory({
          uuid: "u2",
          shortId: "0000BBBB",
          title: "Deux",
          titleSource: "user",
        }),
      ],
    });
    fireEvent.keyDown(
      screen.getByRole("button", { name: /identifiant 0000AAAA/ }),
      { key: "ArrowRight", altKey: true },
    );
    expect(
      screen.getByText(
        "« Histoire non reconnue, identifiant 0000AAAA » : place 2 sur 2",
      ),
    ).toBeInTheDocument();
  });

  it("keeps the stories movable while an order is being written, and locks them while something else writes the device", () => {
    const saving = renderMovable(readyFour, { reorderSaving: true });
    layOut(saving.container, "cards");
    // An order being written never makes the next move wait.
    drag(saving.container, "u1", onCard(0), { clientX: 2 * 120 + 80, clientY: 100 });
    expect(saving.onReorder).toHaveBeenCalledWith(["u2", "u3", "u1", "u4"]);
    saving.unmount();

    // A send, a delete, a copy in flight: nothing can be moved.
    const locked = renderMovable(readyFour, { reorderLocked: true });
    expect(locked.container.querySelector("[data-reorderable]")).toBeNull();
    fireEvent.keyDown(screen.getByRole("button", { name: /^Deux/ }), {
      key: "ArrowRight",
      altKey: true,
    });
    expect(locked.onReorder).not.toHaveBeenCalled();
  });

  it("explains how to move a story where it explains how to select several", () => {
    renderMovable(readyFour);
    expect(
      screen.getByText("Sélectionner et déplacer des histoires"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Fais glisser une histoire pour changer sa place/),
    ).toBeInTheDocument();
  });

  it("surfaces a refused order with the gesture that follows, dismissable", async () => {
    const onDismissMoveError = vi.fn();
    renderMovable(readyThree, {
      moveError: {
        code: "DEVICE_WRITE_FAILED",
        message:
          "Réorganisation impossible: la liste des histoires de l'appareil a changé entre-temps.",
        userAction:
          "Relance la lecture de l'appareil, puis déplace à nouveau l'histoire.",
        details: null,
      },
      onDismissMoveError,
    });
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(/a changé entre-temps/);
    expect(alert).toHaveTextContent(/relance la lecture de l'appareil/i);
    await userEvent.click(
      within(alert).getByRole("button", { name: /fermer/i }),
    );
    expect(onDismissMoveError).toHaveBeenCalledTimes(1);
  });
});
