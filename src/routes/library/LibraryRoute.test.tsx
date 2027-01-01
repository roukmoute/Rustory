import { StrictMode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  RouterProvider,
  createMemoryRouter,
  type RouteObject,
} from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGet = vi.fn();
const mockDevice = vi.fn();
const mockDeviceLibrary = vi.fn();
const mockImport = vi.fn();
const mockDeleteDevice = vi.fn();
const mockDeleteDeviceStories = vi.fn();
const mockReorder = vi.fn();
const mockSendPack = vi.fn();
const mockSendArchiveFile = vi.fn();
/** The progress callback the route handed the last send, so a test can
 *  stream the ticks Rust would. */
let lastSendProgress:
  | ((progress: {
      percent: number;
      phase: "preparing" | "comparing" | "writing";
    }) => void)
  | undefined;
const mockTransferPreview = vi.fn();
const mockStoryValidation = vi.fn();
const mockCatalogStatus = vi.fn();
const mockCatalogRefresh = vi.fn();
const mockCatalogImport = vi.fn();
const mockStartTransfer = vi.fn();
const mockReadTransfer = vi.fn();
const mockReadTransferOutcome = vi.fn();
const mockDiscardTransferOutcome = vi.fn();
const mockSubscribeJobEvents = vi.fn();
const mockAnalyzeFolder = vi.fn();
const mockAnalyzeArchive = vi.fn();
const mockAnalyzeArchiveAt = vi.fn();
const mockAcceptArchive = vi.fn();
const mockAcceptFolder = vi.fn();
const mockAnalyzeArtifact = vi.fn();
const mockAcceptArtifact = vi.fn();
const mockAnalyzeOsOpen = vi.fn();
const mockDiscardOsOpen = vi.fn();
const mockAnalyzeDrop = vi.fn();
const mockDiscardDrop = vi.fn();
const mockCreateStory = vi.fn();
const mockDeleteStories = vi.fn();
const mockFetchRssPreview = vi.fn();
const mockAcceptRssCreation = vi.fn();
const mockFetchWebPreview = vi.fn();
const mockAcceptWebCreation = vi.fn();
const mockReadContentSourcePolicy = vi.fn();
const mockExportArchive = vi.fn();
const mockGetOnboardingPreferences = vi.fn();
const mockUpdateOnboardingPreferences = vi.fn();

vi.mock("../../ipc/commands/onboarding", () => ({
  getOnboardingPreferences: () => mockGetOnboardingPreferences(),
  updateOnboardingPreferences: (input: unknown) =>
    mockUpdateOnboardingPreferences(input),
}));

/** The current official content-source policy, exactly as
 *  `read_content_source_policy` serializes it. */
const OFFICIAL_CONTENT_SOURCE_POLICY = {
  sources: [
    {
      kind: "rss",
      label: "Flux RSS",
      activation: "enabled",
      activationMarker: "Activée par la distribution officielle",
    },
    {
      kind: "atom",
      label: "Flux Atom",
      activation: "notActivated",
      reason:
        "Source indisponible: non activée dans la distribution officielle",
    },
    {
      kind: "jsonFeed",
      label: "Flux JSON Feed",
      activation: "notActivated",
      reason:
        "Source indisponible: non activée dans la distribution officielle",
    },
  ],
};

/** The official policy as of the web import (TDD-7): `web` is enabled
 *  alongside `rss`, exactly as `read_content_source_policy` serializes it. */
const WEB_ENABLED_CONTENT_SOURCE_POLICY = {
  sources: [
    {
      kind: "rss",
      label: "Flux RSS",
      activation: "enabled",
      activationMarker: "Activée par la distribution officielle",
    },
    {
      kind: "atom",
      label: "Flux Atom",
      activation: "notActivated",
      reason:
        "Source indisponible: non activée dans la distribution officielle",
    },
    {
      kind: "jsonFeed",
      label: "Flux JSON Feed",
      activation: "notActivated",
      reason:
        "Source indisponible: non activée dans la distribution officielle",
    },
    {
      kind: "web",
      label: "Page web",
      activation: "enabled",
      activationMarker: "Activée par la distribution officielle",
    },
  ],
};

/** A web preview that satisfies the shared contract guard: one host, a
 *  64-hex checksum and at least one honest episode (title + audio). */
const WEB_PREVIEW_FIXTURE = {
  sourceHost: "www.radiofrance.fr",
  pageChecksum: "c".repeat(64),
  items: [
    {
      title: "Épisode 1",
      summary: "",
      audioUrl: "https://media.exemple.fr/e1.mp3",
      imageUrl: null,
    },
    {
      title: "Épisode 2",
      summary: "",
      audioUrl: "https://media.exemple.fr/e2.mp3",
      imageUrl: null,
    },
  ],
};

const WEB_PAGE_URL =
  "https://www.radiofrance.fr/radiofrance/podcasts/selection-pour-partir-a-l-aventure";

vi.mock("../../ipc/commands/library", () => ({
  getLibraryOverview: () => ({
    promise: mockGet(),
    cancel: () => {},
  }),
}));

vi.mock("../../ipc/commands/device", async () => {
  const actual = await vi.importActual<
    typeof import("../../ipc/commands/device")
  >("../../ipc/commands/device");
  return {
    ...actual,
    readConnectedLunii: () => ({
      promise: mockDevice(),
      cancel: () => {},
    }),
  };
});

vi.mock("../../ipc/commands/device-library", async () => {
  const actual = await vi.importActual<
    typeof import("../../ipc/commands/device-library")
  >("../../ipc/commands/device-library");
  return {
    ...actual,
    readDeviceLibrary: (deviceIdentifier: string) => ({
      promise: mockDeviceLibrary(deviceIdentifier),
      cancel: () => {},
    }),
  };
});

vi.mock("../../ipc/commands/device-import", async () => {
  const actual = await vi.importActual<
    typeof import("../../ipc/commands/device-import")
  >("../../ipc/commands/device-import");
  return {
    ...actual,
    importDeviceStory: (input: unknown) => mockImport(input),
  };
});

vi.mock("../../ipc/commands/device-delete", async () => {
  const actual = await vi.importActual<
    typeof import("../../ipc/commands/device-delete")
  >("../../ipc/commands/device-delete");
  return {
    ...actual,
    deleteDeviceStory: (input: unknown) => mockDeleteDevice(input),
    deleteDeviceStories: (
      input: unknown,
      onProgress?: (settled: number) => void,
    ) => mockDeleteDeviceStories(input, onProgress),
  };
});

vi.mock("../../ipc/commands/device-reorder", async () => {
  const actual = await vi.importActual<
    typeof import("../../ipc/commands/device-reorder")
  >("../../ipc/commands/device-reorder");
  return {
    ...actual,
    reorderDeviceStories: (input: unknown) => mockReorder(input),
  };
});

vi.mock("../../ipc/commands/device-send", async () => {
  const actual = await vi.importActual<
    typeof import("../../ipc/commands/device-send")
  >("../../ipc/commands/device-send");
  return {
    ...actual,
    sendPackToDevice: (
      input: unknown,
      onProgress?: typeof lastSendProgress,
    ) => {
      lastSendProgress = onProgress;
      return mockSendPack(input);
    },
    sendArchiveFileToDevice: (input: unknown) => mockSendArchiveFile(input),
  };
});

vi.mock("../../ipc/commands/transfer-preview", async () => {
  const actual = await vi.importActual<
    typeof import("../../ipc/commands/transfer-preview")
  >("../../ipc/commands/transfer-preview");
  return {
    ...actual,
    readTransferPreview: () => ({
      promise: mockTransferPreview(),
      cancel: () => {},
    }),
  };
});

vi.mock("../../ipc/commands/story-validation", async () => {
  const actual = await vi.importActual<
    typeof import("../../ipc/commands/story-validation")
  >("../../ipc/commands/story-validation");
  return {
    ...actual,
    readStoryValidation: () => ({
      promise: mockStoryValidation(),
      cancel: () => {},
    }),
  };
});

vi.mock("../../ipc/commands/device-catalog", () => ({
  getOfficialCatalogStatus: () => mockCatalogStatus(),
  refreshOfficialCatalog: () => mockCatalogRefresh(),
  importOfficialCatalog: () => mockCatalogImport(),
  readPackCover: () => Promise.resolve(null),
}));

vi.mock("../../ipc/commands/story-transfer", async () => {
  const actual = await vi.importActual<
    typeof import("../../ipc/commands/story-transfer")
  >("../../ipc/commands/story-transfer");
  return {
    ...actual,
    startTransferStory: (input: unknown) => mockStartTransfer(input),
    readTransferState: (input: unknown) => mockReadTransfer(input),
    readTransferOutcome: (input: unknown) => mockReadTransferOutcome(input),
    discardTransferOutcome: (input: unknown) =>
      mockDiscardTransferOutcome(input),
  };
});

vi.mock("../../ipc/events/job-events", () => ({
  subscribeJobEvents: (subscription: unknown) =>
    mockSubscribeJobEvents(subscription),
}));

vi.mock("../../ipc/commands/story", async () => {
  const actual = await vi.importActual<
    typeof import("../../ipc/commands/story")
  >("../../ipc/commands/story");
  return {
    ...actual,
    createStory: (input: unknown) => mockCreateStory(input),
    deleteStories: (input: unknown) => mockDeleteStories(input),
  };
});

vi.mock("../../ipc/commands/import-export", async () => {
  const actual = await vi.importActual<
    typeof import("../../ipc/commands/import-export")
  >("../../ipc/commands/import-export");
  return {
    ...actual,
    analyzeStructuredFolderForCreation: () => mockAnalyzeFolder(),
    acceptStructuredCreation: (input: unknown) => mockAcceptFolder(input),
    analyzeStructuredArchiveForCreation: () => mockAnalyzeArchive(),
    analyzeStructuredArchiveAt: (input: unknown) => mockAnalyzeArchiveAt(input),
    acceptStructuredArchiveCreation: (input: unknown) =>
      mockAcceptArchive(input),
    analyzeArtifactForImport: () => mockAnalyzeArtifact(),
    acceptArtifactImport: (input: unknown) => mockAcceptArtifact(input),
    analyzeOsOpenRequest: () => mockAnalyzeOsOpen(),
    discardOsOpenRequest: () => mockDiscardOsOpen(),
    analyzeDropRequest: () => mockAnalyzeDrop(),
    discardDropRequest: () => mockDiscardDrop(),
    fetchRssSourcePreview: (url: string) => mockFetchRssPreview(url),
    acceptRssStoryCreation: (url: string, refs: unknown, onProgress: unknown) =>
      mockAcceptRssCreation(url, refs, onProgress),
    fetchWebPodcastPreview: (url: string) => mockFetchWebPreview(url),
    acceptWebPodcastCreation: (url: string, checksum: string) =>
      mockAcceptWebCreation(url, checksum),
    readContentSourcePolicy: () => mockReadContentSourcePolicy(),
    exportStoryArchiveWithSaveDialog: (input: unknown, onProgress: unknown) =>
      mockExportArchive(input, onProgress),
  };
});

import { invalidateConnectedLuniiCache } from "../../features/device/hooks/use-connected-lunii";
import { invalidateDeviceLibraryCache } from "../../features/device/hooks/use-device-library";
import { invalidateLibraryOverviewCache } from "../../features/library/hooks/use-library-overview";
import type { JobSubscription } from "../../ipc/events/job-events";
import type { ConnectedDeviceDto } from "../../shared/ipc-contracts/device";
import type { OnboardingPreferences } from "../../shared/ipc-contracts/onboarding";
import type { SendBlocker } from "../../shared/ipc-contracts/library";
import { useArchiveExportShell } from "../../shell/state/archive-export-shell-store";
import { useDropShell } from "../../shell/state/drop-shell-store";
import {
  useDraftsShell,
  useLibraryShell,
} from "../../shell/state/library-shell-store";
import { useOsOpenShell } from "../../shell/state/os-open-shell-store";
import { useUpdateShell } from "../../shell/state/update-shell-store";
import { CollectionScreenRoute } from "./CollectionScreenRoute";
import {
  LibraryRoute,
  bulkSendLabel,
  mapArchiveSendToTransferView,
  mapBulkSendGate,
  mapDeviceForPanel,
  mapStoryValidationToView,
  mapTransferPreviewToComparison,
  sendNeedlessReason,
  mapTransferView,
} from "./LibraryRoute";

const STORY_EDIT_MARKER_TITLE = "Edit stub for";

function renderLibrary(
  options: {
    strict?: boolean;
    initialScreen?:
      | "library"
      | "device"
      | "drafts"
      | "welcome"
      | "welcome/device";
  } = {},
) {
  const routes: RouteObject[] = [
    {
      element: <LibraryRoute />,
      children: [
        {
          path: "/library",
          element: <CollectionScreenRoute screen="library" />,
        },
        { path: "/device", element: <CollectionScreenRoute screen="device" /> },
        { path: "/drafts", element: <CollectionScreenRoute screen="drafts" /> },
        {
          path: "/welcome",
          element: <CollectionScreenRoute screen="welcome" />,
        },
        {
          path: "/welcome/device",
          element: <CollectionScreenRoute screen="discovery" />,
        },
      ],
    },
    {
      path: "/story/:storyId/edit",
      element: (
        <div data-testid="story-edit-stub">{STORY_EDIT_MARKER_TITLE}</div>
      ),
    },
    // The support-profile screen the navigation entry and the
    // `Consulter le profil de support` gesture both target IN-APP.
    { path: "/settings", element: <div data-testid="settings-stub" /> },
  ];
  const router = createMemoryRouter(routes, {
    initialEntries: [`/${options.initialScreen ?? "library"}`],
  });
  const tree = <RouterProvider router={router} />;
  render(options.strict ? <StrictMode>{tree}</StrictMode> : tree);
  return router;
}

function openDetails() {
  const existing = screen.queryByRole("dialog", {
    name: "Détails de la sélection",
  });
  if (existing) return existing;
  fireEvent.click(
    screen.getByRole("button", { name: "Détails de l'appareil" }),
  );
  return screen.getByRole("dialog", { name: "Détails de la sélection" });
}

function closeDetails() {
  const details = screen.queryByRole("dialog", {
    name: "Détails de la sélection",
  });
  if (details)
    fireEvent.click(
      within(details).getByRole("button", { name: "Fermer les détails" }),
    );
}

/** Close the transfer details a send opened with the gesture that started
 *  it (the bar's send, or a batch). */
function closeTransferDetails() {
  fireEvent.click(
    within(
      screen.getByRole("dialog", { name: "Détails du transfert" }),
    ).getByRole("button", { name: "Fermer les détails" }),
  );
}

/** happy-dom lays nothing out: a test that clicks "outside" or "inside" a
 *  dialog first hands it the box it would occupy on screen. */
function giveDialogBox(dialog: HTMLElement): void {
  vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue({
    left: 100,
    top: 100,
    right: 500,
    bottom: 400,
    x: 100,
    y: 100,
    width: 400,
    height: 300,
    toJSON: () => ({}),
  } as DOMRect);
}
const INSIDE_DIALOG = { clientX: 300, clientY: 250 };
const OUTSIDE_DIALOG = { clientX: 20, clientY: 20 };

/** Follow the creation dialog from either the toolbar choice or an empty-card
 * entry. These are navigation gestures only; the IPC-backed actions stay real. */
async function selectCreationStep(
  user: Pick<ReturnType<typeof userEvent.setup>, "click">,
  step: "title" | "import" | "web",
) {
  const target =
    step === "title"
      ? "Comment s'appelle ton histoire ?"
      : step === "import"
        ? "Comment veux-tu importer ?"
        : "Depuis une page web";
  let dialog = screen.getByRole("dialog");
  if (within(dialog).queryByRole("heading", { name: target })) return dialog;
  if (!within(dialog).queryByRole("button", { name: "Écrire une histoire" })) {
    await user.click(within(dialog).getByRole("button", { name: "Retour" }));
    dialog = screen.getByRole("dialog", { name: "Que veux-tu faire ?" });
  }
  await user.click(
    within(dialog).getByRole("button", {
      name:
        step === "title"
          ? "Écrire une histoire"
          : step === "import"
            ? "Importer"
            : "Depuis une page web",
    }),
  );
  return screen.findByRole("dialog", { name: target });
}

async function cancelCreation(
  user: Pick<ReturnType<typeof userEvent.setup>, "click">,
) {
  let dialog = screen.getByRole("dialog");
  if (!within(dialog).queryByRole("button", { name: "Annuler" })) {
    await user.click(within(dialog).getByRole("button", { name: "Retour" }));
    dialog = screen.getByRole("dialog", { name: "Que veux-tu faire ?" });
  }
  await user.click(within(dialog).getByRole("button", { name: "Annuler" }));
}

describe("<LibraryRoute />", () => {
  beforeEach(() => {
    mockGetOnboardingPreferences.mockReset();
    mockGetOnboardingPreferences.mockResolvedValue({
      welcomeCompleted: true,
      deviceRecoveryPromptDismissed: true,
    });
    mockUpdateOnboardingPreferences.mockReset();
    mockUpdateOnboardingPreferences.mockImplementation(async (input) => input);
    mockGet.mockReset();
    mockDevice.mockReset();
    // Default: the device probe never resolves so the panel stays in
    // the scanning state. Tests that care about a specific device
    // outcome override this with `mockDevice.mockResolvedValueOnce(...)`
    // before rendering.
    mockDevice.mockImplementation(() => new Promise(() => {}));
    // Default: the device-library read resolves to "none" so the device
    // section stays absent unless a test opts into a readable payload.
    mockDeviceLibrary.mockReset();
    mockDeviceLibrary.mockResolvedValue({ kind: "none" });
    mockImport.mockReset();
    mockDeleteDevice.mockReset();
    mockDeleteDeviceStories.mockReset();
    mockReorder.mockReset();
    mockSendPack.mockReset();
    mockSendArchiveFile.mockReset();
    lastSendProgress = undefined;
    // Default: the transfer-preview read folds away (noDevice) so the
    // comparison stays sober unless a test opts into a readable comparison.
    mockTransferPreview.mockReset();
    mockTransferPreview.mockResolvedValue({ kind: "noDevice" });
    // Default: the story-validation read folds away (noDevice) so the
    // validation stays sober unless a test opts into a verdict.
    mockStoryValidation.mockReset();
    mockStoryValidation.mockResolvedValue({ kind: "noDevice" });
    // Default: the official-catalog status reads as an empty cache so the
    // panel renders without hitting the real IPC bridge.
    mockCatalogStatus.mockReset();
    mockCatalogStatus.mockResolvedValue({ count: 0 });
    mockCatalogRefresh.mockReset();
    mockCatalogRefresh.mockResolvedValue({ count: 0 });
    mockCatalogImport.mockReset();
    mockCatalogImport.mockResolvedValue({ kind: "cancelled" });
    // Default: transfer is user-triggered, so on mount nothing is called.
    // Tests that exercise the Envoyer CTA override these.
    mockStartTransfer.mockReset();
    mockStartTransfer.mockResolvedValue({
      jobId: "0197a5d0-0000-7000-8000-0000000000bb",
      storyId: "s1",
    });
    mockReadTransfer.mockReset();
    mockReadTransfer.mockResolvedValue({ kind: "idle" });
    // Default: no durable transfer memory, and a purge that succeeds. Tests that
    // exercise re-hydration / Abandonner override these.
    mockReadTransferOutcome.mockReset();
    mockReadTransferOutcome.mockResolvedValue(null);
    mockDiscardTransferOutcome.mockReset();
    mockDiscardTransferOutcome.mockResolvedValue(undefined);
    mockSubscribeJobEvents.mockReset();
    mockSubscribeJobEvents.mockImplementation(() => () => {});
    // Default: the folder analysis is user-triggered; a cancelled dialog is
    // the safe default. Tests exercising the folder flow override this.
    mockAnalyzeFolder.mockReset();
    mockAnalyzeFolder.mockResolvedValue({ kind: "cancelled" });
    // Default: the archive analysis is user-triggered too.
    mockAnalyzeArchive.mockReset();
    mockAnalyzeArchive.mockResolvedValue({ kind: "cancelled" });
    mockAnalyzeArchiveAt.mockReset();
    mockAcceptArchive.mockReset();
    mockAcceptArchive.mockResolvedValue({
      id: "0197a5d0-0000-7000-8000-0000000000ee",
      title: "Le pack du soir",
      importState: "recognized",
    });
    // Default: the folder accept settles into a fresh card. Tests that
    // exercise a commit failure override it.
    mockAcceptFolder.mockReset();
    mockAcceptFolder.mockResolvedValue({
      id: "0197a5d0-0000-7000-8000-0000000000dd",
      title: "Le voyage de Nour",
      importState: "recognized",
    });
    // Default: the artifact import analysis is user-triggered too.
    mockAnalyzeArtifact.mockReset();
    mockAnalyzeArtifact.mockResolvedValue({ kind: "cancelled" });
    // Default: the accept phase settles into a fresh card. Tests that
    // exercise a commit failure override it.
    mockAcceptArtifact.mockReset();
    mockAcceptArtifact.mockResolvedValue({
      id: "0197a5d0-0000-7000-8000-0000000000cc",
      title: "Le Soleil",
      importState: "needsReview",
    });
    // Default: no pending OS-open intent — the mount pull answers `none`
    // (the total silent no-op). Tests exercising the channel override it.
    mockAnalyzeOsOpen.mockReset();
    mockAnalyzeOsOpen.mockResolvedValue({ kind: "none" });
    mockDiscardOsOpen.mockReset();
    mockDiscardOsOpen.mockResolvedValue(undefined);
    // Default: no pending drop intent either — same silent no-op.
    mockAnalyzeDrop.mockReset();
    mockAnalyzeDrop.mockResolvedValue({ kind: "none" });
    mockDiscardDrop.mockReset();
    mockDiscardDrop.mockResolvedValue(undefined);
    // Default: the primary title creation never settles unless a test
    // drives it explicitly.
    mockCreateStory.mockReset();
    // Default: deletion resolves with an empty ack; tests exercising the
    // flow override it with the confirmed ids.
    mockDeleteStories.mockReset();
    mockDeleteStories.mockResolvedValue({ deletedIds: [] });
    mockCreateStory.mockImplementation(() => new Promise(() => {}));
    // Default: the archive export is user-triggered; a cancelled save dialog
    // is the safe default. Its status lives in a module-singleton store,
    // reset here so one test's export never leaks into the next.
    mockExportArchive.mockReset();
    mockExportArchive.mockResolvedValue({ kind: "cancelled" });
    useArchiveExportShell.setState({ status: { kind: "idle" } });
    // Default: the RSS preview is user-triggered; a never-settling fetch is
    // overridden by the tests that exercise the flow.
    mockFetchRssPreview.mockReset();
    mockFetchRssPreview.mockImplementation(() => new Promise(() => {}));
    mockAcceptRssCreation.mockReset();
    mockAcceptRssCreation.mockImplementation(() => new Promise(() => {}));
    // Default: the web preview is user-triggered — same never-settling
    // default as the RSS fetch.
    mockFetchWebPreview.mockReset();
    mockFetchWebPreview.mockImplementation(() => new Promise(() => {}));
    mockAcceptWebCreation.mockReset();
    mockAcceptWebCreation.mockImplementation(() => new Promise(() => {}));
    // Default: the policy read resolves with the official distribution
    // (rss enabled) so the dialog's RSS entry is actionable. Tests that
    // exercise the fail-closed path override with a rejection.
    mockReadContentSourcePolicy.mockReset();
    mockReadContentSourcePolicy.mockResolvedValue(
      OFFICIAL_CONTENT_SOURCE_POLICY,
    );
    // The hooks keep module-local stale-while-revalidate caches; reset
    // them between tests so no stray snapshot bleeds across cases.
    invalidateLibraryOverviewCache();
    invalidateConnectedLuniiCache();
    invalidateDeviceLibraryCache();
    useLibraryShell.setState({
      selectedStoryIds: new Set(),
      query: "",
      sort: "titre-asc",
    });
    useDraftsShell.setState({
      selectedStoryIds: new Set(),
      query: "",
      sort: "titre-asc",
    });
    useOsOpenShell.setState({ pendingSignal: false });
    useDropShell.setState({
      hoverActive: false,
      pendingSignal: false,
      deviceTarget: null,
    });
    useUpdateShell.setState({ availability: null });
  });

  it("shows local selection actions immediately without opening details or replacing the collection", async () => {
    mockGet.mockResolvedValue({
      stories: [{ id: "s1", title: "Le jardin des étoiles" }],
    });
    renderLibrary();
    const story = await screen.findByRole("button", {
      name: "Le jardin des étoiles",
    });
    const main = screen.getByRole("main", { name: "Collection d'histoires" });
    expect(
      screen.queryByRole("region", { name: "Actions pour la sélection" }),
    ).not.toBeInTheDocument();

    fireEvent.click(story);

    expect(story).toHaveAttribute("aria-pressed", "true");
    const actions = screen.getByRole("region", {
      name: "Actions pour la sélection",
    });
    expect(
      within(actions).getByRole("button", { name: "Ajouter à la Lunii" }),
    ).toBeInTheDocument();
    expect(
      within(actions).getByRole("button", { name: "Détails" }),
    ).toBeInTheDocument();
    expect(
      within(main).getByRole("button", { name: "Le jardin des étoiles" }),
    ).toBe(story);
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("clears selection from the bottom bar while preserving the collection and its query", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [
        { id: "s1", title: "Le jardin" },
        { id: "s2", title: "La lune" },
      ],
    });
    mockDevice.mockResolvedValue({ kind: "none" });
    renderLibrary();
    const first = await screen.findByRole("button", { name: "Le jardin" });
    fireEvent.click(first);
    fireEvent.click(first);
    expect(first).toHaveAttribute("aria-pressed", "false");
    expect(
      screen.queryByRole("region", { name: "Actions pour la sélection" }),
    ).not.toBeInTheDocument();
    fireEvent.click(first);
    await user.type(screen.getByRole("searchbox"), "jardin");
    fireEvent.click(
      screen.getByRole("button", { name: "Effacer la sélection" }),
    );

    expect(first).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("searchbox")).toHaveValue("jardin");
    expect(screen.getByRole("button", { name: "Le jardin" })).toBe(first);
    expect(
      screen.queryByRole("button", { name: "La lune" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: "Actions pour la sélection" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens the editor on double-click without opening selection details", async () => {
    mockGet.mockResolvedValue({ stories: [{ id: "s1", title: "Le jardin" }] });
    mockDevice.mockResolvedValue({ kind: "none" });
    const router = renderLibrary();
    const story = await screen.findByRole("button", { name: "Le jardin" });
    fireEvent.click(story);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.doubleClick(story);
    expect(router.state.location.pathname).toBe("/story/s1/edit");
    expect(screen.getByTestId("story-edit-stub")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens details explicitly and preserves the selection and collection when they close", async () => {
    mockGet.mockResolvedValue({ stories: [{ id: "s1", title: "Le jardin" }] });
    mockDevice.mockResolvedValue({ kind: "none" });
    renderLibrary();
    const story = await screen.findByRole("button", { name: "Le jardin" });
    fireEvent.click(story);
    const actions = screen.getByRole("region", {
      name: "Actions pour la sélection",
    });
    fireEvent.click(within(actions).getByRole("button", { name: "Détails" }));
    expect(
      screen.getByRole("dialog", { name: "Détails de la sélection" }),
    ).toBeInTheDocument();
    closeDetails();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(story).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Le jardin" })).toBe(story);
    expect(
      screen.getByRole("region", { name: "Actions pour la sélection" }),
    ).toBe(actions);
  });

  it("leaves the selection details by the cross or by a click outside, with no close button in the content", async () => {
    mockGet.mockResolvedValue({ stories: [{ id: "s1", title: "Le jardin" }] });
    mockDevice.mockResolvedValue({ kind: "none" });
    renderLibrary();
    const story = await screen.findByRole("button", { name: "Le jardin" });
    fireEvent.click(story);
    const actions = screen.getByRole("region", {
      name: "Actions pour la sélection",
    });
    const open = (): HTMLElement => {
      fireEvent.click(within(actions).getByRole("button", { name: "Détails" }));
      return screen.getByRole("dialog", { name: "Détails de la sélection" });
    };

    // ONE control closes the details: the cross of the dialog's header,
    // ahead of everything the content offers.
    let details = open();
    const closers = within(details).getAllByRole("button", {
      name: /fermer les détails/i,
    });
    expect(closers).toHaveLength(1);
    expect(closers[0]).toHaveClass("ds-dialog__close");
    expect(closers[0]).toHaveAttribute("title", "Fermer les détails");
    expect(within(details).getAllByRole("button")[0]).toBe(closers[0]);
    fireEvent.click(closers[0]!);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // A click inside the dialog keeps it; a click outside closes it.
    details = open();
    giveDialogBox(details);
    fireEvent.mouseDown(details, INSIDE_DIALOG);
    fireEvent.click(details, INSIDE_DIALOG);
    expect(
      screen.getByRole("dialog", { name: "Détails de la sélection" }),
    ).toBeInTheDocument();
    fireEvent.mouseDown(details, OUTSIDE_DIALOG);
    fireEvent.click(details, OUTSIDE_DIALOG);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    // Closing never touches the selection.
    expect(story).toHaveAttribute("aria-pressed", "true");
  });

  it("opens the device actions on request even with an empty offline library", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue({ kind: "none" });
    renderLibrary();
    await screen.findByRole("heading", {
      name: "Par quoi veux-tu commencer ?",
    });
    expect(
      screen.queryByRole("region", { name: "Actions pour la sélection" }),
    ).not.toBeInTheDocument();
    const details = openDetails();
    expect(
      within(details).getByRole("button", {
        name: "Réessayer la détection de l'appareil",
      }),
    ).toBeInTheDocument();
  });

  it("shows the loading state before the IPC call resolves", () => {
    mockGet.mockImplementation(() => new Promise(() => {}));
    renderLibrary();

    expect(screen.getByRole("progressbar")).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: /par quoi veux-tu commencer/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows an actionable empty state with active Créer CTAs that open the dialog", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    renderLibrary();

    expect(
      await screen.findByRole("heading", {
        name: /par quoi veux-tu commencer/i,
      }),
    ).toBeInTheDocument();

    // The welcome card exposes one creation entry, keyboard reachable
    // and enabled when the library is ready.
    const primaryCtas = screen.getAllByRole("button", {
      name: /créer une histoire/i,
    });
    expect(primaryCtas).toHaveLength(1);
    for (const cta of primaryCtas) {
      expect(cta).not.toBeDisabled();
      expect(cta).not.toHaveAttribute("aria-disabled", "true");
    }
    // The legacy "indisponible" reason must not be displayed anymore when
    // a handler is wired — the UI cannot be both actionable and reason-gated.
    expect(
      screen.queryByText(/création d'histoire indisponible/i),
    ).not.toBeInTheDocument();
  });

  it("shows a localized error and a Réessayer button when storage init fails", async () => {
    mockGet.mockRejectedValueOnce({
      code: "LOCAL_STORAGE_UNAVAILABLE",
      message: "Le stockage local est inaccessible.",
      userAction: "Vérifie les permissions puis relance.",
      details: null,
    });
    renderLibrary();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Le stockage local est inaccessible.");
    expect(alert).toHaveTextContent("Vérifie les permissions puis relance.");

    expect(
      screen.queryByRole("heading", { name: /par quoi veux-tu commencer/i }),
    ).not.toBeInTheDocument();

    expect(screen.getByRole("button", { name: /réessayer/i })).toBeEnabled();
  });

  it("wraps non-AppError rejections as UNKNOWN instead of fabricating a storage failure", async () => {
    mockGet.mockRejectedValueOnce(new Error("kaboom"));
    renderLibrary();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/une erreur inattendue/i);
    expect(alert).not.toHaveTextContent(/stockage local/i);
  });

  it("rejects a malformed overview payload instead of rendering it", async () => {
    mockGet.mockResolvedValueOnce({ unexpected: true } as never);
    renderLibrary();

    const alert = await screen.findByRole("alert");
    // A drifted wire shape now maps to the canonical LIBRARY_INCONSISTENT
    // surface — same treatment as a Rust-side duplicate-id error.
    expect(alert).toHaveTextContent(
      /bibliothèque incohérente, recharge nécessaire/i,
    );
    expect(alert).toHaveTextContent(/bibliothèque incohérente/i);
    expect(
      screen.queryByRole("heading", { name: /par quoi veux-tu commencer/i }),
    ).not.toBeInTheDocument();
  });

  it("retries the IPC call when Réessayer is pressed and recovers on success", async () => {
    const user = userEvent.setup();
    mockGet
      .mockRejectedValueOnce({
        code: "LOCAL_STORAGE_UNAVAILABLE",
        message: "Le stockage local est inaccessible.",
        userAction: "Vérifie les permissions puis relance.",
        details: null,
      })
      .mockResolvedValueOnce({ stories: [] });

    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /réessayer/i }));

    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: /par quoi veux-tu commencer/i }),
      ).toBeInTheDocument(),
    );

    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it("ignores a late response from a superseded IPC call (StrictMode race)", async () => {
    let resolveFirst!: (v: { stories: unknown[] }) => void;
    mockGet
      .mockImplementationOnce(
        () => new Promise((res) => (resolveFirst = res as never)),
      )
      .mockResolvedValueOnce({ stories: [] });

    renderLibrary({ strict: true });

    expect(
      await screen.findByRole("heading", {
        name: /par quoi veux-tu commencer/i,
      }),
    ).toBeInTheDocument();

    // Let the late ghost response settle into state (or fail to). waitFor
    // on an absence returns immediately — drain the microtask queue
    // explicitly so the ghost, if accepted by a racing setState, would
    // have rendered by now.
    resolveFirst({ stories: [{ id: "GHOST", title: "Fantôme" }] });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(screen.queryByText(/fantôme/i)).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: /par quoi veux-tu commencer/i }),
    ).toBeInTheDocument();
  });

  it("surfaces a timeout-shaped error from the IPC facade as UNKNOWN", async () => {
    mockGet.mockRejectedValueOnce({
      code: "UNKNOWN",
      message: "Rustory a mis trop de temps à charger la bibliothèque.",
      userAction: "Relance l'application.",
      details: null,
    });
    renderLibrary();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/mis trop de temps/i);
  });

  it("renders navigation and collection landmarks without an aside or automatic dialog", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    renderLibrary();
    await screen.findByRole("heading", { name: /par quoi veux-tu commencer/i });

    expect(
      screen.getByRole("navigation", { name: /navigation bibliothèque/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("main", { name: /collection d'histoires/i }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("anchors the empty state in the center column, never in the nav or the panel", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    renderLibrary();

    const main = await screen.findByRole("main", {
      name: /collection d'histoires/i,
    });
    expect(
      await within(main).findByRole("heading", {
        name: /par quoi veux-tu commencer/i,
      }),
    ).toBeInTheDocument();

    const nav = screen.getByRole("navigation", {
      name: /navigation bibliothèque/i,
    });
    expect(
      within(nav).queryByRole("heading", {
        name: /par quoi veux-tu commencer/i,
      }),
    ).not.toBeInTheDocument();
  });

  it("shows the Lunii Decision Panel with 'Aucun appareil connecté' once detection completes with kind=none", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    mockDevice.mockResolvedValueOnce({ kind: "none" });
    renderLibrary();
    await screen.findByRole("heading", { name: /par quoi veux-tu commencer/i });

    const panel = openDetails();
    await waitFor(() =>
      expect(
        within(panel).getAllByText(/aucun appareil connecté/i).length,
      ).toBeGreaterThan(0),
    );
  });

  it("preserves navigation and collection when an error is surfaced", async () => {
    mockGet.mockRejectedValueOnce({
      code: "LOCAL_STORAGE_UNAVAILABLE",
      message: "Le stockage local est inaccessible.",
      userAction: "Vérifie les permissions puis relance.",
      details: null,
    });
    renderLibrary();
    await screen.findByRole("alert");

    expect(
      screen.getByRole("navigation", { name: /navigation bibliothèque/i }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const main = screen.getByRole("main", {
      name: /collection d'histoires/i,
    });
    expect(within(main).getByRole("alert")).toBeInTheDocument();
  });

  // --- Selection + navigation ---

  it("clicking a card marks it selected and shows '1 histoire sélectionnée' in the panel", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [
        { id: "s1", title: "Le soleil" },
        { id: "s2", title: "La lune" },
      ],
    });
    renderLibrary();

    const card = await screen.findByRole("button", { name: /le soleil/i });
    await user.click(card);

    expect(card).toHaveAttribute("aria-pressed", "true");
    const panel = openDetails();
    expect(
      within(panel).getByText(/^1 histoire sélectionnée$/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/2 histoires — 1 sélectionnée/),
    ).toBeInTheDocument();
  });

  it("right-clicks a card, opens a context menu, and Supprimer → confirm deletes it", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [
        { id: "s1", title: "À supprimer" },
        { id: "s2", title: "Conservée" },
      ],
    });
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s2", title: "Conservée" }],
    });
    mockDeleteStories.mockResolvedValueOnce({ deletedIds: ["s1"] });
    renderLibrary();

    const card = await screen.findByRole("button", { name: /à supprimer/i });
    // Right-click opens our menu (not the browser's).
    fireEvent.contextMenu(card);
    const menu = await screen.findByRole("menu", {
      name: /actions pour à supprimer/i,
    });
    // Éditer + Supprimer are offered.
    expect(
      within(menu).getByRole("menuitem", { name: /^éditer$/i }),
    ).toBeInTheDocument();
    await user.click(
      within(menu).getByRole("menuitem", { name: /^supprimer$/i }),
    );

    // A confirmation dialog names the story; confirming deletes it.
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(/à supprimer/i);
    await user.click(
      within(dialog).getByRole("button", { name: /confirmer la suppression/i }),
    );
    await waitFor(() =>
      expect(mockDeleteStories).toHaveBeenCalledWith({ ids: ["s1"] }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /à supprimer/i }),
      ).not.toBeInTheDocument(),
    );
  });

  it("opens the delete confirmation on its confirming action; the cross and a click outside cancel it", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [{ id: "s1", title: "À supprimer" }],
    });
    renderLibrary();
    const card = await screen.findByRole("button", { name: /à supprimer/i });
    const openConfirmation = async (): Promise<HTMLElement> => {
      fireEvent.contextMenu(card);
      const menu = await screen.findByRole("menu", {
        name: /actions pour à supprimer/i,
      });
      await user.click(
        within(menu).getByRole("menuitem", { name: /^supprimer$/i }),
      );
      return screen.findByRole("dialog", { name: "Supprimer l'histoire ?" });
    };

    // The cross comes first in the dialog, yet a confirmation still opens
    // on its confirming action, as it always did.
    let dialog = await openConfirmation();
    const cross = within(dialog).getByRole("button", {
      name: "Fermer la fenêtre",
    });
    expect(within(dialog).getAllByRole("button")[0]).toBe(cross);
    expect(
      within(dialog).getByRole("button", { name: "Confirmer la suppression" }),
    ).toHaveFocus();
    await user.click(cross);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    dialog = await openConfirmation();
    giveDialogBox(dialog);
    fireEvent.mouseDown(dialog, OUTSIDE_DIALOG);
    fireEvent.click(dialog, OUTSIDE_DIALOG);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // Leaving a confirmation is never a confirmation.
    expect(mockDeleteStories).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: /à supprimer/i }),
    ).toBeInTheDocument();
  });

  it("exports a story as an archive from its menu and says where it went, without re-reading the library", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [
        { id: "s1", title: "Les Bestioles", sendable: true },
        { id: "s2", title: "Conservée" },
      ],
    });
    mockExportArchive.mockResolvedValueOnce({
      kind: "exported",
      destinationPath: "/home/moi/Les_Bestioles.zip",
      bytesWritten: 12_345_678,
      imageCount: 1,
      audioCount: 2,
    });
    renderLibrary();

    const card = await screen.findByRole("button", { name: /les bestioles/i });
    fireEvent.contextMenu(card);
    const menu = await screen.findByRole("menu", {
      name: /actions pour les bestioles/i,
    });
    // The export sits between the edit and the destructive action.
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Éditer", "Exporter en archive", "Supprimer"]);
    await user.click(
      within(menu).getByRole("menuitem", { name: "Exporter en archive" }),
    );

    // Rust gets the story and the suggested file name — never a path.
    await waitFor(() => expect(mockExportArchive).toHaveBeenCalledTimes(1));
    expect(mockExportArchive.mock.calls[0][0]).toEqual({
      storyId: "s1",
      suggestedFilename: "Les_Bestioles.zip",
    });
    expect(mockExportArchive.mock.calls[0][1]).toEqual(expect.any(Function));

    const panel = await screen.findByRole("region", {
      name: "Export en archive",
    });
    expect(within(panel).getByText("Archive exportée")).toBeInTheDocument();
    expect(
      within(panel).getByText("2 sons et 1 image · 12 Mo"),
    ).toBeInTheDocument();
    expect(
      within(panel).getByText("Exportée vers /home/moi/Les_Bestioles.zip"),
    ).toBeInTheDocument();
    // An export never changes the library: the overview is not re-read.
    expect(mockGet).toHaveBeenCalledTimes(1);

    await user.click(within(panel).getByRole("button", { name: "Fermer" }));
    expect(
      screen.queryByRole("region", { name: "Export en archive" }),
    ).not.toBeInTheDocument();
  });

  it("shows the export's progress, keeps the library usable and holds a second export meanwhile", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [
        { id: "s1", title: "Les Bestioles", sendable: true },
        { id: "s2", title: "Une autre", sendable: true },
      ],
    });
    let tick: ((percent: number) => void) | undefined;
    let settle: ((outcome: unknown) => void) | undefined;
    mockExportArchive.mockImplementationOnce(
      (_input: unknown, onProgress: (percent: number) => void) => {
        tick = onProgress;
        return new Promise((resolve) => {
          settle = resolve;
        });
      },
    );
    renderLibrary();

    fireEvent.contextMenu(
      await screen.findByRole("button", { name: /les bestioles/i }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "Exporter en archive" }),
    );

    // Before the first tick: the story is named, the bar is indeterminate.
    const panel = await screen.findByRole("region", {
      name: "Export en archive",
    });
    expect(
      within(panel).getByText("Export de « Les Bestioles » en archive"),
    ).toBeInTheDocument();
    expect(
      within(panel).getByRole("progressbar", { name: "Exportation en cours…" }),
    ).not.toHaveAttribute("aria-valuenow");

    act(() => tick?.(42));
    expect(
      within(panel).getByRole("progressbar", {
        name: "Exportation en cours… 42 %",
      }),
    ).toHaveAttribute("aria-valuenow", "42");

    // The library stays usable — another card still opens its menu — but a
    // second export waits for the first one.
    fireEvent.contextMenu(
      screen.getByRole("button", { name: /une autre/i }),
    );
    const otherMenu = await screen.findByRole("menu", {
      name: /actions pour une autre/i,
    });
    expect(
      within(otherMenu).getByRole("menuitem", { name: "Exporter en archive" }),
    ).toHaveAttribute("aria-disabled", "true");
    expect(
      within(otherMenu).getByRole("menuitem", { name: "Éditer" }),
    ).not.toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Escape}");
    expect(mockExportArchive).toHaveBeenCalledTimes(1);

    await act(async () => {
      settle?.({
        kind: "exported",
        destinationPath: "/home/moi/Les_Bestioles.zip",
        bytesWritten: 700_000_000,
        imageCount: 0,
        audioCount: 135,
      });
    });
    expect(
      await screen.findByText("135 sons · 700 Mo"),
    ).toBeInTheDocument();
  });

  it("says why a story cannot be exported, with no pointless retry", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [
        {
          id: "s1",
          title: "Sans audio",
          sendBlocker: "missingAudio",
        },
      ],
    });
    mockExportArchive.mockRejectedValueOnce({
      code: "EXPORT_FAILED",
      message:
        "Export impossible: un ou plusieurs épisodes de cette histoire n'ont pas d'audio.",
      userAction: "Ajoute un audio à chaque épisode, puis réessaie l'export.",
      details: { source: "story_pack", cause: "missing_audio" },
    });
    renderLibrary();

    fireEvent.contextMenu(
      await screen.findByRole("button", { name: /sans audio/i }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "Exporter en archive" }),
    );

    const panel = await screen.findByRole("region", {
      name: "Export en archive",
    });
    const alert = within(panel).getByRole("alert");
    expect(alert).toHaveTextContent("Exportation échouée");
    expect(alert).toHaveTextContent("« Sans audio »");
    expect(alert).toHaveTextContent(
      "Export impossible: un ou plusieurs épisodes de cette histoire n'ont pas d'audio.",
    );
    expect(alert).toHaveTextContent(
      "Ajoute un audio à chaque épisode, puis réessaie l'export.",
    );
    expect(
      within(panel)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Fermer"]);
  });

  it("lets a destination problem be fixed by picking another destination", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [{ id: "s1", title: "Les Bestioles", sendable: true }],
    });
    mockExportArchive
      .mockRejectedValueOnce({
        code: "EXPORT_DESTINATION_UNAVAILABLE",
        message: "Écriture refusée par le système pour ce dossier.",
        userAction: "Choisis un dossier où tu as les droits en écriture.",
        details: { source: "temp_create", kind: "permission_denied" },
      })
      .mockResolvedValueOnce({
        kind: "exported",
        destinationPath: "/home/moi/Documents/Les_Bestioles.zip",
        bytesWritten: 2_000_000,
        imageCount: 1,
        audioCount: 1,
      });
    renderLibrary();

    fireEvent.contextMenu(
      await screen.findByRole("button", { name: /les bestioles/i }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "Exporter en archive" }),
    );
    await user.click(
      await screen.findByRole("button", {
        name: "Choisir un autre emplacement",
      }),
    );

    // The same story is exported again — the dialog reopens Rust-side.
    await waitFor(() => expect(mockExportArchive).toHaveBeenCalledTimes(2));
    expect(mockExportArchive.mock.calls[1][0]).toEqual({
      storyId: "s1",
      suggestedFilename: "Les_Bestioles.zip",
    });
    expect(
      await screen.findByText(
        "Exportée vers /home/moi/Documents/Les_Bestioles.zip",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("does nothing visible when the save dialog is cancelled", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [{ id: "s1", title: "Les Bestioles", sendable: true }],
    });
    renderLibrary();

    fireEvent.contextMenu(
      await screen.findByRole("button", { name: /les bestioles/i }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "Exporter en archive" }),
    );
    await waitFor(() => expect(mockExportArchive).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Export en archive" }),
      ).not.toBeInTheDocument(),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("deletes the confirmed selection, clears it, and re-reads the overview", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [
        { id: "s1", title: "À supprimer" },
        { id: "s2", title: "Conservée" },
      ],
    });
    // The re-read AFTER the deletion answers without the removed story.
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s2", title: "Conservée" }],
    });
    mockDeleteStories.mockResolvedValueOnce({ deletedIds: ["s1"] });
    renderLibrary();

    await user.click(
      await screen.findByRole("button", { name: /à supprimer/i }),
    );
    const panel = openDetails();
    await user.click(
      within(panel).getByRole("button", { name: /^supprimer$/i }),
    );
    await user.click(
      within(panel).getByRole("button", { name: /confirmer la suppression/i }),
    );

    expect(mockDeleteStories).toHaveBeenCalledWith({ ids: ["s1"] });
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /à supprimer/i }),
      ).not.toBeInTheDocument(),
    );
    expect(
      screen.getByRole("button", { name: /conservée/i }),
    ).toBeInTheDocument();
    expect(
      within(panel).getByText(/^aucune histoire sélectionnée$/i),
    ).toBeInTheDocument();
  });

  it("deletes a local story and re-reads the device inventory so its alreadyImported stamp re-composes", async () => {
    const user = userEvent.setup();
    // A readable device whose pack Rust stamped `alreadyImported` from
    // THIS local story: deleting the story removes the provenance row,
    // so the stamp must flip OFF on the re-read — otherwise the copy
    // CTA stays blocked on a stale "déjà dans ta bibliothèque".
    const readableV3 = {
      kind: "supported" as const,
      family: "lunii" as const,
      firmwareCohort: "v3" as const,
      metadataFormatVersion: 7,
      deviceIdentifier: "0123456789abcdef0123456789abcdef",
      supportedOperations: {
        readLibrary: true,
        inspectStory: true,
        importStory: true,
        writeStory: true,
        deleteStory: true,
        sendArchive: true,
        reorderStories: true,
      },
    };
    mockDevice.mockResolvedValue(readableV3);
    mockDeviceLibrary.mockResolvedValue({
      kind: "readable",
      deviceIdentifier: readableV3.deviceIdentifier,
      stories: [
        {
          uuid: "11111111-1111-1111-1111-111111111111",
          shortId: "11111111",
          hidden: false,
          contentPresent: true,
          alreadyImported: true,
          title: null,
          titleSource: null,
          thumbnail: null,
        },
      ],
    });
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "À supprimer" }],
    });
    mockGet.mockResolvedValueOnce({ stories: [] });
    mockDeleteStories.mockResolvedValueOnce({ deletedIds: ["s1"] });
    renderLibrary();

    await user.click(
      await screen.findByRole("button", { name: /à supprimer/i }),
    );
    const panel = openDetails();
    await user.click(
      within(panel).getByRole("button", { name: /^supprimer$/i }),
    );
    await user.click(
      within(panel).getByRole("button", { name: /confirmer la suppression/i }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /à supprimer/i }),
      ).not.toBeInTheDocument(),
    );
    // The mount read plus the post-deletion re-read of the device truth.
    await waitFor(() => expect(mockDeviceLibrary).toHaveBeenCalledTimes(2));
  });

  it("keeps the library and the selection intact when the deletion fails, and surfaces the alert", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Increvable" }],
    });
    mockDeleteStories.mockRejectedValueOnce({
      code: "LOCAL_STORAGE_UNAVAILABLE",
      message: "Rustory n'a pas pu supprimer la sélection.",
      userAction: "Réessaie dans un instant.",
      details: null,
    });
    renderLibrary();

    await user.click(
      await screen.findByRole("button", { name: /increvable/i }),
    );
    const panel = openDetails();
    await user.click(
      within(panel).getByRole("button", { name: /^supprimer$/i }),
    );
    await user.click(
      within(panel).getByRole("button", { name: /confirmer la suppression/i }),
    );

    expect(await within(panel).findByRole("alert")).toHaveTextContent(
      /n'a pas pu supprimer la sélection/i,
    );
    // All-or-nothing: the card is still there, still selected — the user
    // can retry the same confirmed intent.
    expect(screen.getByRole("button", { name: /increvable/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("creates a story from a structured archive: dialog entry → review → accept → fresh card", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({ stories: [] });
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "arch-1", title: "Le pack du soir" }],
    });
    mockAnalyzeArchive.mockResolvedValueOnce({
      kind: "analyzed",
      quality: "clean",
      state: "recognized",
      findings: [
        {
          aspect: "envelope",
          category: "recognized",
          message: "Le pack de l'archive est présent et lisible.",
        },
      ],
      creatableSummary: {
        title: "Le pack du soir",
        nodeCount: 3,
        retainedMedia: ["cover.png"],
        discardedMedia: ["fond.bmp"],
      },
      archiveName: "Le pack du soir.zip",
      archivePath: "/home/user/Le pack du soir.zip",
    });
    renderLibrary();
    await screen.findByRole("heading", { name: /par quoi veux-tu commencer/i });

    // Enter the guided import choices from the empty-library creation card.
    await user.click(
      screen.getAllByRole("button", { name: /^créer une histoire$/i })[0],
    );
    await selectCreationStep(user, "import");
    await user.click(
      screen.getByRole("button", {
        name: "Choisir une archive de pack (.zip, .7z, .pk)…",
      }),
    );

    // The review surface renders the archive identity + the summary.
    expect(await screen.findByText("Le pack du soir.zip")).toBeInTheDocument();
    expect(screen.getByText(/médias écartés : fond\.bmp/i)).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: /^créer l'histoire$/i }),
    );
    await waitFor(() =>
      expect(mockAcceptArchive).toHaveBeenCalledWith({
        archivePath: "/home/user/Le pack du soir.zip",
      }),
    );
    // The overview re-read surfaces the fresh card.
    expect(
      await screen.findByRole("button", { name: /le pack du soir/i }),
    ).toBeInTheDocument();
  });

  // ----- SEVERAL pack archives in one gesture: the batch -----

  /** The verdict `analyze_structured_archive_at` gives one archive of a
   *  batch: creatable under `title`, or holding no pack when `title` is
   *  null. */
  function batchVerdict(archiveName: string, title: string | null) {
    return {
      kind: "analyzed",
      quality: title === null ? "unusable" : "clean",
      state: title === null ? "blocked" : "recognized",
      findings: [
        title === null
          ? {
              aspect: "envelope",
              category: "blocking",
              message:
                "L'archive ne contient pas de pack lisible : ni descripteur story.json, ni fichiers de pack en clair. Corrige l'archive puis relance l'analyse.",
            }
          : {
              aspect: "envelope",
              category: "recognized",
              message: "Le pack de l'archive est présent et lisible.",
            },
      ],
      ...(title === null
        ? {}
        : {
            creatableSummary: {
              title,
              nodeCount: 3,
              retainedMedia: ["cover.png"],
              discardedMedia: [],
            },
          }),
      archiveName,
      archivePath: `/home/user/${archiveName}`,
    };
  }

  function batchEntries(...names: string[]) {
    return names.map((archiveName) => ({
      kind: "archive",
      archiveName,
      archivePath: `/home/user/${archiveName}`,
    }));
  }

  it("creates a story from each of SEVERAL picked archives: one review, ONE acceptance, fresh cards", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({ stories: [] });
    mockGet.mockResolvedValue({
      stories: [
        { id: "b-1", title: "Le premier" },
        { id: "b-2", title: "Le second" },
      ],
    });
    mockAnalyzeArchive.mockResolvedValueOnce({
      kind: "archives",
      archives: batchEntries("Le premier.zip", "Le second.7z", "photos.zip"),
    });
    mockAnalyzeArchiveAt
      .mockResolvedValueOnce(batchVerdict("Le premier.zip", "Le premier"))
      .mockResolvedValueOnce(batchVerdict("Le second.7z", "Le second"))
      .mockResolvedValueOnce(batchVerdict("photos.zip", null));
    mockAcceptArchive
      .mockResolvedValueOnce({ id: "b-1", title: "Le premier" })
      .mockResolvedValueOnce({ id: "b-2", title: "Le second" });
    renderLibrary();
    await screen.findByRole("heading", { name: /par quoi veux-tu commencer/i });

    await user.click(
      screen.getAllByRole("button", { name: /^créer une histoire$/i })[0],
    );
    await selectCreationStep(user, "import");
    await user.click(
      screen.getByRole("button", {
        name: "Choisir une archive de pack (.zip, .7z, .pk)…",
      }),
    );

    // The batch has its own surface; the single-archive one stays idle.
    const surface = await screen.findByRole("region", {
      name: "Création depuis plusieurs archives de pack",
    });
    expect(
      screen.queryByRole("region", {
        name: "Création depuis une archive de pack",
      }),
    ).not.toBeInTheDocument();
    expect(
      await within(surface).findByText(
        "2 histoires seront créées. 1 archive ne peut pas être importée.",
      ),
    ).toBeInTheDocument();
    // Each archive was analyzed on its own, in the order picked.
    expect(mockAnalyzeArchiveAt.mock.calls.map(([input]) => input)).toEqual([
      { archivePath: "/home/user/Le premier.zip" },
      { archivePath: "/home/user/Le second.7z" },
      { archivePath: "/home/user/photos.zip" },
    ]);
    // Nothing is created before the ONE acceptance.
    expect(mockAcceptArchive).not.toHaveBeenCalled();

    await user.click(
      within(surface).getByRole("button", { name: "Créer les 2 histoires" }),
    );
    expect(
      await within(surface).findByText(
        "2 histoires créées dans ta bibliothèque",
        { selector: "span, .ds-state-chip *" },
      ),
    ).toBeInTheDocument();
    expect(mockAcceptArchive.mock.calls.map(([input]) => input)).toEqual([
      { archivePath: "/home/user/Le premier.zip" },
      { archivePath: "/home/user/Le second.7z" },
    ]);
    // The overview re-reads surface the fresh cards.
    expect(
      await screen.findByRole("button", { name: /le premier/i }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: /le second/i }),
    ).toBeInTheDocument();

    await user.click(within(surface).getByRole("button", { name: "Fermer" }));
    expect(
      screen.queryByRole("region", {
        name: "Création depuis plusieurs archives de pack",
      }),
    ).not.toBeInTheDocument();
  });

  it("routes SEVERAL dropped archives into the batch review, and abandoning creates nothing", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    mockAnalyzeDrop.mockResolvedValueOnce({
      kind: "archives",
      archives: batchEntries("a.zip", "b.zip"),
    });
    mockAnalyzeArchiveAt
      .mockResolvedValueOnce(batchVerdict("a.zip", "Histoire A"))
      .mockResolvedValueOnce(batchVerdict("b.zip", "Histoire B"));
    renderLibrary();

    // The mount pull hands the dropped batch straight to its surface.
    const surface = await screen.findByRole("region", {
      name: "Création depuis plusieurs archives de pack",
    });
    expect(
      await within(surface).findByRole("button", {
        name: "Créer les 2 histoires",
      }),
    ).toBeInTheDocument();

    await user.click(within(surface).getByRole("button", { name: "Abandonner" }));
    expect(
      screen.queryByRole("region", {
        name: "Création depuis plusieurs archives de pack",
      }),
    ).not.toBeInTheDocument();
    expect(mockAcceptArchive).not.toHaveBeenCalled();
    // The terminal gesture of a drop-fed batch also clears the channel.
    expect(mockDiscardDrop).toHaveBeenCalled();
  });

  it("routes SEVERAL OS-opened archives into the batch review", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    mockAnalyzeOsOpen.mockResolvedValueOnce({
      kind: "archives",
      archives: batchEntries("a.zip", "b.7z"),
    });
    mockAnalyzeArchiveAt
      .mockResolvedValueOnce(batchVerdict("a.zip", "Histoire A"))
      .mockResolvedValueOnce(batchVerdict("b.7z", null));
    renderLibrary();

    const surface = await screen.findByRole("region", {
      name: "Création depuis plusieurs archives de pack",
    });
    expect(
      await within(surface).findByText(
        "1 histoire sera créée. 1 archive ne peut pas être importée.",
      ),
    ).toBeInTheDocument();
    expect(
      within(surface).getByRole("button", { name: "Créer l'histoire" }),
    ).toBeInTheDocument();
  });

  it("keeps the import entries inert, with the reason, while a batch is analyzed", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    mockAnalyzeDrop.mockResolvedValueOnce({
      kind: "archives",
      archives: batchEntries("a.zip", "b.zip"),
    });
    // The first analysis never settles: the batch stays in flight.
    mockAnalyzeArchiveAt.mockImplementation(() => new Promise(() => {}));
    renderLibrary();
    await screen.findByRole("progressbar", {
      name: "Analyse des archives… 0 / 2",
    });

    await user.click(
      screen.getAllByRole("button", { name: /^créer une histoire$/i })[0],
    );
    await selectCreationStep(user, "import");
    const entry = screen.getByRole("button", {
      name: "Choisir une archive de pack (.zip, .7z, .pk)…",
    });
    expect(entry).toHaveAttribute("aria-disabled", "true");
    await user.click(entry);
    // An inert entry opens no picker.
    expect(mockAnalyzeArchive).not.toHaveBeenCalled();
    expect(
      screen.getAllByText(
        "Une opération est déjà en cours. Termine-la avant de continuer.",
      ).length,
    ).toBeGreaterThan(0);
  });

  it("declines an archive dropped while a batch is being created, with the calm busy copy", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    mockAnalyzeDrop.mockResolvedValueOnce({
      kind: "archives",
      archives: batchEntries("a.zip", "b.zip"),
    });
    mockAnalyzeArchiveAt
      .mockResolvedValueOnce(batchVerdict("a.zip", "Histoire A"))
      .mockResolvedValueOnce(batchVerdict("b.zip", "Histoire B"));
    // The first creation never settles: the batch stays in flight.
    mockAcceptArchive.mockImplementation(() => new Promise(() => {}));
    renderLibrary();
    const surface = await screen.findByRole("region", {
      name: "Création depuis plusieurs archives de pack",
    });
    await user.click(
      await within(surface).findByRole("button", {
        name: "Créer les 2 histoires",
      }),
    );
    await within(surface).findByRole("progressbar", {
      name: "Import en cours… 0 / 2",
    });

    // A new drop arrives: the living batch is never interrupted.
    mockDiscardDrop.mockClear();
    act(() => {
      useDropShell.getState().raiseSignal();
    });
    // The calm copy lands in the persistent live region and in its panel.
    expect(
      (
        await screen.findAllByText(
          "Une opération est déjà en cours dans la bibliothèque. Termine-la, puis dépose à nouveau ton fichier ou ton dossier.",
        )
      ).length,
    ).toBeGreaterThan(0);
    expect(mockDiscardDrop).toHaveBeenCalled();
    expect(
      within(surface).getByRole("progressbar", {
        name: "Import en cours… 0 / 2",
      }),
    ).toBeInTheDocument();
  });

  it("routes a dropped .zip settlement into the archive review, then accepts it", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({ stories: [] });
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "arch-2", title: "Pack déposé" }],
    });
    mockAnalyzeDrop.mockResolvedValueOnce({
      kind: "archive",
      quality: "clean",
      state: "recognized",
      findings: [
        {
          aspect: "envelope",
          category: "recognized",
          message: "Le pack de l'archive est présent et lisible.",
        },
      ],
      creatableSummary: {
        title: "Pack déposé",
        nodeCount: 2,
        retainedMedia: [],
        discardedMedia: [],
      },
      archiveName: "Pack déposé.zip",
      archivePath: "/home/user/Pack déposé.zip",
    });
    mockAcceptArchive.mockResolvedValueOnce({
      id: "arch-2",
      title: "Pack déposé",
      importState: "recognized",
    });
    renderLibrary();

    // The mount pull settles the pending drop directly into the archive
    // review — no picker, no analyzing state.
    const surface = await screen.findByRole("region", {
      name: /création depuis une archive de pack/i,
    });
    expect(within(surface).getByText("Pack déposé.zip")).toBeInTheDocument();

    await user.click(
      within(surface).getByRole("button", { name: /^créer l'histoire$/i }),
    );
    await waitFor(() =>
      expect(mockAcceptArchive).toHaveBeenCalledWith({
        archivePath: "/home/user/Pack déposé.zip",
      }),
    );
    expect(
      await screen.findByRole("button", { name: /pack déposé/i }),
    ).toBeInTheDocument();
  });

  it("routes an OS-opened .zip settlement into the archive review", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    mockAnalyzeOsOpen.mockResolvedValueOnce({
      kind: "archive",
      quality: "clean",
      state: "recognized",
      findings: [
        {
          aspect: "envelope",
          category: "recognized",
          message: "Le pack de l'archive est présent et lisible.",
        },
      ],
      creatableSummary: {
        title: "Pack ouvert",
        nodeCount: 1,
        retainedMedia: [],
        discardedMedia: [],
      },
      archiveName: "Pack ouvert.zip",
      archivePath: "/home/user/Pack ouvert.zip",
    });
    renderLibrary();

    const surface = await screen.findByRole("region", {
      name: /création depuis une archive de pack/i,
    });
    expect(within(surface).getByText("Pack ouvert.zip")).toBeInTheDocument();
    expect(
      within(surface).getByRole("button", { name: /^créer l'histoire$/i }),
    ).toBeInTheDocument();
  });

  // ----- The gestures of a file manager on the library -----

  const FOUR_STORIES = {
    stories: [
      { id: "s1", title: "Le soleil" },
      { id: "s2", title: "La lune" },
      { id: "s3", title: "La mer" },
      { id: "s4", title: "Le vent" },
    ],
  };
  /** The titles of the story cards shown as selected, in the order shown
   *  (the cards alone: the view switch is a pressed button too). */
  function pressedTitles(): string[] {
    return [
      ...document.querySelectorAll<HTMLElement>(
        '.story-card__focusable[aria-pressed="true"]',
      ),
    ].map((card) => card.getAttribute("aria-label") ?? "");
  }

  it("selects every story between two clicks with Shift, all of them with Ctrl+A, none with Escape", async () => {
    mockGet.mockResolvedValue(FOUR_STORIES);
    renderLibrary();
    // Shown by title: La lune, La mer, Le soleil, Le vent.
    fireEvent.click(await screen.findByRole("button", { name: "La lune" }));
    fireEvent.click(screen.getByRole("button", { name: "Le soleil" }), {
      shiftKey: true,
    });
    expect(pressedTitles()).toEqual(["La lune", "La mer", "Le soleil"]);
    expect(
      within(openDetails()).getByText(/^3 histoires sélectionnées$/i),
    ).toBeInTheDocument();
    // Behind an open window the keys are that window's: nothing changes.
    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(pressedTitles()).toEqual(["La lune", "La mer", "Le soleil"]);
    closeDetails();

    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    expect(pressedTitles()).toEqual([
      "La lune",
      "La mer",
      "Le soleil",
      "Le vent",
    ]);
    expect(
      within(openDetails()).getByText(/^4 histoires sélectionnées$/i),
    ).toBeInTheDocument();
    closeDetails();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(pressedTitles()).toEqual([]);
    expect(
      screen.queryByRole("region", { name: "Actions pour la sélection" }),
    ).not.toBeInTheDocument();
  });

  it("selects the same range with Alt+click, and adds a second range with Ctrl held", async () => {
    mockGet.mockResolvedValue(FOUR_STORIES);
    renderLibrary();
    fireEvent.click(await screen.findByRole("button", { name: "La mer" }));
    fireEvent.click(screen.getByRole("button", { name: "La lune" }), {
      altKey: true,
    });
    expect(pressedTitles()).toEqual(["La lune", "La mer"]);
    // Ctrl+click picks another story, Ctrl+Shift+click adds up to it.
    fireEvent.click(screen.getByRole("button", { name: "Le vent" }), {
      ctrlKey: true,
    });
    expect(pressedTitles()).toEqual(["La lune", "La mer", "Le vent"]);
    fireEvent.click(screen.getByRole("button", { name: "Le soleil" }), {
      ctrlKey: true,
      shiftKey: true,
    });
    expect(pressedTitles()).toEqual([
      "La lune",
      "La mer",
      "Le soleil",
      "Le vent",
    ]);
  });

  it("selects with Ctrl+A only the stories a search still shows", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue(FOUR_STORIES);
    renderLibrary();
    await screen.findByRole("button", { name: "La lune" });
    const search = screen.getByRole("searchbox");
    await user.type(search, "la ");
    // While the user types, Ctrl+A is the field's.
    fireEvent.keyDown(search, { key: "a", ctrlKey: true });
    expect(pressedTitles()).toEqual([]);
    search.blur();
    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    expect(pressedTitles()).toEqual(["La lune", "La mer"]);
  });

  it("keeps the drafts' selection apart: Ctrl+A there selects the drafts shown, not the library", async () => {
    mockGet.mockResolvedValue(FOUR_STORIES);
    const router = renderLibrary({ initialScreen: "drafts" });
    await screen.findByRole("button", { name: "La lune" });
    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    expect(pressedTitles()).toHaveLength(4);
    // The library has a selection of its own, still empty.
    await act(async () => {
      await router.navigate("/library");
    });
    await screen.findByRole("heading", { level: 1, name: /ma bibliothèque/i });
    await screen.findByRole("button", { name: "La lune" });
    expect(pressedTitles()).toEqual([]);
  });

  it("moves the selection from card to card with the arrows, and asks before deleting on Delete", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue(FOUR_STORIES);
    renderLibrary();
    // Shown by title: La lune, La mer, Le soleil, Le vent.
    const lune = await screen.findByRole("button", { name: "La lune" });
    fireEvent.click(lune);
    lune.focus();
    fireEvent.keyDown(lune, { key: "ArrowRight" });
    const mer = screen.getByRole("button", { name: "La mer" });
    expect(mer).toHaveFocus();
    expect(pressedTitles()).toEqual(["La mer"]);

    // Delete acts on the card the arrow reached — and only asks.
    fireEvent.keyDown(window, { key: "Delete" });
    let dialog = await screen.findByRole("dialog", {
      name: "Supprimer l'histoire ?",
    });
    expect(dialog).toHaveTextContent("« La mer » sera définitivement supprimée");
    // Under the confirmation the key is that window's: nothing more opens.
    fireEvent.keyDown(window, { key: "Delete" });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    await user.click(within(dialog).getByRole("button", { name: "Annuler" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mockDeleteStories).not.toHaveBeenCalled();
    expect(pressedTitles()).toEqual(["La mer"]);
    // The confirmation left, the card has the focus again: the arrows go on.
    expect(mer).toHaveFocus();

    // Shift+arrow extends the selection; Delete then asks for both.
    fireEvent.keyDown(mer, { key: "ArrowRight", shiftKey: true });
    expect(pressedTitles()).toEqual(["La mer", "Le soleil"]);
    expect(screen.getByRole("button", { name: "Le soleil" })).toHaveFocus();
    let settle!: (outcome: unknown) => void;
    mockDeleteStories.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    );
    fireEvent.keyDown(window, { key: "Delete" });
    dialog = await screen.findByRole("dialog", {
      name: "Supprimer 2 histoires ?",
    });
    expect(mockDeleteStories).not.toHaveBeenCalled();
    await user.click(
      within(dialog).getByRole("button", { name: "Confirmer la suppression" }),
    );
    await waitFor(() =>
      expect(mockDeleteStories).toHaveBeenCalledWith({ ids: ["s3", "s1"] }),
    );
    // While the deletion runs the key is held back, like the bar's button.
    fireEvent.keyDown(window, { key: "Delete" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    mockGet.mockResolvedValue({
      stories: [
        { id: "s2", title: "La lune" },
        { id: "s4", title: "Le vent" },
      ],
    });
    await act(async () => {
      settle({ deletedIds: ["s3", "s1"] });
    });
    expect(mockDeleteStories).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "La mer" }),
      ).not.toBeInTheDocument(),
    );
    // The card that had the focus is gone: the one that took its place has
    // it, selected by nothing — and an arrow goes on from there.
    const vent = screen.getByRole("button", { name: "Le vent" });
    expect(vent).toHaveFocus();
    expect(pressedTitles()).toEqual([]);
    fireEvent.keyDown(vent, { key: "ArrowLeft" });
    expect(pressedTitles()).toEqual(["La lune"]);
  });

  it("does nothing on Delete without a selection, nor while the user types in the search field", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue(FOUR_STORIES);
    renderLibrary();
    await screen.findByRole("button", { name: "La lune" });
    fireEvent.keyDown(window, { key: "Delete" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "La lune" }));
    const search = screen.getByRole("searchbox");
    await user.type(search, "la");
    fireEvent.keyDown(search, { key: "Delete" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("asks on Delete for the drafts selected, on the drafts' screen", async () => {
    mockGet.mockResolvedValue(FOUR_STORIES);
    renderLibrary({ initialScreen: "drafts" });
    await screen.findByRole("button", { name: "La lune" });
    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    fireEvent.keyDown(window, { key: "Delete" });
    expect(
      await screen.findByRole("dialog", { name: "Supprimer 4 histoires ?" }),
    ).toBeInTheDocument();
    expect(mockDeleteStories).not.toHaveBeenCalled();
  });

  it("Ctrl+click on a second card toggles multi-selection and disables Éditer with the canonical reason", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [
        { id: "s1", title: "Le soleil" },
        { id: "s2", title: "La lune" },
      ],
    });
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    await user.keyboard("{Control>}");
    await user.click(screen.getByRole("button", { name: /la lune/i }));
    await user.keyboard("{/Control}");

    const panel = openDetails();
    expect(
      within(panel).getByText(/^2 histoires sélectionnées$/i),
    ).toBeInTheDocument();

    const edit = within(panel).getByRole("button", { name: /^éditer$/i });
    expect(edit).toHaveAttribute("aria-disabled", "true");
    const reason = document.getElementById(
      edit.getAttribute("aria-describedby") as string,
    );
    expect(reason).toHaveTextContent(
      /reprise indisponible: sélection multiple/i,
    );
  });

  it("clicking outside cards (inside the main collection header) does not touch the selection", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    expect(useLibraryShell.getState().selectedStoryIds.has("s1")).toBe(true);

    // The previous revision of this test clicked on the `<nav>` "Filtres"
    // heading; that region is inside the nav landmark, not the collection
    // header. Target the collection's own h1 so we actually exercise a
    // click inside the `<main>` that carries the cards.
    const main = screen.getByRole("main", {
      name: /collection d'histoires/i,
    });
    const title = within(main).getByRole("heading", {
      name: /bibliothèque/i,
    });
    await user.click(title);
    expect(useLibraryShell.getState().selectedStoryIds.has("s1")).toBe(true);
  });

  it("double-clicking a card navigates to /story/:id/edit", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    const router = renderLibrary();

    await user.dblClick(
      await screen.findByRole("button", { name: /le soleil/i }),
    );

    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/story/s1/edit"),
    );
    expect(screen.getByTestId("story-edit-stub")).toBeInTheDocument();
  });

  it("encodes the id with encodeURIComponent before building the edit URL", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "abc/space id", title: "Titre spécial" }],
    });
    const router = renderLibrary();

    await user.dblClick(
      await screen.findByRole("button", { name: /titre spécial/i }),
    );

    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        "/story/abc%2Fspace%20id/edit",
      ),
    );
  });

  it("selecting a single card then clicking Éditer in the panel navigates to /story/:id/edit", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    const router = renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));

    const panel = openDetails();
    await user.click(within(panel).getByRole("button", { name: /^éditer$/i }));

    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/story/s1/edit"),
    );
  });

  it("derives a 'present' selection so a stale id cannot activate Éditer before the prune effect flushes", async () => {
    // Seed a lingering selection for an id the fresh overview does NOT
    // contain. Before the prune effect runs, the render still reads the
    // store; the route MUST NOT let that stale id light up the Éditer CTA.
    useLibraryShell.setState({ selectedStoryIds: new Set(["ghost"]) });
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    renderLibrary();

    await screen.findByRole("button", { name: /le soleil/i });

    const panel = openDetails();
    // The chip reflects "0" selection for this render — ghost is filtered.
    const region = within(panel).getByRole("region", {
      name: /sélection courante/i,
    });
    expect(region).toHaveTextContent(/aucune histoire sélectionnée/i);
    const edit = within(region).getByRole("button", { name: /^éditer$/i });
    expect(edit).toHaveAttribute("aria-disabled", "true");
  });

  it("renders the LIBRARY_INCONSISTENT canonical title when the Rust side reports duplicate ids", async () => {
    mockGet.mockRejectedValueOnce({
      code: "LIBRARY_INCONSISTENT",
      message: "La bibliothèque locale contient des histoires en double.",
      userAction: "Recharge Rustory pour reconstruire la vue cohérente.",
      details: null,
    });
    renderLibrary();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      /bibliothèque incohérente, recharge nécessaire/i,
    );
    expect(alert.textContent ?? "").toMatch(
      /bibliothèque locale contient des histoires en double/i,
    );
  });

  it("renders the cached overview immediately on remount (stale-while-revalidate)", async () => {
    // Priming render: populate the hook-local cache.
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    const firstRouter = renderLibrary();
    await screen.findByRole("button", { name: /le soleil/i });

    // Navigate away so the route unmounts; the hook cache must survive.
    firstRouter.navigate("/story/s1/edit");
    await waitFor(() =>
      expect(firstRouter.state.location.pathname).toBe("/story/s1/edit"),
    );

    // Re-render the library while the next IPC call is still pending.
    mockGet.mockImplementationOnce(() => new Promise(() => {}));
    firstRouter.navigate("/library");
    await waitFor(() =>
      expect(firstRouter.state.location.pathname).toBe("/library"),
    );

    // Card is visible immediately from the cache — no `loading` flash.
    expect(
      await screen.findByRole("button", { name: /le soleil/i }),
    ).toBeInTheDocument();
  });

  it("prunes a stale selection when the overview no longer contains the selected id", async () => {
    // Seed a lingering selection — could come from a previous in-memory
    // session or from a future refresh path.
    useLibraryShell.setState({ selectedStoryIds: new Set(["s1"]) });
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s2", title: "La lune" }],
    });

    renderLibrary();

    await waitFor(() =>
      expect(useLibraryShell.getState().selectedStoryIds.has("s1")).toBe(false),
    );
    expect(useLibraryShell.getState().selectedStoryIds.size).toBe(0);
  });

  it.each([
    {
      initialScreen: "library" as const,
      stories: [],
      caseName: "empty library",
    },
    { initialScreen: "drafts" as const, stories: [], caseName: "empty drafts" },
    {
      initialScreen: "library" as const,
      stories: [{ id: "native", title: "Mon brouillon" }],
      caseName: "populated library",
    },
    {
      initialScreen: "drafts" as const,
      stories: [{ id: "native", title: "Mon brouillon" }],
      caseName: "populated drafts",
    },
    {
      initialScreen: "drafts" as const,
      stories: [
        { id: "imported", title: "Importée", importState: "resolved" as const },
      ],
      caseName: "drafts with only imported stories in storage",
    },
  ])(
    "opens only the three creation choices from $caseName",
    async ({ initialScreen, stories }) => {
      const user = userEvent.setup();
      mockGet.mockResolvedValue({ stories });
      renderLibrary({ initialScreen });
      if (
        stories.length === 0 ||
        (initialScreen === "drafts" &&
          stories.every((story) => "importState" in story))
      ) {
        await screen.findByRole("heading", {
          name:
            initialScreen === "drafts"
              ? "Aucun brouillon pour l'instant"
              : "Par quoi veux-tu commencer ?",
        });
      } else {
        await screen.findByRole("button", { name: "Mon brouillon" });
      }
      await user.click(
        await screen.findByRole("button", { name: "Créer une histoire" }),
      );
      const dialog = screen.getByRole("dialog", {
        name: "Que veux-tu faire ?",
      });
      expect(
        within(dialog)
          .getAllByRole("button")
          .map(
            (button) => button.getAttribute("aria-label") ?? button.textContent,
          ),
      ).toEqual([
        "Fermer la fenêtre",
        "Écrire une histoire",
        "Importer",
        "Depuis une page web",
        "Annuler",
      ]);
      expect(within(dialog).queryByRole("textbox")).not.toBeInTheDocument();
      expect(
        within(dialog).queryByRole("button", { name: "Choisir un dossier…" }),
      ).not.toBeInTheDocument();
      expect(mockCreateStory).not.toHaveBeenCalled();
      expect(mockAnalyzeArtifact).not.toHaveBeenCalled();
      expect(mockAnalyzeFolder).not.toHaveBeenCalled();
      expect(mockAnalyzeArchive).not.toHaveBeenCalled();
      expect(mockFetchWebPreview).not.toHaveBeenCalled();
    },
  );

  it.each(["empty", "populated"] as const)(
    "opens the format choices from the %s library import action before any picker",
    async (libraryState) => {
      const user = userEvent.setup();
      mockGet.mockResolvedValue({
        stories:
          libraryState === "empty"
            ? []
            : [{ id: "native", title: "Mon brouillon" }],
      });
      renderLibrary();
      if (libraryState === "empty")
        await screen.findByRole("heading", {
          name: "Par quoi veux-tu commencer ?",
        });
      else await screen.findByRole("button", { name: "Mon brouillon" });
      await user.click(
        screen.getByRole("button", { name: "Importer une histoire" }),
      );
      const dialog = screen.getByRole("dialog", {
        name: "Comment veux-tu importer ?",
      });
      expect(within(dialog).queryByRole("textbox")).not.toBeInTheDocument();
      expect(
        within(dialog)
          .getAllByRole("button")
          .map(
            (button) => button.getAttribute("aria-label") ?? button.textContent,
          ),
      ).toEqual([
        "Fermer la fenêtre",
        "Choisir un fichier .rustory…",
        "Choisir un dossier…",
        "Choisir une archive de pack (.zip, .7z, .pk)…",
        "Démarrer depuis une source externe (RSS)",
        "Retour",
      ]);
      expect(mockAnalyzeArtifact).not.toHaveBeenCalled();
      expect(mockAnalyzeFolder).not.toHaveBeenCalled();
      expect(mockAnalyzeArchive).not.toHaveBeenCalled();
      await user.click(
        within(dialog).getByRole("button", {
          name: "Choisir un fichier .rustory…",
        }),
      );
      expect(mockAnalyzeArtifact).toHaveBeenCalledOnce();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    },
  );

  it("opens the Créer dialog when the header CTA is pressed", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    renderLibrary();

    // Wait for the library to render so the header CTA is mounted.
    await screen.findByRole("button", { name: /le soleil/i });
    const headerCta = screen.getByRole("button", {
      name: /créer une histoire/i,
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(headerCta);
    expect(
      screen.getByRole("dialog", { name: "Que veux-tu faire ?" }),
    ).toBeInTheDocument();
    const dialog = await selectCreationStep(user, "title");
    expect(within(dialog).getByLabelText(/^titre$/i)).toBeInTheDocument();
  });

  it("keeps the folder entry inert while a .rustory analysis is in flight (cross-flow exclusivity)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    // A `.rustory` analysis that never settles: the import flow stays busy.
    mockAnalyzeArtifact.mockImplementationOnce(() => new Promise(() => {}));
    renderLibrary();

    await screen.findByRole("button", { name: /le soleil/i });
    await user.click(
      screen.getByRole("button", { name: /importer une histoire/i }),
    );
    await user.click(
      screen.getByRole("button", { name: "Choisir un fichier .rustory…" }),
    );

    await user.click(
      screen.getByRole("button", { name: /créer une histoire/i }),
    );
    await selectCreationStep(user, "import");
    const dialog = await screen.findByRole("dialog");
    const folderButton = within(dialog).getByRole("button", {
      name: "Choisir un dossier…",
    });
    expect(folderButton).toHaveAttribute("aria-disabled", "true");
    await user.click(folderButton);
    // No second native dialog may open: the folder analysis is never
    // started and the creation dialog stays where the user left it.
    expect(mockAnalyzeFolder).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("keeps the collection's import CTA inert while an RSS fetch is in flight (cross-flow exclusivity)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    // An RSS fetch that never settles: the flow stays busy.
    mockFetchRssPreview.mockImplementationOnce(() => new Promise(() => {}));
    renderLibrary();

    await screen.findByRole("button", { name: /le soleil/i });
    // Open the creation dialog and hand over to the RSS flow.
    await user.click(
      screen.getByRole("button", { name: /créer une histoire/i }),
    );
    await selectCreationStep(user, "import");
    await user.click(
      await screen.findByRole("button", {
        name: "Démarrer depuis une source externe (RSS)",
      }),
    );
    // Type an address and fetch — the flow is now busy.
    await user.type(
      screen.getByLabelText("Adresse du flux RSS"),
      "https://exemple.fr/flux.xml",
    );
    await user.click(screen.getByRole("button", { name: "Récupérer le flux" }));
    expect(mockFetchRssPreview).toHaveBeenCalledTimes(1);

    const importButton = screen.getByRole("button", {
      name: /importer une histoire/i,
    });
    expect(importButton).toBeDisabled();
    await user.click(importButton);
    expect(mockAnalyzeArtifact).not.toHaveBeenCalled();
  });

  it("keeps the collection's import CTA inert while a web fetch is in flight (cross-flow exclusivity)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockReadContentSourcePolicy.mockResolvedValue(
      WEB_ENABLED_CONTENT_SOURCE_POLICY,
    );
    // A web fetch that never settles: the flow stays busy.
    mockFetchWebPreview.mockImplementation(() => new Promise(() => {}));
    renderLibrary();

    await screen.findByRole("button", { name: /le soleil/i });
    // Open the creation dialog and hand over to the web flow.
    await user.click(
      screen.getByRole("button", { name: /créer une histoire/i }),
    );
    await selectCreationStep(user, "web");
    // Type an address and fetch — the flow is now busy.
    await user.type(
      screen.getByLabelText("Adresse de la page web"),
      WEB_PAGE_URL,
    );
    await user.click(screen.getByRole("button", { name: "Récupérer la page" }));
    expect(mockFetchWebPreview).toHaveBeenCalledTimes(1);

    const importButton = screen.getByRole("button", {
      name: /importer une histoire/i,
    });
    expect(importButton).toBeDisabled();
    await user.click(importButton);
    expect(mockAnalyzeArtifact).not.toHaveBeenCalled();
  });

  it("keeps the folder entry inert while an RSS review surface is open (cross-flow exclusivity)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    renderLibrary();

    await screen.findByRole("button", { name: /le soleil/i });
    // Open the RSS surface through the dialog's third entry: the flow is
    // now ACTIVE (surface open) even though nothing is in flight yet.
    await user.click(
      screen.getByRole("button", { name: /créer une histoire/i }),
    );
    await selectCreationStep(user, "import");
    await user.click(
      await screen.findByRole("button", {
        name: "Démarrer depuis une source externe (RSS)",
      }),
    );
    expect(screen.getByLabelText("Adresse du flux RSS")).toBeInTheDocument();

    // Re-open the creation dialog: both secondary entries are inert while
    // the RSS surface is open — two review surfaces must never stack.
    await user.click(
      screen.getByRole("button", { name: /créer une histoire/i }),
    );
    await selectCreationStep(user, "import");
    const dialog = await screen.findByRole("dialog");
    const folderButton = within(dialog).getByRole("button", {
      name: "Choisir un dossier…",
    });
    expect(folderButton).toHaveAttribute("aria-disabled", "true");
    await user.click(folderButton);
    expect(mockAnalyzeFolder).not.toHaveBeenCalled();
    const rssButton = within(dialog).getByRole("button", {
      name: "Démarrer depuis une source externe (RSS)",
    });
    expect(rssButton).toHaveAttribute("aria-disabled", "true");
  });

  it("opens the web surface from the dialog, fetches on the CTA and commits the FULL page", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockReadContentSourcePolicy.mockResolvedValueOnce(
      WEB_ENABLED_CONTENT_SOURCE_POLICY,
    );
    mockFetchWebPreview.mockResolvedValueOnce(WEB_PREVIEW_FIXTURE);
    renderLibrary();

    await screen.findByRole("button", { name: /le soleil/i });
    // Open the creation dialog and hand over to the web flow.
    await user.click(
      screen.getByRole("button", { name: /créer une histoire/i }),
    );
    const choice = screen.getByRole("dialog", { name: "Que veux-tu faire ?" });
    await user.click(
      within(choice).getByRole("button", { name: "Depuis une page web" }),
    );
    expect(
      screen.getByRole("dialog", { name: "Depuis une page web" }),
    ).toBeInTheDocument();
    expect(mockFetchWebPreview).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Adresse de la page web")).toBeInTheDocument();
    await user.type(
      screen.getByLabelText("Adresse de la page web"),
      WEB_PAGE_URL,
    );
    await user.click(screen.getByRole("button", { name: "Récupérer la page" }));
    expect(mockFetchWebPreview).toHaveBeenCalledExactlyOnceWith(WEB_PAGE_URL);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Adresse de la page web")).toHaveValue(
      WEB_PAGE_URL,
    );
    // The review lists every previewed episode, in page order.
    expect(await screen.findByText("Épisode 1")).toBeInTheDocument();
    expect(screen.getByText("Épisode 2")).toBeInTheDocument();
    // The single CTA commits the FULL page at its reviewed checksum —
    // never a single-episode selection.
    await user.click(screen.getByRole("button", { name: "Créer l'histoire" }));
    expect(mockAcceptWebCreation).toHaveBeenCalledWith(
      WEB_PAGE_URL,
      WEB_PREVIEW_FIXTURE.pageChecksum,
    );
  });

  it("preserves the submitted web address in the review surface so a failed fetch can retry it", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [{ id: "s1", title: "Le soleil" }] });
    mockReadContentSourcePolicy.mockResolvedValue(
      WEB_ENABLED_CONTENT_SOURCE_POLICY,
    );
    mockFetchWebPreview
      .mockRejectedValueOnce({
        code: "IMPORT_FAILED",
        message: "La page est temporairement inaccessible.",
        userAction: "Réessaie la récupération.",
        details: null,
      })
      .mockResolvedValueOnce(WEB_PREVIEW_FIXTURE);
    renderLibrary();
    await user.click(
      await screen.findByRole("button", { name: "Créer une histoire" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Depuis une page web" }),
    );
    await user.type(
      screen.getByLabelText("Adresse de la page web"),
      WEB_PAGE_URL,
    );
    await user.click(screen.getByRole("button", { name: "Récupérer la page" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("La page est temporairement inaccessible.");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Adresse de la page web")).toHaveValue(
      WEB_PAGE_URL,
    );
    await user.click(within(alert).getByRole("button", { name: "Réessayer" }));
    expect(await screen.findByText("Épisode 1")).toBeInTheDocument();
    expect(mockFetchWebPreview.mock.calls).toEqual([
      [WEB_PAGE_URL],
      [WEB_PAGE_URL],
    ]);
    expect(mockAcceptWebCreation).not.toHaveBeenCalled();
  });

  it("keeps the folder, RSS and web entries inert while the web surface is open (cross-flow exclusivity)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    // The dialog re-reads the policy on EVERY opening — the sticky mock
    // keeps the 4-line policy across both opens.
    mockReadContentSourcePolicy.mockResolvedValue(
      WEB_ENABLED_CONTENT_SOURCE_POLICY,
    );
    renderLibrary();

    await screen.findByRole("button", { name: /le soleil/i });
    // Open the web surface: the flow is ACTIVE (surface open) even though
    // nothing is in flight yet.
    await user.click(
      screen.getByRole("button", { name: /créer une histoire/i }),
    );
    await selectCreationStep(user, "web");
    expect(screen.getByLabelText("Adresse de la page web")).toBeInTheDocument();
    await user.type(
      screen.getByLabelText("Adresse de la page web"),
      WEB_PAGE_URL,
    );
    await user.click(screen.getByRole("button", { name: "Récupérer la page" }));
    expect(mockFetchWebPreview).toHaveBeenCalledWith(WEB_PAGE_URL);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // Re-open the creation dialog: every secondary entry is inert while
    // the web surface is open — two review surfaces must never stack.
    await user.click(
      screen.getByRole("button", { name: /créer une histoire/i }),
    );
    await selectCreationStep(user, "import");
    const dialog = await screen.findByRole("dialog");
    const folderButton = within(dialog).getByRole("button", {
      name: "Choisir un dossier…",
    });
    expect(folderButton).toHaveAttribute("aria-disabled", "true");
    const rssButton = within(dialog).getByRole("button", {
      name: "Démarrer depuis une source externe (RSS)",
    });
    expect(rssButton).toHaveAttribute("aria-disabled", "true");
    await user.click(within(dialog).getByRole("button", { name: "Retour" }));
    const webButton = screen.getByRole("button", {
      name: "Depuis une page web",
    });
    expect(webButton).toHaveAttribute("aria-disabled", "true");
  });

  it("a completed RSS creation surfaces the à revoir chip on the created library card (review steps visible)", async () => {
    const user = userEvent.setup();
    // Initial overview: one native story. After the creation, the reload
    // returns the fresh card WITH its durable import state.
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockGet.mockResolvedValue({
      stories: [
        { id: "s1", title: "Le soleil" },
        {
          id: "s-rss",
          title: "Episode 1",
          importState: "needsReview",
          importReport: [
            {
              aspect: "source",
              category: "ambiguous",
              message:
                "Contenu ingéré depuis une source externe (RSS). Relis le texte et complète l'histoire avant de l'utiliser.",
            },
          ],
        },
      ],
    });
    mockFetchRssPreview.mockResolvedValueOnce({
      sourceHost: "exemple.fr",
      channelTitle: null,
      items: [
        {
          title: "Episode 1",
          summary: "Premier texte.",
          hasEnclosure: false,
          hasImage: false,
          itemRef: { kind: "guid", guid: "g-1", fingerprint: "a".repeat(64) },
        },
      ],
      findings: [
        {
          aspect: "source",
          category: "ambiguous",
          message:
            "Contenu ingéré depuis une source externe (RSS). Relis le texte et complète l'histoire avant de l'utiliser.",
        },
      ],
      state: "needsReview",
      blocked: false,
    });
    mockAcceptRssCreation.mockResolvedValueOnce({
      kind: "created",
      story: { id: "s-rss", title: "Episode 1", importState: "needsReview" },
      report: [],
    });
    renderLibrary();

    await screen.findByRole("button", { name: /le soleil/i });
    // Full journey: dialog → third entry → type → fetch → select → accept.
    await user.click(
      screen.getByRole("button", { name: /créer une histoire/i }),
    );
    await selectCreationStep(user, "import");
    await user.click(
      await screen.findByRole("button", {
        name: "Démarrer depuis une source externe (RSS)",
      }),
    );
    await user.type(
      screen.getByLabelText("Adresse du flux RSS"),
      "https://exemple.fr/flux.xml",
    );
    await user.click(screen.getByRole("button", { name: "Récupérer le flux" }));
    // Every episode is ticked by default: the whole feed is the story.
    expect(
      await screen.findByRole("checkbox", { name: "Episode 1" }),
    ).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Créer l'histoire" }));
    await waitFor(() =>
      expect(mockAcceptRssCreation).toHaveBeenCalledWith(
        "https://exemple.fr/flux.xml",
        [{ kind: "guid", guid: "g-1", fingerprint: "a".repeat(64) }],
        expect.any(Function),
      ),
    );
    // The success terminal renders (live region + chip), then the reloaded
    // library card carries the review chip — THE visible materialization
    // of the pending review (rendered NEXT to the card button, with the
    // provenance marker).
    await screen.findAllByText("Histoire créée dans ta bibliothèque");
    await screen.findByRole("button", { name: /episode 1/i });
    expect(await screen.findByText("à revoir")).toBeInTheDocument();
    expect(screen.getByText("Importée")).toBeInTheDocument();
  });

  it("reads the content-source policy at every dialog opening and renders the policy-driven sources section", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    renderLibrary();

    await screen.findByRole("button", { name: /le soleil/i });
    await user.click(
      screen.getByRole("button", { name: /créer une histoire/i }),
    );
    await selectCreationStep(user, "import");
    // One point-in-time read per opening — no cache.
    expect(mockReadContentSourcePolicy).toHaveBeenCalledTimes(1);
    const dialog = await screen.findByRole("dialog");
    // The enabled RSS entry with its label + frozen activation marker.
    const rssButton = within(dialog).getByRole("button", {
      name: "Démarrer depuis une source externe (RSS)",
    });
    await waitFor(() => expect(rssButton).not.toHaveAttribute("aria-disabled"));
    expect(rssButton).toHaveAccessibleDescription(
      "Activée par la distribution officielle",
    );
    expect(
      within(dialog).getByText("Activée par la distribution officielle"),
    ).toBeInTheDocument();
    for (const label of [
      "Flux Atom",
      "Flux JSON Feed",
      "Démarrer depuis une page web",
    ]) {
      expect(
        within(dialog).queryByRole("button", { name: label }),
      ).not.toBeInTheDocument();
    }

    // Close, reopen: the policy is read ANEW (point-in-time, no cache).
    await cancelCreation(user);
    await user.click(
      screen.getByRole("button", { name: /créer une histoire/i }),
    );
    await selectCreationStep(user, "import");
    expect(mockReadContentSourcePolicy).toHaveBeenCalledTimes(2);
  });

  it("ignores an out-of-order policy resolution from a previous opening (opening token)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    // FIRST opening: a slow read we resolve LATER, out of order.
    let resolveFirst: (value: unknown) => void = () => {};
    mockReadContentSourcePolicy.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
    );
    // SECOND opening: the read fails → the CURRENT opening must stay
    // fail-closed even after the first read finally lands.
    renderLibrary();

    await screen.findByRole("button", { name: /le soleil/i });
    await user.click(
      screen.getByRole("button", { name: /créer une histoire/i }),
    );
    await selectCreationStep(user, "import");
    let dialog = await screen.findByRole("dialog");
    // Close the first opening while its read is still in flight.
    await cancelCreation(user);

    mockReadContentSourcePolicy.mockRejectedValueOnce(
      new Error("lecture en échec"),
    );
    await user.click(
      screen.getByRole("button", { name: /créer une histoire/i }),
    );
    await selectCreationStep(user, "import");
    dialog = await screen.findByRole("dialog");

    // The STALE first read now resolves with the enabled policy — it
    // belongs to a closed opening and must NOT reactivate the entry.
    resolveFirst(OFFICIAL_CONTENT_SOURCE_POLICY);
    await waitFor(() => {
      expect(
        within(dialog).getByRole("button", {
          name: "Démarrer depuis une source externe (RSS)",
        }),
      ).toHaveAttribute("aria-disabled", "true");
    });
    expect(
      within(dialog).getByText(
        "Sources externes indisponibles pour l'instant.",
      ),
    ).toBeInTheDocument();
  });

  it("renders the external-source entries fail-closed when the policy read fails, without blocking the title path", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockReadContentSourcePolicy.mockRejectedValue(
      new Error("ipc indisponible"),
    );
    renderLibrary();

    await screen.findByRole("button", { name: /le soleil/i });
    await user.click(
      screen.getByRole("button", { name: /créer une histoire/i }),
    );
    await selectCreationStep(user, "import");
    const dialog = await screen.findByRole("dialog");
    // FAIL-CLOSED: the RSS entry renders disabled with the frozen reason —
    // never active-by-default.
    const rssButton = within(dialog).getByRole("button", {
      name: "Démarrer depuis une source externe (RSS)",
    });
    expect(rssButton).toHaveAttribute("aria-disabled", "true");
    await user.click(rssButton);
    expect(
      screen.queryByLabelText("Adresse du flux RSS"),
    ).not.toBeInTheDocument();
    expect(
      within(dialog).getByText(
        "Sources externes indisponibles pour l'instant.",
      ),
    ).toBeInTheDocument();
    // The primary title path is NEVER blocked by a policy failure.
    const titleDialog = await selectCreationStep(user, "title");
    expect(within(titleDialog).getByLabelText(/^titre$/i)).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: /^créer$/i }),
    ).toBeInTheDocument();
  });

  it("Choisir un dossier… in the Créer dialog closes it and surfaces the folder report in-context", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    // The REAL wire shape of a creatable verdict (five folder aspects) —
    // the mocked facade must speak the wire the guard would let through.
    mockAnalyzeFolder.mockResolvedValueOnce({
      kind: "analyzed",
      quality: "clean",
      state: "recognized",
      findings: [
        {
          aspect: "envelope",
          category: "recognized",
          message: "Le manifest histoire.json est présent et lisible.",
        },
        {
          aspect: "formatVersion",
          category: "recognized",
          message: "La version de format du manifest est prise en charge.",
        },
        {
          aspect: "title",
          category: "recognized",
          message: "Le titre de l'histoire est valide.",
        },
        {
          aspect: "structure",
          category: "recognized",
          message: "La structure de l'histoire est reconnue.",
        },
        {
          aspect: "media",
          category: "recognized",
          message:
            "Tous les fichiers audio et image référencés par le dossier sont présents et reconnus.",
        },
        {
          aspect: "mediaSize",
          category: "recognized",
          message:
            "Aucun fichier audio ou image référencé ne dépasse la taille autorisée.",
        },
      ],
      creatableSummary: {
        title: "Le voyage de Nour",
        nodeCount: 2,
        retainedMedia: [],
        discardedMedia: [],
      },
      folderName: "mon-dossier",
      folderPath: "/home/user/mon-dossier",
    });
    renderLibrary();

    await screen.findByRole("button", { name: /le soleil/i });
    await user.click(
      screen.getByRole("button", { name: /créer une histoire/i }),
    );
    await selectCreationStep(user, "import");
    const dialog = await screen.findByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "Choisir un dossier…" }),
    );

    // The dialog closes and the in-context report surfaces (no navigation,
    // no toast) with the unique accept CTA.
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    const surface = await screen.findByRole("region", {
      name: "Création depuis un dossier",
    });
    expect(within(surface).getByText("mon-dossier")).toBeInTheDocument();
    expect(
      within(surface).getByRole("button", { name: "Créer l'histoire" }),
    ).toBeInTheDocument();
  });

  it("after a successful create_story, invalidates the cache and navigates to /story/:id/edit", async () => {
    const user = userEvent.setup();
    // First fetch returns an empty library; the second fetch — triggered
    // after invalidation — returns the freshly created story.
    mockGet.mockResolvedValueOnce({ stories: [] }).mockResolvedValueOnce({
      stories: [{ id: "new-id", title: "Mon histoire" }],
    });

    const storyModule = await import("../../ipc/commands/story");
    const createStorySpy = vi.spyOn(storyModule, "createStory");
    createStorySpy.mockResolvedValueOnce({
      id: "new-id",
      title: "Mon histoire",
    });

    try {
      renderLibrary();
      await screen.findByRole("heading", {
        name: /par quoi veux-tu commencer/i,
      });

      const creates = screen.getAllByRole("button", {
        name: /créer une histoire/i,
      });
      await user.click(creates[0]);

      const dialog = await selectCreationStep(user, "title");
      await user.type(
        within(dialog).getByLabelText(/^titre$/i),
        "Mon histoire",
      );
      await user.click(
        within(dialog).getByRole("button", { name: /^créer$/i }),
      );

      await waitFor(() =>
        expect(createStorySpy).toHaveBeenCalledWith({
          title: "Mon histoire",
        }),
      );
      await screen.findByTestId("story-edit-stub");
    } finally {
      createStorySpy.mockRestore();
    }
  });

  it("never leaks internal planning jargon in the library DOM", async () => {
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    renderLibrary();
    await screen.findByRole("button", { name: /le soleil/i });
    expect(document.body.textContent ?? "").not.toMatch(
      /\bbmad\b|\bstory\s*\d\.\d|\bepic\s*\d/i,
    );
  });

  // --- Device integration ---

  it("passes device state 'absent' to the panel when the scan returns kind=none", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    mockDevice.mockResolvedValueOnce({ kind: "none" });
    renderLibrary();
    const panel = openDetails();
    await waitFor(() =>
      expect(
        within(panel).getAllByText(/aucun appareil connecté/i).length,
      ).toBeGreaterThan(0),
    );
  });

  it("passes device state 'idle' with a deviceLabel when a supported Lunii is detected", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    mockDevice.mockResolvedValueOnce({
      kind: "supported",
      family: "lunii",
      firmwareCohort: "origineV1",
      metadataFormatVersion: 3,
      deviceIdentifier: "abc",
      supportedOperations: {
        readLibrary: true,
        inspectStory: true,
        importStory: true,
        writeStory: false,
        deleteStory: false,
        sendArchive: false,
        reorderStories: false,
      },
    });
    renderLibrary();
    const panel = openDetails();
    await waitFor(() =>
      expect(
        within(panel).getByText(/appareil prêt — lunii origine/i),
      ).toBeInTheDocument(),
    );
  });

  it("passes device state 'unsupported' with the canonical reason when an unsupported Lunii is detected", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    mockDevice.mockResolvedValueOnce({
      kind: "unsupported",
      reason: "metadataUnsupported",
      firmwareHint: "metadata_v99",
    });
    renderLibrary();
    const panel = openDetails();
    await waitFor(() =>
      expect(
        within(panel).getByText(/format métadonnées v99 non géré/i),
      ).toBeInTheDocument(),
    );
  });

  it("routes the empty-library catalogue action to settings without mounting catalogue management in device details", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue({ kind: "none" });
    const router = renderLibrary();
    await screen.findByRole("heading", {
      name: "Par quoi veux-tu commencer ?",
    });
    const details = openDetails();
    expect(
      within(details).queryByRole("button", { name: "Catalogue officiel" }),
    ).not.toBeInTheDocument();
    expect(
      within(details).queryByRole("region", { name: "Catalogue officiel" }),
    ).not.toBeInTheDocument();
    expect(mockCatalogStatus).not.toHaveBeenCalled();
    expect(mockCatalogRefresh).not.toHaveBeenCalled();
    expect(mockCatalogImport).not.toHaveBeenCalled();
    closeDetails();
    await user.click(screen.getByRole("button", { name: "Voir le catalogue" }));
    expect(router.state.location.pathname).toBe("/settings");
    expect(screen.getByTestId("settings-stub")).toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "Catalogue officiel" }),
    ).not.toBeInTheDocument();
    expect(mockCatalogRefresh).not.toHaveBeenCalled();
    expect(mockCatalogImport).not.toHaveBeenCalled();
  });

  it("navigates to /settings through the permanent left-column support-profile entry", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    renderLibrary();
    const nav = screen.getByRole("navigation", {
      name: /navigation bibliothèque/i,
    });
    const user = userEvent.setup();
    await user.click(
      within(nav).getByRole("button", {
        name: "Aide et réglages",
      }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("settings-stub")).toBeInTheDocument();
    });
  });

  it("renders no update signal by default — silence while no update is available", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    renderLibrary();
    await waitFor(() => {
      expect(
        screen.getByRole("navigation", { name: /navigation bibliothèque/i }),
      ).toBeInTheDocument();
    });
    expect(
      screen.queryByRole("button", {
        name: "Consulter les détails de la mise à jour",
      }),
    ).not.toBeInTheDocument();
    expect(document.querySelector(".update-availability-signal")).toBeNull();
  });

  it("renders the prominent update banner at the top of the library content on an updateAvailable verdict", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    useUpdateShell.setState({
      availability: {
        status: "updateAvailable",
        headline: "Nouvelle version disponible : 9.9.9.",
        notice:
          "Ta version actuelle est 0.1.0. Récupère la nouvelle version depuis la page officielle des versions : github.com/roukmoute/Rustory/releases.",
        currentVersion: "0.1.0",
        latestVersion: "9.9.9",
      },
    });
    renderLibrary();
    // The banner now lives in the CENTRAL library surface (prominent), not
    // the discreet nav foot — so it is actually noticed.
    const main = screen.getByRole("main", { name: /collection d'histoires/i });
    expect(
      within(main).getByText("Nouvelle version disponible : 9.9.9."),
    ).toBeInTheDocument();
    expect(
      within(main).getByRole("button", {
        name: "Consulter les détails de la mise à jour",
      }),
    ).toBeInTheDocument();
    const banner = within(main)
      .getByText("Nouvelle version disponible : 9.9.9.")
      .closest(".update-availability-signal");
    expect(banner).not.toBeNull();
    // The prominent banner shows the full notice, not just the headline chip.
    expect(
      within(main).getByText(/Récupère la nouvelle version/),
    ).toBeInTheDocument();
    // It is NOT an alarm-toned alert — a calm info banner.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    // And it is no longer in the navigation column.
    const nav = screen.getByRole("navigation", {
      name: /navigation bibliothèque/i,
    });
    expect(
      within(nav).queryByText("Nouvelle version disponible : 9.9.9."),
    ).not.toBeInTheDocument();
  });

  it("navigates to /settings through the update signal's Voir les détails gesture", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    useUpdateShell.setState({
      availability: {
        status: "updateAvailable",
        headline: "Nouvelle version disponible : 9.9.9.",
        notice:
          "Ta version actuelle est 0.1.0. Récupère la nouvelle version depuis la page officielle des versions : github.com/roukmoute/Rustory/releases.",
        currentVersion: "0.1.0",
        latestVersion: "9.9.9",
      },
    });
    renderLibrary();
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", {
        name: "Consulter les détails de la mise à jour",
      }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("settings-stub")).toBeInTheDocument();
    });
  });

  it("navigates to /settings in-app through the Consulter le profil de support gesture — no external browser", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    mockDevice.mockResolvedValueOnce({
      kind: "unsupported",
      reason: "metadataUnsupported",
      firmwareHint: "metadata_v99",
    });
    renderLibrary();
    const panel = openDetails();
    const user = userEvent.setup();
    await waitFor(() =>
      expect(
        within(panel).getByRole("button", {
          name: "Consulter le profil de support officiel",
        }),
      ).toBeInTheDocument(),
    );
    await user.click(
      within(panel).getByRole("button", {
        name: "Consulter le profil de support officiel",
      }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("settings-stub")).toBeInTheDocument();
    });
  });

  it("passes device state 'error' when the scan transport fails (DEVICE_SCAN_FAILED)", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    mockDevice.mockRejectedValueOnce({
      code: "DEVICE_SCAN_FAILED",
      message: "Détection indisponible.",
      userAction: "Réessaie la détection.",
      details: { source: "fs_read", kind: "permission_denied" },
    });
    renderLibrary();
    const panel = openDetails();
    await waitFor(() =>
      expect(
        within(panel).getByText(/détection indisponible/i),
      ).toBeInTheDocument(),
    );
  });

  it("renders the library normally when the device scan fails (orthogonality — AC #3)", async () => {
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockDevice.mockRejectedValueOnce({
      code: "DEVICE_SCAN_FAILED",
      message: "Détection indisponible.",
      userAction: "Réessaie.",
      details: null,
    });
    renderLibrary();
    // The library card must render even when the device probe failed.
    await screen.findByRole("button", { name: /le soleil/i });
    // And the panel surfaces the device error state in parallel.
    const panel = openDetails();
    expect(
      within(panel).getByText(/détection indisponible/i),
    ).toBeInTheDocument();
  });

  it("renders the device state when the library overview is in error (orthogonality — inverse of AC #3)", async () => {
    mockGet.mockRejectedValueOnce({
      code: "LOCAL_STORAGE_UNAVAILABLE",
      message: "Le stockage local est inaccessible.",
      userAction: "Vérifie les permissions puis relance.",
      details: null,
    });
    mockDevice.mockResolvedValueOnce({ kind: "none" });
    renderLibrary();
    await screen.findByRole("alert");
    const panel = openDetails();
    await waitFor(() =>
      expect(
        within(panel).getAllByText(/aucun appareil connecté/i).length,
      ).toBeGreaterThan(0),
    );
  });

  it("the refresh button in the panel re-runs the device scan only", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({ stories: [] });
    mockDevice.mockResolvedValueOnce({ kind: "none" }).mockResolvedValueOnce({
      kind: "supported",
      family: "lunii",
      firmwareCohort: "midGenV2",
      metadataFormatVersion: 6,
      deviceIdentifier: "id2",
      supportedOperations: {
        readLibrary: true,
        inspectStory: true,
        importStory: true,
        writeStory: false,
        deleteStory: false,
        sendArchive: false,
        reorderStories: false,
      },
    });
    renderLibrary();
    const panel = openDetails();
    await waitFor(() =>
      expect(
        within(panel).getAllByText(/aucun appareil connecté/i).length,
      ).toBeGreaterThan(0),
    );

    await user.click(
      within(panel).getByRole("button", { name: /réessayer la détection/i }),
    );

    await waitFor(() =>
      expect(within(panel).getByText(/appareil prêt/i)).toBeInTheDocument(),
    );

    // The library overview was fetched exactly once — refreshing the
    // device must not retrigger it.
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it("passes a generic ambiguous reason when 2+ Lunii are detected", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    mockDevice.mockResolvedValueOnce({ kind: "ambiguous", candidateCount: 2 });
    renderLibrary();
    const panel = openDetails();
    await waitFor(() =>
      expect(
        within(panel).getAllByText(/profil ambigu/i).length,
      ).toBeGreaterThan(0),
    );
    expect(
      within(panel).getByText(/2 candidats détectés/i),
    ).toBeInTheDocument();
  });

  // --- Device library (read + display) ---

  const supportedV3 = {
    kind: "supported" as const,
    family: "lunii" as const,
    firmwareCohort: "v3" as const,
    metadataFormatVersion: 7,
    deviceIdentifier: "0123456789abcdef0123456789abcdef",
    supportedOperations: {
      readLibrary: true,
      inspectStory: true,
      importStory: false,
      writeStory: false,
      deleteStory: false,
      sendArchive: false,
      reorderStories: false,
    },
  };

  it("lists the device library distinctly in the center column when a supported Lunii exposes packs", async () => {
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockDevice.mockResolvedValue(supportedV3);
    mockDeviceLibrary.mockResolvedValue({
      kind: "readable",
      deviceIdentifier: supportedV3.deviceIdentifier,
      stories: [
        {
          uuid: "u1",
          shortId: "0000ABCD",
          hidden: false,
          contentPresent: true,
          alreadyImported: false,
          title: null,
          titleSource: null,
          thumbnail: null,
        },
      ],
    });
    renderLibrary();

    // Each collection has its own screen; the device read stays available
    // while the local library is visible.
    await screen.findByRole("button", { name: /le soleil/i });
    expect(
      screen.queryByRole("region", { name: /bibliothèque de l'appareil/i }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Sur l'appareil" }));
    expect(
      screen.queryByRole("button", { name: /le soleil/i }),
    ).not.toBeInTheDocument();

    const main = screen.getByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    const deviceRegion = await within(main).findByRole("region", {
      name: /bibliothèque de l'appareil/i,
    });
    expect(within(deviceRegion).getByText("0000ABCD")).toBeInTheDocument();
    expect(
      within(deviceRegion).getAllByText(/histoire non reconnue/i).length,
    ).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("link", { name: "Ma bibliothèque" }));
    expect(
      screen.getByRole("button", { name: /le soleil/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: /bibliothèque de l'appareil/i }),
    ).not.toBeInTheDocument();
    // The device read did not retrigger the local overview fetch.
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  // The FLAM row is the matrix's most complete line: every operation,
  // the archive send included, is open (the proven import pipeline).
  const supportedFlam = {
    kind: "supported",
    family: "flam",
    firmwareCohort: "flamGen1",
    deviceIdentifier: "fedcba9876543210fedcba9876543210",
    supportedOperations: {
      readLibrary: true,
      inspectStory: true,
      importStory: true,
      writeStory: true,
      deleteStory: true,
      sendArchive: true,
      reorderStories: true,
    },
  } as const;

  it("shows FLAM content and receives pack archives like a Lunii screen", async () => {
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockDevice.mockResolvedValue(supportedFlam);
    mockDeviceLibrary.mockResolvedValue({
      kind: "readable",
      deviceIdentifier: "fedcba9876543210fedcba9876543210",
      stories: [
        {
          uuid: "12345678-9abc-def0-1122-334455667788",
          shortId: "55667788",
          hidden: false,
          contentPresent: true,
          alreadyImported: false,
          title: null,
          titleSource: null,
          thumbnail: null,
        },
      ],
    });
    renderLibrary({ initialScreen: "device" });

    // The device-library section lights up exactly like a Lunii one.
    const main = screen.getByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    // The enclosing screen names the detected family beside its inventory.
    expect(await within(main).findByText("FLAM")).toBeInTheDocument();
    // The FLAM screen receives pack archives: the SAME drop hint as a
    // Lunii's — the send surface is flat across families.
    expect(
      within(main).getByText(
        /dépose une archive d'histoire dans cette fenêtre pour l'ajouter à la lunii/i,
      ),
    ).toBeInTheDocument();
    const deviceRegion = await within(main).findByRole("region", {
      name: /bibliothèque de l'appareil/i,
    });
    expect(within(deviceRegion).getByText("55667788")).toBeInTheDocument();
  });

  it("stamps the local cards the device inventory names as its own copies, family-correctly", async () => {
    mockGet.mockResolvedValue({
      stories: [
        { id: "s1", title: "Le soleil" },
        { id: "s2", title: "La lune" },
      ],
    });
    mockDevice.mockResolvedValue(supportedV3);
    // Rust composes the join: the pack `u1` is a copy of the local `s1`.
    mockDeviceLibrary.mockResolvedValue({
      ...readableTwo,
      stories: [
        {
          ...readableTwo.stories[0],
          alreadyImported: true,
          localStoryId: "s1",
        },
        readableTwo.stories[1],
      ],
    });
    renderLibrary();
    const main = await screen.findByRole("main", {
      name: /collection d'histoires/i,
    });
    expect(
      await within(main).findByRole("button", {
        name: "Le soleil, Sur la Lunii",
      }),
    ).toBeInTheDocument();
    expect(
      within(main).getByRole("button", { name: "La lune" }),
    ).toBeInTheDocument();
    expect(within(main).getAllByText("Sur la Lunii")).toHaveLength(1);

    // A FLAM names the stamp after the family-neutral device.
    cleanup();
    mockDevice.mockResolvedValue(
      JSON.parse(
        '{"kind":"supported","family":"flam","firmwareCohort":"flamGen1",' +
          '"deviceIdentifier":"fedcba9876543210fedcba9876543210",' +
          '"supportedOperations":{"readLibrary":true,"inspectStory":true,' +
          '"importStory":true,"writeStory":false,"deleteStory":false,' +
          '"sendArchive":false,"reorderStories":false}}',
      ) as ConnectedDeviceDto,
    );
    mockDeviceLibrary.mockResolvedValue({
      kind: "readable",
      deviceIdentifier: "fedcba9876543210fedcba9876543210",
      stories: [
        {
          uuid: "12345678-9abc-def0-1122-334455667788",
          shortId: "55667788",
          hidden: false,
          contentPresent: true,
          alreadyImported: true,
          localStoryId: "s2",
          title: "La lune",
          titleSource: "unofficial",
          thumbnail: null,
        },
      ],
    });
    renderLibrary();
    const main2 = await screen.findByRole("main", {
      name: /collection d'histoires/i,
    });
    expect(
      await within(main2).findByRole("button", {
        name: "La lune, Sur l'appareil",
      }),
    ).toBeInTheDocument();
  });

  it("shows a recoverable device-library error in the center without breaking the local library (AC #3)", async () => {
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockDevice.mockResolvedValue(supportedV3);
    mockDeviceLibrary.mockRejectedValue({
      code: "DEVICE_SCAN_FAILED",
      message: "Lecture de la bibliothèque appareil indisponible.",
      userAction: "Vérifie la connexion de la Lunii puis réessaie.",
      details: { source: "fs_read", kind: "not_found" },
    });
    renderLibrary();

    // The local library stays intact and usable.
    await screen.findByRole("button", { name: /le soleil/i });

    fireEvent.click(screen.getByRole("link", { name: "Sur l'appareil" }));
    expect(
      screen.queryByRole("button", { name: /le soleil/i }),
    ).not.toBeInTheDocument();
    // The device-library failure is surfaced on its own screen.
    const main = screen.getByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    const alert = await within(main).findByRole("alert");
    expect(alert).toHaveTextContent(/bibliothèque de l'appareil indisponible/i);
    expect(
      within(alert).getByRole("button", { name: /réessayer/i }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Ma bibliothèque" }));
    expect(
      screen.getByRole("button", { name: /le soleil/i }),
    ).toBeInTheDocument();
  });

  // --- Device story inspection (select before import) ---

  const readableTwo = {
    kind: "readable" as const,
    deviceIdentifier: supportedV3.deviceIdentifier,
    stories: [
      {
        uuid: "u1",
        shortId: "0000ABCD",
        hidden: false,
        contentPresent: true,
        alreadyImported: false,
        title: null,
        titleSource: null,
        thumbnail: null,
      },
      {
        uuid: "u2",
        shortId: "0000BEEF",
        hidden: false,
        contentPresent: true,
        alreadyImported: false,
        title: null,
        titleSource: null,
        thumbnail: null,
      },
    ],
  };

  // ----- Pack archives dropped on the device's screen -----

  const packReceivingV3 = {
    ...supportedV3,
    supportedOperations: {
      ...supportedV3.supportedOperations,
      sendArchive: true,
    },
  };
  const DEVICE_AFTER_FIRST = "11111111111111111111111111111111";
  const DEVICE_AFTER_SECOND = "22222222222222222222222222222222";

  function fileSent(pack: string, deviceIdentifier: string) {
    return {
      packUuid: `abababab-abab-abab-abab-00000000000${pack}`,
      imageCount: 1,
      audioCount: 2,
      alreadyUpToDate: false,
      deviceIdentifier,
    };
  }

  /** The device's screen, in front of a device that receives packs, once
   *  the screen knows a dropped pack archive is bound for it. */
  async function openDeviceScreenThatReceivesPacks(): Promise<
    ReturnType<typeof renderLibrary>
  > {
    mockDevice.mockResolvedValue(packReceivingV3);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    const router = renderLibrary({ initialScreen: "device" });
    await screen.findByRole("heading", { name: "Sur l'appareil" });
    await waitFor(() =>
      expect(useDropShell.getState().deviceTarget).toBe("lunii"),
    );
    return router;
  }

  /** A drop on the window: what the pull will answer, then the signal. */
  function drop(outcome: unknown): void {
    mockAnalyzeDrop.mockResolvedValueOnce(outcome);
    act(() => useDropShell.getState().raiseSignal());
  }

  it("says on the device's screen that an archive dropped there goes to the Lunii, and tells the drag overlay", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    await openDeviceScreenThatReceivesPacks();
    expect(
      screen.getByText(
        "Dépose une archive d'histoire dans cette fenêtre pour l'ajouter à la Lunii.",
      ),
    ).toBeInTheDocument();
    expect(useDropShell.getState().deviceTarget).toBe("lunii");
  });

  it("promises nothing on the device's screen of a device that receives no pack", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    // A device whose profile closes the pack engine.
    mockDevice.mockResolvedValue(supportedV3);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    renderLibrary({ initialScreen: "device" });
    await screen.findByRole("heading", { name: "Sur l'appareil" });
    await screen.findByText(/2 histoires/);
    expect(screen.queryByText(/Dépose une archive/)).not.toBeInTheDocument();
    expect(useDropShell.getState().deviceTarget).toBeNull();
  });

  it("tells the drag overlay nothing while the library is in view, whatever device is connected", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    // A device that does receive packs: a drop lands in the library there.
    mockDevice.mockResolvedValue(packReceivingV3);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    renderLibrary({ initialScreen: "library" });
    await screen.findByRole("heading", { name: /ma bibliothèque/i });
    await waitFor(() => expect(mockDeviceLibrary).toHaveBeenCalled());
    expect(useDropShell.getState().deviceTarget).toBeNull();
  });

  it("asks whether SEVERAL archives dropped on the device's screen go to the library too, and sends the FILES when they do not", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    await openDeviceScreenThatReceivesPacks();
    const libraryReads = mockGet.mock.calls.length;
    mockAnalyzeArchiveAt
      .mockResolvedValueOnce(batchVerdict("renard.zip", "Le renard"))
      .mockResolvedValueOnce(batchVerdict("photos.zip", null))
      .mockResolvedValueOnce(batchVerdict("lune.7z", "La lune"));
    mockSendArchiveFile
      .mockResolvedValueOnce(fileSent("a", DEVICE_AFTER_FIRST))
      .mockResolvedValueOnce(fileSent("b", DEVICE_AFTER_SECOND));
    drop({
      kind: "archives",
      archives: batchEntries("renard.zip", "photos.zip", "lune.7z"),
    });

    // The question — not a creation review.
    const question = await screen.findByRole("dialog", {
      name: "Ajouter à la Lunii",
    });
    expect(
      await within(question).findByText(
        "2 histoires seront envoyées sur la Lunii. 1 archive ne peut pas être envoyée.",
      ),
    ).toBeInTheDocument();
    expect(
      within(question).getByText("Les mettre aussi dans ta bibliothèque ?"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("region", {
        name: "Création depuis plusieurs archives de pack",
      }),
    ).not.toBeInTheDocument();
    expect(mockSendArchiveFile).not.toHaveBeenCalled();

    await user.click(
      within(question).getByRole("button", {
        name: "Non, seulement sur la Lunii",
      }),
    );

    // Each FILE is sent as it is, to the device as the one before left it.
    await waitFor(() => expect(mockSendArchiveFile).toHaveBeenCalledTimes(2));
    expect(mockSendArchiveFile.mock.calls.map(([input]) => input)).toEqual([
      {
        deviceIdentifier: packReceivingV3.deviceIdentifier,
        archivePath: "/home/user/renard.zip",
      },
      {
        deviceIdentifier: DEVICE_AFTER_FIRST,
        archivePath: "/home/user/lune.7z",
      },
    ]);
    // Nothing was created in the library, and no library story was sent.
    expect(mockAcceptArchive).not.toHaveBeenCalled();
    expect(mockSendPack).not.toHaveBeenCalled();
    expect(mockGet.mock.calls.length).toBe(libraryReads);
    // The question gave way to the transfer details, which say so.
    expect(
      screen.queryByRole("dialog", { name: "Ajouter à la Lunii" }),
    ).not.toBeInTheDocument();
    const details = await screen.findByRole("dialog", {
      name: "Détails du transfert",
    });
    expect(
      await within(details).findByText("2 envoyées sur la Lunii"),
    ).toBeInTheDocument();
    expect(within(details).getByText("Le renard")).toBeInTheDocument();
    expect(within(details).getByText("La lune")).toBeInTheDocument();
    expect(
      within(details).getByText("Rien n'a été ajouté à ta bibliothèque."),
    ).toBeInTheDocument();
    // The answer is terminal for the drop channel.
    expect(mockDiscardDrop).toHaveBeenCalled();
  });

  it("adds each dropped story to the library first, then sends it, when they are to be kept", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    await openDeviceScreenThatReceivesPacks();
    const libraryReads = mockGet.mock.calls.length;
    mockAnalyzeArchiveAt
      .mockResolvedValueOnce(batchVerdict("renard.zip", "Le renard"))
      .mockResolvedValueOnce(batchVerdict("lune.7z", "La lune"));
    mockAcceptArchive
      .mockResolvedValueOnce({ id: "kept-1", title: "Le renard" })
      .mockResolvedValueOnce({ id: "kept-2", title: "La lune" });
    mockSendPack
      .mockResolvedValueOnce(fileSent("a", DEVICE_AFTER_FIRST))
      .mockResolvedValueOnce(fileSent("b", DEVICE_AFTER_SECOND));
    drop({
      kind: "archives",
      archives: batchEntries("renard.zip", "lune.7z"),
    });

    const question = await screen.findByRole("dialog", {
      name: "Ajouter à la Lunii",
    });
    await user.click(
      await within(question).findByRole("button", {
        name: "Oui, aussi dans la bibliothèque",
      }),
    );

    await waitFor(() => expect(mockSendPack).toHaveBeenCalledTimes(2));
    expect(mockAcceptArchive.mock.calls.map(([input]) => input)).toEqual([
      { archivePath: "/home/user/renard.zip" },
      { archivePath: "/home/user/lune.7z" },
    ]);
    // The stories of the library are sent like any other.
    expect(mockSendPack.mock.calls.map(([input]) => input)).toEqual([
      { deviceIdentifier: packReceivingV3.deviceIdentifier, storyId: "kept-1" },
      { deviceIdentifier: DEVICE_AFTER_FIRST, storyId: "kept-2" },
    ]);
    expect(mockSendArchiveFile).not.toHaveBeenCalled();
    // The library is re-read as the stories land.
    expect(mockGet.mock.calls.length).toBeGreaterThan(libraryReads);
    const details = await screen.findByRole("dialog", {
      name: "Détails du transfert",
    });
    expect(
      await within(details).findByText("2 envoyées sur la Lunii"),
    ).toBeInTheDocument();
    expect(
      within(details).getByText(
        "2 histoires ont été ajoutées à ta bibliothèque.",
      ),
    ).toBeInTheDocument();
  });

  it("counts in the outcome only the stories that DID enter the library, and says where to send again the one that did not reach the device", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    await openDeviceScreenThatReceivesPacks();
    mockAnalyzeArchiveAt
      .mockResolvedValueOnce(batchVerdict("renard.zip", "Le renard"))
      .mockResolvedValueOnce(batchVerdict("lune.7z", "La lune"))
      .mockResolvedValueOnce(batchVerdict("loup.zip", "Le loup"));
    // The first enters the library and reaches the device; the second
    // cannot be created; the third enters the library, its send is refused.
    mockAcceptArchive
      .mockResolvedValueOnce({ id: "kept-1", title: "Le renard" })
      .mockRejectedValueOnce({
        code: "IMPORT_FAILED",
        message: "Création impossible : l'archive n'est plus lisible.",
        userAction: "Vérifie le fichier puis dépose-le à nouveau.",
        details: null,
      })
      .mockResolvedValueOnce({ id: "kept-3", title: "Le loup" });
    mockSendPack
      .mockResolvedValueOnce(fileSent("a", DEVICE_AFTER_FIRST))
      .mockRejectedValueOnce({
        code: "DEVICE_WRITE_FAILED",
        message: "Envoi impossible : la Lunii a refusé l'écriture.",
        userAction: "Vérifie la Lunii puis relance l'envoi.",
        details: { source: "device", cause: "write" },
      });
    drop({
      kind: "archives",
      archives: batchEntries("renard.zip", "lune.7z", "loup.zip"),
    });

    const question = await screen.findByRole("dialog", {
      name: "Ajouter à la Lunii",
    });
    await user.click(
      await within(question).findByRole("button", {
        name: "Oui, aussi dans la bibliothèque",
      }),
    );

    await waitFor(() => expect(mockSendPack).toHaveBeenCalledTimes(2));
    const details = await screen.findByRole("dialog", {
      name: "Détails du transfert",
    });
    // Two of the three entered the library — never "3" because "yes" was
    // answered —, and one of those two is still to be sent.
    expect(
      await within(details).findByText(
        "2 histoires ont été ajoutées à ta bibliothèque. Relance depuis la bibliothèque l'envoi qui a échoué.",
      ),
    ).toBeInTheDocument();
  });

  it("asks about ONE archive dropped on the device's screen without analyzing it again", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    await openDeviceScreenThatReceivesPacks();
    mockSendArchiveFile.mockResolvedValueOnce(fileSent("a", DEVICE_AFTER_FIRST));
    const { kind: _kind, ...verdict } = batchVerdict("renard.zip", "Le renard");
    drop({ kind: "archive", ...verdict });

    const question = await screen.findByRole("dialog", {
      name: "Ajouter à la Lunii",
    });
    expect(
      within(question).getByText("« Le renard » sera envoyée sur la Lunii."),
    ).toBeInTheDocument();
    expect(
      within(question).getByText("La mettre aussi dans ta bibliothèque ?"),
    ).toBeInTheDocument();
    // The drop already analyzed it: no second analysis, no creation review.
    expect(mockAnalyzeArchiveAt).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("region", {
        name: /création depuis une archive de pack/i,
      }),
    ).not.toBeInTheDocument();

    await user.click(
      within(question).getByRole("button", {
        name: "Non, seulement sur la Lunii",
      }),
    );
    await waitFor(() =>
      expect(mockSendArchiveFile).toHaveBeenCalledWith({
        deviceIdentifier: packReceivingV3.deviceIdentifier,
        archivePath: "/home/user/renard.zip",
      }),
    );
    const details = await screen.findByRole("dialog", {
      name: "Détails du transfert",
    });
    expect(
      await within(details).findByText("1 envoyée sur la Lunii"),
    ).toBeInTheDocument();
  });

  it("sends nothing when the question is left unanswered", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    await openDeviceScreenThatReceivesPacks();
    const { kind: _kind, ...verdict } = batchVerdict("renard.zip", "Le renard");
    drop({ kind: "archive", ...verdict });
    const question = await screen.findByRole("dialog", {
      name: "Ajouter à la Lunii",
    });
    mockDiscardDrop.mockClear();

    await user.click(
      within(question).getByRole("button", { name: "Fermer sans rien envoyer" }),
    );
    expect(
      screen.queryByRole("dialog", { name: "Ajouter à la Lunii" }),
    ).not.toBeInTheDocument();
    expect(mockSendArchiveFile).not.toHaveBeenCalled();
    expect(mockSendPack).not.toHaveBeenCalled();
    expect(mockAcceptArchive).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("dialog", { name: "Détails du transfert" }),
    ).not.toBeInTheDocument();
    // A terminal gesture also clears what is left of the drop channel.
    expect(mockDiscardDrop).toHaveBeenCalled();
  });

  it("drops a late settlement once the question was left — nothing reopens", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    await openDeviceScreenThatReceivesPacks();
    const { kind: _kind, ...verdict } = batchVerdict("renard.zip", "Le renard");
    drop({ kind: "archive", ...verdict });
    const question = await screen.findByRole("dialog", {
      name: "Ajouter à la Lunii",
    });

    // A newer drop lands; its pull hangs while the user leaves the question.
    let settleLate!: (value: unknown) => void;
    mockAnalyzeDrop.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settleLate = resolve;
        }),
    );
    const pulls = mockAnalyzeDrop.mock.calls.length;
    act(() => useDropShell.getState().raiseSignal());
    await waitFor(() =>
      expect(mockAnalyzeDrop.mock.calls.length).toBe(pulls + 1),
    );
    await user.click(
      within(question).getByRole("button", { name: "Fermer sans rien envoyer" }),
    );
    expect(
      screen.queryByRole("dialog", { name: "Ajouter à la Lunii" }),
    ).not.toBeInTheDocument();

    // The LATE settlement lands AFTER the terminal gesture: it is dropped —
    // the question the user just left never comes back.
    const { kind: _late, ...late } = batchVerdict("lune.zip", "La lune");
    await act(async () => {
      settleLate({ kind: "archive", ...late });
    });
    expect(
      screen.queryByRole("dialog", { name: "Ajouter à la Lunii" }),
    ).not.toBeInTheDocument();
    expect(mockSendArchiveFile).not.toHaveBeenCalled();
  });

  it("holds the answers back, with the reason, when the device goes away while the question is shown", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    await openDeviceScreenThatReceivesPacks();
    const { kind: _kind, ...verdict } = batchVerdict("renard.zip", "Le renard");
    drop({ kind: "archive", ...verdict });
    const question = await screen.findByRole("dialog", {
      name: "Ajouter à la Lunii",
    });
    expect(
      within(question).getByRole("button", {
        name: "Non, seulement sur la Lunii",
      }),
    ).toBeEnabled();

    // The Lunii is unplugged. The presence poll runs every 3 s.
    mockDevice.mockResolvedValue({ kind: "none" });
    expect(
      (
        await within(question).findAllByText(
          "Aucun appareil ne peut recevoir l'envoi pour l'instant : rebranche le tien pour pouvoir répondre.",
          undefined,
          { timeout: 8000 },
        )
      ).length,
    ).toBeGreaterThan(0);
    const user = userEvent.setup();
    for (const name of [
      "Oui, aussi dans la bibliothèque",
      "Non, seulement sur la Lunii",
    ]) {
      const answer = within(question).getByRole("button", { name });
      expect(answer).toHaveAttribute("aria-disabled", "true");
      // Held back: answering does nothing.
      await user.click(answer);
    }
    expect(mockSendArchiveFile).not.toHaveBeenCalled();
    expect(mockAcceptArchive).not.toHaveBeenCalled();
    expect(
      screen.getByRole("dialog", { name: "Ajouter à la Lunii" }),
    ).toBeInTheDocument();
  }, 15000);

  it("lets archives dropped on the device's screen replace a review an earlier drop left displayed", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue(packReceivingV3);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    // A folder dropped earlier: its review is displayed.
    mockAnalyzeDrop.mockResolvedValueOnce(DROP_FOLDER_VERDICT);
    const router = renderLibrary({ initialScreen: "library" });
    await screen.findByRole("region", { name: "Création depuis un dossier" });
    await act(async () => {
      await router.navigate("/device");
    });
    await waitFor(() =>
      expect(useDropShell.getState().deviceTarget).toBe("lunii"),
    );

    const { kind: _kind, ...verdict } = batchVerdict("renard.zip", "Le renard");
    drop({ kind: "archive", ...verdict });
    await screen.findByRole("dialog", { name: "Ajouter à la Lunii" });
    // The drop channel shows its newest settlement alone.
    expect(
      screen.queryByRole("region", { name: "Création depuis un dossier" }),
    ).not.toBeInTheDocument();
  });

  it("lets a folder dropped while the question is shown take its place", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    await openDeviceScreenThatReceivesPacks();
    const { kind: _kind, ...verdict } = batchVerdict("renard.zip", "Le renard");
    drop({ kind: "archive", ...verdict });
    await screen.findByRole("dialog", { name: "Ajouter à la Lunii" });

    drop(DROP_FOLDER_VERDICT);
    await screen.findByRole("region", { name: "Création depuis un dossier" });
    // The last gesture wins: the question steps aside, nothing was sent.
    expect(
      screen.queryByRole("dialog", { name: "Ajouter à la Lunii" }),
    ).not.toBeInTheDocument();
    expect(mockSendArchiveFile).not.toHaveBeenCalled();
    expect(mockSendPack).not.toHaveBeenCalled();
  });

  it("declines a drop that lands while archives dropped on the device's screen are being analyzed", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    await openDeviceScreenThatReceivesPacks();
    // The analysis of the batch hangs.
    mockAnalyzeArchiveAt.mockImplementation(() => new Promise(() => {}));
    drop({
      kind: "archives",
      archives: batchEntries("renard.zip", "lune.7z"),
    });
    const question = await screen.findByRole("dialog", {
      name: "Ajouter à la Lunii",
    });
    await within(question).findByText("Analyse des archives… 0 / 2");
    mockDiscardDrop.mockClear();
    const pulls = mockAnalyzeDrop.mock.calls.length;

    act(() => useDropShell.getState().raiseSignal());
    // Declined calmly, in words that name what is busy — not "an operation
    // in the library": the intent is discarded, never pulled, and the
    // analysis in progress is left alone.
    expect(
      (
        await screen.findAllByText(
          "Les archives que tu viens de déposer sont encore en cours d'analyse. Attends la question, puis dépose à nouveau tes fichiers.",
        )
      ).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText(DROP_BUSY_COPY)).not.toBeInTheDocument();
    await waitFor(() => expect(mockDiscardDrop).toHaveBeenCalledTimes(1));
    expect(mockAnalyzeDrop.mock.calls.length).toBe(pulls);
    expect(
      within(question).getByText("Analyse des archives… 0 / 2"),
    ).toBeInTheDocument();
  });

  it("declines an OS-open intent while the question is shown (cross-channel gate, os-open side)", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    await openDeviceScreenThatReceivesPacks();
    const { kind: _kind, ...verdict } = batchVerdict("renard.zip", "Le renard");
    drop({ kind: "archive", ...verdict });
    await screen.findByRole("dialog", { name: "Ajouter à la Lunii" });
    const pullsSoFar = mockAnalyzeOsOpen.mock.calls.length;
    mockDiscardOsOpen.mockClear();

    act(() => {
      useOsOpenShell.getState().raise();
    });
    // The question holds a consumed one-shot verdict: it is never silently
    // replaced by a file opened from the system.
    expect(
      (await screen.findAllByText(OS_OPEN_BUSY_COPY)).length,
    ).toBeGreaterThan(0);
    await waitFor(() => expect(mockDiscardOsOpen).toHaveBeenCalledTimes(1));
    expect(mockAnalyzeOsOpen).toHaveBeenCalledTimes(pullsSoFar);
    expect(
      screen.getByRole("dialog", { name: "Ajouter à la Lunii" }),
    ).toBeInTheDocument();
  });

  it("shows the batch of dropped archives alone, without the report of an earlier single send", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [{ id: "s1", title: "Le soleil", sendable: true }],
    });
    mockDevice.mockResolvedValue(packReceivingV3);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    mockStoryValidation.mockResolvedValue(presumedTransferableValidation);
    // ONE story of the library is sent, and the device refuses it: the
    // report of that send stays until it is dismissed.
    mockSendPack.mockRejectedValueOnce({
      code: "DEVICE_WRITE_FAILED",
      message: "Envoi impossible : la Lunii a refusé l'écriture.",
      userAction: "Vérifie la Lunii puis relance l'envoi.",
      details: { source: "device_write" },
    });
    const router = renderLibrary();
    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const panel = openDetails();
    const send = within(panel).getByRole("button", {
      name: /envoyer vers la lunii/i,
    });
    await waitFor(() =>
      expect(send).not.toHaveAttribute("aria-disabled", "true"),
    );
    await user.click(send);
    await waitFor(() => expect(mockSendPack).toHaveBeenCalledTimes(1));
    await screen.findAllByText(
      "Envoi impossible : la Lunii a refusé l'écriture.",
    );
    closeDetails();

    // Then an archive is dropped on the device's screen.
    await act(async () => {
      await router.navigate("/device");
    });
    await waitFor(() =>
      expect(useDropShell.getState().deviceTarget).toBe("lunii"),
    );
    mockSendArchiveFile.mockResolvedValueOnce(fileSent("a", DEVICE_AFTER_FIRST));
    const { kind: _kind, ...verdict } = batchVerdict("renard.zip", "Le renard");
    drop({ kind: "archive", ...verdict });
    const question = await screen.findByRole("dialog", {
      name: "Ajouter à la Lunii",
    });
    await user.click(
      within(question).getByRole("button", {
        name: "Non, seulement sur la Lunii",
      }),
    );
    const details = await screen.findByRole("dialog", {
      name: "Détails du transfert",
    });
    await within(details).findByText("1 envoyée sur la Lunii");
    // The earlier send's refusal would read as part of this batch: it went
    // with the gesture that started the batch.
    expect(
      within(details).queryByText(
        "Envoi impossible : la Lunii a refusé l'écriture.",
      ),
    ).not.toBeInTheDocument();
    expect(
      within(details).queryByRole("button", { name: "Réessayer" }),
    ).not.toBeInTheDocument();
  });

  it("keeps the creation review for archives dropped in the LIBRARY, device connected or not", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue(packReceivingV3);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    renderLibrary({ initialScreen: "library" });
    await screen.findByRole("heading", { name: /ma bibliothèque/i });
    await waitFor(() => expect(mockDeviceLibrary).toHaveBeenCalled());
    mockAnalyzeArchiveAt
      .mockResolvedValueOnce(batchVerdict("renard.zip", "Le renard"))
      .mockResolvedValueOnce(batchVerdict("lune.7z", "La lune"));
    drop({
      kind: "archives",
      archives: batchEntries("renard.zip", "lune.7z"),
    });

    const surface = await screen.findByRole("region", {
      name: "Création depuis plusieurs archives de pack",
    });
    expect(
      await within(surface).findByRole("button", {
        name: "Créer les 2 histoires",
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "Ajouter à la Lunii" }),
    ).not.toBeInTheDocument();
  });

  it("keeps the creation review on the device's screen of a device that receives no pack", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue(supportedV3);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    renderLibrary({ initialScreen: "device" });
    await screen.findByRole("heading", { name: "Sur l'appareil" });
    await screen.findByText(/2 histoires/);
    const { kind: _kind, ...verdict } = batchVerdict("renard.zip", "Le renard");
    drop({ kind: "archive", ...verdict });

    expect(
      await screen.findByRole("region", {
        name: /création depuis une archive de pack/i,
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "Ajouter à la Lunii" }),
    ).not.toBeInTheDocument();
  });

  it("declines archives dropped on the device's screen while an operation runs on the device", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    await openDeviceScreenThatReceivesPacks();
    // A first drop, answered: its send is held in flight.
    mockSendArchiveFile.mockImplementation(() => new Promise(() => {}));
    const { kind: _kind, ...verdict } = batchVerdict("renard.zip", "Le renard");
    drop({ kind: "archive", ...verdict });
    const question = await screen.findByRole("dialog", {
      name: "Ajouter à la Lunii",
    });
    await user.click(
      within(question).getByRole("button", {
        name: "Non, seulement sur la Lunii",
      }),
    );
    await waitFor(() => expect(mockSendArchiveFile).toHaveBeenCalledTimes(1));

    // A second drop meanwhile: declined calmly, never queued, never asked.
    const { kind: _other, ...second } = batchVerdict("lune.zip", "La lune");
    drop({ kind: "archive", ...second });
    // Said in the drop channel's status region, and shown beside it.
    expect(
      (
        await screen.findAllByText(
          "Une opération est déjà en cours sur l'appareil. Attends qu'elle se termine, puis dépose à nouveau tes fichiers.",
        )
      ).length,
    ).toBeGreaterThan(0);
    expect(
      screen.queryByRole("dialog", { name: "Ajouter à la Lunii" }),
    ).not.toBeInTheDocument();
    expect(mockSendArchiveFile).toHaveBeenCalledTimes(1);
  });

  it("takes a folder dropped on the device's screen to the library and its own review", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    const router = await openDeviceScreenThatReceivesPacks();
    drop(DROP_FOLDER_VERDICT);
    expect(
      await screen.findByRole("region", {
        name: /création depuis un dossier/i,
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "Ajouter à la Lunii" }),
    ).not.toBeInTheDocument();
    // The drop signal left the app on the device's screen for the device's
    // sake: a folder is the library's, and the app follows it there.
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/library"),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("link", { name: "Ma bibliothèque" }),
      ).toHaveAttribute("aria-current", "page"),
    );
  });

  it("keeps the device's screen in view when pack archives are dropped on it", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    const router = await openDeviceScreenThatReceivesPacks();
    const { kind: _kind, ...verdict } = batchVerdict("renard.zip", "Le renard");
    drop({ kind: "archive", ...verdict });
    await screen.findByRole("dialog", { name: "Ajouter à la Lunii" });
    expect(router.state.location.pathname).toBe("/device");
    expect(
      screen.getByRole("heading", { level: 1, name: "Sur l'appareil" }),
    ).toBeInTheDocument();
  });

  it("keeps the device's screen in view when several elements that are not a batch of archives are dropped on it", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    const router = await openDeviceScreenThatReceivesPacks();
    drop({
      kind: "multipleItems",
      message: "Dépose un seul élément à la fois.",
    });
    expect(
      (await screen.findAllByText("Dépose un seul élément à la fois.")).length,
    ).toBeGreaterThan(0);
    expect(router.state.location.pathname).toBe("/device");
  });

  it("binds dropped archives for the device by the screen in view WHEN they are dropped, whatever the screen becomes while they are read", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    const router = await openDeviceScreenThatReceivesPacks();
    let settle!: (outcome: unknown) => void;
    mockAnalyzeDrop.mockReturnValueOnce(
      new Promise((resolve) => {
        settle = resolve;
      }),
    );
    act(() => useDropShell.getState().raiseSignal());
    await waitFor(() => expect(mockAnalyzeDrop).toHaveBeenCalled());
    // The files are still being read when the library comes into view.
    await act(async () => {
      await router.navigate("/library");
    });
    await waitFor(() =>
      expect(
        screen.getByRole("link", { name: "Ma bibliothèque" }),
      ).toHaveAttribute("aria-current", "page"),
    );
    expect(useDropShell.getState().deviceTarget).toBeNull();
    const { kind: _kind, ...verdict } = batchVerdict("renard.zip", "Le renard");
    await act(async () => {
      settle({ kind: "archive", ...verdict });
    });
    // Dropped in front of the device: the question, not a creation review.
    expect(
      await screen.findByRole("dialog", { name: "Ajouter à la Lunii" }),
    ).toBeInTheDocument();
  });

  it("serves the NEWEST of two overlapping drops with the screen IT was made on", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue(packReceivingV3);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    const router = renderLibrary({ initialScreen: "library" });
    await waitFor(() => expect(mockDeviceLibrary).toHaveBeenCalled());
    const pulls = mockAnalyzeDrop.mock.calls.length;

    // A first drop, on the library: its pull hangs.
    let settleFirst!: (outcome: unknown) => void;
    mockAnalyzeDrop.mockReturnValueOnce(
      new Promise((resolve) => {
        settleFirst = resolve;
      }),
    );
    act(() => useDropShell.getState().raiseSignal());
    await waitFor(() =>
      expect(mockAnalyzeDrop.mock.calls.length).toBe(pulls + 1),
    );

    // The device's screen comes into view and a second drop is made there.
    await act(async () => {
      await router.navigate("/device");
    });
    await waitFor(() =>
      expect(useDropShell.getState().deviceTarget).toBe("lunii"),
    );
    act(() => useDropShell.getState().raiseSignal());

    // Rust serves the NEWEST drop to the pull in flight; the pull the
    // second signal queued then finds nothing left.
    const { kind: _kind, ...verdict } = batchVerdict("renard.zip", "Le renard");
    await act(async () => {
      settleFirst({ kind: "archive", ...verdict });
    });
    // That archive was dropped in front of the device: the question.
    expect(
      await screen.findByRole("dialog", { name: "Ajouter à la Lunii" }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/device");
  });

  it("lands archives dropped on the library in its creation review even when the device's screen comes into view while they are read", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue(packReceivingV3);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    const router = renderLibrary({ initialScreen: "library" });
    await screen.findByRole("heading", { level: 1, name: /ma bibliothèque/i });
    await waitFor(() => expect(mockDeviceLibrary).toHaveBeenCalled());
    const pulls = mockAnalyzeDrop.mock.calls.length;
    let settle!: (outcome: unknown) => void;
    mockAnalyzeDrop.mockReturnValueOnce(
      new Promise((resolve) => {
        settle = resolve;
      }),
    );
    act(() => useDropShell.getState().raiseSignal());
    await waitFor(() =>
      expect(mockAnalyzeDrop.mock.calls.length).toBe(pulls + 1),
    );
    await act(async () => {
      await router.navigate("/device");
    });
    await waitFor(() =>
      expect(useDropShell.getState().deviceTarget).toBe("lunii"),
    );
    const { kind: _kind, ...verdict } = batchVerdict("renard.zip", "Le renard");
    await act(async () => {
      settle({ kind: "archive", ...verdict });
    });
    // Dropped in front of the library: its review, and the app goes back
    // to the screen that shows it.
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/library"),
    );
    expect(
      screen.queryByRole("dialog", { name: "Ajouter à la Lunii" }),
    ).not.toBeInTheDocument();
  });

  it.each(["library", "device"] as const)(
    "opens /%s directly with only the matching collection and navigation entry active",
    async (initialScreen) => {
      mockGet.mockResolvedValue({
        stories: [{ id: "s1", title: "Le soleil" }],
      });
      mockDevice.mockResolvedValue(supportedV3);
      mockDeviceLibrary.mockResolvedValue(readableTwo);
      const router = renderLibrary({ initialScreen });

      const isDevice = initialScreen === "device";
      await screen.findByRole("button", {
        name: isDevice ? /identifiant 0000abcd/i : "Le soleil",
      });
      expect(router.state.location.pathname).toBe(`/${initialScreen}`);
      expect(
        screen.getByRole("link", {
          name: isDevice ? "Sur l'appareil" : "Ma bibliothèque",
        }),
      ).toHaveAttribute("aria-current", "page");
      expect(
        screen.getByRole("link", {
          name: isDevice ? "Ma bibliothèque" : "Sur l'appareil",
        }),
      ).not.toHaveAttribute("aria-current");
      expect(
        screen.getByRole("heading", {
          level: 1,
          name: isDevice ? "Sur l'appareil" : "Ma bibliothèque",
        }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("button", {
          name: isDevice ? "Le soleil" : /identifiant 0000abcd/i,
        }),
      ).not.toBeInTheDocument();
      if (isDevice) {
        expect(
          screen.queryByRole("searchbox", { name: "Rechercher une histoire" }),
        ).not.toBeInTheDocument();
        expect(
          screen.queryByRole("button", { name: "Créer une histoire" }),
        ).not.toBeInTheDocument();
        expect(
          screen.queryByRole("button", { name: "Importer une histoire" }),
        ).not.toBeInTheDocument();
      }
    },
  );

  it("preserves the local query, sort and selection through screen navigation and browser Back/Forward", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [
        { id: "s1", title: "Le soleil du matin" },
        { id: "s2", title: "Le soleil du soir" },
        { id: "s3", title: "La lune" },
      ],
    });
    mockDevice.mockResolvedValue(supportedV3);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    const router = renderLibrary();
    await user.click(
      await screen.findByRole("button", { name: "Le soleil du matin" }),
    );
    await user.type(
      screen.getByRole("searchbox", { name: "Rechercher une histoire" }),
      "soleil",
    );
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Trier par" }),
      "titre-desc",
    );
    await user.click(
      screen.getByRole("button", { name: "Affichage en liste" }),
    );
    await user.click(screen.getByRole("link", { name: "Sur l'appareil" }));
    await user.click(
      await screen.findByRole("button", { name: /identifiant 0000abcd/i }),
    );

    expect(router.state.location.pathname).toBe("/device");
    expect(
      screen.queryByRole("button", { name: "Le soleil du matin" }),
    ).not.toBeInTheDocument();
    await act(async () => {
      await router.navigate(-1);
    });
    expect(router.state.location.pathname).toBe("/library");
    expect(
      screen.getByRole("searchbox", { name: "Rechercher une histoire" }),
    ).toHaveValue("soleil");
    expect(screen.getByRole("combobox", { name: "Trier par" })).toHaveValue(
      "titre-desc",
    );
    expect(
      screen.getByRole("button", { name: "Affichage en liste" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("button", { name: "Le soleil du matin" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.queryByRole("button", { name: "La lune" }),
    ).not.toBeInTheDocument();
    expect(
      screen
        .getAllByRole("button", { name: /^Le soleil du / })
        .map((card) => card.getAttribute("aria-label")),
    ).toEqual(["Le soleil du soir", "Le soleil du matin"]);
    expect(
      screen.queryByRole("region", { name: /histoire sélectionnée/i }),
    ).not.toBeInTheDocument();

    await act(async () => {
      await router.navigate(1);
    });
    expect(router.state.location.pathname).toBe("/device");
    expect(
      screen.getByRole("button", { name: /identifiant 0000abcd/i }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      within(openDetails()).getByRole("region", {
        name: /histoire sélectionnée/i,
      }),
    ).toHaveTextContent("0000ABCD");
    expect(
      screen.queryByRole("button", { name: /^éditer$/i }),
    ).not.toBeInTheDocument();
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it("preserves local selection across screens without opening details automatically", async () => {
    mockGet.mockResolvedValue({ stories: [{ id: "s1", title: "Le jardin" }] });
    mockDevice.mockResolvedValue({ kind: "none" });
    const router = renderLibrary();
    const story = await screen.findByRole("button", { name: "Le jardin" });
    fireEvent.click(story);
    expect(
      screen.getByRole("region", { name: "Actions pour la sélection" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Sur l'appareil" }));
    expect(router.state.location.pathname).toBe("/device");
    expect(
      screen.queryByRole("region", { name: "Actions pour la sélection" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Ma bibliothèque" }));
    expect(router.state.location.pathname).toBe("/library");
    expect(screen.getByRole("button", { name: "Le jardin" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(
      screen.getByRole("region", { name: "Actions pour la sélection" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  });

  it("keeps draft and library searches, selections, sorts and views independent", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [
        { id: "draft", title: "Le soleil à écrire" },
        { id: "other-draft", title: "La lune à écrire" },
        { id: "imported", title: "Histoire importée", importState: "resolved" },
        { id: "device-copy", title: "Histoire copiée", transferable: true },
      ],
    });
    const router = renderLibrary();
    await user.click(
      await screen.findByRole("button", { name: "Histoire importée" }),
    );
    await user.type(screen.getByRole("searchbox"), "importée");
    await user.selectOptions(screen.getByRole("combobox"), "titre-desc");
    await user.click(
      screen.getByRole("button", { name: "Affichage en liste" }),
    );
    await user.click(screen.getByRole("link", { name: "Mes brouillons" }));

    expect(router.state.location.pathname).toBe("/drafts");
    expect(screen.getByRole("searchbox")).toHaveValue("");
    expect(screen.getByRole("combobox")).toHaveValue("titre-asc");
    expect(
      screen.getByRole("button", { name: "Affichage en cartes" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.queryByRole("button", { name: "Histoire importée" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Histoire copiée" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText("2 brouillons · enregistrés sur cet ordinateur"),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Le soleil à écrire" }),
    );
    await user.type(screen.getByRole("searchbox"), "soleil");
    await user.click(screen.getByRole("link", { name: "Ma bibliothèque" }));

    expect(screen.getByRole("searchbox")).toHaveValue("importée");
    expect(screen.getByRole("combobox")).toHaveValue("titre-desc");
    expect(
      screen.getByRole("button", { name: "Affichage en liste" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("button", { name: "Histoire importée" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(useLibraryShell.getState().selectedStoryIds).toEqual(
      new Set(["imported"]),
    );
    expect(useDraftsShell.getState().selectedStoryIds).toEqual(
      new Set(["draft"]),
    );

    await user.click(screen.getByRole("link", { name: "Mes brouillons" }));
    expect(screen.getByRole("searchbox")).toHaveValue("soleil");
    expect(
      screen.getByRole("button", { name: "Le soleil à écrire" }),
    ).toHaveAttribute("aria-pressed", "true");
    await user.click(
      screen.getByRole("button", { name: "Continuer à écrire" }),
    );
    expect(router.state.location.pathname).toBe("/story/draft/edit");
    expect(router.state.location.state).toEqual({ collection: "/drafts" });
  });

  it("shows device-story actions immediately without opening the inspector", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue(supportedV3);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    renderLibrary({ initialScreen: "device" });
    const card = await screen.findByRole("button", {
      name: /identifiant 0000abcd/i,
    });
    fireEvent.click(card);
    expect(
      screen.getByRole("region", { name: "Actions pour la sélection" }),
    ).toBeInTheDocument();
    expect(card).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  });

  it("opens the selected device story identity and provenance in explicit details (AC1)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockDevice.mockResolvedValue(supportedV3);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    renderLibrary({ initialScreen: "device" });

    const main = await screen.findByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    const card = await within(main).findByRole("button", {
      name: /identifiant 0000abcd/i,
    });
    // No inspector until something is selected.
    expect(
      screen.queryByRole("region", { name: /histoire sélectionnée/i }),
    ).not.toBeInTheDocument();

    await user.click(card);

    const inspector = within(openDetails()).getByRole("region", {
      name: /histoire sélectionnée/i,
    });
    expect(within(inspector).getByText("0000ABCD")).toBeInTheDocument();
    expect(
      within(inspector).getByText(/pas encore dans ta bibliothèque locale/i),
    ).toBeInTheDocument();
    expect(
      within(main).getByRole("button", { name: /identifiant 0000abcd/i }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("changing the device selection updates the targeted story in the panel (AC3)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({ stories: [] });
    mockDevice.mockResolvedValue(supportedV3);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    renderLibrary({ initialScreen: "device" });

    const main = await screen.findByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    await user.click(
      await within(main).findByRole("button", {
        name: /identifiant 0000abcd/i,
      }),
    );
    const panel = openDetails();
    expect(
      within(
        within(panel).getByRole("region", { name: /histoire sélectionnée/i }),
      ).getByText("0000ABCD"),
    ).toBeInTheDocument();

    closeDetails();
    await user.click(
      within(main).getByRole("button", { name: /identifiant 0000beef/i }),
    );
    const inspector = within(openDetails()).getByRole("region", {
      name: /histoire sélectionnée/i,
    });
    expect(within(inspector).getByText("0000BEEF")).toBeInTheDocument();
    expect(within(inspector).queryByText("0000ABCD")).not.toBeInTheDocument();
  });

  it("device-story selection is independent from the local selection — they never merge", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockDevice.mockResolvedValue(supportedV3);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    renderLibrary();

    // Select a LOCAL story first.
    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const panel = openDetails();
    expect(
      within(panel).getByText(/^1 histoire sélectionnée$/i),
    ).toBeInTheDocument();

    // The two selections coexist in state, each with actions on its own screen.
    closeDetails();
    await user.click(screen.getByRole("link", { name: "Sur l'appareil" }));
    const main = screen.getByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    closeDetails();
    await user.click(
      within(main).getByRole("button", { name: /identifiant 0000abcd/i }),
    );

    expect(useLibraryShell.getState().selectedStoryIds.has("s1")).toBe(true);
    expect(
      screen.queryByRole("button", { name: /^éditer$/i }),
    ).not.toBeInTheDocument();
    expect(
      within(openDetails()).getByRole("region", {
        name: /histoire sélectionnée/i,
      }),
    ).toBeInTheDocument();

    closeDetails();
    await user.click(screen.getByRole("link", { name: "Ma bibliothèque" }));
    expect(
      within(openDetails()).getByText(/^1 histoire sélectionnée$/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /le soleil/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(
      screen.queryByRole("region", { name: /histoire sélectionnée/i }),
    ).not.toBeInTheDocument();

    closeDetails();
    await user.click(screen.getByRole("link", { name: "Sur l'appareil" }));
    expect(
      screen.getByRole("button", { name: /identifiant 0000abcd/i }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      within(openDetails()).getByRole("region", {
        name: /histoire sélectionnée/i,
      }),
    ).toHaveTextContent("0000ABCD");
  });

  it("clicking the selected device card again clears the inspector (explicit toggle, AC3)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({ stories: [] });
    mockDevice.mockResolvedValue(supportedV3);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    renderLibrary({ initialScreen: "device" });

    const main = await screen.findByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    await user.click(
      await within(main).findByRole("button", {
        name: /identifiant 0000abcd/i,
      }),
    );
    expect(
      within(openDetails()).getByRole("region", {
        name: /histoire sélectionnée/i,
      }),
    ).toBeInTheDocument();

    closeDetails();
    await user.click(
      within(main).getByRole("button", { name: /identifiant 0000abcd/i }),
    );
    expect(
      within(openDetails()).queryByRole("region", {
        name: /histoire sélectionnée/i,
      }),
    ).not.toBeInTheDocument();
  });

  it("does not make device cards selectable when inspectStory is not authorized", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    mockDevice.mockResolvedValue({
      ...supportedV3,
      supportedOperations: {
        readLibrary: true,
        inspectStory: false,
        importStory: false,
        writeStory: false,
        deleteStory: false,
        sendArchive: false,
        reorderStories: false,
      },
    });
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    renderLibrary({ initialScreen: "device" });

    const main = await screen.findByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    // readLibrary=true → the inventory still lists the entries…
    await within(main).findByText("0000ABCD");
    // …but inspectStory=false → cards are NOT selectable and no inspector.
    expect(
      within(main).queryByRole("button", { name: /identifiant 0000abcd/i }),
    ).toBeNull();
    const panel = openDetails();
    expect(
      within(panel).queryByRole("region", { name: /histoire sélectionnée/i }),
    ).toBeNull();
  });

  it("clears the device-story inspection when the device goes away (purge, AC3)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({ stories: [] });
    mockDevice
      .mockResolvedValueOnce(supportedV3)
      .mockResolvedValueOnce({ kind: "none" });
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    renderLibrary({ initialScreen: "device" });

    const main = await screen.findByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    await user.click(
      await within(main).findByRole("button", {
        name: /identifiant 0000abcd/i,
      }),
    );
    let panel = openDetails();
    expect(
      within(panel).getByRole("region", { name: /histoire sélectionnée/i }),
    ).toBeInTheDocument();

    // The next detection finds no device → the inspection must clear, never
    // dangle on a device that is gone.
    closeDetails();
    await user.click(
      screen.getByRole("button", { name: /réessayer la détection/i }),
    );
    panel = openDetails();
    await waitFor(() =>
      expect(
        within(panel).queryByRole("region", {
          name: /histoire sélectionnée/i,
        }),
      ).not.toBeInTheDocument(),
    );
  });

  // --- Device story import (Copier dans ma bibliothèque) ---

  const supportedOrigine = {
    kind: "supported" as const,
    family: "lunii" as const,
    firmwareCohort: "origineV1" as const,
    metadataFormatVersion: 3,
    deviceIdentifier: "0123456789abcdef0123456789abcdef",
    supportedOperations: {
      readLibrary: true,
      inspectStory: true,
      importStory: true,
      writeStory: false,
      deleteStory: false,
      sendArchive: false,
      reorderStories: false,
    },
  };

  const importOutcome = {
    story: { id: "local-1", title: "Histoire de ma Lunii (0000ABCD)" },
    packShortId: "0000ABCD",
    importedAt: "2026-06-10T12:00:00.000Z",
  };

  it("keeps the copy CTA soft-disabled with the profile reason when importStory is gated off (V3)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({ stories: [] });
    mockDevice.mockResolvedValue(supportedV3); // importStory: false
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    renderLibrary({ initialScreen: "device" });

    const main = await screen.findByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    await user.click(
      await within(main).findByRole("button", {
        name: /identifiant 0000abcd/i,
      }),
    );
    const inspector = within(openDetails()).getByRole("region", {
      name: /histoire sélectionnée/i,
    });
    const cta = within(inspector).getByRole("button", {
      name: /copier dans ma bibliothèque/i,
    });
    expect(cta).toHaveAttribute("aria-disabled", "true");
    expect(
      within(inspector).getByText(/profil non supporté/i),
    ).toBeInTheDocument();

    // A soft-disabled CTA swallows the activation — no IPC fires.
    await user.click(cta);
    expect(mockImport).not.toHaveBeenCalled();
  });

  it.each([
    {
      caseName: "already copied",
      alreadyImported: true,
      contentPresent: false,
      canImport: false,
      reason: "Copie indisponible: déjà dans ta bibliothèque",
    },
    {
      caseName: "unsupported profile",
      alreadyImported: false,
      contentPresent: false,
      canImport: false,
      reason: "Copie indisponible: profil non supporté",
    },
    {
      caseName: "incomplete content",
      alreadyImported: false,
      contentPresent: false,
      canImport: true,
      reason: "Copie indisponible: contenu incomplet sur l'appareil",
    },
  ])(
    "keeps the singleton copy refusal consistent between the action bar and details: $caseName",
    async ({ alreadyImported, contentPresent, canImport, reason }) => {
      const user = userEvent.setup();
      mockGet.mockResolvedValue({ stories: [] });
      mockDevice.mockResolvedValue(canImport ? supportedOrigine : supportedV3);
      mockDeviceLibrary.mockResolvedValue({
        ...readableTwo,
        stories: [
          { ...readableTwo.stories[0], alreadyImported, contentPresent },
        ],
      });
      renderLibrary({ initialScreen: "device" });
      await user.click(
        await screen.findByRole("button", { name: /identifiant 0000abcd/i }),
      );
      const actions = screen.getByRole("region", {
        name: "Actions pour la sélection",
      });
      const copy = within(actions).getByRole("button", {
        name: "Copier dans ma bibliothèque",
      });
      expect(copy).toHaveAttribute("aria-disabled", "true");
      expect(within(actions).getByText(reason)).toBeInTheDocument();
      await user.click(copy);
      expect(mockImport).not.toHaveBeenCalled();

      const details = openDetails();
      expect(within(details).getByText(reason)).toBeInTheDocument();
      expect(
        within(details).getByRole("button", {
          name: "Copier dans ma bibliothèque",
        }),
      ).toHaveAttribute("aria-disabled", "true");
    },
  );

  it("selects device stories between two clicks with Shift, all of them with Ctrl+A, none with Escape", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue(supportedOrigine);
    const base = readableTwo.stories[0]!;
    mockDeviceLibrary.mockResolvedValue({
      ...readableTwo,
      stories: [
        { ...base, uuid: "u1", shortId: "0000AAAA" },
        { ...base, uuid: "u2", shortId: "0000BBBB" },
        { ...base, uuid: "u3", shortId: "0000CCCC" },
        { ...base, uuid: "u4", shortId: "0000DDDD" },
      ],
    });
    renderLibrary({ initialScreen: "device" });
    const main = await screen.findByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    const card = (shortId: string) =>
      within(main).getByRole("button", {
        name: new RegExp(`identifiant ${shortId}`, "i"),
      });
    await within(main).findByRole("button", { name: /identifiant 0000aaaa/i });

    /** The device story cards shown as selected (the cards alone: the view
     *  switch is a pressed button too). */
    const pressedCards = () =>
      main.querySelectorAll('.device-story-card__focusable[aria-pressed="true"]');
    fireEvent.click(card("0000AAAA"));
    fireEvent.click(card("0000CCCC"), { shiftKey: true });
    expect(pressedCards()).toHaveLength(3);
    expect(card("0000DDDD")).toHaveAttribute("aria-pressed", "false");
    expect(
      within(openDetails()).getByRole("region", {
        name: /3 histoires sélectionnées/i,
      }),
    ).toBeInTheDocument();
    closeDetails();

    // A second range from the same story REPLACES the first…
    fireEvent.click(card("0000BBBB"), { shiftKey: true });
    expect(pressedCards()).toHaveLength(2);
    expect(card("0000CCCC")).toHaveAttribute("aria-pressed", "false");
    // …and with Ctrl held, a range is ADDED to what is selected.
    fireEvent.click(card("0000DDDD"), { ctrlKey: true });
    expect(pressedCards()).toHaveLength(3);
    fireEvent.click(card("0000CCCC"), { ctrlKey: true, shiftKey: true });
    expect(pressedCards()).toHaveLength(4);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(pressedCards()).toHaveLength(0);

    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    expect(pressedCards()).toHaveLength(4);
  });

  it("multi-selects device stories and bulk-imports the whole selection (AC #4)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue(supportedOrigine); // importStory: true
    mockDeviceLibrary.mockResolvedValue(readableTwo); // u1 + u2, both importable
    mockImport.mockResolvedValue(importOutcome);
    renderLibrary({ initialScreen: "device" });

    const main = await screen.findByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    // Plain click selects one → the single inspector.
    await user.click(
      await within(main).findByRole("button", {
        name: /identifiant 0000abcd/i,
      }),
    );
    expect(
      within(openDetails()).getByRole("region", {
        name: /histoire sélectionnée/i,
      }),
    ).toBeInTheDocument();

    // Ctrl+click a second card → multi-selection; the bulk surface replaces
    // the single inspector.
    await user.keyboard("{Control>}");
    closeDetails();
    await user.click(
      within(main).getByRole("button", { name: /identifiant 0000beef/i }),
    );
    await user.keyboard("{/Control}");

    const bulk = within(openDetails()).getByRole("region", {
      name: /2 histoires sélectionnées/i,
    });
    expect(
      screen.queryByRole("region", { name: /histoire sélectionnée/i }),
    ).not.toBeInTheDocument();
    expect(within(bulk).getByText(/2 importables/i)).toBeInTheDocument();

    // One batch action copies BOTH packs, each through the single-copy IPC.
    await user.click(
      within(bulk).getByRole("button", { name: /importer les 2 histoires/i }),
    );
    await waitFor(() => expect(mockImport).toHaveBeenCalledTimes(2));
    expect(mockImport).toHaveBeenCalledWith({
      deviceIdentifier: supportedOrigine.deviceIdentifier,
      packUuid: "u1",
    });
    expect(mockImport).toHaveBeenCalledWith({
      deviceIdentifier: supportedOrigine.deviceIdentifier,
      packUuid: "u2",
    });
    // The batch reports its success tally in-context.
    expect(await within(bulk).findByText(/2 importées/i)).toBeInTheDocument();
  });

  it("keeps discovery unavailable during a bulk copy without starting another batch or saving onboarding choices", async () => {
    const user = userEvent.setup();
    let finishFirstCopy!: (value: typeof importOutcome) => void;
    mockGet.mockResolvedValue({ stories: [] });
    mockGetOnboardingPreferences.mockResolvedValue({
      welcomeCompleted: true,
      deviceRecoveryPromptDismissed: false,
    });
    mockDevice.mockResolvedValue(supportedOrigine);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    mockImport
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishFirstCopy = resolve;
          }),
      )
      .mockResolvedValueOnce(importOutcome);
    const router = renderLibrary({ initialScreen: "device" });
    await user.click(
      await screen.findByRole("button", {
        name: /identifiant 0000abcd/i,
      }),
    );
    await user.keyboard("{Control>}");
    await user.click(
      screen.getByRole("button", {
        name: /identifiant 0000beef/i,
      }),
    );
    await user.keyboard("{/Control}");
    await user.click(
      screen.getByRole("button", {
        name: "Copier 2 histoires",
      }),
    );
    await waitFor(() => expect(mockImport).toHaveBeenCalledTimes(1));

    const discover = screen.getByRole("button", {
      name: "Découvrir mes histoires",
    });
    expect(discover).toBeDisabled();
    await user.click(discover);
    expect(router.state.location.pathname).toBe("/device");
    expect(mockUpdateOnboardingPreferences).not.toHaveBeenCalled();
    expect(mockImport).toHaveBeenCalledTimes(1);

    // A direct route change must preserve the same gate as the banner.
    await act(async () => {
      await router.navigate("/welcome/device");
    });
    const recover = await screen.findByRole("button", {
      name: "Récupérer mes histoires",
    });
    expect(recover).toHaveAttribute("aria-disabled", "true");
    await user.click(recover);
    expect(mockUpdateOnboardingPreferences).not.toHaveBeenCalled();
    expect(mockImport).toHaveBeenCalledTimes(1);
    await act(async () => {
      await router.navigate("/device");
    });

    await act(async () => finishFirstCopy(importOutcome));
    await waitFor(() => expect(mockImport).toHaveBeenCalledTimes(2));
    const availableDiscovery = screen.getByRole("button", {
      name: "Découvrir mes histoires",
    });
    await waitFor(() => expect(availableDiscovery).not.toBeDisabled());
    expect(mockImport.mock.calls).toEqual([
      [{ deviceIdentifier: supportedOrigine.deviceIdentifier, packUuid: "u1" }],
      [{ deviceIdentifier: supportedOrigine.deviceIdentifier, packUuid: "u2" }],
    ]);
    await user.click(availableDiscovery);
    expect(router.state.location.pathname).toBe("/welcome/device");
    expect(mockImport).toHaveBeenCalledTimes(2);
    expect(mockUpdateOnboardingPreferences).not.toHaveBeenCalled();
  });

  it("refuses onboarding recovery on a readable V3 whose profile does not allow copying", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue(supportedV3);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    const router = renderLibrary({ initialScreen: "welcome/device" });

    await screen.findByRole("heading", {
      name: "2 histoires trouvées sur ta Lunii",
    });
    expect(
      screen.getByText(
        /la copie des histoires de cet appareil n'est pas disponible/i,
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Récupérer mes histoires" }),
    ).not.toBeInTheDocument();
    expect(mockImport).not.toHaveBeenCalled();
    const continueButton = screen.getByRole("button", {
      name: "Continuer vers ma bibliothèque",
    });
    await waitFor(() =>
      expect(continueButton).not.toHaveAttribute("aria-disabled", "true"),
    );
    await user.click(continueButton);
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/library"),
    );
    expect(mockImport).not.toHaveBeenCalled();
  });

  it("persists Pas maintenant before leaving discovery and does not show its prompt again", async () => {
    const user = userEvent.setup();
    let preferences: OnboardingPreferences = {
      welcomeCompleted: true,
      deviceRecoveryPromptDismissed: false,
    };
    let acknowledgeSave!: () => void;
    mockGetOnboardingPreferences.mockImplementation(async () => preferences);
    mockUpdateOnboardingPreferences.mockImplementation(
      (input: OnboardingPreferences) =>
        new Promise((resolve) => {
          acknowledgeSave = () => {
            preferences = input;
            resolve(input);
          };
        }),
    );
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue(supportedOrigine);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    const router = renderLibrary({ initialScreen: "welcome/device" });
    await screen.findByRole("heading", {
      name: "2 histoires trouvées sur ta Lunii",
    });
    await user.click(screen.getByRole("button", { name: "Pas maintenant" }));
    expect(mockUpdateOnboardingPreferences).toHaveBeenCalledWith({
      welcomeCompleted: true,
      deviceRecoveryPromptDismissed: true,
    });
    expect(router.state.location.pathname).toBe("/welcome/device");
    await act(async () => acknowledgeSave());
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/library"),
    );
    expect(mockImport).not.toHaveBeenCalled();

    cleanup();
    renderLibrary();
    await screen.findByRole("heading", {
      name: "Par quoi veux-tu commencer ?",
    });
    await waitFor(() =>
      expect(mockGetOnboardingPreferences).toHaveBeenCalledTimes(2),
    );
    expect(
      screen.queryByRole("button", { name: "Découvrir mes histoires" }),
    ).not.toBeInTheDocument();
    expect(mockImport).not.toHaveBeenCalled();
  });

  it("keeps discovery open when saving Pas maintenant fails", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue(supportedOrigine);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    mockUpdateOnboardingPreferences.mockRejectedValue({
      code: "UNKNOWN",
      message: "Préférences non enregistrées.",
      userAction: "Réessaie.",
      details: null,
    });
    const router = renderLibrary({ initialScreen: "welcome/device" });
    await screen.findByRole("heading", {
      name: "2 histoires trouvées sur ta Lunii",
    });
    await user.click(screen.getByRole("button", { name: "Pas maintenant" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Préférences non enregistrées.",
    );
    expect(router.state.location.pathname).toBe("/welcome/device");
    expect(mockImport).not.toHaveBeenCalled();
  });

  it("reports actual recovery progress and outcomes, copying only missing readable packs on an authorized V1", async () => {
    const user = userEvent.setup();
    let finishFirstCopy!: (value: typeof importOutcome) => void;
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue(supportedOrigine);
    mockDeviceLibrary.mockResolvedValue({
      ...readableTwo,
      stories: [
        ...readableTwo.stories,
        {
          ...readableTwo.stories[0],
          uuid: "already-local",
          alreadyImported: true,
        },
        {
          ...readableTwo.stories[1],
          uuid: "missing-content",
          contentPresent: false,
        },
      ],
    });
    mockImport
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishFirstCopy = resolve;
          }),
      )
      .mockRejectedValueOnce({
        code: "IMPORT_FAILED",
        message: "La deuxième histoire n'a pas pu être copiée.",
        userAction: "Réessaie depuis l'appareil.",
        details: null,
      });
    const router = renderLibrary({ initialScreen: "welcome/device" });
    await screen.findByRole("heading", {
      name: "4 histoires trouvées sur ta Lunii",
    });
    const recoverButton = screen.getByRole("button", {
      name: "Récupérer mes histoires",
    });
    await waitFor(() =>
      expect(recoverButton).not.toHaveAttribute("aria-disabled", "true"),
    );
    await user.click(recoverButton);
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/library"),
    );
    expect(
      await screen.findByRole("progressbar", {
        name: "0 sur 2 histoires traitées",
      }),
    ).toHaveAttribute("aria-valuenow", "0");
    expect(mockImport).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/histoires copiées/i)).not.toBeInTheDocument();

    mockGet.mockResolvedValue({
      stories: [
        {
          id: "local-1",
          title: "Histoire de ma Lunii (0000ABCD)",
          transferable: true,
        },
      ],
    });
    await act(async () => finishFirstCopy(importOutcome));
    expect(
      await screen.findByText("1 histoire copiée · 1 copie en échec."),
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "La deuxième histoire n'a pas pu être copiée.",
    );
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(mockImport.mock.calls).toEqual([
      [{ deviceIdentifier: supportedOrigine.deviceIdentifier, packUuid: "u1" }],
      [{ deviceIdentifier: supportedOrigine.deviceIdentifier, packUuid: "u2" }],
    ]);
    expect(
      await screen.findByRole("button", {
        name: "Histoire de ma Lunii (0000ABCD)",
      }),
    ).toBeInTheDocument();
    expect(mockGet.mock.calls.length).toBeGreaterThan(1);
    expect(mockDeviceLibrary.mock.calls.length).toBeGreaterThan(1);
    await user.click(screen.getByRole("link", { name: "Mes brouillons" }));
    expect(
      screen.queryByRole("button", {
        name: "Histoire de ma Lunii (0000ABCD)",
      }),
    ).not.toBeInTheDocument();
  });

  /** A V3 that may delete, listing three stories: one named, two not. */
  const deletableV3 = {
    ...supportedV3,
    supportedOperations: {
      ...supportedV3.supportedOperations,
      deleteStory: true,
      sendArchive: false,
      reorderStories: true,
    },
  };

  it.each([deletableV3, supportedFlam])("deletes a $family story only after confirmation and refreshes the inventory", async (detected) => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue(detected);
    const inventory = { ...readableTwo, deviceIdentifier: detected.deviceIdentifier };
    mockDeviceLibrary
      .mockResolvedValueOnce(inventory)
      .mockResolvedValue({ ...inventory, stories: [inventory.stories[1]] });
    mockDeleteDevice.mockResolvedValue({ packUuid: "u1", wasPresent: true });
    renderLibrary({ initialScreen: "device" });

    const main = await screen.findByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    // The reorder arrows are also named by the identifier: pick the CARD
    // (the pressable entry), not an arrow.
    await user.click(
      await within(main).findByRole("button", {
        name: /^histoire non reconnue, identifiant 0000abcd/i,
      }),
    );
    const inspector = within(openDetails()).getByRole("region", {
      name: /histoire sélectionnée/i,
    });

    // The delete affordance is offered; clicking opens a
    // confirmation — the destructive write is never one-click.
    await user.click(
      within(inspector).getByRole("button", {
        name: /supprimer de l'appareil/i,
      }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Supprimer de l'appareil ?",
    });
    expect(mockDeleteDevice).not.toHaveBeenCalled();
    expect(dialog).toHaveTextContent(/retirée de l'appareil/i);
    // The confirmation opens on its confirming action, not on its cross.
    expect(
      within(dialog).getByRole("button", { name: /supprimer de l'appareil/i }),
    ).toHaveFocus();
    await user.click(
      within(dialog).getByRole("button", { name: /supprimer de l'appareil/i }),
    );

    // The command received exactly the two identifiers, and the device
    // inventory re-reads so the deleted entry disappears.
    await waitFor(() =>
      expect(mockDeleteDevice).toHaveBeenCalledWith({
        deviceIdentifier: detected.deviceIdentifier,
        packUuid: "u1",
      }),
    );
    await waitFor(() =>
      expect(
        within(main).queryByRole("button", {
          name: /^histoire non reconnue, identifiant 0000abcd/i,
        }),
      ).not.toBeInTheDocument(),
    );
  });

  const readableThree = {
    ...readableTwo,
    stories: [
      ...readableTwo.stories,
      {
        ...readableTwo.stories[0],
        uuid: "u3",
        shortId: "0000CAFE",
        title: "La rivière",
        titleSource: "user" as const,
      },
    ],
  };

  /** Select the three device stories and return the selection bar. */
  async function selectThreeDeviceStories(
    user: ReturnType<typeof userEvent.setup>,
  ): Promise<HTMLElement> {
    const main = await screen.findByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    await user.click(
      await within(main).findByRole("button", {
        name: /^histoire non reconnue, identifiant 0000abcd/i,
      }),
    );
    await user.keyboard("{Control>}");
    await user.click(
      within(main).getByRole("button", {
        name: /^histoire non reconnue, identifiant 0000beef/i,
      }),
    );
    await user.click(within(main).getByRole("button", { name: /^la rivière/i }));
    await user.keyboard("{/Control}");
    return screen.getByRole("region", { name: "Actions pour la sélection" });
  }

  it("deletes several selected device stories in ONE command after one confirmation, and re-reads the device", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue(deletableV3);
    mockDeviceLibrary
      .mockResolvedValueOnce(readableThree)
      .mockResolvedValue({ ...readableThree, stories: [] });
    let tick: ((settled: number) => void) | undefined;
    let settle!: (outcome: unknown) => void;
    mockDeleteDeviceStories.mockImplementation(
      (_input: unknown, onProgress?: (settled: number) => void) => {
        tick = onProgress;
        return new Promise((resolve) => {
          settle = resolve;
        });
      },
    );
    renderLibrary({ initialScreen: "device" });

    const bar = await selectThreeDeviceStories(user);
    // The bar's delete action names the count: several stories are no
    // longer a reason to refuse.
    const remove = within(bar).getByRole("button", {
      name: "Supprimer 3 histoires de l'appareil",
    });
    expect(remove).not.toHaveAttribute("aria-disabled", "true");
    const readsBefore = mockDeviceLibrary.mock.calls.length;
    await user.click(remove);

    // ONE confirmation for the whole selection, naming each story — an
    // unrecognized one by its identifier — and opening on its answer.
    const dialog = await screen.findByRole("dialog", {
      name: "Supprimer 3 histoires de l'appareil ?",
    });
    expect(dialog).toHaveTextContent(
      /ces 3 histoires seront retirées de l'appareil/i,
    );
    expect(dialog).toHaveTextContent(/ne touche pas ta bibliothèque locale/i);
    expect(
      within(dialog)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "Histoire non reconnue, identifiant 0000ABCD",
      "Histoire non reconnue, identifiant 0000BEEF",
      "La rivière",
    ]);
    const confirm = within(dialog).getByRole("button", {
      name: "Supprimer 3 histoires de l'appareil",
    });
    expect(confirm).toHaveFocus();
    expect(mockDeleteDeviceStories).not.toHaveBeenCalled();
    await user.click(confirm);

    // ONE command carries the whole selection, in the device's order —
    // never one single delete per story.
    await waitFor(() =>
      expect(mockDeleteDeviceStories).toHaveBeenCalledTimes(1),
    );
    expect(mockDeleteDeviceStories.mock.calls[0]![0]).toEqual({
      deviceIdentifier: deletableV3.deviceIdentifier,
      packUuids: ["u1", "u2", "u3"],
    });
    expect(mockDeleteDevice).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // While it runs: one bar for the batch, and every device action gated.
    expect(
      await screen.findByRole("progressbar", {
        name: "Suppression de l'appareil en cours… 0 / 3",
      }),
    ).toBeInTheDocument();
    act(() => tick?.(2));
    expect(
      screen.getByRole("progressbar", {
        name: "Suppression de l'appareil en cours… 2 / 3",
      }),
    ).toBeInTheDocument();
    expect(remove).toHaveAttribute("aria-disabled", "true");
    expect(remove).toHaveAccessibleDescription("Opération en cours…");

    await act(async () => {
      settle({
        results: [
          { packUuid: "u1", outcome: "deleted" },
          { packUuid: "u2", outcome: "deleted" },
          { packUuid: "u3", outcome: "deleted" },
        ],
        failure: null,
      });
    });

    // The outcome in one line, and the device re-read so the deleted
    // entries disappear.
    expect(
      await screen.findByText("3 histoires supprimées de l'appareil"),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(mockDeviceLibrary.mock.calls.length).toBeGreaterThan(readsBefore),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /^la rivière/i }),
      ).not.toBeInTheDocument(),
    );
    await user.click(
      screen.getByRole("button", {
        name: "Fermer le compte rendu de suppression",
      }),
    );
    expect(
      screen.queryByText("3 histoires supprimées de l'appareil"),
    ).not.toBeInTheDocument();
  });

  it("asks on Delete for the confirmation of the device stories selected: several, then the one an arrow reached", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue(deletableV3);
    mockDeviceLibrary.mockResolvedValue(readableThree);
    renderLibrary({ initialScreen: "device" });

    await selectThreeDeviceStories(user);
    fireEvent.keyDown(window, { key: "Delete" });
    let dialog = await screen.findByRole("dialog", {
      name: "Supprimer 3 histoires de l'appareil ?",
    });
    // Under the confirmation, the key opens nothing more.
    fireEvent.keyDown(window, { key: "Delete" });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    await user.click(within(dialog).getByRole("button", { name: "Annuler" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // An arrow from « La rivière » reaches the story before it, which
    // becomes the selection: Delete asks for that one, by its own
    // confirmation.
    const main = screen.getByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    const riviere = within(main).getByRole("button", { name: /^la rivière/i });
    riviere.focus();
    fireEvent.keyDown(riviere, { key: "ArrowLeft" });
    const reached = within(main).getByRole("button", {
      name: /^histoire non reconnue, identifiant 0000beef/i,
    });
    expect(reached).toHaveFocus();
    expect(
      main.querySelectorAll(
        '.device-story-card__focusable[aria-pressed="true"]',
      ),
    ).toHaveLength(1);
    expect(reached).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(window, { key: "Delete" });
    dialog = await screen.findByRole("dialog", {
      name: "Supprimer de l'appareil ?",
    });
    expect(dialog).toHaveTextContent(/retirée de l'appareil/i);

    // The key asked twice, and deleted nothing.
    expect(mockDeleteDeviceStories).not.toHaveBeenCalled();
    expect(mockDeleteDevice).not.toHaveBeenCalled();
  });

  it("keeps a device story selected when an arrow lands on it again, and lets Enter take the selection back", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue(deletableV3);
    mockDeviceLibrary.mockResolvedValue(readableThree);
    renderLibrary({ initialScreen: "device" });
    const main = await screen.findByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    const first = await within(main).findByRole("button", {
      name: /^histoire non reconnue, identifiant 0000abcd/i,
    });
    const second = within(main).getByRole("button", {
      name: /^histoire non reconnue, identifiant 0000beef/i,
    });
    const pressed = (): number =>
      main.querySelectorAll('.device-story-card__focusable[aria-pressed="true"]')
        .length;

    fireEvent.click(first);
    first.focus();
    // An arrow with nowhere to go: the first story is reached again.
    fireEvent.keyDown(first, { key: "ArrowLeft" });
    expect(first).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(first, { key: "Home" });
    expect(first).toHaveAttribute("aria-pressed", "true");
    // Away with Ctrl, the selection stays; back with an arrow, it still does.
    fireEvent.keyDown(first, { key: "ArrowRight", ctrlKey: true });
    expect(second).toHaveFocus();
    fireEvent.keyDown(second, { key: "ArrowLeft" });
    expect(first).toHaveFocus();
    expect(first).toHaveAttribute("aria-pressed", "true");
    expect(pressed()).toBe(1);
    // …so Delete has a story to ask about.
    fireEvent.keyDown(window, { key: "Delete" });
    const dialog = await screen.findByRole("dialog", {
      name: "Supprimer de l'appareil ?",
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Annuler" }));

    // Enter on the only story selected takes the selection back, as a click
    // does; Enter again selects it.
    fireEvent.keyDown(first, { key: "Enter" });
    expect(pressed()).toBe(0);
    fireEvent.keyDown(first, { key: "Enter" });
    expect(first).toHaveAttribute("aria-pressed", "true");
  });

  it("does nothing on Delete on a profile that may not delete, and does not offer the key", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue({
      ...deletableV3,
      supportedOperations: {
        ...deletableV3.supportedOperations,
        deleteStory: false,
      },
    });
    mockDeviceLibrary.mockResolvedValue(readableThree);
    renderLibrary({ initialScreen: "device" });

    await selectThreeDeviceStories(user);
    fireEvent.keyDown(window, { key: "Delete" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      screen.getByText(/les flèches passent d'une histoire/i),
    ).not.toHaveTextContent("Suppr");
  });

  it("holds the Delete key back on the device's screen while a deletion in the library still runs, like the bar's button", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [{ id: "s1", title: "Le soleil" }] });
    mockDevice.mockResolvedValue(deletableV3);
    mockDeviceLibrary.mockResolvedValue(readableThree);
    mockDeleteStories.mockImplementation(() => new Promise(() => {}));
    const router = renderLibrary();
    fireEvent.click(await screen.findByRole("button", { name: "Le soleil" }));
    fireEvent.keyDown(window, { key: "Delete" });
    await user.click(
      within(
        await screen.findByRole("dialog", { name: "Supprimer l'histoire ?" }),
      ).getByRole("button", { name: "Confirmer la suppression" }),
    );
    await waitFor(() => expect(mockDeleteStories).toHaveBeenCalledTimes(1));

    await act(async () => {
      await router.navigate("/device");
    });
    const bar = await selectThreeDeviceStories(user);
    expect(
      within(bar).getByRole("button", {
        name: "Supprimer 3 histoires de l'appareil",
      }),
    ).toHaveAttribute("aria-disabled", "true");
    fireEvent.keyDown(window, { key: "Delete" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("deletes nothing when the batch confirmation is left by Annuler, the cross or a click outside", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue(deletableV3);
    mockDeviceLibrary.mockResolvedValue(readableThree);
    renderLibrary({ initialScreen: "device" });

    const bar = await selectThreeDeviceStories(user);
    const remove = within(bar).getByRole("button", {
      name: "Supprimer 3 histoires de l'appareil",
    });
    const open = async (): Promise<HTMLElement> => {
      await user.click(remove);
      return screen.findByRole("dialog", {
        name: "Supprimer 3 histoires de l'appareil ?",
      });
    };

    await user.click(
      within(await open()).getByRole("button", { name: "Annuler" }),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(
      within(await open()).getByRole("button", { name: "Fermer la fenêtre" }),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const dialog = await open();
    giveDialogBox(dialog);
    fireEvent.mouseDown(dialog, OUTSIDE_DIALOG);
    fireEvent.click(dialog, OUTSIDE_DIALOG);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // Leaving a confirmation is never a confirmation; the selection stays.
    expect(mockDeleteDeviceStories).not.toHaveBeenCalled();
    expect(
      within(bar).getByRole("button", {
        name: "Supprimer 3 histoires de l'appareil",
      }),
    ).toBeInTheDocument();
  });

  it("says which stories are still on the device when the batch stopped, in Rust's words", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue(deletableV3);
    mockDeviceLibrary
      .mockResolvedValueOnce(readableThree)
      .mockResolvedValue({
        ...readableThree,
        stories: [readableThree.stories[2]],
      });
    // Every story of the device was selected: the last one stays.
    mockDeleteDeviceStories.mockResolvedValue({
      results: [
        { packUuid: "u1", outcome: "deleted" },
        { packUuid: "u2", outcome: "deleted" },
        { packUuid: "u3", outcome: "failed" },
      ],
      failure: {
        code: "DEVICE_DELETE_FAILED",
        message:
          "Suppression impossible: c'est la dernière histoire de l'appareil.",
        userAction:
          "Ajoute une autre histoire à l'appareil avant de supprimer celle-ci.",
        details: { source: "last_story" },
      },
    });
    renderLibrary({ initialScreen: "device" });

    const bar = await selectThreeDeviceStories(user);
    await user.click(
      within(bar).getByRole("button", {
        name: "Supprimer 3 histoires de l'appareil",
      }),
    );
    await user.click(
      within(
        await screen.findByRole("dialog", {
          name: "Supprimer 3 histoires de l'appareil ?",
        }),
      ).getByRole("button", { name: "Supprimer 3 histoires de l'appareil" }),
    );

    const outcome = await screen.findByText(
      "2 histoires supprimées de l'appareil, 1 non supprimée",
    );
    const report = outcome.closest('[role="status"]') as HTMLElement;
    expect(report).toHaveTextContent(
      "Suppression impossible: c'est la dernière histoire de l'appareil. Ajoute une autre histoire à l'appareil avant de supprimer celle-ci.",
    );
    expect(report).toHaveTextContent("Reste sur l'appareil :");
    expect(within(report).getByRole("listitem")).toHaveTextContent(
      "La rivière",
    );
  });

  it("alerts when the batch is refused before anything was deleted, and keeps the selection", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue(deletableV3);
    mockDeviceLibrary.mockResolvedValue(readableThree);
    mockDeleteDeviceStories.mockRejectedValue({
      code: "DEVICE_DELETE_FAILED",
      message: "Suppression impossible: l'appareil connecté a changé.",
      userAction: "Rebranche l'appareil souhaité puis réessaie la suppression.",
      details: { source: "device_changed", cause: "identifier_mismatch" },
    });
    renderLibrary({ initialScreen: "device" });

    const bar = await selectThreeDeviceStories(user);
    await user.click(
      within(bar).getByRole("button", {
        name: "Supprimer 3 histoires de l'appareil",
      }),
    );
    await user.click(
      within(
        await screen.findByRole("dialog", {
          name: "Supprimer 3 histoires de l'appareil ?",
        }),
      ).getByRole("button", { name: "Supprimer 3 histoires de l'appareil" }),
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Suppression impossible: l'appareil connecté a changé. Rebranche l'appareil souhaité puis réessaie la suppression.",
    );
    // The three stories are still listed and still selected.
    expect(
      within(bar).getByRole("button", {
        name: "Supprimer 3 histoires de l'appareil",
      }),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Fermer l'erreur de suppression" }),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the batch delete unavailable, with its reason, on a profile that may not delete", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue({
      ...deletableV3,
      supportedOperations: {
        ...deletableV3.supportedOperations,
        deleteStory: false,
      },
    });
    mockDeviceLibrary.mockResolvedValue(readableThree);
    renderLibrary({ initialScreen: "device" });

    const bar = await selectThreeDeviceStories(user);
    const remove = within(bar).getByRole("button", {
      name: "Supprimer 3 histoires de l'appareil",
    });
    expect(remove).toHaveAttribute("aria-disabled", "true");
    expect(remove).toHaveAccessibleDescription(
      "Suppression indisponible pour le profil de cet appareil.",
    );
    await user.click(remove);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mockDeleteDeviceStories).not.toHaveBeenCalled();
  });

  it("keeps a failed device deletion visible in the collection after clearing selection without opening details", async () => {
    const user = userEvent.setup();
    let rejectDelete!: (error: unknown) => void;
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue({
      ...supportedV3,
      supportedOperations: {
        ...supportedV3.supportedOperations,
        deleteStory: true,
      },
    });
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    mockDeleteDevice.mockImplementation(
      () =>
        new Promise((_, reject) => {
          rejectDelete = reject;
        }),
    );
    renderLibrary({ initialScreen: "device" });
    const card = await screen.findByRole("button", {
      name: /identifiant 0000abcd/i,
    });
    await user.click(card);
    await user.click(
      screen.getByRole("button", { name: "Supprimer de l'appareil" }),
    );
    const confirmation = screen.getByRole("dialog", {
      name: "Supprimer de l'appareil ?",
    });
    await user.click(
      within(confirmation).getByRole("button", {
        name: "Supprimer de l'appareil",
      }),
    );
    await waitFor(() => expect(mockDeleteDevice).toHaveBeenCalledTimes(1));
    await user.click(
      screen.getByRole("button", { name: "Effacer la sélection" }),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: "Actions pour la sélection" }),
    ).not.toBeInTheDocument();

    await act(async () =>
      rejectDelete({
        code: "DEVICE_DELETE_FAILED",
        message: "La suppression de l'histoire sur l'appareil a échoué.",
        userAction: "Vérifie la connexion puis réessaie.",
        details: null,
      }),
    );
    const main = screen.getByRole("main", { name: "Histoires sur l'appareil" });
    expect(within(main).getByRole("alert")).toHaveTextContent(
      "La suppression de l'histoire sur l'appareil a échoué.",
    );
    expect(card).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(
      within(main).getByRole("button", {
        name: "Fermer l'erreur de suppression",
      }),
    );
    expect(within(main).queryByRole("alert")).not.toBeInTheDocument();
    expect(mockDeleteDevice).toHaveBeenCalledTimes(1);
  });

  /** The short identifiers of the device stories, in the order shown. */
  function shownDeviceOrder(main: HTMLElement): (string | undefined)[] {
    return within(main)
      .getAllByRole("button", { name: /identifiant 0000/i })
      .map(
        (card) =>
          /0000[0-9A-F]{4}/.exec(card.getAttribute("aria-label") ?? "")?.[0],
      );
  }

  it("moves a device story: the new order shows at once, is written, and the list never blanks", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    const reorderableV3 = {
      ...supportedV3,
      supportedOperations: {
        ...supportedV3.supportedOperations,
        reorderStories: true,
      },
    };
    // The identifier the device answers to once its index is rewritten.
    const movedIdentifier = "fedcba9876543210fedcba9876543210";
    mockDevice.mockResolvedValue(reorderableV3);
    const swapped = {
      ...readableTwo,
      deviceIdentifier: movedIdentifier,
      stories: [readableTwo.stories[1], readableTwo.stories[0]],
    };
    let settleWrite!: (outcome: unknown) => void;
    mockReorder.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settleWrite = resolve;
        }),
    );
    // The first read answers; every read after the move is HELD, so the
    // test sees what the screen shows while the device is read again.
    let settleReread!: (dto: unknown) => void;
    mockDeviceLibrary.mockReset();
    mockDeviceLibrary
      .mockResolvedValueOnce(readableTwo)
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            settleReread = resolve;
          }),
      );
    renderLibrary({ initialScreen: "device" });

    const main = await screen.findByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    await waitFor(() =>
      expect(shownDeviceOrder(main)).toEqual(["0000ABCD", "0000BEEF"]),
    );
    // No arrows: a story is dragged, or stepped with the keyboard.
    expect(
      within(main).queryByRole("button", { name: /^(Monter|Descendre) — / }),
    ).not.toBeInTheDocument();

    const first = within(main).getByRole("button", {
      name: /identifiant 0000abcd/i,
    });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowRight", altKey: true });

    // AT ONCE: the order asked for is shown while it is being written — the
    // COMPLETE visible order, in one write.
    expect(shownDeviceOrder(main)).toEqual(["0000BEEF", "0000ABCD"]);
    expect(mockReorder).toHaveBeenCalledTimes(1);
    expect(mockReorder).toHaveBeenCalledWith({
      deviceIdentifier: reorderableV3.deviceIdentifier,
      orderedPackUuids: ["u2", "u1"],
    });

    // The write settles: the device answers to another identifier, which
    // the detection then delivers.
    mockDevice.mockResolvedValue({
      ...reorderableV3,
      deviceIdentifier: movedIdentifier,
    });
    const readsBefore = mockDeviceLibrary.mock.calls.length;
    await act(async () => {
      settleWrite({
        count: 2,
        changed: true,
        deviceIdentifier: movedIdentifier,
      });
    });
    // The inventory is read again under the new identifier — and held.
    await waitFor(() =>
      expect(mockDeviceLibrary.mock.calls.length).toBeGreaterThan(readsBefore),
    );
    // The list never blanks for the time of that read: the stories are
    // still there, in the order written, and no "reading" state replaces
    // them.
    expect(shownDeviceOrder(main)).toEqual(["0000BEEF", "0000ABCD"]);
    expect(
      within(main).queryByRole("progressbar", {
        name: /lecture de la bibliothèque/i,
      }),
    ).not.toBeInTheDocument();

    // The device's own answer: the same order.
    await act(async () => {
      settleReread(swapped);
    });
    expect(shownDeviceOrder(main)).toEqual(["0000BEEF", "0000ABCD"]);

    // The next move names the device by the identifier it now answers to.
    mockReorder.mockResolvedValueOnce({
      count: 2,
      changed: true,
      deviceIdentifier: reorderableV3.deviceIdentifier,
    });
    const moved = within(main).getByRole("button", {
      name: /identifiant 0000abcd/i,
    });
    moved.focus();
    fireEvent.keyDown(moved, { key: "ArrowLeft", altKey: true });
    await waitFor(() => expect(mockReorder).toHaveBeenCalledTimes(2));
    expect(mockReorder).toHaveBeenLastCalledWith({
      deviceIdentifier: movedIdentifier,
      orderedPackUuids: ["u1", "u2"],
    });
  });

  it("writes only the latest of several quick moves, each on top of the order shown", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    const reorderableV3 = {
      ...supportedV3,
      supportedOperations: {
        ...supportedV3.supportedOperations,
        reorderStories: true,
      },
    };
    const movedIdentifier = "fedcba9876543210fedcba9876543210";
    mockDevice.mockResolvedValue(reorderableV3);
    const third = {
      ...readableTwo.stories[0],
      uuid: "u3",
      shortId: "0000CAFE",
    };
    mockDeviceLibrary.mockResolvedValue({
      ...readableTwo,
      stories: [...readableTwo.stories, third],
    });
    let settleFirst!: (outcome: unknown) => void;
    mockReorder
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            settleFirst = resolve;
          }),
      )
      .mockResolvedValue({
        count: 3,
        changed: true,
        deviceIdentifier: reorderableV3.deviceIdentifier,
      });
    renderLibrary({ initialScreen: "device" });

    const main = await screen.findByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    await waitFor(() =>
      expect(shownDeviceOrder(main)).toEqual([
        "0000ABCD",
        "0000BEEF",
        "0000CAFE",
      ]),
    );
    const step = (identifier: RegExp, key: string): void => {
      const card = within(main).getByRole("button", { name: identifier });
      card.focus();
      fireEvent.keyDown(card, { key, altKey: true });
    };
    // Three moves in a row, while the first is still being written: none is
    // refused, and each starts from the order the screen shows.
    step(/identifiant 0000abcd/i, "ArrowRight");
    step(/identifiant 0000abcd/i, "ArrowRight");
    step(/identifiant 0000beef/i, "ArrowRight");
    expect(shownDeviceOrder(main)).toEqual([
      "0000CAFE",
      "0000BEEF",
      "0000ABCD",
    ]);
    expect(mockReorder).toHaveBeenCalledTimes(1);

    await act(async () => {
      settleFirst({ count: 3, changed: true, deviceIdentifier: movedIdentifier });
    });
    await waitFor(() => expect(mockReorder).toHaveBeenCalledTimes(2));
    // The first write, then the LAST order asked for — presented under the
    // identifier the first write handed back. The order in between is
    // never written.
    expect(mockReorder.mock.calls.map(([input]) => input)).toEqual([
      {
        deviceIdentifier: reorderableV3.deviceIdentifier,
        orderedPackUuids: ["u2", "u1", "u3"],
      },
      {
        deviceIdentifier: movedIdentifier,
        orderedPackUuids: ["u3", "u2", "u1"],
      },
    ]);
  });

  it("keeps naming the device right while stories are moved around and back to an order it listed before", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    const reorderableV3 = {
      ...supportedV3,
      supportedOperations: {
        ...supportedV3.supportedOperations,
        reorderStories: true,
      },
    };
    const third = {
      ...readableTwo.stories[0],
      uuid: "u3",
      shortId: "0000CAFE",
    };
    const byUuid = new Map(
      [...readableTwo.stories, third].map((story) => [story.uuid, story]),
    );
    // A faithful device: its identifier is a digest of its pack index. It
    // changes with every move, COMES BACK with an order listed before, and
    // every read or write naming another identifier is refused.
    let order = ["u1", "u2", "u3"];
    const identifierOf = (uuids: readonly string[]): string =>
      uuids.join("").replace(/u/g, "").padEnd(32, "0");
    mockDevice.mockImplementation(async () => ({
      ...reorderableV3,
      deviceIdentifier: identifierOf(order),
    }));
    mockDeviceLibrary.mockReset();
    mockDeviceLibrary.mockImplementation(async (deviceIdentifier: string) => {
      if (deviceIdentifier !== identifierOf(order)) {
        throw {
          code: "DEVICE_SCAN_FAILED",
          message:
            "Lecture de la bibliothèque appareil indisponible: l'appareil connecté a changé.",
          userAction: "Rebranche l'appareil souhaité puis réessaie.",
          details: { source: "device_changed" },
        };
      }
      return {
        kind: "readable",
        deviceIdentifier,
        stories: order.map((uuid) => byUuid.get(uuid)),
      };
    });
    mockReorder.mockImplementation(
      async (input: { deviceIdentifier: string; orderedPackUuids: string[] }) => {
        if (input.deviceIdentifier !== identifierOf(order)) {
          throw {
            code: "DEVICE_WRITE_FAILED",
            message: "Réorganisation impossible: l'appareil connecté a changé.",
            userAction: "Rebranche l'appareil souhaité puis réessaie.",
            details: { source: "device_changed", cause: "identifier_mismatch" },
          };
        }
        order = [...input.orderedPackUuids];
        return {
          count: order.length,
          changed: true,
          deviceIdentifier: identifierOf(order),
        };
      },
    );
    renderLibrary({ initialScreen: "device" });

    const main = await screen.findByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    await waitFor(() =>
      expect(shownDeviceOrder(main)).toEqual([
        "0000ABCD",
        "0000BEEF",
        "0000CAFE",
      ]),
    );
    /** One step to the right, then the time for the screen to detect the
     *  device again and read it under the identifier it now answers to. */
    const stepRight = async (identifier: RegExp): Promise<void> => {
      const writes = mockReorder.mock.calls.length;
      const card = within(main).getByRole("button", { name: identifier });
      card.focus();
      fireEvent.keyDown(card, { key: "ArrowRight", altKey: true });
      await waitFor(() =>
        expect(mockReorder.mock.calls.length).toBe(writes + 1),
      );
      await waitFor(() =>
        expect(mockDeviceLibrary).toHaveBeenLastCalledWith(identifierOf(order)),
      );
    };
    // Six steps through the six orders of three stories, back to the first
    // one — and to the identifier of the start.
    await stepRight(/identifiant 0000abcd/i);
    await stepRight(/identifiant 0000abcd/i);
    await stepRight(/identifiant 0000beef/i);
    await stepRight(/identifiant 0000beef/i);
    await stepRight(/identifiant 0000cafe/i);
    await stepRight(/identifiant 0000cafe/i);
    expect(order).toEqual(["u1", "u2", "u3"]);
    // One more: the device is named by the identifier it answers to NOW,
    // not by one that replaced it on the way.
    await stepRight(/identifiant 0000abcd/i);

    expect(order).toEqual(["u2", "u1", "u3"]);
    expect(mockReorder).toHaveBeenCalledTimes(7);
    expect(shownDeviceOrder(main)).toEqual([
      "0000BEEF",
      "0000ABCD",
      "0000CAFE",
    ]);
    // Never refused, never blanked.
    expect(within(main).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("offers no way to move a story when the device profile closes the reorder, and falls back to the device's order on a refused move", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue(supportedV3);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    renderLibrary({ initialScreen: "device" });
    const main = await screen.findByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    const card = await within(main).findByRole("button", {
      name: /identifiant 0000abcd/i,
    });
    expect(main.querySelector("[data-reorderable]")).toBeNull();
    card.focus();
    fireEvent.keyDown(card, { key: "ArrowRight", altKey: true });
    expect(mockReorder).not.toHaveBeenCalled();
    expect(shownDeviceOrder(main)).toEqual(["0000ABCD", "0000BEEF"]);

    // Same route, a reorderable profile whose device refuses the write
    // (its list changed since the read): the refusal is shown in-context
    // with the re-read hint, and the list goes back to what the device
    // lists.
    mockDevice.mockResolvedValue({
      ...supportedV3,
      supportedOperations: {
        ...supportedV3.supportedOperations,
        reorderStories: true,
      },
    });
    mockReorder.mockRejectedValue({
      code: "DEVICE_WRITE_FAILED",
      message:
        "Réorganisation impossible: la liste des histoires de l'appareil a changé entre-temps.",
      userAction:
        "Relance la lecture de l'appareil, puis déplace à nouveau l'histoire.",
      details: { source: "reorder_diverged", cause: "diverged" },
    });
    cleanup();
    renderLibrary({ initialScreen: "device" });
    const main2 = await screen.findByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    const card2 = await within(main2).findByRole("button", {
      name: /identifiant 0000abcd/i,
    });
    await waitFor(() =>
      expect(main2.querySelectorAll("[data-reorderable]")).toHaveLength(2),
    );
    card2.focus();
    fireEvent.keyDown(card2, { key: "ArrowRight", altKey: true });
    const alert = await within(main2).findByRole("alert");
    expect(alert).toHaveTextContent(/a changé entre-temps/);
    expect(alert).toHaveTextContent(/relance la lecture de l'appareil/i);
    // Nothing was written: the order shown is the device's again.
    await waitFor(() =>
      expect(shownDeviceOrder(main2)).toEqual(["0000ABCD", "0000BEEF"]),
    );
    fireEvent.click(within(alert).getByRole("button", { name: /fermer/i }));
    await waitFor(() =>
      expect(within(main2).queryByRole("alert")).not.toBeInTheDocument(),
    );
  });

  it("sends a V3-sendable story via the SINGLE Envoyer CTA and re-reads the inventory", async () => {
    const user = userEvent.setup();
    // A local story that RETAINED its source `.zip` at import → V3-sendable.
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil", sendable: true }],
    });
    // A V3 whose matrix line OPENS the dedicated archive-send while the
    // round-trip write stays closed — the exact V3 wire Rust now emits.
    const sendableV3 = {
      ...supportedV3,
      supportedOperations: {
        ...supportedV3.supportedOperations,
        sendArchive: true,
        reorderStories: false,
      },
    };
    mockDevice.mockResolvedValue(sendableV3);
    const sentPackUuid = "abababab-abab-abab-abab-ababfac5562d";
    // The device inventory BEFORE the send, then the re-read AFTER it, which
    // lists the sent pack (the device is the truth of the success).
    const withSentPack = {
      ...readableTwo,
      stories: [
        ...readableTwo.stories,
        {
          ...readableTwo.stories[0],
          uuid: sentPackUuid,
          shortId: "FAC5562D",
          alreadyImported: true,
          localStoryId: "s1",
          title: "Le soleil",
          titleSource: "unofficial",
        },
      ],
    };
    mockDeviceLibrary.mockImplementation(() =>
      mockSendPack.mock.calls.length > 0
        ? Promise.resolve(withSentPack)
        : Promise.resolve(readableTwo),
    );
    mockStoryValidation.mockResolvedValue(presumedTransferableValidation);
    mockSendPack.mockResolvedValue({
      packUuid: sentPackUuid,
      imageCount: 2,
      audioCount: 3,
    });
    renderLibrary();

    // Select the local story, then use the ONE "Envoyer vers la Lunii" CTA —
    // no separate panel, no file picker.
    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const panel = openDetails();
    const send = within(panel).getByRole("button", {
      name: /envoyer vers la lunii/i,
    });
    await waitFor(() =>
      expect(send).not.toHaveAttribute("aria-disabled", "true"),
    );
    const readsBefore = mockDeviceLibrary.mock.calls.length;
    await user.click(send);

    // The command received EXACTLY the two identifiers — Rust resolves the
    // retained archive from the story id (no path crosses IPC).
    await waitFor(() =>
      expect(mockSendPack).toHaveBeenCalledWith({
        deviceIdentifier: sendableV3.deviceIdentifier,
        storyId: "s1",
      }),
    );
    // The settled success is announced with the pack facts, and the device
    // inventory re-reads so the new pack appears — and the terminal STAYS,
    // the re-read device listing the pack.
    expect(
      await within(panel).findByText("Pack envoyé sur l'appareil."),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(mockDeviceLibrary.mock.calls.length).toBeGreaterThan(readsBefore),
    );
    const main = screen.getByRole("main", { name: /collection d'histoires/i });
    await within(main).findByRole("button", {
      name: "Le soleil, Sur la Lunii",
    });
    expect(
      within(panel).getByText("Pack envoyé sur l'appareil."),
    ).toBeInTheDocument();

    // ANOTHER Lunii is plugged in (a different identifier, an inventory
    // without the pack): the success was about the first device — it is
    // withdrawn, never inherited. The stamp goes too.
    const otherLunii = {
      ...sendableV3,
      deviceIdentifier: "fedcba9876543210fedcba9876543210",
    };
    mockDevice.mockResolvedValue(otherLunii);
    mockDeviceLibrary.mockImplementation(() =>
      Promise.resolve({
        ...readableTwo,
        deviceIdentifier: otherLunii.deviceIdentifier,
      }),
    );
    // The presence poll runs every 3 s: wait past one tick.
    await waitFor(
      () =>
        expect(
          within(panel).queryByText("Pack envoyé sur l'appareil."),
        ).not.toBeInTheDocument(),
      { timeout: 8000 },
    );
    expect(
      within(main).queryByRole("button", { name: "Le soleil, Sur la Lunii" }),
    ).not.toBeInTheDocument();
    expect(mockSendPack).toHaveBeenCalledTimes(1);
  }, 15000);

  // The exact V2 wire since the archive send opened for V1/V2: the
  // round-trip write AND the pack-archive receipt are both authorized —
  // the story, not the cohort, decides which one the CTA takes.
  const sendableV2 = {
    ...supportedOrigine,
    firmwareCohort: "midGenV2" as const,
    metadataFormatVersion: 6,
    supportedOperations: {
      ...supportedOrigine.supportedOperations,
      writeStory: true,
      sendArchive: true,
    },
  };

  it("sends a sendable story to a V1/V2 cohort via the archive engine — the round-trip is the device-pack story's path only", async () => {
    const user = userEvent.setup();
    // A NATIVE story (no device pack) on a V2 that is ALSO round-trip
    // writable: the archive engine composes the pack, the round-trip never
    // starts. Before the archive send opened for V1/V2, this story sat on
    // "Envoi indisponible: histoire native non transférable".
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil", sendable: true }],
    });
    mockDevice.mockResolvedValue(sendableV2);
    const sentPackUuid = "cdcdcdcd-cdcd-cdcd-cdcd-cdcdf00d5e67";
    // The device inventory BEFORE the send, then the re-read AFTER it, which
    // lists the sent pack (the device is the truth of the success).
    const withSentPack = {
      ...readableTwo,
      stories: [
        ...readableTwo.stories,
        {
          ...readableTwo.stories[0],
          uuid: sentPackUuid,
          shortId: "F00D5E67",
        },
      ],
    };
    mockDeviceLibrary.mockImplementation(() =>
      mockSendPack.mock.calls.length > 0
        ? Promise.resolve(withSentPack)
        : Promise.resolve(readableTwo),
    );
    mockSendPack.mockResolvedValue({
      packUuid: sentPackUuid,
      imageCount: 2,
      audioCount: 3,
    });
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const panel = openDetails();
    const send = within(panel).getByRole("button", {
      name: /envoyer vers la lunii/i,
    });
    await waitFor(() =>
      expect(send).not.toHaveAttribute("aria-disabled", "true"),
    );
    await user.click(send);

    // The ARCHIVE engine ran for the V2 — the round-trip never started.
    await waitFor(() =>
      expect(mockSendPack).toHaveBeenCalledWith({
        deviceIdentifier: sendableV2.deviceIdentifier,
        storyId: "s1",
      }),
    );
    expect(mockStartTransfer).not.toHaveBeenCalled();
    expect(
      await within(panel).findByText("Pack envoyé sur l'appareil."),
    ).toBeInTheDocument();
  }, 15000);

  it("keeps the round-trip for a device-pack story on a V1/V2 cohort that also receives pack archives", async () => {
    const user = userEvent.setup();
    // A device-pack (transferable) story on a V2: the send takes the
    // round-trip — the byte copy of what the device held — even though the
    // archive engine is open on the same device.
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil", transferable: true }],
    });
    mockDevice.mockResolvedValue(sendableV2);
    mockStoryValidation.mockResolvedValue(presumedTransferableValidation);
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const actions = screen.getByRole("region", {
      name: "Actions pour la sélection",
    });
    const send = within(actions).getByRole("button", {
      name: "Ajouter à la Lunii",
    });
    await waitFor(() =>
      expect(send).not.toHaveAttribute("aria-disabled", "true"),
    );
    await user.click(send);
    expect(mockStartTransfer).toHaveBeenCalledWith({
      storyId: "s1",
      deviceIdentifier: sendableV2.deviceIdentifier,
    });
    expect(mockSendPack).not.toHaveBeenCalled();
  });

  it("says a send is being prepared until it writes, and never calls sent a story found on the device", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [{ id: "s1", title: "Le soleil", sendable: true }],
    });
    const sendableV3 = {
      ...supportedV3,
      supportedOperations: {
        ...supportedV3.supportedOperations,
        sendArchive: true,
        reorderStories: false,
      },
    };
    mockDevice.mockResolvedValue(sendableV3);
    const packUuid = "abababab-abab-abab-abab-ababfac5562d";
    // The story IS on the device, and nothing vouches for it yet: it went
    // there before sends were remembered, or from another computer. No
    // `upToDate` stamp, so its send is offered.
    mockDeviceLibrary.mockResolvedValue({
      ...readableTwo,
      stories: [
        ...readableTwo.stories,
        {
          ...readableTwo.stories[0],
          uuid: packUuid,
          shortId: "FAC5562D",
          alreadyImported: true,
          localStoryId: "s1",
          title: "Le soleil",
          titleSource: "unofficial",
        },
      ],
    });
    mockStoryValidation.mockResolvedValue(presumedTransferableValidation);
    let settle!: (outcome: unknown) => void;
    mockSendPack.mockImplementation(
      () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    );
    renderLibrary();

    await user.click(
      await screen.findByRole("button", { name: "Le soleil, Sur la Lunii" }),
    );
    // Under the bar, before any click: the send of a story already on the
    // device is no blind rewrite.
    expect(
      await screen.findByText(
        "Déjà sur la Lunii : elle ne sera remplacée que si elle est différente",
      ),
    ).toBeInTheDocument();
    const panel = openDetails();
    const send = within(panel).getByRole("button", {
      name: /envoyer vers la lunii/i,
    });
    await waitFor(() =>
      expect(send).not.toHaveAttribute("aria-disabled", "true"),
    );
    await user.click(send);
    await waitFor(() => expect(mockSendPack).toHaveBeenCalledTimes(1));
    // The note is about a send to come: it leaves once the send runs.
    expect(
      screen.queryByText(/elle ne sera remplacée que si elle est différente/),
    ).not.toBeInTheDocument();

    // Before the first tick, and while Rust prepares the pack and compares
    // it with what the device holds: a preparation, never a send.
    expect(
      within(panel).getByRole("progressbar", {
        name: "Préparation de l'envoi…",
      }),
    ).toBeInTheDocument();
    act(() => lastSendProgress?.({ percent: 40, phase: "preparing" }));
    expect(
      within(panel).getByRole("progressbar", {
        name: "Préparation de l'envoi… 40\u00a0%",
      }),
    ).toBeInTheDocument();
    expect(within(panel).queryByText(/Envoi en cours/)).not.toBeInTheDocument();
    // Everything says "the same story": Rust reads the device back and
    // compares, and the bar says that — still not a send.
    act(() => lastSendProgress?.({ percent: 55, phase: "comparing" }));
    expect(
      within(panel).getByRole("progressbar", {
        name: "Comparaison avec la Lunii… 55\u00a0%",
      }),
    ).toBeInTheDocument();
    expect(within(panel).queryByText(/Envoi en cours/)).not.toBeInTheDocument();

    // The device held the story as it is: nothing was written, and nothing
    // on the way said otherwise.
    await act(async () => {
      settle({
        packUuid,
        imageCount: 2,
        audioCount: 3,
        alreadyUpToDate: true,
        deviceIdentifier: sendableV3.deviceIdentifier,
      });
    });
    expect(
      await within(panel).findByText("déjà à jour sur la Lunii"),
    ).toBeInTheDocument();
    expect(
      within(panel).getByText(
        "Rien à renvoyer : l'appareil a déjà cette histoire telle qu'elle est.",
      ),
    ).toBeInTheDocument();
    expect(
      within(panel).queryByText("Pack envoyé sur l'appareil."),
    ).not.toBeInTheDocument();
    expect(within(panel).queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("says nothing of a replacement while another story is being sent", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [
        { id: "s1", title: "Le soleil", sendable: true },
        { id: "s2", title: "La lune", sendable: true },
      ],
    });
    const sendableV3 = {
      ...supportedV3,
      supportedOperations: {
        ...supportedV3.supportedOperations,
        sendArchive: true,
        reorderStories: false,
      },
    };
    mockDevice.mockResolvedValue(sendableV3);
    // Both stories are on the device, and nothing vouches for either.
    mockDeviceLibrary.mockResolvedValue({
      ...readableTwo,
      stories: [
        { ...readableTwo.stories[0], alreadyImported: true, localStoryId: "s1" },
        { ...readableTwo.stories[1], alreadyImported: true, localStoryId: "s2" },
      ],
    });
    mockStoryValidation.mockResolvedValue(presumedTransferableValidation);
    mockSendPack.mockImplementation(() => new Promise(() => {}));
    renderLibrary();

    const note =
      "Déjà sur la Lunii : elle ne sera remplacée que si elle est différente";
    await user.click(
      await screen.findByRole("button", { name: "Le soleil, Sur la Lunii" }),
    );
    const bar = screen.getByRole("region", {
      name: "Actions pour la sélection",
    });
    expect(await within(bar).findByText(note)).toBeInTheDocument();
    const send = within(bar).getByRole("button", { name: "Ajouter à la Lunii" });
    await waitFor(() =>
      expect(send).not.toHaveAttribute("aria-disabled", "true"),
    );
    await user.click(send);
    await waitFor(() => expect(mockSendPack).toHaveBeenCalledTimes(1));

    // The transfer details opened with the gesture; closed, the send keeps
    // running. The OTHER story is selected meanwhile: its send is held back
    // by the one in flight, and the bar says that — not what a send that
    // cannot be started would do.
    await user.click(
      await screen.findByRole("button", { name: "Fermer les détails" }),
    );
    await user.click(
      screen.getByRole("button", { name: "La lune, Sur la Lunii" }),
    );
    await waitFor(() =>
      expect(
        within(bar).getByRole("button", { name: "Ajouter à la Lunii" }),
      ).toHaveAccessibleDescription("Opération en cours…"),
    );
    expect(within(bar).queryByText(note)).not.toBeInTheDocument();
  });

  it("says a send is in progress from the moment Rust writes to the device", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [{ id: "s1", title: "Le soleil", sendable: true }],
    });
    const sendableV3 = {
      ...supportedV3,
      supportedOperations: {
        ...supportedV3.supportedOperations,
        sendArchive: true,
        reorderStories: false,
      },
    };
    mockDevice.mockResolvedValue(sendableV3);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    mockStoryValidation.mockResolvedValue(presumedTransferableValidation);
    mockSendPack.mockImplementation(() => new Promise(() => {}));
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const panel = openDetails();
    const send = within(panel).getByRole("button", {
      name: /envoyer vers la lunii/i,
    });
    await waitFor(() =>
      expect(send).not.toHaveAttribute("aria-disabled", "true"),
    );
    // A story the device does not hold is simply added: nothing to say of a
    // replacement.
    expect(screen.queryByText(/sera remplacée/)).not.toBeInTheDocument();
    await user.click(send);
    await waitFor(() => expect(mockSendPack).toHaveBeenCalledTimes(1));

    act(() => lastSendProgress?.({ percent: 55, phase: "preparing" }));
    expect(
      within(panel).getByRole("progressbar", {
        name: "Préparation de l'envoi… 55\u00a0%",
      }),
    ).toBeInTheDocument();
    // The same percent, another phase: Rust names the write before its
    // first byte, and the screen follows the phase — never a threshold.
    act(() => lastSendProgress?.({ percent: 55, phase: "writing" }));
    expect(
      within(panel).getByRole("progressbar", { name: "Envoi en cours… 55\u00a0%" }),
    ).toBeInTheDocument();
    act(() => lastSendProgress?.({ percent: 80, phase: "writing" }));
    expect(
      within(panel).getByRole("progressbar", { name: "Envoi en cours… 80\u00a0%" }),
    ).toBeInTheDocument();
  });

  // ----- SEVERAL selected stories sent in one gesture -----

  it("mapBulkSendGate sends every selected story that can become a pack, on the pack engine only", () => {
    const selected = [
      { id: "s1", title: "Le soleil", sendable: true },
      { id: "s2", title: "La lune" },
      { id: "s3", title: "La mer", sendable: true },
    ];
    // A device that receives packs: the batch is the sendable stories, in
    // the order of the collection.
    expect(mapBulkSendGate(selected, "idle", false, true)).toEqual({
      kind: "ready",
      stories: [
        { id: "s1", title: "Le soleil" },
        { id: "s3", title: "La mer" },
      ],
      upToDate: 0,
    });
    // A story the device already holds as it is, is left out: there is
    // nothing to send.
    expect(
      mapBulkSendGate(selected, "idle", false, true, new Set(["s1"])),
    ).toEqual({
      kind: "ready",
      stories: [{ id: "s3", title: "La mer" }],
      upToDate: 1,
    });
    // …and when every sendable story is up to date, nothing is left to send.
    expect(
      mapBulkSendGate(selected, "idle", false, true, new Set(["s1", "s3"])),
    ).toEqual({
      kind: "unavailable",
      reason:
        "Envoi inutile: les histoires sélectionnées sont déjà à jour sur la Lunii",
    });
    // A story that cannot be sent at all is not "up to date".
    expect(
      mapBulkSendGate([selected[1]!], "idle", false, true, new Set(["s2"])),
    ).toEqual({
      kind: "unavailable",
      reason:
        "Envoi indisponible: aucune des histoires sélectionnées ne peut être envoyée",
    });
    // …unless none of them can be sent.
    expect(mapBulkSendGate([selected[1]!], "idle", false, true)).toEqual({
      kind: "unavailable",
      reason:
        "Envoi indisponible: aucune des histoires sélectionnées ne peut être envoyée",
    });
    // The round-trip of a writable V1/V2 or FLAM takes ONE story at a
    // time: a writable-but-not-receiving device keeps its `sélection
    // multiple` reason (the batch goes through the pack engine only).
    expect(mapBulkSendGate(selected, "idle", true, false)).toEqual({
      kind: "unavailable",
      reason: "Envoi indisponible: sélection multiple",
    });
    // No device to send to: the device's own reason, never the selection's.
    expect(mapBulkSendGate(selected, "absent", false, false)).toEqual({
      kind: "unavailable",
      reason: "Envoi indisponible: aucun appareil connecté",
    });
    expect(mapBulkSendGate(selected, "scanning", false, false)).toEqual({
      kind: "unavailable",
      reason: "Envoi indisponible: détection en cours",
    });
  });

  it("bulkSendLabel names how many stories the batch sends, family-flat", () => {
    // The batch label is flat across families on purpose: a FLAM batch
    // reads the same copy as a Lunii batch (the send surface never names
    // the device differently).
    expect(bulkSendLabel(3)).toBe("Ajouter 3 histoires à la Lunii");
    expect(bulkSendLabel(1)).toBe("Ajouter 1 histoire à la Lunii");
  });

  it("sends SEVERAL selected stories to a V3 in one gesture, each presenting the identifier the previous send handed back", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [
        { id: "s1", title: "Le soleil", sendable: true },
        { id: "s2", title: "La lune", sendable: true },
        { id: "s3", title: "La mer", sendBlocker: "missingAudio" },
      ],
    });
    const sendableV3 = {
      ...supportedV3,
      supportedOperations: {
        ...supportedV3.supportedOperations,
        sendArchive: true,
        reorderStories: false,
      },
    };
    mockDevice.mockResolvedValue(sendableV3);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    const afterFirst = "11111111111111111111111111111111";
    const afterSecond = "22222222222222222222222222222222";
    mockSendPack
      .mockResolvedValueOnce({
        packUuid: "abababab-abab-abab-abab-00000000000a",
        imageCount: 1,
        audioCount: 2,
        deviceIdentifier: afterFirst,
      })
      .mockResolvedValueOnce({
        packUuid: "abababab-abab-abab-abab-00000000000b",
        imageCount: 0,
        audioCount: 1,
        deviceIdentifier: afterSecond,
      });
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    await user.keyboard("{Control>}");
    await user.click(screen.getByRole("button", { name: /la lune/i }));
    await user.click(screen.getByRole("button", { name: /la mer/i }));
    await user.keyboard("{/Control}");

    // The bar says how many stories the gesture sends — the one that
    // cannot become a pack is left out, and said so before the click.
    const bar = screen.getByRole("region", {
      name: "Actions pour la sélection",
    });
    const send = await within(bar).findByRole("button", {
      name: "Ajouter 2 histoires à la Lunii",
    });
    expect(send).not.toHaveAttribute("aria-disabled", "true");
    expect(
      within(bar).getByText("1 ne peut pas être envoyée"),
    ).toBeInTheDocument();
    // The details of the selection show the same gate as the bar: the send
    // is offered there too, never refused for a "sélection multiple".
    const panel = openDetails();
    expect(
      within(panel).getByRole("button", { name: /envoyer vers la lunii/i }),
    ).not.toHaveAttribute("aria-disabled", "true");
    expect(
      within(panel).queryByText("Envoi indisponible: sélection multiple"),
    ).not.toBeInTheDocument();
    await user.click(
      within(panel).getByRole("button", { name: "Fermer les détails" }),
    );
    await user.click(send);

    // One send per story, IN THE ORDER THE COLLECTION SHOWS THEM (by title:
    // "La lune" before "Le soleil" — never the order they were clicked);
    // the second presents the identifier the first one handed back — never
    // the one the batch started with.
    await waitFor(() => expect(mockSendPack).toHaveBeenCalledTimes(2));
    expect(mockSendPack.mock.calls.map(([input]) => input)).toEqual([
      { deviceIdentifier: sendableV3.deviceIdentifier, storyId: "s2" },
      { deviceIdentifier: afterFirst, storyId: "s1" },
    ]);

    // The outcome is one click away, story by story.
    await user.click(
      await screen.findByRole("button", { name: "Voir le transfert" }),
    );
    const details = screen.getByRole("dialog", {
      name: "Détails du transfert",
    });
    expect(
      await within(details).findByText("2 envoyées sur la Lunii"),
    ).toBeInTheDocument();
    expect(within(details).getByText("Le soleil")).toBeInTheDocument();
    expect(within(details).getByText("La lune")).toBeInTheDocument();
    expect(within(details).queryByText("La mer")).not.toBeInTheDocument();
    // Stories of the library, sent as such: nothing is said about what the
    // library holds — that sentence belongs to dropped archives.
    expect(
      within(details).queryByText(/ta bibliothèque\./),
    ).not.toBeInTheDocument();

    // Nothing failed: the batch carries no close button of its own, and
    // closing the window is the reading of it — no result left waiting.
    expect(
      within(details).queryByRole("button", {
        name: "Fermer le compte rendu de transfert",
      }),
    ).not.toBeInTheDocument();
    closeTransferDetails();
    expect(
      screen.queryByText("Résultat du transfert disponible"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Voir le transfert" }),
    ).not.toBeInTheDocument();
  });

  it("keeps the outcome of a batch in which a story failed until it is dismissed", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [
        { id: "s1", title: "Le soleil", sendable: true },
        { id: "s2", title: "La lune", sendable: true },
      ],
    });
    mockDevice.mockResolvedValue({
      ...supportedV3,
      supportedOperations: {
        ...supportedV3.supportedOperations,
        sendArchive: true,
        reorderStories: false,
      },
    });
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    mockSendPack
      .mockRejectedValueOnce({
        code: "DEVICE_WRITE_FAILED",
        message: "Envoi impossible: cette histoire n'a pas de son.",
        userAction: "Ajoute un son à l'histoire puis réessaie.",
        details: { source: "pack_invalid" },
      })
      .mockResolvedValueOnce({
        packUuid: "abababab-abab-abab-abab-00000000000a",
        imageCount: 1,
        audioCount: 2,
        deviceIdentifier: "11111111111111111111111111111111",
      });
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    await user.keyboard("{Control>}");
    await user.click(screen.getByRole("button", { name: /la lune/i }));
    await user.keyboard("{/Control}");
    await user.click(
      await screen.findByRole("button", {
        name: "Ajouter 2 histoires à la Lunii",
      }),
    );
    const details = screen.getByRole("dialog", {
      name: "Détails du transfert",
    });
    expect(
      await within(details).findByText(
        "1 envoyée sur la Lunii, 1 en échec",
      ),
    ).toBeInTheDocument();

    // A failure is not read by closing a window: the outcome stays one
    // click away, with its own gesture to dismiss it.
    closeTransferDetails();
    expect(
      screen.getByText("Résultat du transfert disponible"),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Voir le transfert" }));
    const reopened = screen.getByRole("dialog", {
      name: "Détails du transfert",
    });
    expect(
      within(reopened).getByText("1 envoyée sur la Lunii, 1 en échec"),
    ).toBeInTheDocument();
    await user.click(
      within(reopened).getByRole("button", {
        name: "Fermer le compte rendu de transfert",
      }),
    );
    expect(
      screen.queryByText("Résultat du transfert disponible"),
    ).not.toBeInTheDocument();
  });

  it("reads a story's send by closing the transfer details that showed it sent", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [{ id: "s1", title: "Le soleil", sendable: true }],
    });
    mockDevice.mockResolvedValue({
      ...supportedV3,
      supportedOperations: {
        ...supportedV3.supportedOperations,
        sendArchive: true,
        reorderStories: false,
      },
    });
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    mockSendPack.mockResolvedValue({
      packUuid: "abababab-abab-abab-abab-00000000000a",
      imageCount: 1,
      audioCount: 2,
      deviceIdentifier: "11111111111111111111111111111111",
    });
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const bar = screen.getByRole("region", {
      name: "Actions pour la sélection",
    });
    const send = within(bar).getByRole("button", { name: "Ajouter à la Lunii" });
    await waitFor(() =>
      expect(send).not.toHaveAttribute("aria-disabled", "true"),
    );
    await user.click(send);
    const details = screen.getByRole("dialog", {
      name: "Détails du transfert",
    });
    expect(
      await within(details).findByText("Pack envoyé sur l'appareil."),
    ).toBeInTheDocument();
    // A send that went well carries no close button of its own: the cross
    // is the only button of the window.
    expect(
      within(details)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Fermer les détails"]);

    // Closing the window is the reading of the send: no result left
    // waiting, and the next send is not held back.
    closeTransferDetails();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Résultat du transfert disponible"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Voir le transfert" }),
    ).not.toBeInTheDocument();
    expect(
      within(bar).queryByText(
        "Consulte le résultat du transfert dans Détails.",
      ),
    ).not.toBeInTheDocument();
    await waitFor(() =>
      expect(send).not.toHaveAttribute("aria-disabled", "true"),
    );
  });

  it("reads a story's send by a click outside the transfer details", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [{ id: "s1", title: "Le soleil", sendable: true }],
    });
    mockDevice.mockResolvedValue({
      ...supportedV3,
      supportedOperations: {
        ...supportedV3.supportedOperations,
        sendArchive: true,
        reorderStories: false,
      },
    });
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    mockSendPack.mockResolvedValue({
      packUuid: "abababab-abab-abab-abab-00000000000a",
      imageCount: 1,
      audioCount: 2,
      deviceIdentifier: "11111111111111111111111111111111",
    });
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const send = screen.getByRole("button", { name: "Ajouter à la Lunii" });
    await waitFor(() =>
      expect(send).not.toHaveAttribute("aria-disabled", "true"),
    );
    await user.click(send);
    const details = screen.getByRole("dialog", {
      name: "Détails du transfert",
    });
    await within(details).findByText("Pack envoyé sur l'appareil.");

    giveDialogBox(details);
    fireEvent.mouseDown(details, { clientX: 20, clientY: 20 });
    fireEvent.click(details, { clientX: 20, clientY: 20 });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Résultat du transfert disponible"),
    ).not.toBeInTheDocument();
  });

  it("keeps a failed send and its gestures when the transfer details are closed", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [{ id: "s1", title: "Le soleil", sendable: true }],
    });
    mockDevice.mockResolvedValue({
      ...supportedV3,
      supportedOperations: {
        ...supportedV3.supportedOperations,
        sendArchive: true,
        reorderStories: false,
      },
    });
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    mockSendPack.mockRejectedValue({
      code: "DEVICE_WRITE_FAILED",
      message: "Envoi impossible: l'appareil a refusé l'écriture.",
      userAction: "Vérifie que l'appareil est bien connecté puis réessaie.",
      details: { source: "write_rejected" },
    });
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const send = screen.getByRole("button", { name: "Ajouter à la Lunii" });
    await waitFor(() =>
      expect(send).not.toHaveAttribute("aria-disabled", "true"),
    );
    await user.click(send);
    const details = screen.getByRole("dialog", {
      name: "Détails du transfert",
    });
    expect(
      await within(details).findByText(
        "Envoi impossible: l'appareil a refusé l'écriture.",
      ),
    ).toBeInTheDocument();

    // A failure is not read by closing a window.
    closeTransferDetails();
    expect(
      screen.getByText("Résultat du transfert disponible"),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Voir le transfert" }));
    expect(
      within(
        screen.getByRole("dialog", { name: "Détails du transfert" }),
      ).getByText("Envoi impossible: l'appareil a refusé l'écriture."),
    ).toBeInTheDocument();
  });

  it("says ONCE in the selection bar that an operation is in flight, while a story is being sent", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [{ id: "s1", title: "Le soleil", sendable: true }],
    });
    const sendableV3 = {
      ...supportedV3,
      supportedOperations: {
        ...supportedV3.supportedOperations,
        sendArchive: true,
        reorderStories: false,
      },
    };
    mockDevice.mockResolvedValue(sendableV3);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    // The send never settles: the transfer stays in flight.
    mockSendPack.mockImplementation(() => new Promise(() => {}));
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const bar = screen.getByRole("region", {
      name: "Actions pour la sélection",
    });
    const send = within(bar).getByRole("button", { name: "Ajouter à la Lunii" });
    await waitFor(() =>
      expect(send).not.toHaveAttribute("aria-disabled", "true"),
    );
    await user.click(send);
    await waitFor(() => expect(send).toHaveAttribute("aria-disabled", "true"));

    // The transfer gates the send AND the delete for the same reason: the
    // bar says it once, and both actions are described by that one line.
    expect(within(bar).getAllByText("Opération en cours…")).toHaveLength(1);
    expect(send).toHaveAccessibleDescription("Opération en cours…");
    expect(
      within(bar).getByRole("button", { name: "Supprimer la sélection" }),
    ).toHaveAccessibleDescription("Opération en cours…");
  });

  it("opens the transfer details at once when a story is sent from the selection bar", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [{ id: "s1", title: "Le soleil", sendable: true }],
    });
    mockDevice.mockResolvedValue({
      ...supportedV3,
      supportedOperations: {
        ...supportedV3.supportedOperations,
        sendArchive: true,
        reorderStories: false,
      },
    });
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    // The send never settles: the transfer stays in flight.
    mockSendPack.mockImplementation(() => new Promise(() => {}));
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const bar = screen.getByRole("region", {
      name: "Actions pour la sélection",
    });
    const send = within(bar).getByRole("button", { name: "Ajouter à la Lunii" });
    await waitFor(() =>
      expect(send).not.toHaveAttribute("aria-disabled", "true"),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(send);

    // The gesture that starts the send shows its progress: no second click
    // on `Voir le transfert`.
    const details = screen.getByRole("dialog", {
      name: "Détails du transfert",
    });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(
      await within(details).findByRole("progressbar"),
    ).toBeInTheDocument();

    // Closing them stops nothing: the notice keeps the transfer one click
    // away.
    closeTransferDetails();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Voir le transfert" }),
    ).toBeInTheDocument();
    expect(mockSendPack).toHaveBeenCalledTimes(1);
  });

  it("keeps following a send in the selection details it was started from, without a second dialog", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [{ id: "s1", title: "Le soleil", sendable: true }],
    });
    mockDevice.mockResolvedValue({
      ...supportedV3,
      supportedOperations: {
        ...supportedV3.supportedOperations,
        sendArchive: true,
        reorderStories: false,
      },
    });
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    mockSendPack.mockImplementation(() => new Promise(() => {}));
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const panel = openDetails();
    const send = within(panel).getByRole("button", {
      name: /envoyer vers la lunii/i,
    });
    await waitFor(() =>
      expect(send).not.toHaveAttribute("aria-disabled", "true"),
    );
    await user.click(send);
    await waitFor(() => expect(mockSendPack).toHaveBeenCalledTimes(1));

    // The selection details already follow the send of their one story.
    expect(screen.getAllByRole("dialog")).toEqual([panel]);
    expect(
      await within(panel).findByRole("progressbar"),
    ).toBeInTheDocument();
  });

  it("reads a story's send by closing the selection details that followed it", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [{ id: "s1", title: "Le soleil", sendable: true }],
    });
    mockDevice.mockResolvedValue({
      ...supportedV3,
      supportedOperations: {
        ...supportedV3.supportedOperations,
        sendArchive: true,
        reorderStories: false,
      },
    });
    // The device lists the pack once it is sent: the panel keeps a `sent`
    // terminal only for a device that holds the pack.
    mockDeviceLibrary.mockResolvedValue({
      ...readableTwo,
      stories: [
        ...readableTwo.stories,
        {
          ...readableTwo.stories[0],
          uuid: "abababab-abab-abab-abab-00000000000a",
          shortId: "0000000A",
        },
      ],
    });
    mockSendPack.mockResolvedValue({
      packUuid: "abababab-abab-abab-abab-00000000000a",
      imageCount: 1,
      audioCount: 2,
      deviceIdentifier: supportedV3.deviceIdentifier,
    });
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const panel = openDetails();
    const send = within(panel).getByRole("button", {
      name: /envoyer vers la lunii/i,
    });
    await waitFor(() =>
      expect(send).not.toHaveAttribute("aria-disabled", "true"),
    );
    await user.click(send);
    expect(
      await within(panel).findByText("Pack envoyé sur l'appareil."),
    ).toBeInTheDocument();
    // Inside the decision panel the report keeps its own gesture: it brings
    // the panel back to the story's state without closing the window.
    expect(
      within(panel).getByRole("button", {
        name: "Fermer le compte rendu d'envoi",
      }),
    ).toBeInTheDocument();

    // Closing the window that showed the send is the reading of it.
    await user.click(
      within(panel).getByRole("button", { name: "Fermer les détails" }),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Résultat du transfert disponible"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("Consulte le résultat du transfert dans Détails."),
    ).not.toBeInTheDocument();
  });

  it("keeps a failed send when the selection details that followed it are closed", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [{ id: "s1", title: "Le soleil", sendable: true }],
    });
    mockDevice.mockResolvedValue({
      ...supportedV3,
      supportedOperations: {
        ...supportedV3.supportedOperations,
        sendArchive: true,
        reorderStories: false,
      },
    });
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    mockSendPack.mockRejectedValue({
      code: "DEVICE_WRITE_FAILED",
      message: "Envoi impossible: l'appareil a refusé l'écriture.",
      userAction: "Vérifie que l'appareil est bien connecté puis réessaie.",
      details: { source: "write_rejected" },
    });
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const panel = openDetails();
    const send = within(panel).getByRole("button", {
      name: /envoyer vers la lunii/i,
    });
    await waitFor(() =>
      expect(send).not.toHaveAttribute("aria-disabled", "true"),
    );
    await user.click(send);
    expect(
      await within(panel).findByText(
        "Envoi impossible: l'appareil a refusé l'écriture.",
      ),
    ).toBeInTheDocument();

    await user.click(
      within(panel).getByRole("button", { name: "Fermer les détails" }),
    );
    expect(
      screen.getByText("Résultat du transfert disponible"),
    ).toBeInTheDocument();
  });

  it.each([
    ["the selection bar", false],
    ["the selection details, which give way to them", true],
  ] as const)(
    "opens the transfer details at once when several stories are sent from %s",
    async (_origin, fromDetails) => {
      const user = userEvent.setup();
      mockGet.mockResolvedValue({
        stories: [
          { id: "s1", title: "Le soleil", sendable: true },
          { id: "s2", title: "La lune", sendable: true },
        ],
      });
      mockDevice.mockResolvedValue({
        ...supportedV3,
        supportedOperations: {
          ...supportedV3.supportedOperations,
          sendArchive: true,
          reorderStories: false,
        },
      });
      mockDeviceLibrary.mockResolvedValue(readableTwo);
      mockSendPack.mockImplementation(() => new Promise(() => {}));
      renderLibrary();

      await user.click(
        await screen.findByRole("button", { name: /le soleil/i }),
      );
      await user.keyboard("{Control>}");
      await user.click(screen.getByRole("button", { name: /la lune/i }));
      await user.keyboard("{/Control}");
      const bar = screen.getByRole("region", {
        name: "Actions pour la sélection",
      });
      const batch = await within(bar).findByRole("button", {
        name: "Ajouter 2 histoires à la Lunii",
      });
      if (fromDetails) {
        const panel = openDetails();
        await user.click(
          within(panel).getByRole("button", {
            name: /envoyer vers la lunii/i,
          }),
        );
      } else {
        await user.click(batch);
      }

      // One dialog, the transfer's: the batch, the story in progress and
      // the way to stop it are in front of the user without another click.
      const details = screen.getByRole("dialog", {
        name: "Détails du transfert",
      });
      expect(screen.getAllByRole("dialog")).toEqual([details]);
      expect(
        await within(details).findByRole("progressbar", {
          name: "Envoi en cours… 0 / 2",
        }),
      ).toBeInTheDocument();
      expect(
        within(details).getByRole("button", {
          name: "Arrêter après cette histoire",
        }),
      ).toBeInTheDocument();
      expect(mockSendPack).toHaveBeenCalledTimes(1);
    },
  );

  /** A V3 that takes packs, whose inventory lists the pack of "Le soleil"
   *  (`s1`) — unchanged since its send when `upToDate`. */
  const sendableV3ForUpToDate = {
    ...supportedV3,
    supportedOperations: {
      ...supportedV3.supportedOperations,
      sendArchive: true,
      reorderStories: false,
    },
  };
  const inventoryHoldingTheSun = (upToDate: boolean) => ({
    ...readableTwo,
    stories: [
      {
        ...readableTwo.stories[0],
        alreadyImported: true,
        localStoryId: "s1",
        upToDate,
      },
      ...readableTwo.stories.slice(1),
    ],
  });

  it("does not offer to send a story the device already holds as it is", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [{ id: "s1", title: "Le soleil", sendable: true }],
    });
    mockDevice.mockResolvedValue(sendableV3ForUpToDate);
    mockDeviceLibrary.mockResolvedValue(inventoryHoldingTheSun(true));
    mockTransferPreview.mockResolvedValue({
      kind: "ready",
      deviceIdentifier: supportedV3.deviceIdentifier,
      story: { id: "s1", title: "Le soleil" },
      onDevice: true,
      unchangedCount: 1,
      transferable: false,
    });
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const bar = screen.getByRole("region", {
      name: "Actions pour la sélection",
    });
    const send = within(bar).getByRole("button", { name: "Ajouter à la Lunii" });
    // Withheld, and the bar says why: there is nothing to send.
    await waitFor(() =>
      expect(send).toHaveAccessibleDescription(
        "Envoi inutile: déjà à jour sur la Lunii",
      ),
    );
    expect(send).toHaveAttribute("aria-disabled", "true");
    // Nothing is said of a replacement: no send is on offer.
    expect(within(bar).queryByText(/remplacée/)).not.toBeInTheDocument();
    await user.click(send);
    expect(mockSendPack).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // The details say the same, with the way out for who wants it resent.
    const panel = openDetails();
    const comparison = within(panel).getByRole("region", {
      name: /comparaison avant envoi/i,
    });
    await waitFor(() =>
      expect(comparison).toHaveTextContent("À jour sur l'appareil"),
    );
    expect(comparison).toHaveTextContent(
      "Déjà à jour sur l'appareil — un envoi n'y changerait rien.",
    );
    expect(comparison).toHaveTextContent(
      "Pour la renvoyer quand même, supprime-la d'abord de l'appareil.",
    );
    expect(comparison).not.toHaveTextContent(/remplacerait/i);
    expect(
      within(panel).getByRole("button", { name: /envoyer vers la lunii/i }),
    ).toHaveAttribute("aria-disabled", "true");
  });

  it("still offers to send a story that is on the device but changed since", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [{ id: "s1", title: "Le soleil", sendable: true }],
    });
    mockDevice.mockResolvedValue(sendableV3ForUpToDate);
    mockDeviceLibrary.mockResolvedValue(inventoryHoldingTheSun(false));
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const send = within(
      screen.getByRole("region", { name: "Actions pour la sélection" }),
    ).getByRole("button", { name: "Ajouter à la Lunii" });
    await waitFor(() =>
      expect(send).not.toHaveAttribute("aria-disabled", "true"),
    );
  });

  it("leaves the stories the device already holds as they are out of a batch, and says so before the click", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [
        { id: "s1", title: "Le soleil", sendable: true },
        { id: "s2", title: "La lune", sendable: true },
      ],
    });
    mockDevice.mockResolvedValue(sendableV3ForUpToDate);
    mockDeviceLibrary.mockResolvedValue(inventoryHoldingTheSun(true));
    mockSendPack.mockImplementation(() => new Promise(() => {}));
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    await user.keyboard("{Control>}");
    await user.click(screen.getByRole("button", { name: /la lune/i }));
    await user.keyboard("{/Control}");

    const bar = screen.getByRole("region", {
      name: "Actions pour la sélection",
    });
    // The count is of the stories the gesture really sends.
    const batch = await within(bar).findByRole("button", {
      name: "Ajouter 1 histoire à la Lunii",
    });
    expect(
      within(bar).getByText(
        "1 déjà à jour sur la Lunii, elle ne sera pas renvoyée",
      ),
    ).toBeInTheDocument();
    expect(
      within(bar).queryByText(/remplacée/),
    ).not.toBeInTheDocument();

    await user.click(batch);
    // Only the other story is sent.
    await waitFor(() => expect(mockSendPack).toHaveBeenCalledTimes(1));
    expect(mockSendPack.mock.calls[0]![0]).toEqual({
      deviceIdentifier: supportedV3.deviceIdentifier,
      storyId: "s2",
    });
  });

  it("withholds a batch whose stories are all on the device as they are", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [
        { id: "s1", title: "Le soleil", sendable: true },
        { id: "s2", title: "La lune", sendable: true },
      ],
    });
    mockDevice.mockResolvedValue(sendableV3ForUpToDate);
    mockDeviceLibrary.mockResolvedValue({
      ...readableTwo,
      stories: [
        {
          ...readableTwo.stories[0],
          alreadyImported: true,
          localStoryId: "s1",
          upToDate: true,
        },
        {
          ...readableTwo.stories[1],
          alreadyImported: true,
          localStoryId: "s2",
          upToDate: true,
        },
      ],
    });
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    await user.keyboard("{Control>}");
    await user.click(screen.getByRole("button", { name: /la lune/i }));
    await user.keyboard("{/Control}");

    const bar = screen.getByRole("region", {
      name: "Actions pour la sélection",
    });
    const send = await within(bar).findByRole("button", {
      name: "Ajouter à la Lunii",
    });
    await waitFor(() =>
      expect(send).toHaveAccessibleDescription(
        "Envoi inutile: les histoires sélectionnées sont déjà à jour sur la Lunii",
      ),
    );
    expect(send).toHaveAttribute("aria-disabled", "true");
    await user.click(send);
    expect(mockSendPack).not.toHaveBeenCalled();
  });

  it("says nothing was sent when Rust finds the device already holding the story at the moment of the send", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [{ id: "s1", title: "Le soleil", sendable: true }],
    });
    mockDevice.mockResolvedValue(sendableV3ForUpToDate);
    // The screen does not know the story is up to date (a stale read)…
    mockDeviceLibrary.mockResolvedValue(inventoryHoldingTheSun(false));
    // …and Rust, which decides at the moment of the send, writes nothing.
    mockSendPack.mockResolvedValue({
      packUuid: "abababab-abab-abab-abab-ababfac5562d",
      imageCount: 1,
      audioCount: 7,
      alreadyUpToDate: true,
      deviceIdentifier: supportedV3.deviceIdentifier,
    });
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const send = within(
      screen.getByRole("region", { name: "Actions pour la sélection" }),
    ).getByRole("button", { name: "Ajouter à la Lunii" });
    await waitFor(() =>
      expect(send).not.toHaveAttribute("aria-disabled", "true"),
    );
    await user.click(send);

    const details = screen.getByRole("dialog", {
      name: "Détails du transfert",
    });
    expect(
      await within(details).findByText("déjà à jour sur la Lunii"),
    ).toBeInTheDocument();
    expect(details).toHaveTextContent(
      "Rien à renvoyer : l'appareil a déjà cette histoire telle qu'elle est.",
    );
    // Never the words of a transfer that happened.
    expect(details).not.toHaveTextContent(/Pack envoyé/);
  });

  it("says before the click which selected stories are already on the device and will be replaced", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [
        { id: "s1", title: "Le soleil", sendable: true },
        { id: "s2", title: "La lune", sendable: true },
      ],
    });
    const sendableV3 = {
      ...supportedV3,
      supportedOperations: {
        ...supportedV3.supportedOperations,
        sendArchive: true,
        reorderStories: false,
      },
    };
    mockDevice.mockResolvedValue(sendableV3);
    // The device already holds the pack of "Le soleil".
    mockDeviceLibrary.mockResolvedValue({
      ...readableTwo,
      stories: [
        {
          ...readableTwo.stories[0],
          alreadyImported: true,
          localStoryId: "s1",
        },
        ...readableTwo.stories.slice(1),
      ],
    });
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    await user.keyboard("{Control>}");
    await user.click(screen.getByRole("button", { name: /la lune/i }));
    await user.keyboard("{/Control}");

    const bar = screen.getByRole("region", {
      name: "Actions pour la sélection",
    });
    await within(bar).findByRole("button", {
      name: "Ajouter 2 histoires à la Lunii",
    });
    expect(
      await within(bar).findByText(
        "1 déjà sur la Lunii, elle ne sera remplacée que si elle est différente",
      ),
    ).toBeInTheDocument();
    expect(mockSendPack).not.toHaveBeenCalled();
  });

  it("keeps the batch unavailable on a device that takes one story at a time, with its reason", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [
        { id: "s1", title: "Le soleil", transferable: true },
        { id: "s2", title: "La lune", transferable: true },
      ],
    });
    mockDevice.mockResolvedValue(writableOrigine);
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    await user.keyboard("{Control>}");
    await user.click(screen.getByRole("button", { name: /la lune/i }));
    await user.keyboard("{/Control}");

    const bar = screen.getByRole("region", {
      name: "Actions pour la sélection",
    });
    const send = within(bar).getByRole("button", {
      name: "Ajouter à la Lunii",
    });
    await waitFor(() => expect(send).toHaveAttribute("aria-disabled", "true"));
    expect(
      within(bar).getByText("Envoi indisponible: sélection multiple"),
    ).toBeInTheDocument();
    await user.click(send);
    expect(mockStartTransfer).not.toHaveBeenCalled();
    expect(mockSendPack).not.toHaveBeenCalled();
  });

  it("disables the Envoyer CTA for a story a V3 cannot receive, with the card's reason", async () => {
    const user = userEvent.setup();
    // A local story the overview marked non-sendable: an episode without
    // audio (the blocker Rust decided pre-click).
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil", sendBlocker: "missingAudio" }],
    });
    const sendableV3 = {
      ...supportedV3,
      supportedOperations: {
        ...supportedV3.supportedOperations,
        sendArchive: true,
        reorderStories: false,
      },
    };
    mockDevice.mockResolvedValue(sendableV3);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const panel = openDetails();
    // ONE CTA, disabled with the card's own reason — never a second entry
    // point.
    const send = within(panel).getByRole("button", {
      name: /envoyer vers la lunii/i,
    });
    expect(send).toHaveAttribute("aria-disabled", "true");
    expect(
      within(panel).getByText(/un ou plusieurs épisodes n'ont pas d'audio/i),
    ).toBeInTheDocument();
    expect(mockSendPack).not.toHaveBeenCalled();
  });

  it("words every send blocker of the card, and a bare non-sendable card, as an actionable reason", () => {
    const idle = { kind: "idle" } as const;
    const reason = (blocker?: SendBlocker): string => {
      const view = mapArchiveSendToTransferView(idle, "s1", 1, false, blocker);
      expect(view.kind).toBe("unavailable");
      return view.kind === "unavailable" ? view.reason : "";
    };
    expect(reason("missingAudio")).toBe(
      "Envoi indisponible: un ou plusieurs épisodes n'ont pas d'audio",
    );
    expect(reason("optionWithoutDestination")).toBe(
      "Envoi indisponible: une option de l'histoire ne mène à aucun nœud",
    );
    expect(reason("devicePack")).toBe(
      "Envoi indisponible: histoire copiée depuis l'appareil, non convertible pour ce modèle",
    );
    expect(reason("empty")).toBe(
      "Envoi indisponible: l'histoire n'a aucun épisode",
    );
    expect(reason("missingAnnouncements")).toBe(
      "Envoi indisponible: génère d'abord les annonces du menu depuis l'histoire",
    );
    expect(reason("malformed")).toBe(
      "Envoi indisponible: structure de l'histoire illisible",
    );
    expect(reason(undefined)).toBe(
      "Envoi indisponible: cette histoire ne peut pas être préparée pour l'appareil",
    );
    // A sendable card is ready — whatever stale blocker the caller passes.
    expect(
      mapArchiveSendToTransferView(idle, "s1", 1, true, undefined),
    ).toEqual({
      kind: "ready",
    });
  });

  it("withholds the send of a story the device already holds as it is, with its own reason", () => {
    const idle = { kind: "idle" } as const;
    // Sendable, but there is nothing to send: `inutile`, not `indisponible`.
    expect(
      mapArchiveSendToTransferView(idle, "s1", 1, true, undefined, true),
    ).toEqual({
      kind: "unavailable",
      reason: "Envoi inutile: déjà à jour sur la Lunii",
    });
    // The reason is family-flat: a FLAM reads the same copy as a Lunii.
    expect(sendNeedlessReason()).toBe(
      "Envoi inutile: déjà à jour sur la Lunii",
    );
    // A story that cannot be sent keeps ITS reason: it is not "up to date".
    expect(
      mapArchiveSendToTransferView(idle, "s1", 1, false, "missingAudio", true),
    ).toEqual({
      kind: "unavailable",
      reason: "Envoi indisponible: un ou plusieurs épisodes n'ont pas d'audio",
    });
    // A send Rust settled without a write is said as such — never as a
    // transfer that happened.
    expect(
      mapArchiveSendToTransferView(
        {
          kind: "sent",
          packUuid: "abababab-abab-abab-abab-ababfac5562d",
          imageCount: 1,
          audioCount: 7,
          alreadyUpToDate: true,
        },
        "s1",
        1,
        true,
      ),
    ).toEqual({ kind: "upToDate" });
    expect(
      mapArchiveSendToTransferView(
        {
          kind: "sent",
          packUuid: "abababab-abab-abab-abab-ababfac5562d",
          imageCount: 1,
          audioCount: 7,
          alreadyUpToDate: false,
        },
        "s1",
        1,
        true,
      ),
    ).toEqual({ kind: "sent", imageCount: 1, audioCount: 7 });
  });

  it("names the phase of a running send: its preparation, then its write", () => {
    // Preparing — the pack is read, converted and compared with what the
    // device holds — is never worded as a send in progress.
    expect(
      mapArchiveSendToTransferView(
        { kind: "sending", progress: null, phase: "preparing" },
        "s1",
        1,
        true,
      ),
    ).toEqual({ kind: "transferring", progress: null, phase: "prepare" });
    expect(
      mapArchiveSendToTransferView(
        { kind: "sending", progress: 40, phase: "preparing" },
        "s1",
        1,
        true,
      ),
    ).toEqual({ kind: "transferring", progress: 0.4, phase: "prepare" });
    // Comparing — the device is read back — is no send either.
    expect(
      mapArchiveSendToTransferView(
        { kind: "sending", progress: 40, phase: "comparing" },
        "s1",
        1,
        true,
      ),
    ).toEqual({ kind: "transferring", progress: 0.4, phase: "compare" });
    expect(
      mapArchiveSendToTransferView(
        { kind: "sending", progress: 40, phase: "writing" },
        "s1",
        1,
        true,
      ),
    ).toEqual({ kind: "transferring", progress: 0.4, phase: "transfer" });
  });

  it("copies a device story: authoritative re-reads on both sides, preserved selection, flipped CTA (AC1+AC2)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue(supportedOrigine);
    const refreshedInventory = {
      ...readableTwo,
      stories: [
        { ...readableTwo.stories[0], alreadyImported: true },
        readableTwo.stories[1],
      ],
    };
    mockDeviceLibrary
      .mockResolvedValueOnce(readableTwo)
      .mockResolvedValue(refreshedInventory);
    mockImport.mockResolvedValue(importOutcome);
    renderLibrary({ initialScreen: "device" });

    const main = await screen.findByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    await user.click(
      await within(main).findByRole("button", {
        name: /identifiant 0000abcd/i,
      }),
    );
    const inspector = within(openDetails()).getByRole("region", {
      name: /histoire sélectionnée/i,
    });
    const overviewCallsBefore = mockGet.mock.calls.length;
    const inventoryCallsBefore = mockDeviceLibrary.mock.calls.length;

    await user.click(
      within(inspector).getByRole("button", {
        name: /copier dans ma bibliothèque/i,
      }),
    );

    // The command received exactly the two identifiers the route holds.
    expect(mockImport).toHaveBeenCalledWith({
      deviceIdentifier: supportedOrigine.deviceIdentifier,
      packUuid: "u1",
    });

    // Sober in-context success with the created title.
    // Twice by design: the always-mounted polite region + the visible chip.
    expect(
      await screen.findAllByText("Histoire copiée dans ta bibliothèque"),
    ).toHaveLength(2);
    expect(
      screen.getByText("Histoire de ma Lunii (0000ABCD)"),
    ).toBeInTheDocument();

    // Both authoritative re-reads fired (local overview + device inventory).
    await waitFor(() =>
      expect(mockGet.mock.calls.length).toBeGreaterThan(overviewCallsBefore),
    );
    await waitFor(() =>
      expect(mockDeviceLibrary.mock.calls.length).toBeGreaterThan(
        inventoryCallsBefore,
      ),
    );

    // The device card now carries the local-copy marker, stays SELECTED
    // (a copy is not a move), and the CTA flips to the new reason.
    await waitFor(() =>
      expect(
        within(main).getByRole("button", { name: /identifiant 0000abcd/i }),
      ).toHaveAttribute("aria-pressed", "true"),
    );
    expect(
      within(main).getAllByText("Dans ta bibliothèque").length,
    ).toBeGreaterThan(0);
    await waitFor(() =>
      expect(
        within(inspector).getByRole("button", {
          name: /copier dans ma bibliothèque/i,
        }),
      ).toHaveAttribute("aria-disabled", "true"),
    );
    expect(
      within(inspector).getByText(
        "Copie indisponible: déjà dans ta bibliothèque",
      ),
    ).toBeInTheDocument();
    // The provenance note follows the local truth too (F4): never
    // "pas encore" on a story whose copy exists.
    expect(
      within(inspector).getByText(
        /vit sur l'appareil et une copie existe déjà/i,
      ),
    ).toBeInTheDocument();
  });

  it("keeps the import status attached to the copied pack — never on another card", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue(supportedOrigine);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    mockImport.mockResolvedValue(importOutcome);
    renderLibrary({ initialScreen: "device" });

    const main = await screen.findByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    // Copy pack A.
    await user.click(
      await within(main).findByRole("button", {
        name: /identifiant 0000abcd/i,
      }),
    );
    const inspector = within(openDetails()).getByRole("region", {
      name: /histoire sélectionnée/i,
    });
    await user.click(
      within(inspector).getByRole("button", {
        name: /copier dans ma bibliothèque/i,
      }),
    );
    openDetails();
    expect(
      await screen.findAllByText("Histoire copiée dans ta bibliothèque"),
    ).toHaveLength(2);

    // Select pack B: ITS status is idle — A's success must not follow.
    closeDetails();
    await user.click(
      within(main).getByRole("button", { name: /identifiant 0000beef/i }),
    );
    openDetails();
    expect(
      screen.queryByText("Histoire copiée dans ta bibliothèque"),
    ).not.toBeInTheDocument();

    // Re-select pack A: its status surfaces again (still held by the hook).
    closeDetails();
    await user.click(
      within(main).getByRole("button", { name: /identifiant 0000abcd/i }),
    );
    openDetails();
    expect(
      screen.getAllByText("Histoire copiée dans ta bibliothèque"),
    ).toHaveLength(2);
  });

  it("never attaches A's success to B when B is clicked while A's copy is still in flight", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue(supportedOrigine);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    // Hold A's copy in flight so the second click lands during the copy.
    let resolveA!: (value: typeof importOutcome) => void;
    mockImport.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveA = resolve;
      }),
    );
    renderLibrary({ initialScreen: "device" });

    const main = await screen.findByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    // Start copying pack A.
    await user.click(
      await within(main).findByRole("button", {
        name: /identifiant 0000abcd/i,
      }),
    );
    await user.click(
      within(
        within(openDetails()).getByRole("region", {
          name: /histoire sélectionnée/i,
        }),
      ).getByRole("button", { name: /copier dans ma bibliothèque/i }),
    );

    // While A is still copying, select B and click its (active) CTA: the
    // hook swallows the re-entrant trigger and the target stays on A.
    closeDetails();
    await user.click(
      within(main).getByRole("button", { name: /identifiant 0000beef/i }),
    );
    await user.click(
      within(
        within(openDetails()).getByRole("region", {
          name: /histoire sélectionnée/i,
        }),
      ).getByRole("button", { name: /copier dans ma bibliothèque/i }),
    );
    expect(mockImport).toHaveBeenCalledTimes(1);

    // A resolves. B is still the selected card — its inspector must NOT
    // inherit A's success (that was the mis-attachment bug).
    await act(async () => {
      resolveA(importOutcome);
    });
    openDetails();
    expect(
      screen.queryByText("Histoire copiée dans ta bibliothèque"),
    ).not.toBeInTheDocument();

    // Re-select A: its success is the one that surfaces.
    closeDetails();
    await user.click(
      within(main).getByRole("button", { name: /identifiant 0000abcd/i }),
    );
    openDetails();
    expect(
      await screen.findAllByText("Histoire copiée dans ta bibliothèque"),
    ).toHaveLength(2);
  });

  it("surfaces a copy failure in-context with Réessayer, local library intact (AC3)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [{ id: "s1", title: "Le soleil" }] });
    mockDevice.mockResolvedValue(supportedOrigine);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    mockImport.mockRejectedValueOnce({
      code: "IMPORT_FAILED",
      message: "Copie impossible: lecture de l'appareil interrompue.",
      userAction: "Vérifie la connexion de la Lunii puis réessaie la copie.",
      details: { source: "fs_read", kind: "not_found" },
    });
    renderLibrary({ initialScreen: "device" });

    const main = await screen.findByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    await user.click(
      await within(main).findByRole("button", {
        name: /identifiant 0000abcd/i,
      }),
    );
    const inspector = within(openDetails()).getByRole("region", {
      name: /histoire sélectionnée/i,
    });
    await user.click(
      within(inspector).getByRole("button", {
        name: /copier dans ma bibliothèque/i,
      }),
    );

    const alert = await within(inspector).findByRole("alert");
    expect(alert).toHaveTextContent("Copie impossible");
    expect(alert).toHaveTextContent(/lecture de l'appareil interrompue/i);
    // Réessayer re-enters the boundary with the same identifiers.
    mockImport.mockResolvedValueOnce(importOutcome);
    await user.click(within(alert).getByRole("button", { name: /réessayer/i }));
    // Twice by design: the always-mounted polite region + the visible chip.
    expect(
      await screen.findAllByText("Histoire copiée dans ta bibliothèque"),
    ).toHaveLength(2);
    expect(mockImport).toHaveBeenCalledTimes(2);

    // The local library is still available when returning to its own screen.
    expect(
      screen.queryByRole("button", { name: /le soleil/i }),
    ).not.toBeInTheDocument();
    closeDetails();
    await user.click(screen.getByRole("link", { name: "Ma bibliothèque" }));
    expect(
      screen.getByRole("button", { name: /le soleil/i }),
    ).toBeInTheDocument();
  });

  const importFailure = {
    code: "IMPORT_FAILED" as const,
    message: "Copie impossible: lecture de l'appareil interrompue.",
    userAction: "Vérifie la connexion de la Lunii puis réessaie la copie.",
    details: { source: "fs_read", kind: "not_found" },
  };

  it("keeps a copy failure attached to its pack across selection changes (AC3)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue(supportedOrigine);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    mockImport.mockRejectedValueOnce(importFailure);
    renderLibrary({ initialScreen: "device" });

    const main = await screen.findByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    // Copy pack A → it fails in-context.
    await user.click(
      await within(main).findByRole("button", {
        name: /identifiant 0000abcd/i,
      }),
    );
    let inspector = within(openDetails()).getByRole("region", {
      name: /histoire sélectionnée/i,
    });
    await user.click(
      within(inspector).getByRole("button", {
        name: /copier dans ma bibliothèque/i,
      }),
    );
    expect(await within(inspector).findByRole("alert")).toHaveTextContent(
      "Copie impossible",
    );

    // Select pack B: its status is idle — A's failure must NOT follow it.
    closeDetails();
    await user.click(
      within(main).getByRole("button", { name: /identifiant 0000beef/i }),
    );
    expect(within(openDetails()).queryByRole("alert")).not.toBeInTheDocument();

    // Re-select pack A: its failure surfaces again (held, attached to the pack).
    closeDetails();
    await user.click(
      within(main).getByRole("button", { name: /identifiant 0000abcd/i }),
    );
    inspector = within(openDetails()).getByRole("region", {
      name: /histoire sélectionnée/i,
    });
    expect(within(inspector).getByRole("alert")).toHaveTextContent(
      "Copie impossible",
    );
  });

  it("dismisses a copy failure only on an explicit Fermer, never on a selection change (AC3)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue(supportedOrigine);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    mockImport.mockRejectedValueOnce(importFailure);
    renderLibrary({ initialScreen: "device" });

    const main = await screen.findByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    await user.click(
      await within(main).findByRole("button", {
        name: /identifiant 0000abcd/i,
      }),
    );
    let inspector = within(openDetails()).getByRole("region", {
      name: /histoire sélectionnée/i,
    });
    await user.click(
      within(inspector).getByRole("button", {
        name: /copier dans ma bibliothèque/i,
      }),
    );
    await within(inspector).findByRole("alert");

    // A→B→A: the alert survives the round-trip (a selection change never wipes it).
    closeDetails();
    await user.click(
      within(main).getByRole("button", { name: /identifiant 0000beef/i }),
    );
    closeDetails();
    await user.click(
      within(main).getByRole("button", { name: /identifiant 0000abcd/i }),
    );
    inspector = within(openDetails()).getByRole("region", {
      name: /histoire sélectionnée/i,
    });
    expect(within(inspector).getByRole("alert")).toBeInTheDocument();

    // The explicit Fermer DOES dismiss it…
    await user.click(
      within(inspector).getByRole("button", { name: /fermer/i }),
    );
    expect(within(inspector).queryByRole("alert")).not.toBeInTheDocument();

    // …and it stays gone after another A→B→A (now genuinely idle).
    closeDetails();
    await user.click(
      within(main).getByRole("button", { name: /identifiant 0000beef/i }),
    );
    closeDetails();
    await user.click(
      within(main).getByRole("button", { name: /identifiant 0000abcd/i }),
    );
    expect(within(openDetails()).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("never surfaces a copy failure in a toast — only an in-context alert (AC3 / UX-DR15)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue(supportedOrigine);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    mockImport.mockRejectedValueOnce(importFailure);
    renderLibrary({ initialScreen: "device" });

    const main = await screen.findByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    await user.click(
      await within(main).findByRole("button", {
        name: /identifiant 0000abcd/i,
      }),
    );
    const inspector = within(openDetails()).getByRole("region", {
      name: /histoire sélectionnée/i,
    });
    await user.click(
      within(inspector).getByRole("button", {
        name: /copier dans ma bibliothèque/i,
      }),
    );
    const alert = await within(inspector).findByRole("alert");
    expect(alert).toHaveTextContent("Copie impossible");
    // The critical error lives in an alert, never a polite toast (role=status).
    screen
      .queryAllByRole("status")
      .forEach((s) => expect(s).not.toHaveTextContent(/copie impossible/i));
  });

  it("offers the support-profile next gesture in the inspector when a V3 copy is gated off (AC1)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue(supportedV3);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    renderLibrary({ initialScreen: "device" });

    const main = await screen.findByRole("main", {
      name: /histoires sur l'appareil/i,
    });
    await user.click(
      await within(main).findByRole("button", {
        name: /identifiant 0000abcd/i,
      }),
    );
    const inspector = within(openDetails()).getByRole("region", {
      name: /histoire sélectionnée/i,
    });
    // The copy is gated off for V3 with the canonical reason…
    expect(
      within(inspector).getByText(/copie indisponible: profil non supporté/i),
    ).toBeInTheDocument();
    // …and the inspector exposes the next gesture (parity with the panel).
    expect(
      within(inspector).getByRole("button", {
        name: /consulter le profil de support officiel/i,
      }),
    ).toBeInTheDocument();
  });

  // --- Pre-transfer comparison (read-only, AC1 + AC2 + AC3) ---

  const readyNew = {
    kind: "ready" as const,
    deviceIdentifier: supportedV3.deviceIdentifier,
    story: { id: "s1", title: "Le soleil" },
    onDevice: false,
    unchangedCount: 2,
    transferable: false,
  };

  it("renders the pre-send comparison when one local story is selected against a readable device (AC1)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockDevice.mockResolvedValue(supportedV3);
    mockTransferPreview.mockResolvedValue(readyNew);
    renderLibrary();

    // No comparison before a single local story is selected.
    const panel = openDetails();
    const comparison = within(panel).getByRole("region", {
      name: /comparaison avant envoi/i,
    });
    expect(comparison).toHaveTextContent(/sélectionne une histoire locale/i);

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));

    await waitFor(() =>
      expect(comparison).toHaveTextContent(/nouvelle sur l'appareil/i),
    );
    expect(comparison).toHaveTextContent(/serait ajoutée à l'appareil/i);
    expect(comparison).toHaveTextContent(
      /2 autres histoires.*resteront inchangées/i,
    );
  });

  it("shows the replacement verdict when the selected story's pack is on the device (AC1)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockDevice.mockResolvedValue(supportedV3);
    mockTransferPreview.mockResolvedValue({
      ...readyNew,
      onDevice: true,
      unchangedCount: 1,
    });
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));

    const comparison = within(openDetails()).getByRole("region", {
      name: /comparaison avant envoi/i,
    });
    await waitFor(() =>
      expect(comparison).toHaveTextContent(/déjà présente sur l'appareil/i),
    );
    expect(comparison).toHaveTextContent(
      /un envoi ne la remplacerait que si elle est différente/i,
    );
    expect(comparison).toHaveTextContent(
      /1 autre histoire.*restera inchangée/i,
    );
  });

  it("re-reads the comparison once a send settled: the panel stops announcing an addition", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil", sendable: true }],
    });
    const sendableV3 = {
      ...supportedV3,
      supportedOperations: {
        ...supportedV3.supportedOperations,
        sendArchive: true,
      },
    };
    mockDevice.mockResolvedValue(sendableV3);
    // The pack is ALREADY on the device, but nothing in the library ties it
    // to the story yet (an archive imported again, a pack sent by another
    // library): the send REPLACES it and records the link. The device index
    // is untouched, so the device identifier — the key the comparison is
    // read under — does not move. The comparison must be read again all the
    // same, or the panel would keep announcing an addition beside its own
    // send report.
    const sentPackUuid = "abababab-abab-abab-abab-ababfac5562d";
    const listedPack = {
      ...readableTwo.stories[0],
      uuid: sentPackUuid,
      shortId: "FAC5562D",
    };
    mockDeviceLibrary.mockImplementation(() =>
      Promise.resolve({
        ...readableTwo,
        stories: [
          readableTwo.stories[1],
          mockSendPack.mock.calls.length > 0
            ? {
                ...listedPack,
                alreadyImported: true,
                localStoryId: "s1",
                title: "Le soleil",
                titleSource: "unofficial",
              }
            : listedPack,
        ],
      }),
    );
    mockStoryValidation.mockResolvedValue(presumedTransferableValidation);
    // The comparison as Rust composes it, before then after the link.
    mockTransferPreview.mockImplementation(() =>
      Promise.resolve(
        mockSendPack.mock.calls.length > 0
          ? { ...readyNew, onDevice: true, unchangedCount: 1 }
          : readyNew,
      ),
    );
    mockSendPack.mockResolvedValue({
      packUuid: sentPackUuid,
      imageCount: 2,
      audioCount: 3,
    });
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const panel = openDetails();
    const comparison = within(panel).getByRole("region", {
      name: /comparaison avant envoi/i,
    });
    await waitFor(() =>
      expect(comparison).toHaveTextContent(/nouvelle sur l'appareil/i),
    );
    const send = within(panel).getByRole("button", {
      name: /envoyer vers la lunii/i,
    });
    await waitFor(() =>
      expect(send).not.toHaveAttribute("aria-disabled", "true"),
    );
    await user.click(send);

    expect(
      await within(panel).findByText("Pack envoyé sur l'appareil."),
    ).toBeInTheDocument();
    // The send report and the comparison now agree.
    await waitFor(() =>
      expect(comparison).toHaveTextContent(
        /déjà présente sur l'appareil — un envoi ne la remplacerait que si elle est différente/i,
      ),
    );
    expect(comparison).not.toHaveTextContent(/serait ajoutée/i);
    expect(comparison).toHaveTextContent(/1 autre histoire.*restera inchangée/i);
  });

  it("keeps the send CTA disabled even when the comparison is ready (AC2)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockDevice.mockResolvedValue(supportedV3);
    mockTransferPreview.mockResolvedValue(readyNew);
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const panel = openDetails();
    await waitFor(() =>
      expect(
        within(panel).getByRole("region", { name: /comparaison avant envoi/i }),
      ).toHaveTextContent(/nouvelle sur l'appareil/i),
    );

    const send = within(panel).getByRole("button", {
      name: /envoyer vers la lunii/i,
    });
    expect(send).toHaveAttribute("aria-disabled", "true");
  });

  it("shows no comparison without exactly one local selection (AC3 sober state)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [
        { id: "s1", title: "Le soleil" },
        { id: "s2", title: "La lune" },
      ],
    });
    mockDevice.mockResolvedValue(supportedV3);
    mockTransferPreview.mockResolvedValue(readyNew);
    renderLibrary();

    const panel = openDetails();
    let comparison = within(panel).getByRole("region", {
      name: /comparaison avant envoi/i,
    });
    // 0 selections → sober hint, never a verdict.
    expect(comparison).toHaveTextContent(/sélectionne une histoire locale/i);

    // Select two → still no verdict (multi-transfer is out of scope), with a
    // distinct "narrow to one" hint.
    closeDetails();
    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    await user.keyboard("{Control>}");
    await user.click(screen.getByRole("button", { name: /la lune/i }));
    await user.keyboard("{/Control}");
    comparison = within(openDetails()).getByRole("region", {
      name: /comparaison avant envoi/i,
    });

    expect(comparison).toHaveTextContent(
      /sélectionne une seule histoire locale/i,
    );
    expect(comparison).not.toHaveTextContent(/nouvelle sur l'appareil/i);
    expect(comparison).not.toHaveTextContent(/déjà présente sur l'appareil/i);
  });

  it("distinguishes the no-device hint when one story is selected but no readable device (AC3)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    // Device present but NOT read-authorized → no readable device id.
    mockDevice.mockResolvedValue({
      ...supportedV3,
      supportedOperations: {
        readLibrary: false,
        inspectStory: false,
        importStory: false,
        writeStory: false,
        deleteStory: false,
        sendArchive: false,
        reorderStories: false,
      },
    });
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const comparison = within(openDetails()).getByRole("region", {
      name: /comparaison avant envoi/i,
    });
    expect(comparison).toHaveTextContent(/branche une lunii lisible/i);
    // The preview must not have fired without a readable device.
    expect(mockTransferPreview).not.toHaveBeenCalled();
  });

  it("surfaces a comparison failure in-context without breaking the local library (AC3)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockDevice.mockResolvedValue(supportedV3);
    mockTransferPreview.mockRejectedValue({
      code: "DEVICE_SCAN_FAILED",
      message: "Comparaison indisponible: l'appareil connecté a changé.",
      userAction: "Rebranche la Lunii souhaitée puis réessaie.",
      details: { source: "device_changed" },
    });
    renderLibrary();

    // The LOCAL library stays intact and usable.
    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    expect(
      screen.getByRole("button", { name: /le soleil/i }),
    ).toBeInTheDocument();

    // The comparison failure is in-context (role="alert" inside the panel),
    // never a toast.
    const panel = openDetails();
    const comparison = within(panel).getByRole("region", {
      name: /comparaison avant envoi/i,
    });
    const alert = await within(comparison).findByRole("alert");
    expect(alert).toHaveTextContent(/l'appareil connecté a changé/i);

    // The "Réessaie la comparaison" copy is actionable: a retry CTA re-reads.
    mockTransferPreview.mockResolvedValue(readyNew);
    await user.click(
      within(comparison).getByRole("button", {
        name: /réessayer la comparaison/i,
      }),
    );
    await waitFor(() =>
      expect(comparison).toHaveTextContent(/nouvelle sur l'appareil/i),
    );
  });

  it("shows a recoverable device-changed comparison (not the no-device hint) when a readable device folds (AC1)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockDevice.mockResolvedValue(supportedV3); // a readable device IS detected…
    mockTransferPreview.mockResolvedValue({ kind: "noDevice" }); // …but the re-read folds
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const comparison = within(openDetails()).getByRole("region", {
      name: /comparaison avant envoi/i,
    });

    const alert = await within(comparison).findByRole("alert");
    expect(alert).toHaveTextContent(
      /l'appareil a changé pendant la comparaison/i,
    );
    // It must NOT fall back to the misleading "plug a Lunii" hint.
    expect(comparison).not.toHaveTextContent(/branche une lunii lisible/i);
    // …and the retry CTA is offered (reuses the wired refresh).
    expect(
      within(comparison).getByRole("button", {
        name: /réessayer la comparaison/i,
      }),
    ).toBeInTheDocument();
  });

  // --- Pre-transfer validation verdict (read-only, AC1 + AC2 + AC3) ---

  const blockedValidation = {
    kind: "ready" as const,
    deviceIdentifier: supportedV3.deviceIdentifier,
    story: { id: "s1", title: "Le soleil" },
    verdict: "blocked" as const,
    blockers: [
      {
        axis: "structure" as const,
        cause: "checksumMismatch" as const,
        message: "Les données locales de l'histoire ont changé.",
        userAction: "Restaure une sauvegarde saine de l'histoire.",
      },
    ],
  };

  it("renders the validation verdict when one local story is selected against a readable device (AC1)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockDevice.mockResolvedValue(supportedV3);
    mockStoryValidation.mockResolvedValue(blockedValidation);
    renderLibrary();

    const panel = openDetails();
    const validation = within(panel).getByRole("region", {
      name: /validation avant envoi/i,
    });
    // Sober before a single local story is selected.
    expect(validation).toHaveTextContent(
      /vérifier la compatibilité avant l'envoi/i,
    );

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));

    await waitFor(() => expect(validation).toHaveTextContent(/bloquée/i));
    // The blocker's message + next gesture are rendered verbatim (AC2).
    expect(validation).toHaveTextContent(
      /les données locales de l'histoire ont changé/i,
    );
    expect(validation).toHaveTextContent(/restaure une sauvegarde saine/i);
  });

  it("keeps the send CTA disabled even when the verdict is présumée transférable (AC3/FR34)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockDevice.mockResolvedValue(supportedV3);
    mockStoryValidation.mockResolvedValue({
      ...blockedValidation,
      verdict: "presumedTransferable",
      blockers: [],
    });
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const panel = openDetails();
    await waitFor(() =>
      expect(
        within(panel).getByRole("region", { name: /validation avant envoi/i }),
      ).toHaveTextContent(/présumée transférable/i),
    );
    const send = within(panel).getByRole("button", {
      name: /envoyer vers la lunii/i,
    });
    expect(send).toHaveAttribute("aria-disabled", "true");
  });

  it("shows no validation without exactly one local selection (AC3 sober state)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [
        { id: "s1", title: "Le soleil" },
        { id: "s2", title: "La lune" },
      ],
    });
    mockDevice.mockResolvedValue(supportedV3);
    mockStoryValidation.mockResolvedValue(blockedValidation);
    renderLibrary();

    const panel = openDetails();
    let validation = within(panel).getByRole("region", {
      name: /validation avant envoi/i,
    });
    expect(validation).toHaveTextContent(/vérifier la compatibilité/i);

    // Two selected → still sober (multi-transfer is out of scope), no verdict.
    closeDetails();
    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    await user.keyboard("{Control>}");
    await user.click(screen.getByRole("button", { name: /la lune/i }));
    await user.keyboard("{/Control}");
    validation = within(openDetails()).getByRole("region", {
      name: /validation avant envoi/i,
    });

    expect(validation).toHaveTextContent(/vérifier la compatibilité/i);
    expect(validation).not.toHaveTextContent(/bloquée/i);
  });

  it("does not fire validation without a readable device (AC3)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockDevice.mockResolvedValue({
      ...supportedV3,
      supportedOperations: {
        readLibrary: false,
        inspectStory: false,
        importStory: false,
        writeStory: false,
        deleteStory: false,
        sendArchive: false,
        reorderStories: false,
      },
    });
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const validation = within(openDetails()).getByRole("region", {
      name: /validation avant envoi/i,
    });
    expect(validation).toHaveTextContent(/vérifier la compatibilité/i);
    expect(mockStoryValidation).not.toHaveBeenCalled();
  });

  it("surfaces a validation failure in-context without breaking the local library (orthogonality, AC3)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockDevice.mockResolvedValue(supportedV3);
    mockStoryValidation.mockRejectedValue({
      code: "DEVICE_SCAN_FAILED",
      message: "L'appareil a changé pendant la validation.",
      userAction: "Vérifie que la Lunii est branchée puis réessaie.",
      details: { source: "device_changed" },
    });
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const validation = within(openDetails()).getByRole("region", {
      name: /validation avant envoi/i,
    });

    const alert = await within(validation).findByRole("alert");
    expect(alert).toHaveTextContent(
      /l'appareil a changé pendant la validation/i,
    );
    // Orthogonality: the LOCAL library stays intact and usable.
    expect(
      screen.getByRole("button", { name: /le soleil/i }),
    ).toBeInTheDocument();
  });

  // Shared validation fixture for the transfer-flow tests below.

  const presumedTransferableValidation = {
    ...blockedValidation,
    verdict: "presumedTransferable" as const,
    blockers: [],
  };

  // --- Pure mapper unit tests (mapStoryValidationToView) ---

  it("mapStoryValidationToView maps a folded idle to the sober none state", () => {
    expect(mapStoryValidationToView({ kind: "idle" })).toEqual({
      kind: "none",
    });
  });

  it("mapStoryValidationToView forwards the verdict + blockers on ready", () => {
    const blockers = [
      {
        axis: "deviceProfile" as const,
        cause: "metadataUnsupported" as const,
        message: "Profil non pris en charge.",
        userAction: "Consulte le profil de support.",
      },
    ];
    expect(
      mapStoryValidationToView({
        kind: "ready",
        verdict: "blocked",
        blockers,
        storyTitle: "X",
      }),
    ).toEqual({ kind: "ready", verdict: "blocked", blockers });
  });

  it("mapStoryValidationToView forwards the error on error", () => {
    const error = {
      code: "DEVICE_SCAN_FAILED" as const,
      message: "L'appareil a changé.",
      userAction: "Réessaie.",
      details: null,
    };
    expect(mapStoryValidationToView({ kind: "error", error })).toEqual({
      kind: "error",
      error,
    });
  });

  // --- Pure mapper unit tests (mapTransferPreviewToComparison) ---

  it("mapTransferPreviewToComparison maps a folded idle to the no-device hint", () => {
    expect(mapTransferPreviewToComparison({ kind: "idle" })).toEqual({
      kind: "none",
      reason: "no-device",
    });
  });

  it("mapTransferPreviewToComparison forwards onDevice + unchangedCount on ready", () => {
    expect(
      mapTransferPreviewToComparison({
        kind: "ready",
        onDevice: true,
        unchangedCount: 3,
        storyTitle: "X",
        transferable: false,
      }),
    ).toEqual({ kind: "ready", onDevice: true, unchangedCount: 3 });
  });

  it("mapTransferPreviewToComparison forwards the error on error", () => {
    const error = {
      code: "LIBRARY_INCONSISTENT" as const,
      message: "Histoire introuvable.",
      userAction: "Recharge.",
      details: null,
    };
    expect(mapTransferPreviewToComparison({ kind: "error", error })).toEqual({
      kind: "error",
      error,
    });
  });

  // --- Pure mapper unit tests (mapDeviceForPanel) ---

  it("mapDeviceForPanel returns 'scanning' while the hook is loading", () => {
    expect(mapDeviceForPanel({ kind: "loading" }, true)).toMatchObject({
      deviceState: "scanning",
    });
  });

  it("mapDeviceForPanel returns 'scanning' when isRefreshing flips on top of a ready snapshot", () => {
    expect(
      mapDeviceForPanel({ kind: "ready", device: { kind: "none" } }, true),
    ).toMatchObject({ deviceState: "scanning" });
  });

  it("mapDeviceForPanel forwards the underlying error.userAction as deviceReason", () => {
    const mapped = mapDeviceForPanel(
      {
        kind: "error",
        error: {
          code: "DEVICE_SCAN_FAILED",
          message: "Détection indisponible.",
          userAction: "Réessaie la détection.",
          details: null,
        },
      },
      false,
    );
    expect(mapped.deviceState).toBe("error");
    expect(mapped.deviceReason).toBe("Réessaie la détection.");
  });

  it("mapDeviceForPanel renders the standard copy for a FLAM metadataUnsupported (never the family tag as a version)", () => {
    // An incomplete FLAM structure (str/ or etc/ missing) carries the
    // family tag "flam" as firmwareHint — it must NOT read as a fake
    // version ("format métadonnées flam non géré").
    const mapped = mapDeviceForPanel(
      {
        kind: "ready",
        device: {
          kind: "unsupported",
          reason: "metadataUnsupported",
          firmwareHint: "flam",
        },
      },
      false,
    );
    expect(mapped.deviceState).toBe("unsupported");
    expect(mapped.deviceReason).toBe(
      "Profil non supporté: format métadonnées non géré",
    );
  });

  it("mapDeviceForPanel still renders a genuine metadata version hint as a version", () => {
    const mapped = mapDeviceForPanel(
      {
        kind: "ready",
        device: {
          kind: "unsupported",
          reason: "metadataUnsupported",
          firmwareHint: "metadata_v99",
        },
      },
      false,
    );
    expect(mapped.deviceReason).toBe(
      "Profil non supporté: format métadonnées v99 non géré",
    );
  });

  it("mapDeviceForPanel maps a supported FLAM DTO to idle with the FLAM label, family and its matrix", () => {
    const mapped = mapDeviceForPanel({ kind: "ready", device: supportedFlam }, false);
    expect(mapped.deviceState).toBe("idle");
    expect(mapped.deviceLabel).toBe("FLAM");
    expect(mapped.deviceFamily).toBe("flam");
    expect(mapped.supportedOperations).toEqual(supportedFlam.supportedOperations);
  });

  it.each([
    { source: "this FLAM", transferable: true, onDevice: false, allowed: true },
    { source: "a different device", transferable: false, onDevice: false, allowed: false },
    { source: "an installed pack", transferable: false, onDevice: true, allowed: false },
  ])("offers the round-trip only for a missing original FLAM backup ($source)", async ({ transferable, onDevice, allowed }) => {
    const user = userEvent.setup();
    // The FLAM's own backup, as imported in the library: round-trippable
    // to its origin, never sendable as a pack archive.
    mockGet.mockResolvedValue({
      stories: [
        { id: "s1", title: "Le soleil", transferable: true, sendable: false, sendBlocker: "devicePack" },
      ],
    });
    mockDevice.mockResolvedValue(supportedFlam);
    mockTransferPreview.mockResolvedValue({
      ...readyNew,
      deviceIdentifier: supportedFlam.deviceIdentifier,
      transferable,
      onDevice,
    });
    renderLibrary();
    await user.click(await screen.findByRole("button", { name: "Le soleil" }));
    // The selection bar's single CTA is family-flat, like a Lunii's.
    const send = await screen.findByRole("button", { name: "Ajouter à la Lunii" });
    if (allowed) {
      // A missing original backup takes the round-trip: the byte copy
      // the FLAM held, the same gesture as a Lunii restore.
      await waitFor(() => expect(send).not.toHaveAttribute("aria-disabled", "true"));
      await user.click(send);
      expect(mockStartTransfer).toHaveBeenCalledWith({
        storyId: "s1", deviceIdentifier: supportedFlam.deviceIdentifier,
      });
    } else {
      // Not round-trippable: the archive engine's gate answers for the
      // story — the devicePack blocker, like on any receiving family.
      await waitFor(() => expect(document.getElementById(send.getAttribute("aria-describedby")!))
        .toHaveTextContent(/copiée depuis l'appareil, non convertible pour ce modèle/i));
      expect(send).toHaveAttribute("aria-disabled", "true");
      expect(mockStartTransfer).not.toHaveBeenCalled();
      expect(mockSendPack).not.toHaveBeenCalled();
    }
    expect(mockReadTransfer).not.toHaveBeenCalled();
  });

  it.each(["refresh", "remount"] as const)(
    "keeps FLAM hydration local during a pending %s, then observes a real device change",
    async (trigger) => {
      const user = userEvent.setup();
      mockGet.mockResolvedValue({
        stories: [{ id: "s1", title: "Le soleil", transferable: true }],
      });
      mockDevice.mockResolvedValue(supportedFlam);
      mockTransferPreview.mockResolvedValue({
        ...readyNew,
        deviceIdentifier: supportedFlam.deviceIdentifier,
      });
      mockReadTransferOutcome.mockResolvedValue({
        storyId: "s1",
        terminalKind: "verified",
        message: "Copie vérifiée.",
        userAction: "",
        summary: { changed: "Copie vérifiée.", unchanged: "Les autres histoires sont inchangées." },
        recordedAt: "2026-06-23T00:00:00.000Z",
      });
      const router = renderLibrary();
      await user.click(await screen.findByRole("button", { name: "Le soleil" }));
      await waitFor(() => expect(mockReadTransferOutcome).toHaveBeenCalledTimes(1));
      expect(mockReadTransfer).not.toHaveBeenCalled();

      let finishDetection!: (device: typeof supportedFlam | typeof writableOrigine) => void;
      mockDevice.mockImplementationOnce(() => new Promise((resolve) => {
        finishDetection = resolve;
      }));
      if (trigger === "refresh") {
        const panel = openDetails();
        await user.click(within(panel).getByRole("button", { name: /réessayer la détection/i }));
      } else {
        await act(() => router.navigate("/settings"));
        await act(() => router.navigate("/library"));
      }

      // A remount revalidates the pair once; a visible refresh of the same
      // device must not restart either read or hydrate its whole USB pack.
      const readsWhileRefreshing = trigger === "refresh" ? 1 : 2;
      await waitFor(() => expect(mockDevice).toHaveBeenCalledTimes(2));
      expect(mockTransferPreview).toHaveBeenCalledTimes(readsWhileRefreshing);
      expect(mockStoryValidation).toHaveBeenCalledTimes(readsWhileRefreshing);
      expect(mockReadTransferOutcome).toHaveBeenCalledTimes(readsWhileRefreshing);
      expect(mockReadTransfer).not.toHaveBeenCalled();

      await act(async () => finishDetection(writableOrigine));
      await waitFor(() => expect(mockReadTransfer).toHaveBeenCalledWith({
        storyId: "s1",
        deviceIdentifier: writableOrigine.deviceIdentifier,
      }));
      expect(mockTransferPreview).toHaveBeenCalledTimes(readsWhileRefreshing + 1);
      expect(mockStoryValidation).toHaveBeenCalledTimes(readsWhileRefreshing + 1);
    },
  );

  const STORY_A = "0197a5d0-0000-7000-8000-00000000000a";
  const STORY_B = "0197a5d0-0000-7000-8000-00000000000b";

  // --- Transfer (real device write) — route flow + pure mapper (T10) ---

  const writableOrigine = {
    ...supportedOrigine,
    supportedOperations: {
      ...supportedOrigine.supportedOperations,
      writeStory: true,
      deleteStory: false,
      sendArchive: false,
      reorderStories: false,
    },
  };

  it("activates the single Envoyer CTA for a transferable story on a writable cohort, then triggers the transfer (T10/AC1)", async () => {
    const user = userEvent.setup();
    // A device-pack (transferable) story: the send gate reads its card flag
    // directly — no separate Préparer step (the write job prepares itself).
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil", transferable: true }],
    });
    mockDevice.mockResolvedValue(writableOrigine);
    mockStoryValidation.mockResolvedValue(presumedTransferableValidation);
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const actions = screen.getByRole("region", {
      name: "Actions pour la sélection",
    });

    // There is NO Préparer CTA anymore — preparation is folded into Envoyer.
    expect(
      within(actions).queryByRole("button", { name: /^préparer$/i }),
    ).toBeNull();

    // The single send CTA is directly active; clicking it starts the
    // transfer (which prepares internally) — no prior step — and its
    // details open at once, with the gesture.
    const send = within(actions).getByRole("button", {
      name: "Ajouter à la Lunii",
    });
    await waitFor(() =>
      expect(send).not.toHaveAttribute("aria-disabled", "true"),
    );
    await user.click(send);
    expect(mockStartTransfer).toHaveBeenCalledWith({
      storyId: "s1",
      deviceIdentifier: writableOrigine.deviceIdentifier,
    });
    expect(
      screen.getByRole("dialog", { name: "Détails du transfert" }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });

  it("reads a verified native transfer by closing the details that showed it", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [{ id: "s1", title: "Le soleil", transferable: true }],
    });
    mockDevice.mockResolvedValue(writableOrigine);
    mockStoryValidation.mockResolvedValue(presumedTransferableValidation);
    renderLibrary();
    await user.click(await screen.findByRole("button", { name: "Le soleil" }));
    const send = screen.getByRole("button", { name: "Ajouter à la Lunii" });
    await waitFor(() =>
      expect(send).not.toHaveAttribute("aria-disabled", "true"),
    );
    mockReadTransfer.mockResolvedValue({
      kind: "verified",
      story: { id: "s1", title: "Le soleil" },
      deviceIdentifier: writableOrigine.deviceIdentifier,
      summary: {
        changed: "« Le soleil » est maintenant sur la Lunii.",
        unchanged: "Les autres histoires sont inchangées.",
      },
    });
    await user.click(send);
    await screen.findByText("Résultat du transfert disponible");
    const report = screen.getByRole("dialog", {
      name: "Détails du transfert",
    });
    expect(report).toHaveTextContent(
      "« Le soleil » est maintenant sur la Lunii.",
    );
    // A transfer that went well carries no close button of its own.
    expect(
      within(report)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Fermer les détails"]);

    closeTransferDetails();
    // Read: the remembered outcome is purged, nothing is left waiting.
    await waitFor(() =>
      expect(mockDiscardTransferOutcome).toHaveBeenCalledWith({
        storyId: "s1",
      }),
    );
    expect(
      screen.queryByText("Résultat du transfert disponible"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Voir le transfert" }),
    ).not.toBeInTheDocument();
    expect(mockStartTransfer).toHaveBeenCalledTimes(1);
  });

  it("dismisses a native transfer that could not start independently of selection", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue({
      stories: [{ id: "s1", title: "Le soleil", transferable: true }],
    });
    mockDevice.mockResolvedValue(writableOrigine);
    mockStoryValidation.mockResolvedValue(presumedTransferableValidation);
    renderLibrary();
    await user.click(await screen.findByRole("button", { name: "Le soleil" }));
    const send = screen.getByRole("button", { name: "Ajouter à la Lunii" });
    await waitFor(() =>
      expect(send).not.toHaveAttribute("aria-disabled", "true"),
    );
    mockStartTransfer.mockRejectedValue({
      code: "TRANSFER_FAILED",
      message: "Le transfert n'a pas pu démarrer.",
      userAction: "Vérifie la connexion puis réessaie.",
      details: null,
    });
    await user.click(send);
    await screen.findByText("Résultat du transfert disponible");
    // The send opened its details; a failure is not read by closing them:
    // closing them and clearing the selection leaves the report one click
    // away.
    closeTransferDetails();
    await user.click(
      screen.getByRole("button", { name: "Effacer la sélection" }),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Voir le transfert" }));
    const report = screen.getByRole("dialog", {
      name: "Détails du transfert",
    });
    expect(report).toHaveTextContent("Le transfert n'a pas pu démarrer.");
    await user.click(
      within(report).getByRole("button", {
        name: "Fermer le compte rendu de transfert",
      }),
    );
    await waitFor(() =>
      expect(mockDiscardTransferOutcome).toHaveBeenCalledWith({
        storyId: "s1",
      }),
    );
    expect(
      screen.queryByText("Résultat du transfert disponible"),
    ).not.toBeInTheDocument();
    expect(
      within(report).getByText("Aucun transfert en cours."),
    ).toBeInTheDocument();
    // Nothing left to act on: the cross is the dialog's only button.
    expect(
      within(report)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Fermer les détails"]);
    await user.click(
      within(report).getByRole("button", { name: "Fermer les détails" }),
    );
    expect(
      screen.getByRole("button", { name: /^Le soleil/ }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(mockStartTransfer).toHaveBeenCalledTimes(1);
  });

  // --- Durable transfer memory: re-hydration / relaunch / abandon ---

  const rememberedFailure = {
    storyId: "s1",
    terminalKind: "retryable" as const,
    cause: "deviceChanged" as const,
    message: "Envoi interrompu : l'appareil connecté a changé.",
    userAction: "Rebranche la Lunii souhaitée puis relance l'envoi.",
    recordedAt: "2026-06-23T00:00:00.000Z",
  };

  it("re-hydrates a remembered recoverable failure for the selected story with Relancer + Abandonner and a card badge (AC2/AC3)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockDevice.mockResolvedValue(writableOrigine);
    mockReadTransferOutcome.mockResolvedValue(rememberedFailure);
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const panel = openDetails();

    // The remembered terminal is re-offered in-context, exactly as if the
    // `job:failed` had just fired — surviving a restart / re-visit.
    await waitFor(() =>
      expect(
        within(panel).getByText(/l'appareil connecté a changé/i),
      ).toBeInTheDocument(),
    );
    expect(mockReadTransferOutcome).toHaveBeenCalledWith({ storyId: "s1" });
    expect(
      within(panel).getByRole("button", { name: "Relancer le transfert" }),
    ).toBeInTheDocument();
    expect(
      within(panel).getByRole("button", { name: "Abandonner le transfert" }),
    ).toBeInTheDocument();
    // The StoryCard badge reflects the remembered issue (the persistent anchor).
    const card = screen.getByRole("button", { name: /le soleil/i });
    expect(within(card).getByText(/échec récupérable/i)).toBeInTheDocument();
  });

  it("Relancer on a re-hydrated terminal restarts a full cycle with the FRESH writable device id (AC1)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockDevice.mockResolvedValue(writableOrigine);
    mockReadTransferOutcome.mockResolvedValue(rememberedFailure);
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const panel = openDetails();
    const relancer = await within(panel).findByRole("button", {
      name: "Relancer le transfert",
    });
    await user.click(relancer);

    // A relaunch is a full new cycle through the send path, with the CURRENT
    // writable device id — never the stored (now-stale) identifier.
    expect(mockStartTransfer).toHaveBeenCalledWith({
      storyId: "s1",
      deviceIdentifier: writableOrigine.deviceIdentifier,
    });
  });

  it("Abandonner on a re-hydrated terminal purges the durable memory and clears the panel terminal (AC3)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockDevice.mockResolvedValue(writableOrigine);
    mockReadTransferOutcome.mockResolvedValue({
      ...rememberedFailure,
      terminalKind: "incomplete" as const,
      cause: "writeRejected" as const,
      message:
        "Envoi incomplet : l'appareil peut contenir une copie partielle.",
      userAction: "Relance l'envoi pour rétablir un état sûr.",
    });
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const panel = openDetails();
    const abandon = await within(panel).findByRole("button", {
      name: "Abandonner le transfert",
    });
    await user.click(abandon);

    expect(mockDiscardTransferOutcome).toHaveBeenCalledWith({ storyId: "s1" });
    await waitFor(() =>
      expect(within(panel).queryByText(/copie partielle/i)).toBeNull(),
    );
  });

  it("never re-hydrates a remembered verified as a live success when the device read is idle (no false success)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockDevice.mockResolvedValue(writableOrigine);
    mockReadTransfer.mockResolvedValue({ kind: "idle" });
    mockReadTransferOutcome.mockResolvedValue({
      storyId: "s1",
      terminalKind: "verified" as const,
      message: "« Le soleil » est maintenant sur la Lunii.",
      userAction: "2 autres histoires de l'appareil restent inchangées.",
      summary: {
        changed: "« Le soleil » est maintenant sur la Lunii.",
        unchanged: "2 autres histoires de l'appareil restent inchangées.",
      },
      recordedAt: "2026-06-23T00:00:00.000Z",
    });
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const panel = openDetails();
    await waitFor(() =>
      expect(mockReadTransferOutcome).toHaveBeenCalledWith({ storyId: "s1" }),
    );
    // A remembered success is NEVER promoted to a live `transférée et vérifiée`.
    expect(within(panel).queryByText(/transférée et vérifiée/i)).toBeNull();
  });

  it("re-hydration yields to a live verified — the device proves the pack over a remembered failure (F1/§2)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockDevice.mockResolvedValue(writableOrigine);
    // Memory remembers a failure, but the connected device proves the pack present
    // + byte-faithful: the LIVE `verified` always wins (no stale failure over a real
    // success, no false success either way).
    mockReadTransferOutcome.mockResolvedValue(rememberedFailure);
    mockReadTransfer.mockResolvedValue({
      kind: "verified",
      deviceIdentifier: writableOrigine.deviceIdentifier,
      story: { id: "s1", title: "Le soleil" },
      summary: {
        changed: "« Le soleil » est maintenant sur la Lunii.",
        unchanged: "Aucune autre histoire de l'appareil n'a été modifiée.",
      },
    });
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const panel = openDetails();
    await waitFor(() =>
      expect(
        within(panel).getByText(/transférée et vérifiée/i),
      ).toBeInTheDocument(),
    );
    // The remembered failure is NOT shown — the live success superseded it.
    expect(
      within(panel).queryByText(/l'appareil connecté a changé/i),
    ).toBeNull();
  });

  it("offers the reconnect hint instead of an inert Relancer when no writable device is connected (C1 gate)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockDevice.mockResolvedValue(supportedV3); // readable but NOT writable
    mockReadTransferOutcome.mockResolvedValue(rememberedFailure);
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const panel = openDetails();
    await waitFor(() =>
      expect(
        within(panel).getByText(/l'appareil connecté a changé/i),
      ).toBeInTheDocument(),
    );
    // No writable device → the reconnect hint replaces an inert Relancer (C1);
    // Abandonner stays available.
    expect(
      within(panel).getByText(/rebranche la lunii pour relancer/i),
    ).toBeInTheDocument();
    expect(
      within(panel).queryByRole("button", { name: "Relancer le transfert" }),
    ).toBeNull();
    expect(
      within(panel).getByRole("button", { name: "Abandonner le transfert" }),
    ).toBeInTheDocument();
  });

  it("blocks the Envoyer CTA for a NATIVE (non-transferable) story with the dedicated reason", async () => {
    const user = userEvent.setup();
    // A native story card carries no `transferable` flag: even with a
    // writable Lunii connected, the send gate refuses it before any write.
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockDevice.mockResolvedValue(writableOrigine);
    mockStoryValidation.mockResolvedValue(presumedTransferableValidation);
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const panel = openDetails();
    // No Préparer CTA exists anymore.
    expect(
      within(panel).queryByRole("button", { name: /^préparer$/i }),
    ).toBeNull();

    const send = within(panel).getByRole("button", {
      name: /envoyer vers la lunii/i,
    });
    await waitFor(() => expect(send).toHaveAttribute("aria-disabled", "true"));
    expect(
      document.getElementById(send.getAttribute("aria-describedby") as string),
    ).toHaveTextContent(/histoire native non transférable/i);
    expect(mockStartTransfer).not.toHaveBeenCalled();
  });

  it("blocks the Envoyer CTA on a non-writable V3 cohort with 'profil non supporté' (T10/AC2)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockDevice.mockResolvedValue(supportedV3); // writeStory: false
    mockStoryValidation.mockResolvedValue(presumedTransferableValidation);
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const panel = openDetails();
    await waitFor(() => {
      const send = within(panel).getByRole("button", {
        name: /envoyer vers la lunii/i,
      });
      expect(send).toHaveAttribute("aria-disabled", "true");
      expect(
        document.getElementById(
          send.getAttribute("aria-describedby") as string,
        ),
      ).toHaveTextContent(/profil non supporté/i);
    });
    expect(mockStartTransfer).not.toHaveBeenCalled();
  });

  it("keeps the library usable while a transfer is in flight (T10/AC2)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [
        { id: "s1", title: "Le soleil", transferable: true },
        { id: "s2", title: "La lune" },
      ],
    });
    mockDevice.mockResolvedValue(writableOrigine);
    mockStoryValidation.mockResolvedValue(presumedTransferableValidation);
    // The transfer catch-up re-read stays idle so the panel holds the in-flight bar.
    mockReadTransfer.mockResolvedValue({ kind: "idle" });
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const panel = openDetails();
    const send = within(panel).getByRole("button", {
      name: /envoyer vers la lunii/i,
    });
    await waitFor(() =>
      expect(send).not.toHaveAttribute("aria-disabled", "true"),
    );
    await user.click(send);

    // The transfer surface shows the in-flight bar IN the panel...
    await waitFor(() =>
      expect(
        within(
          within(panel).getByRole("region", { name: /^transfert$/i }),
        ).getByRole("progressbar"),
      ).toBeInTheDocument(),
    );
    // ...and the center-column library stays rendered + usable (both cards).
    expect(
      screen.getByRole("button", { name: /le soleil/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /la lune/i }),
    ).toBeInTheDocument();
  });

  it("keeps an active transfer subscribed across both screens and receives its verified result on the device screen", async () => {
    const user = userEvent.setup();
    const unsubscribe = vi.fn();
    let subscription!: JobSubscription;
    mockSubscribeJobEvents.mockImplementation((value: JobSubscription) => {
      subscription = value;
      return unsubscribe;
    });
    mockGet.mockResolvedValue({
      stories: [{ id: "s1", title: "Le soleil", transferable: true }],
    });
    mockDevice.mockResolvedValue(writableOrigine);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    mockStoryValidation.mockResolvedValue(presumedTransferableValidation);
    const router = renderLibrary();
    await user.click(await screen.findByRole("button", { name: "Le soleil" }));
    const send = screen.getByRole("button", { name: "Ajouter à la Lunii" });
    await waitFor(() =>
      expect(send).not.toHaveAttribute("aria-disabled", "true"),
    );
    await user.click(send);
    await waitFor(() =>
      expect(mockSubscribeJobEvents).toHaveBeenCalledTimes(1),
    );
    // Closing the details the send opened dismisses nothing: the notice
    // keeps following the transfer on both screens.
    closeTransferDetails();

    await user.click(screen.getByRole("link", { name: "Sur l'appareil" }));
    expect(router.state.location.pathname).toBe("/device");
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Le soleil" }),
    ).not.toBeInTheDocument();
    expect(unsubscribe).not.toHaveBeenCalled();
    act(() => {
      subscription.onProgress({
        jobId: subscription.jobId,
        jobType: subscription.jobType,
        targetStoryId: subscription.targetStoryId,
        phase: "transfer",
        progress: 50,
        sequence: 1,
        message: null,
      });
    });
    await user.click(screen.getByRole("button", { name: "Voir le transfert" }));
    expect(router.state.location.pathname).toBe("/device");
    expect(
      screen.getByRole("dialog", { name: "Détails du transfert" }),
    ).toBeInTheDocument();
    expect(
      within(
        screen.getByRole("dialog", { name: "Détails du transfert" }),
      ).getByRole("progressbar"),
    ).toBeInTheDocument();
    expect(unsubscribe).not.toHaveBeenCalled();

    await user.click(
      screen.getByRole("button", { name: "Fermer les détails" }),
    );
    mockReadTransfer.mockResolvedValue({
      kind: "verified",
      story: { id: "s1", title: "Le soleil" },
      deviceIdentifier: writableOrigine.deviceIdentifier,
      summary: {
        changed: "« Le soleil » est maintenant sur la Lunii.",
        unchanged: "Les autres histoires sont inchangées.",
      },
    });
    await act(async () => {
      subscription.onCompleted({
        jobId: subscription.jobId,
        jobType: subscription.jobType,
        targetStoryId: subscription.targetStoryId,
        sequence: 2,
      });
    });
    await waitFor(() => expect(unsubscribe).toHaveBeenCalledTimes(1));
    expect(router.state.location.pathname).toBe("/device");
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(
      screen.getByText("Résultat du transfert disponible"),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Voir le transfert" }));
    expect(
      screen.getByRole("region", { name: /^transfert$/i }),
    ).toHaveTextContent("« Le soleil » est maintenant sur la Lunii.");
    await user.click(
      screen.getByRole("button", { name: "Fermer les détails" }),
    );
    await user.click(screen.getByRole("link", { name: "Ma bibliothèque" }));
    expect(screen.getByRole("button", { name: /^Le soleil/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(mockStartTransfer).toHaveBeenCalledTimes(1);
    expect(mockSubscribeJobEvents).toHaveBeenCalledTimes(1);
  });

  it("surfaces a transfer failure in-context and leaves the local library intact (T10/AC3)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil", transferable: true }],
    });
    mockDevice.mockResolvedValue(writableOrigine);
    mockStoryValidation.mockResolvedValue(presumedTransferableValidation);
    // The authoritative transfer re-read folds to a recoverable failure.
    mockReadTransfer.mockResolvedValue({
      kind: "retryable",
      story: { id: "s1", title: "Le soleil" },
      cause: "interrupted",
      message: "Transfert interrompu : l'appareil a été retiré.",
      userAction: "Rebranche la Lunii puis relance l'envoi.",
    });
    renderLibrary();

    await user.click(await screen.findByRole("button", { name: /le soleil/i }));
    const panel = openDetails();
    const send = within(panel).getByRole("button", {
      name: /envoyer vers la lunii/i,
    });
    await waitFor(() =>
      expect(send).not.toHaveAttribute("aria-disabled", "true"),
    );
    await user.click(send);

    const transfer = within(panel).getByRole("region", {
      name: /^transfert$/i,
    });
    await waitFor(() =>
      expect(transfer).toHaveTextContent(/échec récupérable/i),
    );
    // In-context recovery (never a toast), and the local library stays intact.
    expect(
      within(transfer).getByRole("button", { name: /relancer le transfert/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /le soleil/i }),
    ).toBeInTheDocument();
  });

  // --- Pure mapper unit tests (mapTransferView) ---

  it("mapTransferView enables Envoyer for a single selection + writable device + transferable story", () => {
    expect(
      mapTransferView({ kind: "idle" }, STORY_A, 1, "idle", true, true),
    ).toEqual({ kind: "ready" });
  });

  it("mapTransferView disables Envoyer with the selection reasons", () => {
    expect(
      mapTransferView({ kind: "idle" }, null, 0, "idle", true, true),
    ).toEqual({
      kind: "unavailable",
      reason: "Envoi indisponible: aucune histoire sélectionnée",
    });
    expect(
      mapTransferView({ kind: "idle" }, null, 2, "idle", true, true),
    ).toEqual({
      kind: "unavailable",
      reason: "Envoi indisponible: sélection multiple",
    });
  });

  it("mapTransferView maps each non-writable device state to a standardized reason", () => {
    const cases = [
      ["absent", "Envoi indisponible: aucun appareil connecté"],
      ["idle", "Envoi indisponible: profil non supporté"], // V3: supported but not writable
      ["unsupported", "Envoi indisponible: profil non supporté"],
      ["ambiguous", "Envoi indisponible: profil ambigu"],
      ["scanning", "Envoi indisponible: détection en cours"],
      ["error", "Envoi indisponible: détection en échec"],
    ] as const;
    for (const [deviceState, reason] of cases) {
      expect(
        mapTransferView({ kind: "idle" }, STORY_A, 1, deviceState, false, true),
      ).toEqual({ kind: "unavailable", reason });
    }
  });

  it("mapTransferView blocks a native (non transférable) story before any write", () => {
    expect(
      mapTransferView({ kind: "idle" }, STORY_A, 1, "idle", true, false),
    ).toEqual({
      kind: "unavailable",
      reason:
        "Envoi indisponible: histoire native non transférable (pas de pack appareil)",
    });
  });

  it("mapTransferView shows the active / terminal state ONLY for the selected target story", () => {
    expect(
      mapTransferView(
        { kind: "transferring", storyId: STORY_A, progress: null, phase: null },
        STORY_A,
        1,
        "idle",
        true,
        true,
      ),
    ).toEqual({ kind: "transferring", progress: null, phase: null });
    // The FINAL verify phase maps to the transient verifying view.
    expect(
      mapTransferView(
        {
          kind: "transferring",
          storyId: STORY_A,
          progress: null,
          phase: "verify",
        },
        STORY_A,
        1,
        "idle",
        true,
        true,
      ),
    ).toEqual({ kind: "verifying" });
    // The proven success terminal carries the AC2 summary lines (composed in Rust).
    expect(
      mapTransferView(
        {
          kind: "verified",
          storyId: STORY_A,
          summary: {
            changed: "« Mon histoire » est maintenant sur la Lunii.",
            unchanged: "3 autres histoires de l'appareil restent inchangées.",
          },
        },
        STORY_A,
        1,
        "idle",
        true,
        true,
      ),
    ).toEqual({
      kind: "verified",
      changed: "« Mon histoire » est maintenant sur la Lunii.",
      unchanged: "3 autres histoires de l'appareil restent inchangées.",
    });
    // The honest état partiel terminal.
    expect(
      mapTransferView(
        {
          kind: "partial",
          storyId: STORY_A,
          message: "État partiel.",
          userAction: "Relance.",
        },
        STORY_A,
        1,
        "idle",
        true,
        true,
      ),
    ).toEqual({
      kind: "partial",
      message: "État partiel.",
      userAction: "Relance.",
    });
    expect(
      mapTransferView(
        {
          kind: "retryable",
          storyId: STORY_A,
          message: "Échec.",
          userAction: "Relance.",
        },
        STORY_A,
        1,
        "idle",
        true,
        true,
      ),
    ).toEqual({ kind: "retryable", message: "Échec.", userAction: "Relance." });
    expect(
      mapTransferView(
        {
          kind: "incomplete",
          storyId: STORY_A,
          message: "Copie partielle.",
          userAction: "Relance pour rétablir un état sûr.",
        },
        STORY_A,
        1,
        "idle",
        true,
        true,
      ),
    ).toEqual({
      kind: "incomplete",
      message: "Copie partielle.",
      userAction: "Relance pour rétablir un état sûr.",
    });
  });

  it("anchors a failure issue to its story: hidden when another is selected, restored on re-select (C5/T7)", () => {
    const failedA = {
      kind: "retryable" as const,
      storyId: STORY_A,
      message: "Le transfert a échoué.",
      userAction: "Relance.",
    };
    // Selecting another story B: A's full panel context is NOT shown — the
    // StoryCard badge is the persistent anchor across selection changes.
    expect(
      mapTransferView(failedA, STORY_B, 1, "idle", true, true).kind,
    ).not.toBe("retryable");
    // Re-selecting A restores the full context (alert + Relancer/Abandonner).
    expect(mapTransferView(failedA, STORY_A, 1, "idle", true, true)).toEqual({
      kind: "retryable",
      message: "Le transfert a échoué.",
      userAction: "Relance.",
    });
  });

  it("mapTransferView blocks a NEW send while a transfer targets another story (single-flight, F4)", () => {
    // Story A is transferring; the user selected story B (writable + transferable).
    // Single-flight: B's send is REFUSED — the hook tracks one job and the device
    // volume must never see two concurrent writes. A's write stays consultable via
    // its badge (the selected-and-transferring case is handled above this branch).
    expect(
      mapTransferView(
        { kind: "transferring", storyId: STORY_A, progress: null, phase: null },
        STORY_B,
        1,
        "idle",
        true,
        true,
      ),
    ).toEqual({
      kind: "unavailable",
      reason: "Envoi indisponible: un transfert est déjà en cours",
    });
  });

  // ===== OS-open intent reaction (`OS Open Contract`) =====

  const OS_OPEN_ANALYZED = {
    kind: "analyzed" as const,
    quality: "partial" as const,
    state: "needsReview" as const,
    findings: [
      {
        aspect: "title" as const,
        category: "ambiguous" as const,
        message: "Le titre a été normalisé à l'import.",
      },
    ],
    importableContent: {
      title: "Le Soleil",
      structureJson: '{"schemaVersion":1,"nodes":[]}',
      contentChecksum: "a".repeat(64),
      createdAt: "2026-06-20T10:00:00.000Z",
      updatedAt: "2026-06-24T14:15:00.000Z",
    },
    sourceName: "histoire.rustory",
    artifactChecksum: "b".repeat(64),
  };

  const OS_OPEN_MULTIPLE_FILES_COPY =
    "Rustory ouvre plusieurs fichiers ensemble seulement si ce sont tous des archives de pack. Rouvre les autres fichiers un par un.";
  const OS_OPEN_BUSY_COPY =
    "Une opération est déjà en cours dans la bibliothèque. Termine-la, puis rouvre le fichier.";

  it("pulls the OS-open intent once at mount and renders NOTHING on none (total no-op)", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    renderLibrary();

    await screen.findByRole("heading", { name: /par quoi veux-tu commencer/i });
    await waitFor(() => {
      expect(mockAnalyzeOsOpen).toHaveBeenCalledTimes(1);
    });
    // Nothing renders, nothing announces: no review region, no OS-open
    // notice, no alert (the empty-state statuses are the library's own).
    expect(
      screen.queryByRole("region", { name: "Import d'une histoire" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(OS_OPEN_MULTIPLE_FILES_COPY),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(OS_OPEN_BUSY_COPY)).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("opens the EXISTING import review from a cold-start intent (mount pull → analyzed)", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    mockAnalyzeOsOpen.mockResolvedValueOnce(OS_OPEN_ANALYZED);
    renderLibrary();

    // The verdict (sourceName + findings) feeds the SAME review surface as
    // the dialog import — quality chip + report, no new component.
    expect(
      await screen.findByText("Partiellement exploitable"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Le titre a été normalisé à l'import."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Importer ce qui est reconnu" }),
    ).toBeInTheDocument();
    // The dialog picker was never opened — the intent came from the OS.
    expect(mockAnalyzeArtifact).not.toHaveBeenCalled();
  });

  it("leaves welcome to display an OS-open review without completing onboarding", async () => {
    let resolveIntent!: (value: typeof OS_OPEN_ANALYZED) => void;
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue({ kind: "none" });
    mockGetOnboardingPreferences.mockResolvedValue({
      welcomeCompleted: false,
      deviceRecoveryPromptDismissed: false,
    });
    mockAnalyzeOsOpen.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveIntent = resolve;
        }),
    );
    const router = renderLibrary({ initialScreen: "welcome" });
    await screen.findByRole("heading", { name: "Bienvenue sur Rustory" });
    expect(router.state.location.pathname).toBe("/welcome");

    await act(async () => resolveIntent(OS_OPEN_ANALYZED));

    const main = await screen.findByRole("main", {
      name: "Collection d'histoires",
    });
    expect(router.state.location.pathname).toBe("/library");
    const review = within(main).getByRole("region", {
      name: "Import d'une histoire",
    });
    expect(within(review).getByText("Partiellement exploitable")).toBeVisible();
    expect(
      within(review).getByRole("button", {
        name: "Importer ce qui est reconnu",
      }),
    ).toBeVisible();
    expect(
      screen.queryByRole("heading", {
        name: "Bienvenue sur Rustory",
      }),
    ).not.toBeInTheDocument();
    expect(mockUpdateOnboardingPreferences).not.toHaveBeenCalled();
    expect(mockAnalyzeArtifact).not.toHaveBeenCalled();
    expect(mockAcceptArtifact).not.toHaveBeenCalled();
  });

  it("reacts to a warm os-open signal: consumes it and opens the review", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    renderLibrary();
    await screen.findByRole("heading", { name: /par quoi veux-tu commencer/i });
    await waitFor(() => {
      expect(mockAnalyzeOsOpen).toHaveBeenCalledTimes(1);
    });

    mockAnalyzeOsOpen.mockResolvedValueOnce(OS_OPEN_ANALYZED);
    act(() => {
      useOsOpenShell.getState().raise();
    });

    expect(
      await screen.findByText("Partiellement exploitable"),
    ).toBeInTheDocument();
    // The signal was consumed (a boolean relay, not a queue).
    expect(useOsOpenShell.getState().pendingSignal).toBe(false);
    expect(mockAnalyzeOsOpen).toHaveBeenCalledTimes(2);
  });

  it("queues a signal landing DURING an OS-open settlement — the mono-slot serialization, never the busy refusal", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    // A's pull hangs (the OS read is settling); B's verdict is distinct so
    // the final display is attributable.
    const OS_OPEN_ANALYZED_B = {
      ...OS_OPEN_ANALYZED,
      sourceName: "b.rustory",
      findings: [
        {
          aspect: "title" as const,
          category: "ambiguous" as const,
          message: "Le titre du second fichier a été normalisé.",
        },
      ],
    };
    let settleFirst!: (value: unknown) => void;
    mockAnalyzeOsOpen
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            settleFirst = resolve;
          }),
      )
      .mockResolvedValueOnce(OS_OPEN_ANALYZED_B);
    renderLibrary();
    await screen.findByRole("heading", { name: /par quoi veux-tu commencer/i });

    // The user opens B while A's read settles — the exact gesture the
    // multi-file copy advises ("Rouvre chaque fichier séparément").
    act(() => {
      useOsOpenShell.getState().raise();
    });

    // NEVER the busy refusal: no discard (that would throw B away — the
    // Rust slot already holds B), no lying busy copy.
    expect(mockDiscardOsOpen).not.toHaveBeenCalled();
    expect(screen.queryByText(OS_OPEN_BUSY_COPY)).not.toBeInTheDocument();
    // The queued pull WAITS for A's settlement (mono-slot).
    expect(mockAnalyzeOsOpen).toHaveBeenCalledTimes(1);

    // A settles (its stale verdict — Rust-side B already replaced it, so
    // the real backend would answer B; either way the queue pulls again).
    await act(async () => {
      settleFirst(OS_OPEN_ANALYZED);
    });
    await waitFor(() => {
      expect(mockAnalyzeOsOpen).toHaveBeenCalledTimes(2);
    });
    // B's verdict is what ends displayed — the newest gesture wins.
    expect(
      await screen.findByText("Le titre du second fichier a été normalisé."),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Le titre a été normalisé à l'import."),
    ).not.toBeInTheDocument();
    expect(mockDiscardOsOpen).not.toHaveBeenCalled();
  });

  it("renders the multipleFiles calm limit VERBATIM as a status — never an alert", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    mockAnalyzeOsOpen.mockResolvedValueOnce({
      kind: "multipleFiles",
      message: OS_OPEN_MULTIPLE_FILES_COPY,
    });
    renderLibrary();

    // Present twice by design: the persistent status region (the reliable
    // announcement) + the visual calm-limit block.
    const occurrences = await screen.findAllByText(OS_OPEN_MULTIPLE_FILES_COPY);
    expect(occurrences).toHaveLength(2);
    expect(occurrences.some((el) => el.getAttribute("role") === "status")).toBe(
      true,
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    // No review opened — nothing was partially processed.
    expect(
      screen.queryByRole("region", { name: "Import d'une histoire" }),
    ).not.toBeInTheDocument();
    // The calm limit is dismissable explicitly — the visual block leaves
    // AND the persistent region empties.
    await userEvent.click(screen.getByRole("button", { name: "Fermer" }));
    expect(
      screen.queryByText(OS_OPEN_MULTIPLE_FILES_COPY),
    ).not.toBeInTheDocument();
  });

  it("keeps a PERSISTENT live region mounted before any notice and routes the copy through it", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    renderLibrary();
    await screen.findByRole("heading", { name: /par quoi veux-tu commencer/i });
    await waitFor(() => {
      expect(mockAnalyzeOsOpen).toHaveBeenCalledTimes(1);
    });

    // The region EXISTS (empty) before any copy lands: only CHANGES of an
    // existing live region are reliably announced — a region born filled
    // is not (the surfaces' `__live` pattern).
    const liveRegion = () =>
      screen
        .getAllByRole("status")
        .find((el) => el.className.includes("library-route__os-open-live"));
    expect(liveRegion()).toBeDefined();
    expect(liveRegion()).toHaveTextContent("");

    mockAnalyzeOsOpen.mockResolvedValueOnce({
      kind: "multipleFiles",
      message: OS_OPEN_MULTIPLE_FILES_COPY,
    });
    act(() => {
      useOsOpenShell.getState().raise();
    });
    // The SAME persistent region receives the copy on settlement.
    await waitFor(() => {
      expect(liveRegion()).toHaveTextContent(OS_OPEN_MULTIPLE_FILES_COPY);
    });
  });

  it("declines an intent while an import is busy: discard + busy copy, the living flow INTACT", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    // A dialog-import analysis that never settles keeps the flow busy.
    mockAnalyzeArtifact.mockImplementation(() => new Promise(() => {}));
    renderLibrary();
    await screen.findByRole("heading", { name: /par quoi veux-tu commencer/i });
    await waitFor(() => {
      expect(mockAnalyzeOsOpen).toHaveBeenCalledTimes(1);
    });

    await userEvent.click(
      screen.getByRole("button", { name: "Importer une histoire" }),
    );
    await userEvent.click(
      screen.getByRole("button", {
        name: "Choisir un fichier .rustory…",
      }),
    );
    expect(screen.getByText("Analyse de l'artefact…")).toBeInTheDocument();

    act(() => {
      useOsOpenShell.getState().raise();
    });

    // Twice by design: the persistent status region + the visual block.
    const occurrences = await screen.findAllByText(OS_OPEN_BUSY_COPY);
    expect(occurrences).toHaveLength(2);
    expect(occurrences.some((el) => el.getAttribute("role") === "status")).toBe(
      true,
    );
    await waitFor(() => {
      expect(mockDiscardOsOpen).toHaveBeenCalledTimes(1);
    });
    // The intent was NOT analyzed (the busy gate consumed it calmly)…
    expect(mockAnalyzeOsOpen).toHaveBeenCalledTimes(1);
    // …and the LIVING flow was never interrupted.
    expect(screen.getByText("Analyse de l'artefact…")).toBeInTheDocument();
  });

  it("surfaces an unreadable OS-open file as the failed state; Réessayer replays the SAME intent", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    mockAnalyzeOsOpen.mockRejectedValueOnce({
      code: "IMPORT_FAILED",
      message: "Import impossible: fichier illisible.",
      userAction:
        "Vérifie que le fichier existe, qu'il s'agit bien d'un artefact Rustory, puis réessaie.",
      details: { source: "file_read", stage: "metadata" },
    });
    renderLibrary();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Import impossible: fichier illisible.");

    // `Réessayer` replays the still-pending intent — never the file picker.
    mockAnalyzeOsOpen.mockResolvedValueOnce(OS_OPEN_ANALYZED);
    await userEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(
      await screen.findByText("Partiellement exploitable"),
    ).toBeInTheDocument();
    expect(mockAnalyzeOsOpen).toHaveBeenCalledTimes(2);
    expect(mockAnalyzeArtifact).not.toHaveBeenCalled();
  });

  it("Fermer on an OS-open read failure abandons the pending intent (discard) and returns to idle", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    mockAnalyzeOsOpen.mockRejectedValueOnce({
      code: "IMPORT_FAILED",
      message: "Import impossible: fichier illisible.",
      userAction: "Réessaie.",
      details: { source: "file_read", stage: "open" },
    });
    renderLibrary();

    await screen.findByRole("alert");
    await userEvent.click(screen.getByRole("button", { name: "Fermer" }));

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await waitFor(() => {
      expect(mockDiscardOsOpen).toHaveBeenCalledTimes(1);
    });
  });

  it("keeps the StrictMode double-effect harmless: one review, the second pull answers none", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    // The Rust-side one-shot take: the FIRST pull carries the verdict,
    // every later pull answers `none`.
    mockAnalyzeOsOpen.mockResolvedValueOnce(OS_OPEN_ANALYZED);
    renderLibrary({ strict: true });

    expect(
      await screen.findByText("Partiellement exploitable"),
    ).toBeInTheDocument();
    // Exactly ONE review region — never a doubled surface.
    expect(
      screen.getAllByRole("region", { name: "Import d'une histoire" }),
    ).toHaveLength(1);
  });

  it("accepts an OS-open reviewed story through the UNCHANGED accept phase and reloads the overview", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    mockAnalyzeOsOpen.mockResolvedValueOnce(OS_OPEN_ANALYZED);
    renderLibrary();

    await screen.findByText("Partiellement exploitable");
    await userEvent.click(
      screen.getByRole("button", { name: "Importer ce qui est reconnu" }),
    );

    // Both the polite live region and the success chip carry the copy.
    expect(
      (await screen.findAllByText("Histoire importée dans ta bibliothèque"))
        .length,
    ).toBeGreaterThanOrEqual(1);
    expect(mockAcceptArtifact).toHaveBeenCalledTimes(1);
    // The accept phase is the EXISTING accept_artifact_import (mocked at
    // the facade): the overview re-read happened (initial + post-import).
    expect(mockGet.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("Réessayer after a FAILED accept re-runs the commit with the preserved verdict — never a dead re-pull", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    mockAnalyzeOsOpen.mockResolvedValueOnce(OS_OPEN_ANALYZED);
    mockAcceptArtifact
      .mockRejectedValueOnce({
        code: "IMPORT_FAILED",
        message: "Import impossible: enregistrement local refusé.",
        userAction: "Réessaie.",
        details: { source: "db_commit", stage: "commit" },
      })
      .mockResolvedValueOnce({
        id: "0197a5d0-0000-7000-8000-0000000000cc",
        title: "Le Soleil",
        importState: "needsReview",
      });
    renderLibrary();

    await screen.findByText("Partiellement exploitable");
    await userEvent.click(
      screen.getByRole("button", { name: "Importer ce qui est reconnu" }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Import impossible: enregistrement local refusé.",
    );

    await userEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(
      (await screen.findAllByText("Histoire importée dans ta bibliothèque"))
        .length,
    ).toBeGreaterThanOrEqual(1);
    // The retry re-ran the COMMIT with the preserved verdict…
    expect(mockAcceptArtifact).toHaveBeenCalledTimes(2);
    // …and never re-pulled the long-consumed intent (only the mount pull
    // and the intent pull ran).
    expect(mockAnalyzeOsOpen).toHaveBeenCalledTimes(1);
  });

  it("declines an intent arriving during the PRIMARY creation submission — the creation stays intact", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    renderLibrary();
    await screen.findByRole("heading", { name: /par quoi veux-tu commencer/i });
    await waitFor(() => {
      expect(mockAnalyzeOsOpen).toHaveBeenCalledTimes(1);
    });

    // Open the creation dialog, type a title, submit — the creation hangs.
    await userEvent.click(
      screen.getAllByRole("button", { name: /créer une histoire/i })[0],
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Écrire une histoire" }),
    );
    await userEvent.type(screen.getByLabelText("Titre"), "Mon histoire");
    await userEvent.click(screen.getByRole("button", { name: "Créer" }));
    expect(screen.getByText("Création en cours…")).toBeInTheDocument();

    act(() => {
      useOsOpenShell.getState().raise();
    });

    // Twice by design: the persistent status region + the visual block.
    const occurrences = await screen.findAllByText(OS_OPEN_BUSY_COPY);
    expect(occurrences).toHaveLength(2);
    await waitFor(() => {
      expect(mockDiscardOsOpen).toHaveBeenCalledTimes(1);
    });
    // The intent was NOT analyzed (only the mount pull ran)…
    expect(mockAnalyzeOsOpen).toHaveBeenCalledTimes(1);
    // …and the LIVE submission was never interrupted.
    expect(screen.getByText("Création en cours…")).toBeInTheDocument();
  });

  it("gates the sibling flow CTAs while a silent OS-open pull is in flight", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    // The mount pull hangs: the OS read is in flight, silently.
    let settlePull!: (value: unknown) => void;
    mockAnalyzeOsOpen.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settlePull = resolve;
        }),
    );
    renderLibrary();
    await screen.findByRole("heading", { name: /par quoi veux-tu commencer/i });

    // Silent for the user (no surface, no alert)… but the import CTA is
    // gated: no sibling flow may start under a live OS read.
    expect(
      screen.queryByRole("region", { name: "Import d'une histoire" }),
    ).not.toBeInTheDocument();
    const importCta = screen.getByRole("button", {
      name: "Importer une histoire",
    });
    expect(importCta).toBeDisabled();

    await act(async () => {
      settlePull({ kind: "none" });
    });
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Importer une histoire" }),
      ).not.toBeDisabled();
    });
  });

  // ===== Drop intent reaction (`Drop Intent Contract`) =====

  const DROP_ARTIFACT_VERDICT = {
    kind: "artifact" as const,
    quality: "partial" as const,
    state: "needsReview" as const,
    findings: [
      {
        aspect: "title" as const,
        category: "ambiguous" as const,
        message: "Le titre a été normalisé à l'import.",
      },
    ],
    importableContent: {
      title: "Le Soleil",
      structureJson: '{"schemaVersion":1,"nodes":[]}',
      contentChecksum: "a".repeat(64),
      createdAt: "2026-06-20T10:00:00.000Z",
      updatedAt: "2026-06-24T14:15:00.000Z",
    },
    sourceName: "histoire.rustory",
    artifactChecksum: "b".repeat(64),
  };

  // The REAL wire shape of a creatable drop verdict: exactly the five
  // folder aspects (the facade guard refuses anything less — a route test
  // must never accept a form the IPC facade would reject).
  const DROP_FOLDER_VERDICT = {
    kind: "folder" as const,
    quality: "clean" as const,
    state: "recognized" as const,
    findings: [
      {
        aspect: "envelope" as const,
        category: "recognized" as const,
        message: "Le manifest histoire.json est présent et lisible.",
      },
      {
        aspect: "formatVersion" as const,
        category: "recognized" as const,
        message: "La version de format du manifest est prise en charge.",
      },
      {
        aspect: "title" as const,
        category: "recognized" as const,
        message: "Le titre de l'histoire est valide.",
      },
      {
        aspect: "structure" as const,
        category: "recognized" as const,
        message: "La structure de l'histoire est reconnue.",
      },
      {
        aspect: "media" as const,
        category: "recognized" as const,
        message:
          "Tous les fichiers audio et image référencés par le dossier sont présents et reconnus.",
      },
      {
        aspect: "mediaSize" as const,
        category: "recognized" as const,
        message:
          "Aucun fichier audio ou image référencé ne dépasse la taille autorisée.",
      },
    ],
    creatableSummary: {
      title: "Le voyage de Nour",
      nodeCount: 2,
      retainedMedia: ["couverture.png"],
      discardedMedia: [],
    },
    folderName: "mon-dossier",
    folderPath: "/home/user/mon-dossier",
  };

  const DROP_MULTIPLE_ITEMS_COPY =
    "Rustory traite plusieurs éléments déposés ensemble seulement si ce sont tous des archives de pack. Dépose les autres éléments un par un.";
  const DROP_BUSY_COPY =
    "Une opération est déjà en cours dans la bibliothèque. Termine-la, puis dépose à nouveau ton fichier ou ton dossier.";

  it("pulls the drop intent once at mount and renders NOTHING on none (total no-op)", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    renderLibrary();

    await screen.findByRole("heading", { name: /par quoi veux-tu commencer/i });
    await waitFor(() => {
      expect(mockAnalyzeDrop).toHaveBeenCalledTimes(1);
    });
    expect(
      screen.queryByRole("region", { name: "Import d'une histoire" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(DROP_MULTIPLE_ITEMS_COPY),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(DROP_BUSY_COPY)).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("leaves device discovery to display a drop notice without completing onboarding", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    mockDevice.mockResolvedValue(supportedOrigine);
    mockDeviceLibrary.mockResolvedValue(readableTwo);
    mockGetOnboardingPreferences.mockResolvedValue({
      welcomeCompleted: false,
      deviceRecoveryPromptDismissed: false,
    });
    const router = renderLibrary({ initialScreen: "welcome/device" });
    await screen.findByRole("heading", {
      name: "2 histoires trouvées sur ta Lunii",
    });
    await waitFor(() => expect(mockAnalyzeDrop).toHaveBeenCalledTimes(1));
    expect(router.state.location.pathname).toBe("/welcome/device");
    mockAnalyzeDrop.mockResolvedValueOnce({
      kind: "multipleItems",
      message: DROP_MULTIPLE_ITEMS_COPY,
    });

    act(() => useDropShell.getState().raiseSignal());

    const main = await screen.findByRole("main", {
      name: "Collection d'histoires",
    });
    expect(router.state.location.pathname).toBe("/library");
    const notices = within(main).getAllByText(DROP_MULTIPLE_ITEMS_COPY);
    expect(notices).toHaveLength(2);
    expect(
      notices.some((notice) => notice.getAttribute("role") === "status"),
    ).toBe(true);
    expect(notices.find((notice) => notice.tagName === "P")).toBeVisible();
    expect(mockUpdateOnboardingPreferences).not.toHaveBeenCalled();
    expect(mockImport).not.toHaveBeenCalled();
    expect(mockAnalyzeArtifact).not.toHaveBeenCalled();
    expect(mockAnalyzeFolder).not.toHaveBeenCalled();
  });

  it("opens the EXISTING import review from a dormant dropped FILE (mount pull → artifact)", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    mockAnalyzeDrop.mockResolvedValueOnce(DROP_ARTIFACT_VERDICT);
    renderLibrary();

    // The verdict (sourceName + findings) feeds the SAME review surface as
    // the dialog import — quality chip + report, no new component.
    expect(
      await screen.findByText("Partiellement exploitable"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Le titre a été normalisé à l'import."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Importer ce qui est reconnu" }),
    ).toBeInTheDocument();
    // Neither picker was ever opened — the intent came from the drop.
    expect(mockAnalyzeArtifact).not.toHaveBeenCalled();
    expect(mockAnalyzeFolder).not.toHaveBeenCalled();
  });

  it("opens the EXISTING folder-creation review from a dropped FOLDER (the drop replaces the picker)", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    mockAnalyzeDrop.mockResolvedValueOnce(DROP_FOLDER_VERDICT);
    renderLibrary();

    // The verdict feeds the SAME `Création depuis un dossier` surface —
    // the report names what will be created, exactly like the picker path.
    expect(
      await screen.findByRole("region", { name: "Création depuis un dossier" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Créer l'histoire" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Le voyage de Nour/)).toBeInTheDocument();
    // The folder picker was never opened.
    expect(mockAnalyzeFolder).not.toHaveBeenCalled();
  });

  it("reacts to a warm drop signal: consumes it and opens the review", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    renderLibrary();
    await screen.findByRole("heading", { name: /par quoi veux-tu commencer/i });
    await waitFor(() => {
      expect(mockAnalyzeDrop).toHaveBeenCalledTimes(1);
    });

    mockAnalyzeDrop.mockResolvedValueOnce(DROP_ARTIFACT_VERDICT);
    act(() => {
      useDropShell.getState().raiseSignal();
    });

    expect(
      await screen.findByText("Partiellement exploitable"),
    ).toBeInTheDocument();
    // The signal was consumed (a boolean relay, not a queue).
    expect(useDropShell.getState().pendingSignal).toBe(false);
    expect(mockAnalyzeDrop).toHaveBeenCalledTimes(2);
  });

  it("accepts a dropped folder through the UNCHANGED accept phase (folderPath round-trip)", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    mockAnalyzeDrop.mockResolvedValueOnce(DROP_FOLDER_VERDICT);
    renderLibrary();

    await screen.findByRole("region", { name: "Création depuis un dossier" });
    await userEvent.click(
      screen.getByRole("button", { name: "Créer l'histoire" }),
    );
    expect(
      (await screen.findAllByText("Histoire créée dans ta bibliothèque"))
        .length,
    ).toBeGreaterThanOrEqual(1);
    // The accept is the EXISTING phase 2, fed the DTO's folderPath.
    expect(mockAcceptFolder).toHaveBeenCalledWith({
      folderPath: "/home/user/mon-dossier",
    });
  });

  it("Réessayer after a FAILED folder accept re-commits the preserved verdict — never a re-pull", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    mockAnalyzeDrop.mockResolvedValueOnce(DROP_FOLDER_VERDICT);
    mockAcceptFolder
      .mockRejectedValueOnce({
        code: "IMPORT_FAILED",
        message: "Création impossible: enregistrement local refusé.",
        userAction: "Réessaie.",
        details: { source: "db_commit" },
      })
      .mockResolvedValueOnce({
        id: "0197a5d0-0000-7000-8000-0000000000dd",
        title: "Le voyage de Nour",
        importState: "recognized",
      });
    renderLibrary();
    await screen.findByRole("region", { name: "Création depuis un dossier" });

    await userEvent.click(
      screen.getByRole("button", { name: "Créer l'histoire" }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Création impossible: enregistrement local refusé.",
    );

    await userEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(
      (await screen.findAllByText("Histoire créée dans ta bibliothèque"))
        .length,
    ).toBeGreaterThanOrEqual(1);
    // The retry re-ran the COMMIT with the preserved verdict (folderPath)…
    expect(mockAcceptFolder).toHaveBeenCalledTimes(2);
    expect(mockAcceptFolder).toHaveBeenLastCalledWith({
      folderPath: "/home/user/mon-dossier",
    });
    // …and never re-pulled the long-consumed intent, never the picker.
    expect(mockAnalyzeDrop).toHaveBeenCalledTimes(1);
    expect(mockAnalyzeFolder).not.toHaveBeenCalled();
  });

  it("renders the multipleItems calm limit VERBATIM through the PERSISTENT drop live region", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    renderLibrary();
    await screen.findByRole("heading", { name: /par quoi veux-tu commencer/i });
    await waitFor(() => {
      expect(mockAnalyzeDrop).toHaveBeenCalledTimes(1);
    });

    // The DEDICATED region EXISTS (empty) before any copy lands: only
    // CHANGES of an existing live region are reliably announced.
    const liveRegion = () =>
      screen
        .getAllByRole("status")
        .find((el) => el.className.includes("library-route__drop-live"));
    expect(liveRegion()).toBeDefined();
    expect(liveRegion()).toHaveTextContent("");

    mockAnalyzeDrop.mockResolvedValueOnce({
      kind: "multipleItems",
      message: DROP_MULTIPLE_ITEMS_COPY,
    });
    act(() => {
      useDropShell.getState().raiseSignal();
    });

    // Present twice by design: the persistent status region + the visual
    // calm-limit block. NOTHING was processed — no review opened.
    const occurrences = await screen.findAllByText(DROP_MULTIPLE_ITEMS_COPY);
    expect(occurrences).toHaveLength(2);
    expect(occurrences.some((el) => el.getAttribute("role") === "status")).toBe(
      true,
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: "Import d'une histoire" }),
    ).not.toBeInTheDocument();
    await waitFor(() => {
      expect(liveRegion()).toHaveTextContent(DROP_MULTIPLE_ITEMS_COPY);
    });
    // Dismissable explicitly — the block leaves AND the region empties.
    await userEvent.click(screen.getByRole("button", { name: "Fermer" }));
    expect(
      screen.queryByText(DROP_MULTIPLE_ITEMS_COPY),
    ).not.toBeInTheDocument();
  });

  it("declines a drop while an import is busy: discard + busy copy VERBATIM, the living flow INTACT", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    // A dialog-import analysis that never settles keeps the flow busy.
    mockAnalyzeArtifact.mockImplementation(() => new Promise(() => {}));
    renderLibrary();
    await screen.findByRole("heading", { name: /par quoi veux-tu commencer/i });
    await waitFor(() => {
      expect(mockAnalyzeDrop).toHaveBeenCalledTimes(1);
    });

    await userEvent.click(
      screen.getByRole("button", { name: "Importer une histoire" }),
    );
    await userEvent.click(
      screen.getByRole("button", {
        name: "Choisir un fichier .rustory…",
      }),
    );
    expect(screen.getByText("Analyse de l'artefact…")).toBeInTheDocument();

    act(() => {
      useDropShell.getState().raiseSignal();
    });

    // Twice by design: the persistent status region + the visual block.
    const occurrences = await screen.findAllByText(DROP_BUSY_COPY);
    expect(occurrences).toHaveLength(2);
    expect(occurrences.some((el) => el.getAttribute("role") === "status")).toBe(
      true,
    );
    await waitFor(() => {
      expect(mockDiscardDrop).toHaveBeenCalledTimes(1);
    });
    // The intent was NOT analyzed (the busy gate consumed it calmly)…
    expect(mockAnalyzeDrop).toHaveBeenCalledTimes(1);
    // …and the LIVING flow was never interrupted.
    expect(screen.getByText("Analyse de l'artefact…")).toBeInTheDocument();
  });

  it("declines a drop while the web surface is open (cross-channel gate, drop side)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockReadContentSourcePolicy.mockResolvedValue(
      WEB_ENABLED_CONTENT_SOURCE_POLICY,
    );
    renderLibrary();
    await screen.findByRole("button", { name: /le soleil/i });
    await waitFor(() => {
      expect(mockAnalyzeDrop).toHaveBeenCalledTimes(1);
    });

    // Open the web surface: the flow is ACTIVE (surface open).
    await user.click(
      screen.getByRole("button", { name: /créer une histoire/i }),
    );
    await selectCreationStep(user, "web");
    expect(screen.getByLabelText("Adresse de la page web")).toBeInTheDocument();
    await user.type(
      screen.getByLabelText("Adresse de la page web"),
      WEB_PAGE_URL,
    );
    await user.click(screen.getByRole("button", { name: "Récupérer la page" }));
    expect(mockFetchWebPreview).toHaveBeenCalledWith(WEB_PAGE_URL);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    act(() => {
      useDropShell.getState().raiseSignal();
    });

    // Twice by design: the persistent status region + the visual block.
    const occurrences = await screen.findAllByText(DROP_BUSY_COPY);
    expect(occurrences).toHaveLength(2);
    expect(occurrences.some((el) => el.getAttribute("role") === "status")).toBe(
      true,
    );
    await waitFor(() => {
      expect(mockDiscardDrop).toHaveBeenCalledTimes(1);
    });
    // The intent was NOT analyzed (the busy gate consumed it calmly)…
    expect(mockAnalyzeDrop).toHaveBeenCalledTimes(1);
    // …and the web surface was never interrupted.
    expect(screen.getByLabelText("Adresse de la page web")).toBeInTheDocument();
  });

  it("declines a drop while an OS-open read settles (cross-channel gate, drop side)", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    // The OS-open mount pull hangs: a live OS read is in flight. The drop
    // MOUNT pull serializes behind it (the two channels' runs never write
    // the machine concurrently), so it has not reached the wire yet.
    let settleOsOpen!: (value: unknown) => void;
    mockAnalyzeOsOpen.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settleOsOpen = resolve;
        }),
    );
    renderLibrary();
    await screen.findByRole("heading", { name: /par quoi veux-tu commencer/i });
    expect(mockAnalyzeDrop).not.toHaveBeenCalled();

    act(() => {
      useDropShell.getState().raiseSignal();
    });

    // The WARM intent is declined calmly: busy copy + discard — never an
    // interleave with the live OS read.
    const occurrences = await screen.findAllByText(DROP_BUSY_COPY);
    expect(occurrences).toHaveLength(2);
    await waitFor(() => {
      expect(mockDiscardDrop).toHaveBeenCalledTimes(1);
    });
    expect(mockAnalyzeDrop).not.toHaveBeenCalled();

    // Once the OS read settles, the queued MOUNT pull serves the channel
    // (a `none` answer — the warm intent was discarded).
    await act(async () => {
      settleOsOpen({ kind: "none" });
    });
    await waitFor(() => {
      expect(mockAnalyzeDrop).toHaveBeenCalledTimes(1);
    });
  });

  it("declines an OS-open intent while a DROP review is displayed (cross-channel gate, os-open side)", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    mockAnalyzeDrop.mockResolvedValueOnce(DROP_ARTIFACT_VERDICT);
    renderLibrary();

    // The drop-fed review is on screen (a consumed one-shot verdict).
    await screen.findByText("Partiellement exploitable");
    const pullsSoFar = mockAnalyzeOsOpen.mock.calls.length;

    act(() => {
      useOsOpenShell.getState().raise();
    });

    // The OS-open intent is declined calmly (its OWN busy copy) and the
    // drop review stays INTACT — never silently replaced.
    const occurrences = await screen.findAllByText(OS_OPEN_BUSY_COPY);
    expect(occurrences).toHaveLength(2);
    await waitFor(() => {
      expect(mockDiscardOsOpen).toHaveBeenCalledTimes(1);
    });
    expect(mockAnalyzeOsOpen).toHaveBeenCalledTimes(pullsSoFar);
    expect(screen.getByText("Partiellement exploitable")).toBeInTheDocument();
  });

  it("declines an OS-open intent while the web surface is open (cross-channel gate, os-open side)", async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValueOnce({
      stories: [{ id: "s1", title: "Le soleil" }],
    });
    mockReadContentSourcePolicy.mockResolvedValue(
      WEB_ENABLED_CONTENT_SOURCE_POLICY,
    );
    renderLibrary();
    await screen.findByRole("button", { name: /le soleil/i });
    await waitFor(() => {
      expect(mockAnalyzeOsOpen).toHaveBeenCalledTimes(1);
    });

    // Open the web surface: the flow is ACTIVE (surface open).
    await user.click(
      screen.getByRole("button", { name: /créer une histoire/i }),
    );
    await selectCreationStep(user, "web");
    expect(screen.getByLabelText("Adresse de la page web")).toBeInTheDocument();
    await user.type(
      screen.getByLabelText("Adresse de la page web"),
      WEB_PAGE_URL,
    );
    await user.click(screen.getByRole("button", { name: "Récupérer la page" }));
    expect(mockFetchWebPreview).toHaveBeenCalledWith(WEB_PAGE_URL);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    const pullsSoFar = mockAnalyzeOsOpen.mock.calls.length;
    act(() => {
      useOsOpenShell.getState().raise();
    });

    // The OS-open intent is declined calmly (its OWN busy copy) and the
    // web surface stays INTACT — never silently replaced.
    const occurrences = await screen.findAllByText(OS_OPEN_BUSY_COPY);
    expect(occurrences).toHaveLength(2);
    await waitFor(() => {
      expect(mockDiscardOsOpen).toHaveBeenCalledTimes(1);
    });
    expect(mockAnalyzeOsOpen).toHaveBeenCalledTimes(pullsSoFar);
    expect(screen.getByLabelText("Adresse de la page web")).toBeInTheDocument();
  });

  it("surfaces an unreadable dropped element as the failed state; Réessayer replays the SAME intent", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    mockAnalyzeDrop.mockRejectedValueOnce({
      code: "IMPORT_FAILED",
      message: "Import impossible: fichier illisible.",
      userAction:
        "Vérifie que le fichier existe, qu'il s'agit bien d'un artefact Rustory, puis réessaie.",
      details: { source: "file_read", stage: "metadata" },
    });
    renderLibrary();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Import impossible: fichier illisible.");

    // `Réessayer` replays the still-pending intent — never a picker.
    mockAnalyzeDrop.mockResolvedValueOnce(DROP_ARTIFACT_VERDICT);
    await userEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(
      await screen.findByText("Partiellement exploitable"),
    ).toBeInTheDocument();
    expect(mockAnalyzeDrop).toHaveBeenCalledTimes(2);
    expect(mockAnalyzeArtifact).not.toHaveBeenCalled();
  });

  it("Fermer on a drop read failure abandons the pending intent (discard) and returns to idle", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    mockAnalyzeDrop.mockRejectedValueOnce({
      code: "IMPORT_FAILED",
      message: "Import impossible: fichier illisible.",
      userAction: "Réessaie.",
      details: { source: "file_read", stage: "open" },
    });
    renderLibrary();

    await screen.findByRole("alert");
    await userEvent.click(screen.getByRole("button", { name: "Fermer" }));

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await waitFor(() => {
      expect(mockDiscardDrop).toHaveBeenCalledTimes(1);
    });
  });

  it("Abandonner on a drop-fed review also discards the pending Rust intent", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    mockAnalyzeDrop.mockResolvedValueOnce(DROP_ARTIFACT_VERDICT);
    renderLibrary();

    await screen.findByText("Partiellement exploitable");
    await userEvent.click(screen.getByRole("button", { name: "Abandonner" }));

    expect(
      screen.queryByText("Partiellement exploitable"),
    ).not.toBeInTheDocument();
    await waitFor(() => {
      expect(mockDiscardDrop).toHaveBeenCalledTimes(1);
    });
    // Pure frontend reset otherwise: nothing was created.
    expect(mockAcceptArtifact).not.toHaveBeenCalled();
  });

  it("a folder verdict settling DURING a folder commit is declined: busy copy, the commit intact", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    mockAnalyzeDrop.mockResolvedValueOnce(DROP_FOLDER_VERDICT);
    // The commit hangs so the settlement window is deterministic.
    let resolveCommit!: (value: unknown) => void;
    mockAcceptFolder.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCommit = resolve;
        }),
    );
    renderLibrary();
    await screen.findByRole("region", { name: "Création depuis un dossier" });

    // The user drops a SECOND folder (its pull starts — the busy gate does
    // not fire: only a review is displayed, no live flow yet)…
    let settleSecond!: (value: unknown) => void;
    mockAnalyzeDrop.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settleSecond = resolve;
        }),
    );
    act(() => {
      useDropShell.getState().raiseSignal();
    });
    await waitFor(() => {
      expect(mockAnalyzeDrop).toHaveBeenCalledTimes(2);
    });
    // …then clicks `Créer l'histoire` on the displayed review: the commit
    // starts while the second pull is still reading.
    await userEvent.click(
      screen.getByRole("button", { name: "Créer l'histoire" }),
    );
    expect(screen.getByText("Création en cours…")).toBeInTheDocument();

    // The second verdict settles MID-COMMIT: the injection is declined —
    // the frozen busy copy renders, the commit screen is never rewritten.
    await act(async () => {
      settleSecond({
        ...DROP_FOLDER_VERDICT,
        folderName: "second-dossier",
        folderPath: "/home/user/second-dossier",
      });
    });
    const occurrences = await screen.findAllByText(DROP_BUSY_COPY);
    expect(occurrences).toHaveLength(2);
    expect(screen.getByText("Création en cours…")).toBeInTheDocument();

    // The living commit finishes normally.
    await act(async () => {
      resolveCommit({
        id: "0197a5d0-0000-7000-8000-0000000000dd",
        title: "Le voyage de Nour",
        importState: "recognized",
      });
    });
    expect(
      (await screen.findAllByText("Histoire créée dans ta bibliothèque"))
        .length,
    ).toBeGreaterThanOrEqual(1);
  });

  it("Abandonner on a drop-fed FOLDER review drops a late settlement — nothing reopens", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    mockAnalyzeDrop.mockResolvedValueOnce(DROP_FOLDER_VERDICT);
    renderLibrary();
    await screen.findByRole("region", { name: "Création depuis un dossier" });

    // A newer drop lands; its pull hangs while the user closes the review.
    let settleLate!: (value: unknown) => void;
    mockAnalyzeDrop.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settleLate = resolve;
        }),
    );
    act(() => {
      useDropShell.getState().raiseSignal();
    });
    await waitFor(() => {
      expect(mockAnalyzeDrop).toHaveBeenCalledTimes(2);
    });
    await userEvent.click(screen.getByRole("button", { name: "Abandonner" }));
    expect(
      screen.queryByRole("region", { name: "Création depuis un dossier" }),
    ).not.toBeInTheDocument();
    await waitFor(() => {
      expect(mockDiscardDrop).toHaveBeenCalledTimes(1);
    });

    // The LATE folder settlement lands AFTER the terminal gesture: it is
    // dropped — the review the user just closed never reopens.
    await act(async () => {
      settleLate(DROP_FOLDER_VERDICT);
    });
    expect(
      screen.queryByRole("region", { name: "Création depuis un dossier" }),
    ).not.toBeInTheDocument();
  });

  it("queues a signal landing DURING a drop settlement — the DEDICATED mono-slot, the last verdict alone displayed", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    const DROP_ARTIFACT_B = {
      ...DROP_ARTIFACT_VERDICT,
      sourceName: "b.rustory",
      findings: [
        {
          aspect: "title" as const,
          category: "ambiguous" as const,
          message: "Le titre du second élément a été normalisé.",
        },
      ],
    };
    let settleFirst!: (value: unknown) => void;
    mockAnalyzeDrop
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            settleFirst = resolve;
          }),
      )
      .mockResolvedValueOnce(DROP_ARTIFACT_B);
    renderLibrary();
    await screen.findByRole("heading", { name: /par quoi veux-tu commencer/i });

    // The user drops B while A's read settles.
    act(() => {
      useDropShell.getState().raiseSignal();
    });

    // NEVER the busy refusal for the channel's own settling: no discard,
    // no lying busy copy — the pull QUEUES.
    expect(mockDiscardDrop).not.toHaveBeenCalled();
    expect(screen.queryByText(DROP_BUSY_COPY)).not.toBeInTheDocument();
    expect(mockAnalyzeDrop).toHaveBeenCalledTimes(1);

    await act(async () => {
      settleFirst(DROP_ARTIFACT_VERDICT);
    });
    await waitFor(() => {
      expect(mockAnalyzeDrop).toHaveBeenCalledTimes(2);
    });
    // The LAST verdict alone is displayed — the newest gesture wins.
    expect(
      await screen.findByText("Le titre du second élément a été normalisé."),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Le titre a été normalisé à l'import."),
    ).not.toBeInTheDocument();
    expect(mockDiscardDrop).not.toHaveBeenCalled();
  });

  it("a dropped FOLDER after a dropped FILE leaves the folder review ALONE displayed", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    mockAnalyzeDrop.mockResolvedValueOnce(DROP_ARTIFACT_VERDICT);
    renderLibrary();
    await screen.findByText("Partiellement exploitable");

    mockAnalyzeDrop.mockResolvedValueOnce(DROP_FOLDER_VERDICT);
    act(() => {
      useDropShell.getState().raiseSignal();
    });

    // The channel's newest settlement is the ONLY one displayed: the
    // folder review opens, the earlier drop-fed import review closes.
    expect(
      await screen.findByRole("region", { name: "Création depuis un dossier" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Partiellement exploitable"),
    ).not.toBeInTheDocument();
  });

  it("keeps the StrictMode double-effect harmless: one review, the second pull answers none", async () => {
    mockGet.mockResolvedValue({ stories: [] });
    // The Rust-side one-shot take: the FIRST pull carries the verdict,
    // every later pull answers `none` (the default).
    mockAnalyzeDrop.mockResolvedValueOnce(DROP_ARTIFACT_VERDICT);
    renderLibrary({ strict: true });

    expect(
      await screen.findByText("Partiellement exploitable"),
    ).toBeInTheDocument();
    // Exactly ONE review region — never a doubled surface.
    expect(
      screen.getAllByRole("region", { name: "Import d'une histoire" }),
    ).toHaveLength(1);
  });

  it("gates the sibling flow CTAs while a silent drop pull is in flight", async () => {
    mockGet.mockResolvedValueOnce({ stories: [] });
    // The mount pull hangs: the drop read is in flight, silently.
    let settlePull!: (value: unknown) => void;
    mockAnalyzeDrop.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settlePull = resolve;
        }),
    );
    renderLibrary();
    await screen.findByRole("heading", { name: /par quoi veux-tu commencer/i });

    // Silent for the user… but the import CTA is gated: no sibling flow
    // may start under a live drop read.
    expect(
      screen.queryByRole("region", { name: "Import d'une histoire" }),
    ).not.toBeInTheDocument();
    const importCta = screen.getByRole("button", {
      name: "Importer une histoire",
    });
    expect(importCta).toBeDisabled();

    await act(async () => {
      settlePull({ kind: "none" });
    });
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Importer une histoire" }),
      ).not.toBeDisabled();
    });
  });
});
