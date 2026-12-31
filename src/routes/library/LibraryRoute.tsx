import type React from "react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { Outlet, useLocation, useMatch, useNavigate } from "react-router-dom";

import {
  type BulkSendStory,
  DeviceBulkImportPanel,
  DevicePackBulkSendStatusPanel,
  DeviceStoryBulkDeleteStatusPanel,
  type DeviceStorySelectionMode,
  DeviceStoryInspector,
  type DevicePackSendStatus,
  useConnectedLunii,
  useDeviceBulkImport,
  seedDeviceLibraryCache,
  useDeviceLibrary,
  useDevicePackBulkSend,
  useDevicePackSend,
  useDeviceStoryBulkDelete,
  useDeviceStoryDelete,
  useDeviceStoryImport,
  useDeviceStoryReorder,
  useDeviceStoryTitle,
  useStoryValidation,
  useTransferPreview,
} from "../../features/device";
import { useOnboarding } from "../../features/onboarding/use-onboarding";
import { WelcomeScreen } from "../../features/onboarding/components/WelcomeScreen";
import { DeviceDiscoveryScreen } from "../../features/onboarding/components/DeviceDiscoveryScreen";
import { RecoveryProgress } from "../../features/onboarding/components/RecoveryProgress";
import { DeviceScreen } from "../../features/device/components/DeviceScreen";
import { CreateStoryDialog } from "../../features/library/components/CreateStoryDialog";
import { LibraryErrorBanner } from "../../features/library/components/LibraryErrorBanner";
import { LibraryFiltersNav } from "../../features/library/components/LibraryFiltersNav";
import {
  LuniiDecisionPanel,
  TransferStatus,
  type LuniiDeviceState,
  type StoryValidationView,
  type TransferComparisonView,
  type TransferView,
} from "../../features/library/components/LuniiDecisionPanel";
import { useStoryTransfer } from "../../features/transfer";
import { CreateFromArchiveSurface } from "../../features/import-export/components/CreateFromArchiveSurface";
import { CreateFromArchivesSurface } from "../../features/import-export/components/CreateFromArchivesSurface";
import { DropAnalyzingOverlay } from "../../features/import-export/components/DropAnalyzingOverlay";
import { SendDroppedArchivesDialog } from "../../features/import-export/components/SendDroppedArchivesDialog";
import {
  droppedArchiveOutcomeNote,
  droppedArchiveUnavailableReason,
  droppedArchiveSendJobs,
} from "../../features/device/dropped-archive-jobs";
import { CreateFromFolderSurface } from "../../features/import-export/components/CreateFromFolderSurface";
import { CreateFromRssSurface } from "../../features/import-export/components/CreateFromRssSurface";
import { CreateFromWebSurface } from "../../features/import-export/components/CreateFromWebSurface";
import { ImportArtifactSurface } from "../../features/import-export/components/ImportArtifactSurface";
import { StoryArchiveExportSurface } from "../../features/import-export/components/StoryArchiveExportSurface";
import {
  discardDropRequest,
  discardOsOpenRequest,
  readContentSourcePolicy,
} from "../../ipc/commands/import-export";
import { useArchiveBatchCreation } from "../../features/import-export/hooks/use-archive-batch-creation";
import { useArchiveCreation } from "../../features/import-export/hooks/use-archive-creation";
import { useRssCreation } from "../../features/import-export/hooks/use-rss-creation";
import { useStoryArchiveExport } from "../../features/import-export/hooks/use-story-archive-export";
import { useWebCreation } from "../../features/import-export/hooks/use-web-creation";
import { useStoryImport } from "../../features/import-export/hooks/use-story-import";
import { useStructuredCreation } from "../../features/import-export/hooks/use-structured-creation";
import type { StoryPreparationBadge } from "../../features/library/components/StoryCard";
import { StoryCollection } from "../../features/library/components/StoryCollection";
import { applyLibraryFilters } from "../../features/library/hooks/use-library-collection";
import { UpdateAvailabilitySignal } from "../../features/settings/components/UpdateAvailabilitySignal";
import {
  invalidateLibraryOverviewCache,
  useLibraryOverview,
} from "../../features/library/hooks/use-library-overview";
import type {
  ConnectedDeviceDto,
  FirmwareCohortDto,
  SupportedFamilyDto,
  SupportedOperationsDto,
} from "../../shared/ipc-contracts/device";
import { deleteStories } from "../../ipc/commands/story";
import { toAppError } from "../../shared/errors/app-error";
import type { DeviceStoryDto } from "../../shared/ipc-contracts/device-library";
import type { ContentSourcePolicy } from "../../shared/ipc-contracts/import-export";
import type {
  SendBlocker,
  StoryCardDto,
} from "../../shared/ipc-contracts/library";
import {
  Button,
  ContextMenu,
  Dialog,
  Icon,
  SurfacePanel,
} from "../../shared/ui";
import { SelectionActionBar } from "../../features/library/components/SelectionActionBar";
import { DeviceImportStatusSurface } from "../../features/device/components/DeviceImportStatusSurface";
import { getDeviceStoryCopyAvailability } from "../../features/device/device-story-copy";
import { LibraryLayout } from "../../shell/layout/LibraryLayout";
import { useDropShell } from "../../shell/state/drop-shell-store";
import {
  useDraftsShell,
  useLibraryShell,
} from "../../shell/state/library-shell-store";
import { useOsOpenShell } from "../../shell/state/os-open-shell-store";

import "./LibraryRoute.css";

/**
 * Frozen calm-limit copy when an OS-open intent arrives while a library
 * flow (import / creation / transfer) is in flight (`product-language.md`).
 * A frontend-owned SURFACE literal, typed exactly once: the living flow is
 * never interrupted, the intent is discarded, the user reopens the file.
 */
const OS_OPEN_BUSY_NOTICE =
  "Une opération est déjà en cours dans la bibliothèque. Termine-la, puis rouvre le fichier.";

/**
 * Frozen calm-limit copy when a drop intent arrives while a library flow
 * is in flight (`product-language.md`). The OS-open busy copy's SISTER
 * literal — same family, deliberately distinct words (reopening ≠
 * dropping): the living flow is never interrupted, the intent is
 * discarded, the user drops the element again afterwards.
 */
const DROP_BUSY_NOTICE =
  "Une opération est déjà en cours dans la bibliothèque. Termine-la, puis dépose à nouveau ton fichier ou ton dossier.";

/**
 * Frozen calm-limit copy when pack archives are dropped on the device's
 * screen while an operation runs on the device: the operation is never
 * interrupted, the intent is discarded, the user drops again afterwards.
 */
const DEVICE_DROP_BUSY_NOTICE =
  "Une opération est déjà en cours sur l'appareil. Attends qu'elle se termine, puis dépose à nouveau tes fichiers.";
/** Frozen calm-limit copy for a drop that lands while the archives of an
 *  earlier drop on the device's screen are still being analyzed. */
const DEVICE_DROP_ANALYZING_NOTICE =
  "Les archives que tu viens de déposer sont encore en cours d'analyse. Attends la question, puis dépose à nouveau tes fichiers.";

/** Stable empty device selection so an "empty" render keeps referential
 *  identity (no new Set() per render feeding the purge effect's deps). */
const EMPTY_DEVICE_SELECTION: ReadonlySet<string> = new Set();
const EMPTY_STORY_ID_SET: ReadonlySet<string> = new Set();

export function LibraryRoute(): React.JSX.Element {
  const { state, retry, invalidate } = useLibraryOverview();
  const device = useConnectedLunii();
  const onboarding = useOnboarding();
  const isWelcome = !!useMatch("/welcome");
  const isDiscovery = !!useMatch("/welcome/device");
  const isOnboardingScreen = isWelcome || isDiscovery;
  const [onboardingRecovery, setOnboardingRecovery] = useState(false);
  const isDraftsScreen = !!useMatch("/drafts");
  const libraryShell = useLibraryShell();
  const draftsShell = useDraftsShell();
  const {
    selectedStoryIds,
    selectStory,
    selectStories,
    clearSelection,
    query,
    sort,
    setQuery,
    setSort,
    resetFilters,
  } = isDraftsScreen ? draftsShell : libraryShell;
  const pruneSelection = libraryShell.pruneSelection;
  const pruneDraftSelection = draftsShell.pruneSelection;
  const navigate = useNavigate();
  const location = useLocation();
  const currentPathRef = useRef(location.pathname);
  currentPathRef.current = location.pathname;

  // The `Consulter le profil de support` gesture navigates IN-APP to
  // the support-profile screen (`Support Profile Screen Contract`) —
  // no external browser, no network (NFR14). The three consuming
  // surfaces keep their `onConsultSupportProfile` prop unchanged.
  const openSupportProfile = (): void => {
    navigate("/settings");
  };

  const activeSection = useMatch("/device")
    ? "device"
    : isDraftsScreen
      ? "drafts"
      : "library";
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [operationDetails, setOperationDetails] = useState<
    "transfer" | "copy" | null
  >(null);
  const [deviceQuery, setDeviceQuery] = useState("");
  const [deviceView, setDeviceView] = useState<"grid" | "list">("grid");
  const [collectionViews, setCollectionViews] = useState<{
    library: "grid" | "list";
    drafts: "grid" | "list";
  }>({ library: "grid", drafts: "grid" });
  const collectionKey = isDraftsScreen ? "drafts" : "library";
  const collectionView = collectionViews[collectionKey];
  const setCollectionView = (view: "grid" | "list"): void =>
    setCollectionViews((current) => ({ ...current, [collectionKey]: view }));
  const [createInitialStep, setCreateInitialStep] = useState<
    "choice" | "import"
  >("choice");
  const [isCreateOpen, setIsCreateOpen] = useState<boolean>(false);
  // Mirror of the creation dialog's INTERNAL submission state, reported
  // upward so the primary title creation joins the flows' mutual
  // exclusion (an OS-open intent arriving mid-submission is declined
  // calmly, never interleaved with the create → navigate sequence).
  const [isCreateSubmitting, setIsCreateSubmitting] = useState<boolean>(false);
  // The distribution's content-source policy, read ANEW at every dialog
  // opening (a point-in-time read — no cache, no authoritative frontend
  // state; Rust alone decides). `null` = not read / read failed: the
  // dialog renders its external-source entries FAIL-CLOSED.
  const [contentSourcePolicy, setContentSourcePolicy] =
    useState<ContentSourcePolicy | null>(null);
  // Opening token: only the read issued by the LATEST opening may apply
  // its result. A slow read from a previous (possibly closed) opening
  // that settles out of order must never overwrite the current opening's
  // state — the point-in-time contract would silently break.
  const policyReadTokenRef = useRef(0);

  const overview = state.kind === "ready" ? state.overview : null;

  // Snapshot the ids present in the current overview. Used both to derive
  // the render-time "present" selection and to drive pruneSelection: when
  // this ref changes value (not identity), a fresh overview has landed.
  const presentIdsRef = useRef<ReadonlySet<string>>(new Set());
  const presentIds = useMemo(() => {
    if (!overview) return presentIdsRef.current;
    const next = new Set(overview.stories.map((s) => s.id));
    presentIdsRef.current = next;
    return next;
  }, [overview]);

  // Prune the store's selection every time a fresh overview lands. Depending
  // on `selectedStoryIds` here would feedback-loop this effect; reading it
  // via the latest-snapshot helper also avoids racing with concurrent
  // `selectStory` dispatches — we pass the freshest value Zustand has seen
  // at the time the effect runs (not the render-time snapshot).
  useEffect(() => {
    if (!overview) return;
    pruneSelection(presentIds);
    pruneDraftSelection(presentIds);
  }, [overview, presentIds, pruneSelection, pruneDraftSelection]);

  // Derive a "present selection" for the same render that reads the fresh
  // overview: if a stored id is no longer in the library, we MUST NOT let
  // it activate Éditer before the prune effect flushes on the next tick.
  const presentSelectedIds = useMemo(() => {
    if (!overview) return selectedStoryIds;
    const visibleIds = isDraftsScreen
      ? new Set(
          overview.stories.filter(isCreatedStory).map((story) => story.id),
        )
      : presentIds;
    if ([...selectedStoryIds].every((id) => visibleIds.has(id))) {
      return selectedStoryIds;
    }
    return new Set([...selectedStoryIds].filter((id) => visibleIds.has(id)));
  }, [overview, selectedStoryIds, presentIds, isDraftsScreen]);

  const handleOpenStory = useMemo(
    () => (id: string) => {
      // `replace` keeps one library entry in history instead of stacking a
      // new one at every open — back button returns to the true previous
      // context, not to the library-we-just-left.
      navigate(`/story/${encodeURIComponent(id)}/edit`, {
        replace: true,
        state: { collection: isDraftsScreen ? "/drafts" : "/library" },
      });
    },
    [navigate, isDraftsScreen],
  );

  const handleEditSelected = (): void => {
    if (presentSelectedIds.size !== 1) return;
    const [id] = presentSelectedIds;
    handleOpenStory(id);
  };

  // Deletion of the confirmed selection. All-or-nothing on the Rust side:
  // a rejection means the library was NOT touched, so the selection is
  // kept for a retry; a success clears it and re-reads the overview.
  const [deleteState, setDeleteState] = useState<
    | { kind: "idle" }
    | { kind: "deleting" }
    | { kind: "failed"; message: string }
  >({ kind: "idle" });

  // Core deletion, shared by the panel's Supprimer and the card context
  // menu. All-or-nothing on the Rust side: a rejection leaves the library
  // untouched, so the selection is kept for a retry; success clears it and
  // re-reads the overview.
  const deleteIds = async (ids: string[]): Promise<void> => {
    if (
      ids.length === 0 ||
      deleteState.kind === "deleting" ||
      deviceMutationInFlight
    )
      return;
    setDeleteState({ kind: "deleting" });
    try {
      await deleteStories({ ids });
      clearSelection();
      setDeleteState({ kind: "idle" });
      invalidate();
    } catch (err) {
      setDeleteState({ kind: "failed", message: toAppError(err).message });
    }
  };

  const handleDeleteSelected = (): Promise<void> =>
    deleteIds([...presentSelectedIds]);

  // Right-click context menu on a library card (id + cursor position), and
  // the confirmation for its destructive "Supprimer" action.
  const [storyMenu, setStoryMenu] = useState<{
    id: string;
    x: number;
    y: number;
  } | null>(null);
  const [confirmDeleteIds, setConfirmDeleteIds] = useState<string[] | null>(
    null,
  );
  const confirmDeleteId = useId();
  const confirmDeleteDeviceId = useId();
  // A confirmation opens on its confirming action, not on the dialog's cross
  // (the first focusable element, where a dialog opens by default).
  const confirmDeleteButtonRef = useRef<HTMLButtonElement | null>(null);
  const confirmDeleteDeviceButtonRef = useRef<HTMLButtonElement | null>(null);
  const confirmDeleteDeviceStoriesButtonRef = useRef<HTMLButtonElement | null>(
    null,
  );
  const confirmDeleteDeviceStoriesId = useId();
  const handleStoryContextMenu = (id: string, x: number, y: number): void => {
    setStoryMenu({ id, x, y });
  };

  const handleCreateStoryRequest = (
    step: "choice" | "import" = "choice",
  ): void => {
    setCreateInitialStep(step);
    setIsCreateOpen(true);
    // Read the policy for THIS opening. The dialog opens immediately and
    // renders fail-closed until the read lands — a policy failure must
    // never block the primary title path. The token pins the result to
    // this opening: a stale resolution (an earlier opening's read landing
    // late) is ignored instead of overwriting the current state.
    setContentSourcePolicy(null);
    policyReadTokenRef.current += 1;
    const readToken = policyReadTokenRef.current;
    void readContentSourcePolicy().then(
      (policy) => {
        if (policyReadTokenRef.current === readToken) {
          setContentSourcePolicy(policy);
        }
      },
      () => {
        if (policyReadTokenRef.current === readToken) {
          setContentSourcePolicy(null);
        }
      },
    );
  };

  // Local-artifact import flow (file → library). USER-TRIGGERED via the
  // "Importer une histoire" CTA — the hook stays idle until `pickAndAnalyze`.
  // AC1: analysis never mutates; the overview is re-read only after a
  // successful commit (the hook already dropped the module cache; the effect
  // below reloads THIS route so the fresh card appears).
  // `isOsOpenSettling` / `isDropSettling` join the busy set: those pulls
  // render no transient state (silent by contract) but ARE in-flight
  // operations — no sibling flow may start under a live channel read.
  const storyImport = useStoryImport();
  const isImportBusy =
    storyImport.status.kind === "analyzing" ||
    storyImport.status.kind === "importing" ||
    storyImport.isOsOpenSettling ||
    storyImport.isDropSettling;
  const importStatusKind = storyImport.status.kind;
  useEffect(() => {
    if (importStatusKind === "imported") {
      invalidate();
    }
  }, [importStatusKind, invalidate]);

  // Structured-folder creation flow (folder → new canonical story).
  // USER-TRIGGERED from the creation dialog's secondary entry ("Choisir un
  // dossier…"). Analysis never mutates (AC4); the overview reloads only
  // after a successful creation — the fresh card (with its possible marker)
  // IS the sober success feedback; the editor is NOT auto-opened.
  const structuredCreation = useStructuredCreation();
  const isCreateFromFolderBusy =
    structuredCreation.status.kind === "analyzing" ||
    structuredCreation.status.kind === "creating";
  const structuredCreationStatusKind = structuredCreation.status.kind;
  useEffect(() => {
    if (structuredCreationStatusKind === "created") {
      invalidate();
    }
  }, [structuredCreationStatusKind, invalidate]);

  // Pack-ARCHIVE creation flow (a pack in a zip or a 7z — with its
  // descriptor, or the files of a device pack in the clear → new canonical
  // story). USER-TRIGGERED from the creation dialog's archive entry
  // ("Choisir une archive de pack (.zip, .7z, .pk)…"), or fed by an
  // archive dropped on the window or opened through the OS.
  const archiveCreation = useArchiveCreation();
  // SEVERAL pack archives handed in one gesture — picked together in the
  // archive dialog, dropped together, opened together — are a BATCH: each
  // archive is analyzed, ONE acceptance creates every story that can be,
  // one after the other. The overview is re-read as each story lands.
  const archiveBatch = useArchiveBatchCreation({ onStoryCreated: invalidate });
  // Pack archives dropped while the DEVICE's screen is in view are bound
  // for the device: the same analysis, one archive after the other, then
  // ONE question — are the stories to be put in the library too? — instead
  // of the creation review. This machine only analyzes and holds the list
  // for the question; its own creation is never run (the answer hands the
  // list to the send).
  const deviceDrop = useArchiveBatchCreation();
  // The batch send in view is one of dropped archives (`null`: it is one
  // of selected stories), and which of its items entered the library —
  // what its outcome says once it settled.
  const [droppedBatch, setDroppedBatch] = useState<{
    added: ReadonlySet<string>;
  } | null>(null);
  // Whether an operation runs on the device: written at each render further
  // down (once it is known), read by the drop reaction, which settles later.
  const deviceBusyRef = useRef(false);
  // The shareable-archive export of a library story. Strictly read-only on
  // the library: it never invalidates the overview, whatever its outcome.
  const archiveExport = useStoryArchiveExport();
  // One flag for the archive machines: a batch being analyzed or created
  // is an archive creation in flight like any other, and gates the same
  // entries and the same arriving intents.
  const isCreateFromArchiveBusy =
    archiveCreation.status.kind === "analyzing" ||
    archiveCreation.status.kind === "creating" ||
    archiveBatch.status.kind === "analyzing" ||
    archiveBatch.status.kind === "creating" ||
    deviceDrop.status.kind === "analyzing";
  const archiveCreationStatusKind = archiveCreation.status.kind;
  useEffect(() => {
    if (archiveCreationStatusKind === "created") {
      invalidate();
    }
  }, [archiveCreationStatusKind, invalidate]);

  // The archive dialog lets several archives be picked: one lands in the
  // single machine (inside the hook), several come back as a batch for the
  // batch machine. A batch the machine declines (it is busy) cannot happen
  // here — the entry is inert while it is.
  const startArchiveBatch = archiveBatch.start;
  const handlePickArchives = async (): Promise<void> => {
    const batch = await archiveCreation.pickAndAnalyze();
    if (batch) startArchiveBatch(batch, "picker");
  };

  // The terminal gestures of a batch fed by an external channel also drop
  // what is left of that channel's intent, like the single archive's.
  const releaseExternalArchiveBatch = (): void => {
    if (archiveBatch.origin === "drop") {
      storyImport.invalidateDropSettlements();
      void discardDropRequest().catch(() => {});
    } else if (archiveBatch.origin === "osOpen") {
      storyImport.invalidateDropSettlements();
      void discardOsOpenRequest().catch(() => {});
    }
  };
  const handleArchiveBatchAbandon = (): void => {
    releaseExternalArchiveBatch();
    archiveBatch.abandon();
  };
  const handleArchiveBatchDismiss = (): void => {
    releaseExternalArchiveBatch();
    archiveBatch.dismiss();
  };

  const handleArchiveRetry = (): void => {
    if (archiveCreation.failedPhase === "accept") {
      // The commit failed AFTER the (possibly one-shot) verdict was
      // consumed: re-run the accept with the preserved verdict — an
      // external re-pull would answer `none` and retry nothing.
      void archiveCreation.retryAccept();
    } else {
      // An analyze-phase failure only exists on the picker origin (an
      // external settlement arrives already analyzed): re-open the picker.
      void archiveCreation.pickAndAnalyze();
    }
  };

  const handleArchiveAbandon = (): void => {
    if (archiveCreation.origin === "drop") {
      // Terminal channel-wide: drop the pending Rust intent AND
      // invalidate any settlement still in flight — a late verdict must
      // never reopen the review the user just closed.
      storyImport.invalidateDropSettlements();
      void discardDropRequest().catch(() => {});
    } else if (archiveCreation.origin === "osOpen") {
      storyImport.invalidateDropSettlements();
      void discardOsOpenRequest().catch(() => {});
    }
    archiveCreation.abandon();
  };

  const handleArchiveDismiss = (): void => {
    if (archiveCreation.origin === "drop") {
      storyImport.invalidateDropSettlements();
      void discardDropRequest().catch(() => {});
    } else if (archiveCreation.origin === "osOpen") {
      storyImport.invalidateDropSettlements();
      void discardOsOpenRequest().catch(() => {});
    }
    archiveCreation.dismiss();
  };

  // RSS external-source creation flow (feed → new canonical draft).
  // USER-TRIGGERED from the creation dialog's third entry ("Démarrer depuis
  // une source externe (RSS)"). The preview never mutates; the overview
  // reloads only after a successful creation — the fresh card with its
  // `à revoir` / `partiel` chip IS the sober success feedback; the editor
  // is NOT auto-opened. The surface owns the address field, so the route
  // only tracks whether it is open.
  const rssCreation = useRssCreation();
  const [isRssCreationOpen, setIsRssCreationOpen] = useState(false);
  // ACTIVE covers the whole lifetime of the flow (surface open, or any
  // non-idle machine state): the cross-flow busy exclusivity must keep a
  // second creation/import surface from stacking on top of a live RSS
  // review, not only during the two in-flight operations.
  const isRssCreationActive =
    isRssCreationOpen || rssCreation.status.kind !== "idle";
  const rssCreationStatusKind = rssCreation.status.kind;
  useEffect(() => {
    if (rssCreationStatusKind === "created") {
      invalidate();
    }
  }, [rssCreationStatusKind, invalidate]);

  const handleRssAbandon = (): void => {
    // A pure frontend reset: nothing was mutated. Closing the surface and
    // resetting the machine keeps the next opening on a clean slate.
    rssCreation.abandon();
    setIsRssCreationOpen(false);
  };

  const handleRssDismiss = (): void => {
    rssCreation.dismiss();
    setIsRssCreationOpen(false);
  };

  const webCreation = useWebCreation();
  const [isWebCreationOpen, setIsWebCreationOpen] = useState(false);
  const [webCreationInitialUrl, setWebCreationInitialUrl] = useState("");
  // ACTIVE covers the whole lifetime of the flow (surface open, or any
  // non-idle machine state) — same cross-flow exclusivity as the RSS
  // flow, never a stacked second creation surface.
  const isWebCreationActive =
    isWebCreationOpen || webCreation.status.kind !== "idle";
  const webCreationStatusKind = webCreation.status.kind;
  useEffect(() => {
    if (webCreationStatusKind === "created") {
      invalidate();
    }
  }, [webCreationStatusKind, invalidate]);

  const handleWebAbandon = (): void => {
    webCreation.abandon();
    setIsWebCreationOpen(false);
    setWebCreationInitialUrl("");
  };

  const handleWebDismiss = (): void => {
    webCreation.dismiss();
    setIsWebCreationOpen(false);
    setWebCreationInitialUrl("");
  };

  const handleCreated = (story: StoryCardDto): void => {
    // Drop the module-local SWR snapshot so the next useLibraryOverview
    // consumer (this component after rerender, and StoryEditRoute when
    // navigation lands) refetches the canonical overview that includes the
    // freshly inserted row instead of a stale one.
    //
    // We intentionally do NOT call `retry()` here: the synchronous
    // `handleOpenStory` unmounts this route, which would abort the in-flight
    // fetch through the hook's mounted guard and leave the cache still
    // empty. Invalidation alone is enough — the next mount (library return
    // from the edit route) refetches against a clean cache.
    invalidateLibraryOverviewCache();
    handleOpenStory(story.id);
  };

  const {
    deviceState,
    deviceLabel,
    deviceReason,
    supportedOperations,
  } = mapDeviceForPanel(device.state, device.isRefreshing);

  // Derive the device whose library we may read: a supported device
  // that is read-authorized (the capability matrix decides — a FLAM
  // Gen1 carries readLibrary=true and reads through this same gate; a
  // future zero-capability profile never reads). Fall back to the
  // cached snapshot so the device section survives a background
  // detection refresh (SWR). `null` ⇒ the device-library hook stays
  // idle and issues no IPC.
  const effectiveDevice: ConnectedDeviceDto | null =
    device.state.kind === "ready" ? device.state.device : device.cached;
  // A visible refresh changes the presentation to `scanning`, not the known
  // device's identity. Keep its family until detection returns a new result:
  // otherwise FLAM hydration would temporarily take the Lunii USB-read path.
  const deviceFamily =
    effectiveDevice?.kind === "supported" ? effectiveDevice.family : undefined;
  const readableDeviceId =
    effectiveDevice &&
    effectiveDevice.kind === "supported" &&
    effectiveDevice.supportedOperations.readLibrary
      ? effectiveDevice.deviceIdentifier
      : null;
  // The device whose WRITE gate is open: a supported device that is
  // write-authorized (Lunii V1/V2 in MVP; V3 and recognized FLAM stay
  // non-writable — the authoritative capability matrix decides, never
  // the cohort or family name). `null` ⇒ no write target.
  const writableDeviceId =
    effectiveDevice &&
    effectiveDevice.kind === "supported" &&
    effectiveDevice.supportedOperations.writeStory
      ? effectiveDevice.deviceIdentifier
      : null;
  // The device that may RECEIVE a pack archive (.zip): the DEDICATED
  // `sendArchive` capability (Lunii V1/V2/V3), independent of `writeStory`
  // — the authoritative matrix decides, never the cohort name. `null` ⇒
  // the send panel is not rendered.
  const sendableDeviceId =
    effectiveDevice &&
    effectiveDevice.kind === "supported" &&
    effectiveDevice.supportedOperations.sendArchive
      ? effectiveDevice.deviceIdentifier
      : null;
  const deviceLibrary = useDeviceLibrary(readableDeviceId);

  // « Sur la Lunii » stamps: the join of the two authoritative reads — the
  // device inventory says which local story each pack is a copy of
  // (`localStoryId`, composed by Rust); the library cards carry the stamp.
  // No readable device ⇒ no stamp at all (nothing to compare against).
  const onDeviceStoryIds = useMemo<ReadonlySet<string>>(() => {
    if (deviceLibrary.state.kind !== "ready") return EMPTY_STORY_ID_SET;
    return new Set(
      deviceLibrary.state.stories.flatMap((story) =>
        story.localStoryId ? [story.localStoryId] : [],
      ),
    );
  }, [deviceLibrary.state]);
  // The local stories the device already holds AS THEY ARE: unchanged since
  // their send to this very device (`upToDate`, composed by Rust from the
  // send it remembers). Sending one again would write nothing new, so the
  // library does not offer it; Rust re-decides at the moment of a send.
  const upToDateStoryIds = useMemo<ReadonlySet<string>>(() => {
    if (deviceLibrary.state.kind !== "ready") return EMPTY_STORY_ID_SET;
    return new Set(
      deviceLibrary.state.stories.flatMap((story) =>
        story.localStoryId && story.upToDate ? [story.localStoryId] : [],
      ),
    );
  }, [deviceLibrary.state]);
  const deviceStampLabel =
    deviceFamily === "lunii" ? "Sur la Lunii" : "Sur l'appareil";

  // Pre-transfer comparison (read-only). Composed in Rust and only presented:
  // trigger it ONLY for a single local selection against a readable device;
  // the hook stays idle (no IPC) otherwise. Keyed on the selected story id and
  // the device identifier, so a selection change or a device swap re-reads.
  const singleSelectedStoryId =
    presentSelectedIds.size === 1 ? [...presentSelectedIds][0] : null;
  const transferPreview = useTransferPreview(
    singleSelectedStoryId,
    readableDeviceId,
    deviceFamily,
  );
  // Distinguish WHY there is no comparison so the hint is actionable: the
  // route knows the cause (no/multi selection, or no readable device) that
  // the hook's `idle` cannot tell apart.
  const transferComparison: TransferComparisonView =
    presentSelectedIds.size === 0
      ? { kind: "none", reason: "no-selection" }
      : presentSelectedIds.size > 1
        ? { kind: "none", reason: "multi-selection" }
        : readableDeviceId === null
          ? { kind: "none", reason: "no-device" }
          : withUpToDate(
              mapTransferPreviewToComparison(transferPreview.state),
              singleSelectedStoryId !== null &&
                upToDateStoryIds.has(singleSelectedStoryId),
            );

  // Pre-transfer validation verdict (read-only). Composed in Rust and only
  // presented. Same gating as the comparison: trigger ONLY for a single local
  // selection against a readable device; the hook stays idle (no IPC) otherwise.
  // The verdict is ORTHOGONAL to the send gate — the CTA stays disabled below.
  const storyValidation = useStoryValidation(
    singleSelectedStoryId,
    readableDeviceId,
    deviceFamily,
  );
  const validationView: StoryValidationView =
    singleSelectedStoryId === null || readableDeviceId === null
      ? { kind: "none" }
      : mapStoryValidationToView(storyValidation.state);

  // Transfer to the device (real WRITE, AC1/AC2/AC3). USER-TRIGGERED via the
  // single `Envoyer` CTA — the hook stays idle until `send()`. Preparation is
  // FOLDED IN: the write job runs the full pipeline (préflight → préparation →
  // écriture → vérification) itself, so there is no separate Préparer step.
  // The send gate is FAIL-CLOSED: enabled only on a writable cohort (V1/V2) + a
  // TRANSFERABLE story (owns a device-format pack) + a single clear target;
  // everything else is a standardized "Envoi indisponible: …" reason. Tracks ONE
  // transfer, independent of the selection (an in-flight write / recoverable
  // failure stays consultable via its card badge).
  // A FLAM's identifier stays stable when its index changes. Refresh both
  // views explicitly, including after a partially completed USB write.
  const storyTransfer = useStoryTransfer({
    readDeviceDuringTransfer: deviceFamily !== "flam",
    onSettled: () => {
      if (deviceFamily === "flam") {
        deviceLibrary.refresh();
        transferPreview.refreshAfterDeviceWrite();
      }
    },
  });
  // Pack-ARCHIVE send — the OTHER backend behind the SAME single "Envoyer
  // vers la Lunii" CTA (V1/V2/V3; on V1/V2 a device-pack story takes the
  // round-trip instead, and every other story comes through here). Sourced
  // from the story's retained `.zip` or synthesized from its structure; on
  // success the device inventory re-reads so the new pack appears.
  // RE-DETECT FIRST: appending to `.pi` changes the content-derived device
  // identifier, and the library hook
  // is keyed on it — the fresh identifier re-reads by itself; the direct
  // refresh below covers the identifier-unchanged case (idempotent re-send).
  // The comparison follows the same two paths: its verdict was composed
  // BEFORE the send, and a send that replaced a pack the library had not
  // tied to the story yet leaves the identifier as it was — without this
  // re-read the panel would keep announcing an addition beside its own
  // "envoyée sur la Lunii".
  const devicePackSend = useDevicePackSend({
    onSent: () => {
      device.refresh();
      deviceLibrary.refresh();
      transferPreview.refreshAfterDeviceWrite();
    },
  });
  // SEVERAL selected stories → the SAME V3 engine, one story after the other
  // (`Ajouter N histoires à la Lunii`). The device and its inventory are
  // re-read ONCE, when the batch settled — each send already handed the
  // next one the identifier the device answers to.
  const devicePackBulkSend = useDevicePackBulkSend({
    onCompleted: () => {
      device.refresh();
      deviceLibrary.refresh();
      transferPreview.refreshAfterDeviceWrite();
    },
  });
  // The selected cards IN THE ORDER THE COLLECTION SHOWS THEM (its sort,
  // whatever its search — a selected story the search hides is still
  // selected): the batch sends them in that order, which is the order they
  // then take on the device.
  const selectedCards =
    presentSelectedIds.size > 1
      ? applyLibraryFilters({
          stories: overview?.stories ?? [],
          query: "",
          sort,
        }).filter((s) => presentSelectedIds.has(s.id))
      : [];
  const bulkSendGate: BulkSendGate | null =
    presentSelectedIds.size > 1
      ? mapBulkSendGate(
          selectedCards,
          deviceState,
          writableDeviceId !== null,
          sendableDeviceId !== null,
          upToDateStoryIds,
          deviceFamily,
        )
      : null;
  // Two durable facts of the selected card, read straight from the overview (no
  // preparation probe): `transferable` = owns a device-format pack (the V1/V2
  // byte-copy round-trip); `sendable` = can become a V3 pack (a retained source
  // `.zip`, or a structure whose episodes all carry an audio — the transcode +
  // re-cipher send), with `sendBlocker` saying why not otherwise.
  const selectedCard =
    singleSelectedStoryId !== null
      ? overview?.stories.find((s) => s.id === singleSelectedStoryId)
      : undefined;
  const flamPreview = deviceFamily === "flam" ? transferPreview.state : undefined;
  const selectedStoryTransferable =
    selectedCard?.transferable === true &&
    (!flamPreview ||
      (flamPreview.kind === "ready" && flamPreview.transferable && !flamPreview.onDevice));
  const selectedStorySendable = selectedCard?.sendable ?? false;
  const selectedStorySendBlocker = selectedCard?.sendBlocker;
  // ONE gesture, TWO backends chosen by the story on the connected device:
  // a story that owns a device-format pack on a writable device takes the
  // round-trip (`storyTransfer`) — the safest write, the byte copy of what
  // the device held; every other send goes through the archive engine
  // (`devicePackSend`). V1/V2 open BOTH gates, V3 only the archive one —
  // the capability matrix decides, never the cohort name.
  // Scope the archive send status to the card it belongs to (like the
  // delete/import statuses): selecting another card never shows this one's
  // terminal.
  // A `sent` terminal is true of ONE device: once the connected device's
  // inventory has been read (and is not being re-read), the terminal stays
  // only while that inventory lists the sent pack — another Lunii plugged in
  // after the send never inherits the first one's success. The device is the
  // truth; the post-send re-read of the same device lists the pack and keeps it.
  const sentPackStillOnDevice = (packUuid: string): boolean =>
    deviceLibrary.state.kind !== "ready" ||
    deviceLibrary.isRefreshing ||
    deviceLibrary.state.stories.some((story) => story.uuid === packUuid);
  const scopedSendStatus: DevicePackSendStatus =
    devicePackSend.targetStoryId !== null &&
    devicePackSend.targetStoryId === singleSelectedStoryId &&
    (devicePackSend.status.kind !== "sent" ||
      sentPackStillOnDevice(devicePackSend.status.packUuid))
      ? devicePackSend.status
      : { kind: "idle" };
  // A round-trip of THIS story in flight (or settled) is shown as such —
  // even on a device that could also receive a pack archive for it.
  const storyTransferActive =
    storyTransfer.state.kind !== "idle" &&
    storyTransfer.state.storyId === singleSelectedStoryId;
  // The archive view covers this story when an archive send for it is
  // alive (in flight or settled) — or when no round-trip of it is alive,
  // it does not take the round-trip (a transferable story on a writable
  // device), and the device receives pack archives.
  const archiveSendView =
    scopedSendStatus.kind !== "idle" ||
    (!storyTransferActive &&
      !(writableDeviceId !== null && selectedStoryTransferable) &&
      sendableDeviceId !== null);
  const transferView: TransferView = archiveSendView
    ? mapArchiveSendToTransferView(
        scopedSendStatus,
        singleSelectedStoryId,
        presentSelectedIds.size,
        selectedStorySendable,
        selectedStorySendBlocker,
        singleSelectedStoryId !== null && upToDateStoryIds.has(singleSelectedStoryId),
        deviceFamily,
      )
    : mapTransferView(
        storyTransfer.state,
        singleSelectedStoryId,
        presentSelectedIds.size,
        deviceState,
        writableDeviceId !== null,
        selectedStoryTransferable,
        flamPreview,
      );
  // The details panel shows the SAME gate as the bar: with several stories
  // selected it is the batch's — its send CTA then starts the batch, or
  // carries the batch's reason — never the single send's `sélection
  // multiple` beside a bar that offers to send them all.
  const panelTransferView: TransferView =
    bulkSendGate === null
      ? transferView
      : bulkSendGate.kind === "ready"
        ? { kind: "ready" }
        : { kind: "unavailable", reason: bulkSendGate.reason };
  // A send shows its progress at once, with the gesture that starts it. The
  // selection details already follow the send of their one story; from
  // anywhere else — the selection bar, or a batch, which those details do
  // not follow — the transfer details open, in place of the selection
  // details if they were open (two stacked dialogs would hide the first).
  const showSendProgress = (batch: boolean): void => {
    if (detailsOpen && !batch) return;
    setDetailsOpen(false);
    setOperationDetails("transfer");
  };
  // Start a batch send — of selected stories, or of archives dropped on the
  // device's screen (`dropped`: its outcome then says what the library
  // holds of it) — and show its progress with the gesture.
  const startBatchSend = (
    deviceIdentifier: string,
    stories: readonly BulkSendStory[],
    dropped: boolean,
  ): void => {
    // A lingering single-send terminal would read as part of the batch.
    devicePackSend.dismissStatus();
    setDroppedBatch(dropped ? { added: new Set() } : null);
    void devicePackBulkSend.start(deviceIdentifier, stories);
    showSendProgress(true);
  };
  const handleSendSelected = (): void => {
    if (deviceMutationInFlight) return;
    if (bulkSendGate !== null) {
      // Several stories: the batch, on the V3 engine only.
      if (bulkSendGate.kind === "ready" && sendableDeviceId) {
        startBatchSend(sendableDeviceId, bulkSendGate.stories, false);
      }
      return;
    }
    if (!singleSelectedStoryId) return;
    if (flamPreview && !selectedStoryTransferable) return;
    if (writableDeviceId && (selectedStoryTransferable || storyTransferActive)) {
      // A device-pack story on a writable device (V1/V2): the round-trip —
      // the byte copy of what the device held, the safest write there is.
      // `storyTransferActive` covers `Relancer` on this story's remembered
      // round-trip failure: the terminal names the backend that must be
      // re-run, whatever the card flags report after a re-hydration.
      storyTransfer.send(singleSelectedStoryId, writableDeviceId);
      showSendProgress(false);
    } else if (sendableDeviceId) {
      // Every other send (every story on V3, the non-device-pack stories
      // on V1/V2) goes through the archive engine. A settled batch steps
      // aside for the new single send.
      devicePackBulkSend.dismiss();
      void devicePackSend.triggerSend(sendableDeviceId, singleSelectedStoryId);
      showSendProgress(false);
    }
  };
  // Dismiss / retry are backend-aware so the single CTA's terminals settle
  // through the right hook.
  const handleDismissTransfer = (): void => {
    if (scopedSendStatus.kind !== "idle") devicePackSend.dismissStatus();
    else storyTransfer.dismiss();
  };
  const canRetrySend =
    (writableDeviceId !== null && (!flamPreview || selectedStoryTransferable)) ||
    sendableDeviceId !== null;

  // Re-hydrate the durable transfer memory for the selected story (Transfer Resume
  // Contract / AC2): on selecting a story, re-offer any remembered NON-success
  // terminal (`échec récupérable` / `transfert incomplet` / `état partiel`) with
  // `Relancer` / `Abandonner`, exactly as if the `job:failed` had just fired —
  // surviving an app restart and a re-visit. The hook reconciles with the live
  // read (a remembered `verified` is never shown as a live success), never
  // disturbs an in-flight write, and treats a read failure as "no memory".
  const hydrateTransfer = storyTransfer.hydrate;
  useEffect(() => {
    if (singleSelectedStoryId) {
      // Pass the writable device id so the hook reconciles with the LIVE read: a
      // device that proves the pack (live `verified`) always wins over the memory,
      // and a remembered `verified` is never shown as a live success without proof.
      // Reading the bytes of a whole pack over FLAM USB can take minutes.
      // Use the lightweight index comparison on selection. A real restore
      // still verifies every byte before reporting success.
      hydrateTransfer(singleSelectedStoryId, deviceFamily === "flam" ? null : writableDeviceId);
    }
  }, [singleSelectedStoryId, writableDeviceId, deviceFamily, hydrateTransfer]);

  // ===== OS-open intent reaction (`OS Open Contract`) =====
  //
  // The library is the landing context of every OS-open intent: one pull at
  // mount (covers the cold start — the intent was seeded before the
  // frontend existed), plus one pull per `os-open:requested` signal relayed
  // by the bootstrap. The verdict feeds the SAME import machine as the
  // dialog flow; the two calm limits (several files / busy flow) render
  // inline `role="status"` and never touch the machine.
  const osOpenSignal = useOsOpenShell((s) => s.pendingSignal);
  const clearOsOpenSignal = useOsOpenShell((s) => s.clear);
  const [osOpenNotice, setOsOpenNotice] = useState<string | null>(null);

  // StrictMode-safe mount flag for the OS-open settlements (the same
  // re-armed flag the import/creation hooks use): a synthetic
  // unmount+remount re-arms it, so the FIRST mount's settlement (which may
  // carry the one-shot verdict) still applies to the living component,
  // while a REAL unmount drops any late settlement — no ghost notice, no
  // ghost state.
  const osOpenMountedRef = useRef(true);
  useEffect(() => {
    osOpenMountedRef.current = true;
    return () => {
      osOpenMountedRef.current = false;
    };
  }, []);

  const analyzeFromOsOpen = storyImport.analyzeFromOsOpen;
  const injectExternalArchiveVerdict = archiveCreation.injectExternalVerdict;
  const clearExternalSingleArchiveReview = archiveCreation.clearExternalReview;
  const clearExternalArchiveBatch = archiveBatch.clearExternal;
  // An archive surface fed by an EARLIER external settlement steps aside
  // for the newest gesture — the single archive's and the batch's alike.
  const clearExternalArchiveReview = useCallback((): void => {
    clearExternalSingleArchiveReview();
    clearExternalArchiveBatch();
  }, [clearExternalSingleArchiveReview, clearExternalArchiveBatch]);
  const handleOsOpenIntent = useCallback(async (): Promise<void> => {
    const outcome = await analyzeFromOsOpen();
    if (!osOpenMountedRef.current) return;
    if (
      outcome.kind !== "none" &&
      currentPathRef.current.startsWith("/welcome")
    ) {
      navigate("/library", { replace: true });
    }
    if (outcome.kind === "multipleFiles") {
      // Rendered VERBATIM — the copy travels in the Rust DTO.
      setOsOpenNotice(outcome.message);
      return;
    }
    if (outcome.kind === "none") return;
    // A fresh intent replaces a lingering calm limit.
    setOsOpenNotice(null);
    if (outcome.kind === "archive") {
      // An OS-opened pack archive lands in the archive-creation machine (the
      // import machine already stepped aside inside the hook if it showed
      // an earlier OS-open surface). A commit in flight DECLINES the
      // injection: render the calm busy copy — the one-shot verdict
      // cannot be re-served; the user re-opens the file afterwards.
      clearExternalArchiveBatch();
      if (!injectExternalArchiveVerdict(outcome.verdict, "osOpen")) {
        setOsOpenNotice(OS_OPEN_BUSY_NOTICE);
      }
      return;
    }
    if (outcome.kind === "archives") {
      // SEVERAL pack archives opened together land in the batch machine;
      // a single-archive surface fed by an earlier external settlement
      // steps aside. A batch being analyzed or created DECLINES the newer
      // one: the calm busy copy (the list cannot be re-served).
      clearExternalSingleArchiveReview();
      if (!startArchiveBatch(outcome.archives, "osOpen")) {
        setOsOpenNotice(OS_OPEN_BUSY_NOTICE);
      }
      return;
    }
    // `review` / `failed` landed in the import machine: an archive
    // surface fed by an earlier external settlement steps aside — the
    // newest gesture is the only one displayed.
    clearExternalArchiveReview();
  }, [
    navigate,
    analyzeFromOsOpen,
    injectExternalArchiveVerdict,
    clearExternalArchiveReview,
    clearExternalSingleArchiveReview,
    clearExternalArchiveBatch,
    startArchiveBatch,
  ]);

  // One-shot pull at mount. The Rust-side one-shot take makes the
  // StrictMode double-effect harmless by construction: the second pull
  // answers `none` (total no-op).
  useEffect(() => {
    void handleOsOpenIntent();
  }, [handleOsOpenIntent]);

  // A live flow has priority over an arriving intent: decline calmly,
  // consume the intent, NEVER interrupt (Pattern Priorities). The existing
  // flags are CONSULTED, not modified; the primary creation's submission
  // (reported by the dialog) joins them — a create → navigate sequence
  // must never be interleaved with an arriving intent.
  //
  // The OS-open settlement itself (`isOsOpenSettling`) is DELIBERATELY
  // absent: the channel serializes through its OWN mono-slot queue. A
  // signal landing while a pull settles must QUEUE (Rust-side the newer
  // offer already replaced the slot — the newest gesture wins), never hit
  // the busy refusal: that refusal would DISCARD the newer intent and
  // render a busy copy while no visible operation exists. The sibling-CTA
  // gates (`isImportBusy` & co) DO keep the settling flag — starting a
  // sibling flow under a live OS read stays refused.
  //
  // The DROP channel joins the gate (announced re-scope of the OS-open
  // gate: cases ADDED, none removed): an OS-open intent arriving while
  // the drop channel is ACTIVE — a drop settlement in flight, or a
  // displayed drop surface (review/failed in either machine) — is
  // declined calmly. A drop-fed review is a consumed one-shot verdict (a
  // dropped folder has no reopenable file); letting an OS-open verdict
  // replace it would destroy it silently. The dialog/picker surfaces stay
  // replaceable (the OS Open Contract behavior, unchanged).
  const isDropChannelActive =
    storyImport.isDropSettling ||
    (storyImport.origin === "drop" &&
      (storyImport.status.kind === "review" ||
        storyImport.status.kind === "failed")) ||
    (structuredCreation.origin === "drop" &&
      (structuredCreation.status.kind === "review" ||
        structuredCreation.status.kind === "failed")) ||
    (archiveCreation.origin === "drop" &&
      (archiveCreation.status.kind === "review" ||
        archiveCreation.status.kind === "failed")) ||
    // A dropped batch under review is a consumed one-shot list too — and
    // so is the list the device's question holds.
    (archiveBatch.origin === "drop" && archiveBatch.status.kind === "review") ||
    deviceDrop.status.kind === "review";
  const isOsOpenBlockedByLiveFlow =
    storyImport.status.kind === "analyzing" ||
    storyImport.status.kind === "importing" ||
    isCreateFromFolderBusy ||
    isCreateFromArchiveBusy ||
    isRssCreationActive ||
    isWebCreationActive ||
    isCreateSubmitting ||
    storyTransfer.state.kind === "transferring" ||
    isDropChannelActive;

  useEffect(() => {
    if (!osOpenSignal) return;
    clearOsOpenSignal();
    if (isOsOpenBlockedByLiveFlow) {
      void discardOsOpenRequest().catch(() => {
        // Best-effort: a failed discard leaves a pending intent the next
        // pull will surface — never a broken living flow.
      });
      setOsOpenNotice(OS_OPEN_BUSY_NOTICE);
      return;
    }
    void handleOsOpenIntent();
  }, [
    osOpenSignal,
    clearOsOpenSignal,
    isOsOpenBlockedByLiveFlow,
    handleOsOpenIntent,
  ]);

  // ===== Drop intent reaction (`Drop Intent Contract`) =====
  //
  // The library is the landing context of every drop intent — the exact
  // sibling of the OS-open block above: one pull at mount (a dormant
  // intent — cold-start regime), plus one pull per `drop:requested`
  // signal relayed by the bootstrap. A dropped FILE feeds the SAME import
  // machine; a dropped FOLDER feeds the SAME folder-creation machine (the
  // drop replaces the picker); the two calm limits (several elements /
  // busy flow) render inline `role="status"` and never touch a machine.
  const dropSignal = useDropShell((s) => s.pendingSignal);
  const clearDropSignal = useDropShell((s) => s.clearSignal);
  const [dropNotice, setDropNotice] = useState<string | null>(null);

  // StrictMode-safe mount flag, DEDICATED to the drop settlements (its own
  // channel, its own token — never shared with the OS-open one).
  const dropMountedRef = useRef(true);
  useEffect(() => {
    dropMountedRef.current = true;
    return () => {
      dropMountedRef.current = false;
    };
  }, []);

  const analyzeFromDrop = storyImport.analyzeFromDrop;
  const injectDropFolderVerdict = structuredCreation.injectDropVerdict;
  const clearDropFolderReview = structuredCreation.clearDropReview;
  const startDeviceDrop = deviceDrop.start;
  const startDeviceDropWithVerdict = deviceDrop.startWithVerdict;
  const clearDeviceDrop = deviceDrop.clearExternal;
  const handleDropIntent = useCallback(async (): Promise<void> => {
    const outcome = await analyzeFromDrop();
    if (!dropMountedRef.current) return;
    // Where pack archives are bound was settled by what the user had in
    // front of them WHEN they dropped — the drop signal froze it — never
    // by what the screen became while the files were being read. Read
    // once the verdict is there: a pull serves the NEWEST drop, and the
    // newest signal carries that drop's answer.
    const boundForDevice = useDropShell.getState().dropBoundForDevice;
    if (
      outcome.kind !== "none" &&
      currentPathRef.current.startsWith("/welcome")
    ) {
      navigate("/library", { replace: true });
    }
    if (outcome.kind === "none") return;
    if (outcome.kind === "multipleItems") {
      // Rendered VERBATIM — the copy travels in the Rust DTO. NOTHING was
      // processed; an earlier review (if any) stays valid and displayed.
      setDropNotice(outcome.message);
      return;
    }
    // A settled newest gesture replaces a lingering calm limit…
    setDropNotice(null);
    if (
      (outcome.kind === "archive" || outcome.kind === "archives") &&
      boundForDevice
    ) {
      // …and pack archives dropped on the DEVICE's screen are bound for
      // the device: they land in the question (`Ajouter à la Lunii`), not
      // in a creation review. An operation running on the device declines
      // them calmly — the intent was consumed, the user drops again.
      if (deviceBusyRef.current) {
        setDropNotice(DEVICE_DROP_BUSY_NOTICE);
        return;
      }
      clearDropFolderReview();
      clearExternalArchiveReview();
      const taken =
        outcome.kind === "archive"
          ? startDeviceDropWithVerdict(outcome.verdict, "drop")
          : startDeviceDrop(outcome.archives, "drop");
      if (!taken) setDropNotice(DROP_BUSY_NOTICE);
      return;
    }
    // Anything else lands in the library: a question still shown for an
    // earlier drop on the device's screen steps aside (the last gesture
    // wins), and the app goes to the library when the drop was made on the
    // device's screen — the bootstrap left it there for the device's sake,
    // the review of a folder or of a story file is the library's.
    clearDeviceDrop();
    if (currentPathRef.current.startsWith("/device")) {
      navigate("/library", { replace: true });
    }
    if (outcome.kind === "folder") {
      // …and lands in the folder-creation machine (the import machine
      // already stepped aside inside the hook if it showed an earlier
      // drop surface; an archive surface fed by an earlier external
      // settlement steps aside too). A commit in flight on that machine
      // DECLINES the injection (it may not be rewritten mid-commit):
      // render the frozen busy copy — the calm refusal the signal gate
      // would have rendered had the commit been visible when the signal
      // arrived (the one-shot verdict cannot be re-served; the user
      // re-drops afterwards).
      clearExternalArchiveReview();
      if (!injectDropFolderVerdict(outcome.verdict)) {
        setDropNotice(DROP_BUSY_NOTICE);
      }
      return;
    }
    if (outcome.kind === "archive") {
      // …and lands in the archive-creation machine — the folder-drop
      // doctrine verbatim (siblings step aside, a mid-commit machine
      // declines into the calm busy copy).
      clearDropFolderReview();
      clearExternalArchiveBatch();
      if (!injectExternalArchiveVerdict(outcome.verdict, "drop")) {
        setDropNotice(DROP_BUSY_NOTICE);
      }
      return;
    }
    if (outcome.kind === "archives") {
      // …or, for SEVERAL pack archives dropped together, in the batch
      // machine — the same doctrine: the single-item surfaces fed by an
      // earlier external settlement step aside, a batch being analyzed or
      // created declines into the calm busy copy.
      clearDropFolderReview();
      clearExternalSingleArchiveReview();
      if (!startArchiveBatch(outcome.archives, "drop")) {
        setDropNotice(DROP_BUSY_NOTICE);
      }
      return;
    }
    // `review` / `failed` landed in the import machine. The drop
    // channel's newest settlement is the only one displayed: a folder or
    // archive surface fed by an EARLIER external settlement steps aside
    // (a picker-origin one is never touched).
    clearDropFolderReview();
    clearExternalArchiveReview();
  }, [
    navigate,
    analyzeFromDrop,
    injectDropFolderVerdict,
    clearDropFolderReview,
    injectExternalArchiveVerdict,
    clearExternalArchiveReview,
    clearExternalSingleArchiveReview,
    clearExternalArchiveBatch,
    startArchiveBatch,
    startDeviceDrop,
    startDeviceDropWithVerdict,
    clearDeviceDrop,
  ]);

  // One-shot pull at mount. The Rust-side one-shot take makes the
  // StrictMode double-effect harmless by construction: the second pull
  // answers `none` (total no-op).
  useEffect(() => {
    void handleDropIntent();
  }, [handleDropIntent]);

  // A live flow has priority over an arriving drop intent — the exact
  // mirror of the OS-open gate: decline calmly, consume the intent, NEVER
  // interrupt. `isOsOpenSettling` DOES gate here (a live OS read is a real
  // in-flight operation this channel must not interleave with); the drop
  // channel's OWN settling is deliberately absent — a channel never gates
  // on its own settling, it serializes through its own mono-slot queue.
  const isDropBlockedByLiveFlow =
    storyImport.status.kind === "analyzing" ||
    storyImport.status.kind === "importing" ||
    storyImport.isOsOpenSettling ||
    isCreateFromFolderBusy ||
    isCreateFromArchiveBusy ||
    isRssCreationActive ||
    isWebCreationActive ||
    isCreateSubmitting ||
    storyTransfer.state.kind === "transferring";

  const deviceDropAnalyzing = deviceDrop.status.kind === "analyzing";
  useEffect(() => {
    if (!dropSignal) return;
    clearDropSignal();
    if (isDropBlockedByLiveFlow) {
      void discardDropRequest().catch(() => {
        // Best-effort: a failed discard leaves a pending intent the next
        // pull will surface — never a broken living flow.
      });
      // The busy copy names what is busy: the archives dropped on the
      // device's screen are not "an operation in the library".
      setDropNotice(
        deviceDropAnalyzing ? DEVICE_DROP_ANALYZING_NOTICE : DROP_BUSY_NOTICE,
      );
      return;
    }
    void handleDropIntent();
  }, [
    dropSignal,
    clearDropSignal,
    isDropBlockedByLiveFlow,
    deviceDropAnalyzing,
    handleDropIntent,
  ]);

  const handleImportRetry = (): void => {
    if (storyImport.origin === "osOpen") {
      if (storyImport.failedPhase === "accept") {
        // The commit failed AFTER the one-shot intent was consumed:
        // `Réessayer` re-runs the accept with the preserved verdict — a
        // re-pull would answer `none` and retry nothing.
        void storyImport.retryAccept();
      } else {
        // The read failure left the intent pending Rust-side: `Réessayer`
        // replays the SAME intent — never the file picker.
        void handleOsOpenIntent();
      }
    } else if (storyImport.origin === "drop") {
      // Same two-phase semantics as the OS-open origin, on the drop
      // channel's own pull.
      if (storyImport.failedPhase === "accept") {
        void storyImport.retryAccept();
      } else {
        void handleDropIntent();
      }
    } else {
      void storyImport.pickAndAnalyze();
    }
  };

  const handleImportAbandon = (): void => {
    if (storyImport.origin === "drop") {
      // A terminal gesture on a drop-fed review also drops any pending
      // Rust intent (idempotent — the reviewed verdict was consumed
      // one-shot; this only clears a newer, not-yet-pulled gesture).
      void discardDropRequest().catch(() => {});
    }
    storyImport.abandon();
  };

  const handleImportDismiss = (): void => {
    if (
      storyImport.origin === "osOpen" &&
      storyImport.status.kind === "failed"
    ) {
      // `Fermer` on an OS-open read failure abandons the still-pending
      // intent (idempotent — a post-accept failure has nothing left).
      void discardOsOpenRequest().catch(() => {});
    }
    if (storyImport.origin === "drop") {
      // `Fermer` on a drop failure abandons the still-pending intent
      // (idempotent on the other terminals).
      void discardDropRequest().catch(() => {});
    }
    storyImport.dismiss();
  };

  // Folder-creation gestures, branched by origin (`Drop Intent Contract`):
  // a picker-origin retry re-opens the picker (the Structured Folder
  // Creation Contract behavior, unchanged); a drop-origin retry
  // re-commits the PRESERVED verdict after a failed accept (a re-pull
  // would answer `none`) or replays the pending intent after a read
  // failure. Terminal gestures on a drop-fed surface also discard the
  // pending Rust intent (idempotent).
  const handleFolderRetry = (): void => {
    if (structuredCreation.origin === "drop") {
      if (structuredCreation.failedPhase === "accept") {
        void structuredCreation.retryAccept();
      } else {
        void handleDropIntent();
      }
    } else {
      void structuredCreation.pickAndAnalyze();
    }
  };

  const handleFolderAbandon = (): void => {
    if (structuredCreation.origin === "drop") {
      // Terminal channel-wide: drop the pending Rust intent AND
      // invalidate any drop settlement still in flight — a late `folder`
      // verdict must never reopen the review the user just closed
      // (exactly what the import machine's own terminal gestures do).
      storyImport.invalidateDropSettlements();
      void discardDropRequest().catch(() => {});
    }
    structuredCreation.abandon();
  };

  const handleFolderDismiss = (): void => {
    if (structuredCreation.origin === "drop") {
      storyImport.invalidateDropSettlements();
      void discardDropRequest().catch(() => {});
    }
    structuredCreation.dismiss();
  };

  // Reflect the in-flight / failed transfer as a discreet card badge (AC2),
  // keyed on the write job's TARGET story (from the hook state) — never the
  // current selection — so it survives the user selecting another story. The
  // panel stays the authoritative surface; this is a derived signal. (Now that
  // preparation is folded into the write job, the badge tracks the transfer
  // alone.)
  const preparationBadges = useMemo(() => {
    const map = new Map<string, StoryPreparationBadge>();
    const tx = storyTransfer.state;
    if (tx.kind === "transferring") {
      map.set(tx.storyId, "transferring");
    } else if (tx.kind === "verified") {
      map.set(tx.storyId, "verified");
    } else if (tx.kind === "partial") {
      map.set(tx.storyId, "partial");
    } else if (tx.kind === "retryable") {
      map.set(tx.storyId, "retryable");
    } else if (tx.kind === "incomplete") {
      map.set(tx.storyId, "incomplete");
    }
    return map;
  }, [storyTransfer.state]);

  // Inspection is offered when the supported profile authorizes it.
  // `inspectStory` is ✅ for every supported cohort (V3 included, unlike
  // import), so in practice this tracks `readableDeviceId`; gating on the
  // capability keeps the authoritative matrix the single source of truth.
  const supportedDeviceOperations: SupportedOperationsDto | undefined =
    effectiveDevice && effectiveDevice.kind === "supported"
      ? effectiveDevice.supportedOperations
      : undefined;
  const canInspect =
    readableDeviceId !== null &&
    supportedDeviceOperations?.inspectStory === true;

  // Device-story selection. Local UI state, intentionally SEPARATE from the
  // library's `selectedStoryIds`: device truth and local truth never merge.
  // A SET so several can be picked for a bulk import; never persisted.
  // Exactly one selected → single inspection; several → the bulk surface.
  const [selectedDeviceUuids, setSelectedDeviceUuids] = useState<
    ReadonlySet<string>
  >(EMPTY_DEVICE_SELECTION);

  // The lone selection, or null when zero/several are selected — the inspector
  // and the single-copy/naming status scoping key on this so their carefully
  // scoped behavior is preserved verbatim from the single-selection era.
  const singleDeviceUuid =
    selectedDeviceUuids.size === 1
      ? (selectedDeviceUuids.values().next().value ?? null)
      : null;

  // Resolve the lone selection against the CURRENT inventory so a stale id
  // (entry gone after a re-read, device swapped, or no longer inspect-
  // authorized) surfaces no inspector for this render — never a frozen stale
  // target (AC3).
  const selectedDeviceStory =
    canInspect && singleDeviceUuid && deviceLibrary.state.kind === "ready"
      ? (deviceLibrary.state.stories.find((s) => s.uuid === singleDeviceUuid) ??
        null)
      : null;

  // The multi-selection resolved to live stories, for the bulk surface.
  const selectedDeviceStories =
    canInspect && deviceLibrary.state.kind === "ready"
      ? deviceLibrary.state.stories.filter((s) =>
          selectedDeviceUuids.has(s.uuid),
        )
      : [];

  // Drop selected ids only when they can no longer be inspected (device gone /
  // unsupported / not authorized) OR when a FRESH authoritative inventory
  // genuinely lacks them. A transient loading/error/refresh state keeps the
  // selection so it survives and is restored once the entries are confirmed
  // present again — never wiped on a passing state (AC3).
  useEffect(() => {
    if (selectedDeviceUuids.size === 0) return;
    if (!canInspect) {
      setSelectedDeviceUuids(EMPTY_DEVICE_SELECTION);
      return;
    }
    if (deviceLibrary.state.kind === "ready") {
      const present = new Set(deviceLibrary.state.stories.map((s) => s.uuid));
      const kept = [...selectedDeviceUuids].filter((u) => present.has(u));
      if (kept.length !== selectedDeviceUuids.size) {
        setSelectedDeviceUuids(new Set(kept));
      }
    }
  }, [canInspect, deviceLibrary.state, selectedDeviceUuids]);

  const handleSelectDeviceStory = (
    uuid: string,
    mode: DeviceStorySelectionMode,
  ): void => {
    setSelectedDeviceUuids((prev) => {
      if (mode === "replace") {
        // Exactly this one (single inspection) — and nothing changes when
        // it already is: an arrow that lands on the story selected must
        // leave it selected. The card that wants to take its own selection
        // back (a click, Enter on the only one selected) asks for `toggle`.
        return prev.size === 1 && prev.has(uuid) ? prev : new Set([uuid]);
      }
      // toggle: add/remove from the multi-selection.
      const next = new Set(prev);
      if (next.has(uuid)) next.delete(uuid);
      else next.add(uuid);
      return next;
    });
  };

  // Several device stories at once — a range between two clicks, or every
  // story shown.
  const handleSelectDeviceStories = (
    uuids: readonly string[],
    mode: "replace" | "add",
  ): void => {
    setSelectedDeviceUuids((prev) =>
      mode === "replace" ? new Set(uuids) : new Set([...prev, ...uuids]),
    );
  };

  const handleClearDeviceSelection = (): void => {
    setSelectedDeviceUuids(EMPTY_DEVICE_SELECTION);
  };

  // Device-story copy flow. On success, BOTH sides re-read their
  // authoritative truth: the local overview (the new card appears) and
  // the device inventory (the `alreadyImported` stamp flips the chip and
  // the CTA). The device selection is intentionally NOT touched — the
  // story still lives on the device, a copy is not a move; the resilient
  // purge above keeps it across the transient refresh states.
  const deviceImport = useDeviceStoryImport({
    onImported: () => {
      invalidate();
      deviceLibrary.refresh();
    },
  });

  // Mirror of the Rust capability gate: the CTA handler is wired only
  // when the authoritative matrix POSITIVELY allows the copy. Rust stays
  // the authority — this gate only shapes the affordance.
  const canImportDeviceStory =
    canInspect && supportedDeviceOperations?.importStory === true;

  const handleImportDeviceStory = (story: DeviceStoryDto): void => {
    if (!readableDeviceId || deviceMutationInFlight || !canImportDeviceStory)
      return;
    void deviceImport.triggerImport(readableDeviceId, story.uuid);
  };

  // Bulk copy for a MULTI-selection. Same Rust-owned single-copy boundary,
  // driven sequentially; on completion BOTH sides re-read their truth ONCE
  // (like the single flow, batched). The selection is intentionally kept —
  // a copy is not a move, and the copied entries flip to `alreadyImported`
  // on the re-read so they simply leave the "importable" subset.
  const deviceBulkImport = useDeviceBulkImport({
    onCompleted: () => {
      invalidate();
      deviceLibrary.refresh();
    },
  });

  const handleBulkImportDeviceStories = (packUuids: string[]): void => {
    if (!readableDeviceId || deviceMutationInFlight || !canImportDeviceStory)
      return;
    void deviceBulkImport.start(readableDeviceId, packUuids);
  };

  // Delete-from-device flow. On success the device inventory re-reads so the
  // deleted entry disappears; the LOCAL library is untouched (device delete is
  // independent of any local copy). The confirmation dialog is route-owned —
  // a destructive device write is never one-click.
  const refreshAfterDeletion = (): void => {
    device.refresh();
    deviceLibrary.refresh();
    if (deviceFamily === "flam") {
      transferPreview.refreshAfterDeviceWrite();
      if (storyTransfer.state.kind === "verified") storyTransfer.dismiss();
    }
  };
  const deviceDelete = useDeviceStoryDelete({
    onDeleted: refreshAfterDeletion,
    onIncomplete: refreshAfterDeletion,
  });
  const deviceBulkDelete = useDeviceStoryBulkDelete({ onSettled: refreshAfterDeletion });
  const confirmDeleteDeviceTarget = useRef<string | null>(null);
  const [confirmDeleteDeviceStory, setConfirmDeleteDeviceStory] =
    useState<DeviceStoryDto | null>(null);
  const [confirmDeleteDeviceStories, setConfirmDeleteDeviceStories] = useState<
    DeviceStoryDto[] | null
  >(null);

  // Mirror of the Rust capability gate: the delete affordance is wired only
  // when the authoritative matrix POSITIVELY allows `deleteStory` (V3 does —
  // deletion needs no cipher). Rust stays the authority; this only shapes UI.
  const canDeleteDeviceStory =
    canInspect && supportedDeviceOperations?.deleteStory === true;

  // The wheel order: stories can be moved only when the authoritative
  // matrix POSITIVELY allows `reorderStories` (the `.pi` rewrite).
  const reorderableDeviceId =
    effectiveDevice &&
    effectiveDevice.kind === "supported" &&
    effectiveDevice.supportedOperations.reorderStories
      ? effectiveDevice.deviceIdentifier
      : null;
  const deviceReorder = useDeviceStoryReorder({
    onReordered: ({ deviceIdentifier, order }) => {
      // The index was rewritten: the device answers to another identifier,
      // under which it lists the SAME stories in the order just written.
      // Hand that inventory to the read cache, so the list does not blank
      // for the time of a read when the detection delivers the identifier
      // — the read that follows stays the authority.
      if (deviceIdentifier !== null && deviceLibrary.state.kind === "ready") {
        const reordered = inWheelOrder(deviceLibrary.state.stories, order);
        const listed = reordered
          .filter((story) => !story.hidden)
          .map((story) => story.uuid);
        // Only an inventory that IS the order written: one read from another
        // device in the meantime is not what this identifier lists.
        if (
          listed.length === order.length &&
          listed.every((uuid, index) => uuid === order[index])
        ) {
          seedDeviceLibraryCache(deviceIdentifier, reordered);
        }
      }
      device.refresh();
      if (deviceIdentifier !== null && deviceIdentifier === readableDeviceId) {
        deviceLibrary.refresh();
      }
    },
    onFailed: () => {
      // An earlier order of the same burst may have been written: the
      // device says what it lists now.
      device.refresh();
      deviceLibrary.refresh();
    },
  });
  // What the device screen shows: the inventory as read, in the order last
  // asked for while that order is written and the device read again — a
  // moved story never jumps back in between.
  const shownDeviceLibraryState =
    deviceReorder.pendingOrder !== null && deviceLibrary.state.kind === "ready"
      ? {
          ...deviceLibrary.state,
          stories: inWheelOrder(
            deviceLibrary.state.stories,
            deviceReorder.pendingOrder,
          ),
        }
      : deviceLibrary.state;
  // Stop overriding what is read as soon as it can be trusted again: the
  // device lists the order asked for, or it is no longer the device that
  // order was asked of (gone, swapped, its stories changed).
  const acknowledgeDeviceOrder = deviceReorder.acknowledge;
  const pendingDeviceOrder = deviceReorder.pendingOrder;
  const deviceOrderSaving = deviceReorder.status.kind === "saving";
  const deviceLibraryState = deviceLibrary.state;
  useEffect(() => {
    if (pendingDeviceOrder === null || deviceOrderSaving) return;
    if (deviceLibraryState.kind !== "ready") {
      acknowledgeDeviceOrder();
      return;
    }
    const listed = deviceLibraryState.stories
      .filter((story) => !story.hidden)
      .map((story) => story.uuid);
    const sameStories =
      listed.length === pendingDeviceOrder.length &&
      pendingDeviceOrder.every((uuid) => listed.includes(uuid));
    const sameOrder =
      sameStories && listed.every((uuid, i) => uuid === pendingDeviceOrder[i]);
    if (sameOrder || !sameStories) acknowledgeDeviceOrder();
  }, [
    pendingDeviceOrder,
    deviceOrderSaving,
    deviceLibraryState,
    acknowledgeDeviceOrder,
  ]);
  const handleReorderDeviceStories = (orderedVisibleUuids: string[]): void => {
    if (reorderableDeviceId === null || otherDeviceMutationInFlight) return;
    deviceReorder.reorder(reorderableDeviceId, orderedVisibleUuids);
  };

  const handleRequestDeleteDeviceStory = (story: DeviceStoryDto): void => {
    if (!canDeleteDeviceStory || deviceMutationInFlight) return;
    // The confirmation belongs to this device, never a replacement plugged in later.
    confirmDeleteDeviceTarget.current = readableDeviceId;
    setConfirmDeleteDeviceStory(story);
  };

  const handleConfirmDeleteDeviceStory = (): void => {
    const story = confirmDeleteDeviceStory;
    setConfirmDeleteDeviceStory(null);
    if (
      !story ||
      !readableDeviceId ||
      !canDeleteDeviceStory ||
      readableDeviceId !== confirmDeleteDeviceTarget.current ||
      deviceMutationInFlight
    )
      return;
    void deviceDelete.triggerDelete(readableDeviceId, story.uuid);
  };

  const handleRequestDeleteDeviceStories = (stories: DeviceStoryDto[]): void => {
    if (!canDeleteDeviceStory || deviceMutationInFlight || stories.length === 0)
      return;
    // Like a single delete: the confirmation belongs to this device.
    confirmDeleteDeviceTarget.current = readableDeviceId;
    setConfirmDeleteDeviceStories(stories);
  };

  const handleConfirmDeleteDeviceStories = (): void => {
    const stories = confirmDeleteDeviceStories;
    setConfirmDeleteDeviceStories(null);
    if (
      !stories ||
      !readableDeviceId ||
      !canDeleteDeviceStory ||
      readableDeviceId !== confirmDeleteDeviceTarget.current ||
      deviceMutationInFlight
    )
      return;
    void deviceBulkDelete.start(
      readableDeviceId,
      stories.map((story) => ({
        uuid: story.uuid,
        label: deviceStoryLabel(story),
      })),
    );
  };

  // Scope the delete status to the card it belongs to (like the import/title
  // statuses), so selecting another card never shows this one's status.
  const selectedDeviceDeleteState =
    singleDeviceUuid !== null &&
    singleDeviceUuid === deviceDelete.targetPackUuid
      ? deviceDelete.status
      : undefined;

  // Device-story naming flow (Phase B). A purely local write keyed by pack
  // UUID; on success the device inventory re-reads so the new title surfaces
  // from the single Rust-owned resolution (a user title outranks any later
  // recognition). No device capability gates it — it is local, not a device
  // operation — but the inspector only renders for a selected device story.
  const deviceTitle = useDeviceStoryTitle({
    onTitled: () => {
      deviceLibrary.refresh();
    },
  });
  const handleSetDeviceStoryTitle = (
    packUuid: string,
    title: string,
  ): Promise<boolean> => deviceTitle.setTitle(packUuid, title);
  // Scope the naming status to the card it actually belongs to, exactly like
  // the import status (`targetPackUuid`).
  const selectedDeviceTitleState =
    singleDeviceUuid !== null && singleDeviceUuid === deviceTitle.targetPackUuid
      ? deviceTitle.status
      : undefined;

  // The import status belongs to ONE pack — the one the hook actually
  // started a copy for (`targetPackUuid`, set past its re-entrancy
  // guard). Selecting another card shows THAT card's (idle) status,
  // never the previous card's success; re-selecting the copied card
  // surfaces its status again. A second "Copier" clicked while a copy is
  // in flight is swallowed by the hook AND leaves the target untouched,
  // so the status can never follow the wrong card.
  const selectedDeviceImportState =
    singleDeviceUuid !== null &&
    singleDeviceUuid === deviceImport.targetPackUuid
      ? deviceImport.status
      : undefined;

  const transferInFlight =
    storyTransfer.state.kind === "transferring" ||
    devicePackSend.status.kind === "sending" ||
    devicePackBulkSend.status.kind === "sending";
  // Every device operation but the reorder itself: a story may be moved
  // again while an order is being written (the orders queue), never while
  // something else writes the device.
  const otherDeviceMutationInFlight =
    transferInFlight ||
    deviceImport.status.kind === "importing" ||
    deviceBulkImport.status.kind === "running" ||
    deviceDelete.status.kind === "deleting" ||
    deviceBulkDelete.status.kind === "deleting";
  const deviceMutationInFlight =
    otherDeviceMutationInFlight || deviceReorder.status.kind === "saving";
  // A pack archive dropped while the device's screen is in view, in front
  // of a device that receives packs, is bound for the device. The drop
  // relay is told: the overlay of a drag in progress says so, and each
  // drop signal freezes it for the drop it stands for.
  const dropTargetsDevice =
    activeSection === "device" && sendableDeviceId !== null;
  deviceBusyRef.current = deviceMutationInFlight;
  const setDropDeviceTarget = useDropShell((s) => s.setDeviceTarget);
  const dropDeviceTarget = !dropTargetsDevice
    ? null
    : deviceFamily === "flam"
      ? "other"
      : "lunii";
  useEffect(() => {
    setDropDeviceTarget(dropDeviceTarget);
    return () => setDropDeviceTarget(null);
  }, [setDropDeviceTarget, dropDeviceTarget]);

  // The answer to `Ajouter à la Lunii`: the archives that hold a pack are
  // sent, one after the other, as a batch — each one first added to the
  // library, or sent as the file it is. The question steps aside for the
  // transfer details, which follow the batch like any other.
  const handleDeviceDropAnswer = (keepInLibrary: boolean): void => {
    if (deviceDrop.status.kind !== "review") return;
    if (sendableDeviceId === null || deviceMutationInFlight) return;
    const jobs = droppedArchiveSendJobs(
      deviceDrop.status.items,
      keepInLibrary,
      (jobId) => {
        setDroppedBatch((batch) =>
          batch === null ? batch : { added: new Set(batch.added).add(jobId) },
        );
        invalidate();
      },
    );
    deviceDrop.abandon();
    void discardDropRequest().catch(() => {});
    if (jobs.length === 0) return;
    startBatchSend(sendableDeviceId, jobs, true);
  };
  // Leaving the question — the cross, a click outside, Escape — sends
  // nothing: a terminal gesture, which also drops what is left of the
  // drop channel's intent.
  const handleDeviceDropAbandon = (): void => {
    storyImport.invalidateDropSettlements();
    void discardDropRequest().catch(() => {});
    deviceDrop.abandon();
  };
  // Why the stories of the question cannot be sent right now.
  const deviceDropUnavailableReason = droppedArchiveUnavailableReason(
    sendableDeviceId !== null,
    deviceMutationInFlight,
  );

  // A send that settled as a SUCCESS leaves nothing to decide: closing the
  // window that shows it is the reading of it — no result left waiting, no
  // send held back until a second gesture. A failure keeps its own gestures
  // (`Relancer`, `Abandonner`, `Fermer le compte rendu de transfert`), and a
  // send in flight is never touched: closing a window never ends a job.
  const bulkSendSettledWell =
    devicePackBulkSend.status.kind === "done" &&
    devicePackBulkSend.status.failed === 0 &&
    devicePackBulkSend.status.notSent === 0;
  const closeOperationDetails = (): void => {
    if (operationDetails === "transfer") {
      if (storyTransfer.state.kind === "verified") storyTransfer.dismiss();
      if (devicePackSend.status.kind === "sent") devicePackSend.dismissStatus();
      if (bulkSendSettledWell) devicePackBulkSend.dismiss();
    }
    setOperationDetails(null);
  };
  const closeDetails = (): void => {
    // The selection details follow the send of their one story.
    if (
      activeSection !== "device" &&
      (panelTransferView.kind === "sent" ||
        panelTransferView.kind === "upToDate" ||
        panelTransferView.kind === "verified")
    ) {
      handleDismissTransfer();
    }
    setDetailsOpen(false);
  };

  // Operation views follow the hook's original target, independent of selection
  // and of the device currently plugged in. Closing UI never dismisses a job.
  const trackedTransferView =
    storyTransfer.state.kind === "idle"
      ? null
      : mapTransferView(
          storyTransfer.state,
          storyTransfer.state.storyId,
          1,
          deviceState,
          writableDeviceId !== null,
          true,
        );
  const trackedArchiveView =
    devicePackSend.status.kind === "idle"
      ? null
      : mapArchiveSendToTransferView(
          devicePackSend.status,
          devicePackSend.targetStoryId,
          1,
          true,
        );
  const retryTrackedTransfer = (): void => {
    if (
      writableDeviceId &&
      storyTransfer.state.kind !== "idle" &&
      !deviceMutationInFlight
    )
      storyTransfer.send(storyTransfer.state.storyId, writableDeviceId);
  };
  const retryTrackedArchive = (): void => {
    if (
      sendableDeviceId &&
      devicePackSend.targetStoryId &&
      !deviceMutationInFlight
    )
      void devicePackSend.triggerSend(
        sendableDeviceId,
        devicePackSend.targetStoryId,
      );
  };
  const singleCopyAvailability = selectedDeviceStory
    ? getDeviceStoryCopyAvailability({
        story: selectedDeviceStory,
        supportedOperations: supportedDeviceOperations,
        hasImportHandler: canImportDeviceStory,
        status: selectedDeviceImportState,
      })
    : null;
  const copyableDeviceStories = canImportDeviceStory
    ? selectedDeviceStories.filter(
        (story) => story.contentPresent && !story.alreadyImported,
      )
    : [];
  const multipleDeviceSelection = selectedDeviceUuids.size > 1;
  const deviceCopyEnabled = multipleDeviceSelection
    ? copyableDeviceStories.length > 0
    : singleCopyAvailability?.enabled === true;
  const deviceCopyReason = multipleDeviceSelection
    ? !canImportDeviceStory
      ? "L'import n'est pas disponible pour le profil de cet appareil."
      : "Aucune des histoires sélectionnées n'est importable pour le moment."
    : (singleCopyAvailability?.reason ??
      (singleCopyAvailability?.isImported
        ? "Copie indisponible: déjà dans ta bibliothèque"
        : "Sélectionne une histoire disponible sur l'appareil."));
  const copySelectedDeviceStories = (): void => {
    if (deviceMutationInFlight || !deviceCopyEnabled) return;
    if (multipleDeviceSelection)
      handleBulkImportDeviceStories(copyableDeviceStories.map((s) => s.uuid));
    else if (selectedDeviceStory) handleImportDeviceStory(selectedDeviceStory);
  };
  // What "Supprimer" asks for — from the selection bar's button and from
  // the Delete key alike: the confirmation of the screen shown, never a
  // deletion by itself. Both are held back together.
  const deleteSelectionBusy =
    deviceMutationInFlight || deleteState.kind === "deleting";
  const deviceSelectionUndeletable =
    !canDeleteDeviceStory ||
    (multipleDeviceSelection
      ? selectedDeviceStories.length === 0
      : !selectedDeviceStory);
  const requestDeleteLibrarySelection = (): void => {
    if (deleteSelectionBusy) return;
    setConfirmDeleteIds([...presentSelectedIds]);
  };
  const requestDeleteDeviceSelection = (): void => {
    if (deleteSelectionBusy) return;
    // One confirmation for the whole selection, or the single story's own
    // — each refused by its own gate when the device cannot delete now.
    if (multipleDeviceSelection)
      handleRequestDeleteDeviceStories(selectedDeviceStories);
    else if (selectedDeviceStory)
      handleRequestDeleteDeviceStory(selectedDeviceStory);
  };
  const clearCurrentSelection = (): void => {
    // The bar disappears, so return keyboard focus to the collection itself.
    const main = document.querySelector<HTMLElement>(".library-layout__main");
    main?.focus();
    if (activeSection === "device") handleClearDeviceSelection();
    else clearSelection();
  };
  const connectionLabel =
    deviceState === "idle"
      ? (deviceLabel ?? "Appareil connecté")
      : deviceState === "scanning"
        ? "Recherche de l'appareil…"
        : deviceState === "absent"
          ? "Aucun appareil connecté"
          : "Appareil à vérifier";
  const continueWelcome = async (): Promise<void> => {
    const path = currentPathRef.current;
    if ((await onboarding.complete(false)) && currentPathRef.current === path)
      navigate(readableDeviceId ? "/welcome/device" : "/library");
  };
  const finishDiscovery = async (): Promise<void> => {
    const path = currentPathRef.current;
    if ((await onboarding.complete(true)) && currentPathRef.current === path)
      navigate("/library");
  };
  const recoverStories = async (): Promise<void> => {
    if (
      !readableDeviceId ||
      !canImportDeviceStory ||
      deviceLibrary.state.kind !== "ready" ||
      isImportBusy ||
      deviceImport.status.kind === "importing" ||
      deviceBulkImport.status.kind === "running" ||
      transferInFlight
    )
      return;
    const path = currentPathRef.current;
    const identifier = readableDeviceId;
    const packs = deviceLibrary.state.stories
      .filter((story) => story.contentPresent && !story.alreadyImported)
      .map((story) => story.uuid);
    if (
      packs.length === 0 ||
      !(await onboarding.complete(true)) ||
      currentPathRef.current !== path
    )
      return;
    setOnboardingRecovery(true);
    void deviceBulkImport.start(identifier, packs);
    navigate("/library");
  };
  const welcomeScreen = (
    <WelcomeScreen
      deviceState={deviceState}
      deviceFamily={deviceFamily ?? undefined}
      deviceLabel={deviceLabel}
      deviceReason={deviceReason}
      onContinue={() => {
        void continueWelcome();
      }}
      onRetryDetection={device.refresh}
      onRetryPreferences={onboarding.retry}
      onOpenLibrary={() => navigate("/library")}
      busy={onboarding.loading || onboarding.saving}
      error={onboarding.error}
    />
  );
  const discoveryScreen = readableDeviceId ? (
    <DeviceDiscoveryScreen
      state={deviceLibrary.state}
      deviceFamily={deviceFamily ?? undefined}
      deviceLabel={deviceLabel}
      importUnavailableReason={
        canImportDeviceStory
          ? undefined
          : "La copie des histoires de cet appareil n'est pas disponible dans cette version. Tu peux consulter son contenu dans Sur l'appareil."
      }
      onRetry={deviceLibrary.refresh}
      onRetryPreferences={onboarding.retry}
      onOpenLibrary={() => navigate("/library")}
      onRecover={() => {
        void recoverStories();
      }}
      onContinue={() => {
        void finishDiscovery();
      }}
      busy={
        onboarding.loading ||
        onboarding.saving ||
        transferInFlight ||
        isImportBusy ||
        deviceImport.status.kind === "importing" ||
        deviceBulkImport.status.kind === "running"
      }
      error={onboarding.error}
    />
  ) : (
    welcomeScreen
  );

  const openCatalog = (): void => {
    navigate("/settings");
  };

  const center = (
    <>
      {/* Prominent update banner at the TOP of the library, full width —
          rendered ONLY when a newer official version is available (silence
          otherwise). Moved here from the nav foot to be actually noticed. */}
      <UpdateAvailabilitySignal />
      {onboardingRecovery && (
        <RecoveryProgress
          status={deviceBulkImport.status}
          onDismiss={() => {
            deviceBulkImport.dismiss();
            setOnboardingRecovery(false);
          }}
        />
      )}
      {readableDeviceId &&
        onboarding.preferences?.welcomeCompleted &&
        !onboarding.preferences.deviceRecoveryPromptDismissed &&
        !onboardingRecovery && (
          <SurfacePanel
            elevation={0}
            className="library-route__operation-notice"
          >
            <div>
              <strong>Ton appareil est reconnu</strong>
              <p>
                Découvre ses histoires et celles que tu peux récupérer dans ta
                bibliothèque.
              </p>
            </div>
            <Button
              variant="secondary"
              disabled={
                deviceImport.status.kind === "importing" ||
                deviceBulkImport.status.kind === "running"
              }
              onClick={() => navigate("/welcome/device")}
            >
              Découvrir mes histoires
            </Button>
          </SurfacePanel>
        )}
      {/* Persistent status region the calm-limit copies route through
          (`OS Open Contract`): mounted (empty) as long as the center
          column exists so AT reliably announces the copy when it LANDS —
          a live region inserted into the DOM already filled (like the
          visual block below) is not reliably announced; only CHANGES of
          an existing region are (the surfaces' `__live` pattern). */}
      <div
        className="library-route__os-open-live"
        role="status"
        aria-atomic="true"
      >
        {osOpenNotice ?? ""}
      </div>
      {osOpenNotice ? (
        // The VISUAL calm-limit block (`OS Open Contract`) — inline, calm,
        // never a toast, never a modal, never an alert tone. The
        // announcement rides the persistent region above.
        <SurfacePanel elevation={0}>
          <p>{osOpenNotice}</p>
          <Button variant="quiet" onClick={() => setOsOpenNotice(null)}>
            Fermer
          </Button>
        </SurfacePanel>
      ) : null}
      {/* Persistent status region of the DROP calm-limit copies
          (`Drop Intent Contract`) — its own region, mounted empty for the
          same AT-announcement reason as the OS-open one above. */}
      <div
        className="library-route__drop-live"
        role="status"
        aria-atomic="true"
      >
        {dropNotice ?? ""}
      </div>
      {dropNotice ? (
        <SurfacePanel elevation={0}>
          <p>{dropNotice}</p>
          <Button variant="quiet" onClick={() => setDropNotice(null)}>
            Fermer
          </Button>
        </SurfacePanel>
      ) : null}
      <ImportArtifactSurface
        status={storyImport.status}
        onAccept={storyImport.acceptRecognized}
        onAbandon={handleImportAbandon}
        onRetry={handleImportRetry}
        onDismiss={handleImportDismiss}
      />
      <CreateFromFolderSurface
        status={structuredCreation.status}
        onAccept={structuredCreation.acceptCreation}
        onAbandon={handleFolderAbandon}
        onRetry={handleFolderRetry}
        onDismiss={handleFolderDismiss}
      />
      <CreateFromArchiveSurface
        status={archiveCreation.status}
        onAccept={() => {
          void archiveCreation.acceptCreation();
        }}
        onAbandon={handleArchiveAbandon}
        onRetry={handleArchiveRetry}
        onDismiss={handleArchiveDismiss}
      />
      <CreateFromArchivesSurface
        status={archiveBatch.status}
        onAccept={() => {
          void archiveBatch.acceptCreation();
        }}
        onAbandon={handleArchiveBatchAbandon}
        onStop={archiveBatch.requestStop}
        onDismiss={handleArchiveBatchDismiss}
      />
      <CreateFromRssSurface
        open={isRssCreationOpen}
        status={rssCreation.status}
        onFetch={(url) => {
          void rssCreation.fetchPreview(url);
        }}
        onToggleItem={rssCreation.toggleItem}
        onSelectAll={rssCreation.selectAll}
        onSelectNone={rssCreation.selectNone}
        onAccept={() => {
          void rssCreation.acceptCreation();
        }}
        onAbandon={handleRssAbandon}
        onDismiss={handleRssDismiss}
      />
      <CreateFromWebSurface
        initialUrl={webCreationInitialUrl}
        open={isWebCreationOpen}
        status={webCreation.status}
        onFetch={(url) => {
          void webCreation.fetchPreview(url);
        }}
        onAccept={() => {
          void webCreation.acceptCreation();
        }}
        onAbandon={handleWebAbandon}
        onDismiss={handleWebDismiss}
      />
      <StoryArchiveExportSurface
        status={archiveExport.status}
        onRetry={() => {
          void archiveExport.retryExport();
        }}
        onDismiss={archiveExport.dismissStatus}
      />
      {(trackedTransferView ||
        trackedArchiveView ||
        devicePackBulkSend.status.kind !== "idle") && (
        <SurfacePanel elevation={0} className="library-route__operation-notice">
          <div role="status">
            {devicePackBulkSend.status.kind === "sending" ? (
              // The batch: one line for all of it; the detail is one
              // click away, with the way to stop it.
              `Envoi en cours… ${devicePackBulkSend.status.done} / ${devicePackBulkSend.status.total}`
            ) : transferInFlight ? (
              <TransferStatus
                view={
                  storyTransfer.state.kind === "transferring"
                    ? trackedTransferView!
                    : trackedArchiveView!
                }
              />
            ) : (
              "Résultat du transfert disponible"
            )}
          </div>
          <Button
            variant="quiet"
            onClick={() => setOperationDetails("transfer")}
          >
            Voir le transfert
          </Button>
        </SurfacePanel>
      )}
      {(deviceImport.status.kind !== "idle" ||
        (!onboardingRecovery && deviceBulkImport.status.kind !== "idle")) && (
        <SurfacePanel elevation={0} className="library-route__operation-notice">
          <p role="status">
            {deviceImport.status.kind === "importing" ||
            deviceBulkImport.status.kind === "running"
              ? "Copie depuis l'appareil en cours"
              : "Résultat de la copie depuis l'appareil disponible"}
          </p>
          <Button variant="quiet" onClick={() => setOperationDetails("copy")}>
            Voir la copie
          </Button>
        </SurfacePanel>
      )}
      {deleteState.kind === "failed" && (
        <p role="alert">{deleteState.message}</p>
      )}
      {deviceDelete.status.kind === "deleting" && (
        <p role="status">Suppression de l'appareil en cours…</p>
      )}
      {deviceBulkDelete.status.kind !== "idle" && (
        <SurfacePanel elevation={0}>
          <DeviceStoryBulkDeleteStatusPanel
            status={deviceBulkDelete.status}
            onDismiss={deviceBulkDelete.dismiss}
          />
        </SurfacePanel>
      )}
      {deviceDelete.status.kind === "failed" && (
        <SurfacePanel elevation={0}>
          <div role="alert">
            <p>{deviceDelete.status.error.message}</p>
            <p>{deviceDelete.status.error.userAction}</p>
          </div>
          <Button variant="quiet" onClick={deviceDelete.dismissStatus}>
            Fermer l'erreur de suppression
          </Button>
        </SurfacePanel>
      )}
      <Outlet
        context={{
          library: renderCenter(
            state,
            retry,
            presentSelectedIds,
            selectStory,
            handleOpenStory,
            query,
            sort,
            setQuery,
            setSort,
            resetFilters,
            () => handleCreateStoryRequest(),
            preparationBadges,
            onDeviceStoryIds,
            deviceStampLabel,
            () => handleCreateStoryRequest("import"),
            isImportBusy ||
              isCreateFromFolderBusy ||
              isCreateFromArchiveBusy ||
              isRssCreationActive ||
              isWebCreationActive,
            handleStoryContextMenu,
            collectionView,
            setCollectionView,
            "library",
            openCatalog,
            () => handleCreateStoryRequest("import"),
            selectStories,
            clearSelection,
            requestDeleteLibrarySelection,
          ),
          drafts: renderCenter(
            state.kind === "ready"
              ? {
                  ...state,
                  overview: {
                    ...state.overview,
                    stories: state.overview.stories.filter(isCreatedStory),
                  },
                }
              : state,
            retry,
            presentSelectedIds,
            selectStory,
            handleOpenStory,
            query,
            sort,
            setQuery,
            setSort,
            resetFilters,
            () => handleCreateStoryRequest(),
            preparationBadges,
            onDeviceStoryIds,
            deviceStampLabel,
            () => handleCreateStoryRequest("import"),
            isImportBusy ||
              isCreateFromFolderBusy ||
              isCreateFromArchiveBusy ||
              isRssCreationActive ||
              isWebCreationActive,
            handleStoryContextMenu,
            collectionView,
            setCollectionView,
            "drafts",
            openCatalog,
            () => handleCreateStoryRequest("import"),
            selectStories,
            clearSelection,
            requestDeleteLibrarySelection,
          ),
          device: (
            <DeviceScreen
              deviceState={deviceState}
              deviceLabel={deviceLabel}
              deviceReason={deviceReason}
              onRetryDetection={device.refresh}
              onConsultSupportProfile={openSupportProfile}
              dropHint={
                sendableDeviceId !== null
                  ? deviceDropHint(deviceFamily)
                  : deviceFamily === "flam" && writableDeviceId
                    ? "Tu peux restaurer les histoires copiées depuis ce FLAM dans Ma bibliothèque. La copie par USB peut prendre plusieurs minutes. Les fichiers ZIP ne sont pas compatibles."
                    : undefined
              }
              collectionProps={{
                state: shownDeviceLibraryState,
                query: deviceQuery,
                onQueryChange: setDeviceQuery,
                view: deviceView,
                onViewChange: setDeviceView,
                isRefreshing: deviceLibrary.isRefreshing,
                deviceLabel,
                selectedUuids: canInspect
                  ? selectedDeviceUuids
                  : EMPTY_DEVICE_SELECTION,
                onSelectStory: canInspect ? handleSelectDeviceStory : undefined,
                onSelectStories: canInspect
                  ? handleSelectDeviceStories
                  : undefined,
                onClearSelection: canInspect
                  ? handleClearDeviceSelection
                  : undefined,
                // The key exists where the device's profile deletes
                // stories: without it, nothing says so either.
                onDeleteSelection:
                  canInspect && canDeleteDeviceStory
                    ? requestDeleteDeviceSelection
                    : undefined,
                onRetry: deviceLibrary.refresh,
                onReorder:
                  reorderableDeviceId !== null
                    ? handleReorderDeviceStories
                    : undefined,
                reorderLocked: otherDeviceMutationInFlight,
                reorderSaving: deviceReorder.status.kind === "saving",
                moveError:
                  deviceReorder.status.kind === "failed"
                    ? deviceReorder.status.error
                    : null,
                onDismissMoveError: deviceReorder.dismissStatus,
              }}
            />
          ),
        }}
      />
    </>
  );

  return (
    <>
      {/* Fills the post-drop gap: while a big dropped pack is being analyzed
          (recognition review), signal that work is happening (the decorative
          hover overlay is already gone by then). */}
      <DropAnalyzingOverlay active={storyImport.isDropSettling} />
      {isOnboardingScreen ? (
        <Outlet
          context={{ welcome: welcomeScreen, discovery: discoveryScreen }}
        />
      ) : (
        <LibraryLayout
          mainLabel={
            activeSection === "device"
              ? "Histoires sur l'appareil"
              : isDraftsScreen
                ? "Mes brouillons"
                : "Collection d'histoires"
          }
          leftNav={
            <>
              <LibraryFiltersNav />
              <div className="library-route__nav-footer">
                <button
                  className="library-filters-nav__entry"
                  type="button"
                  onClick={openSupportProfile}
                >
                  <Icon name="settings" />
                  Aide et réglages
                </button>
                <button
                  type="button"
                  className="library-route__device-status"
                  aria-label="Détails de l'appareil"
                  aria-haspopup="dialog"
                  onClick={() => setDetailsOpen(true)}
                >
                  <span className="library-route__device-icon">
                    <Icon name="device" size={26} />
                  </span>
                  <span>
                    <strong>
                      {deviceFamily === "flam" ? "Mon FLAM" : "Ma Lunii"}
                    </strong>
                    <span className="library-route__connection">
                      <i data-connected={deviceState === "idle"} />
                      {connectionLabel}
                    </span>
                  </span>
                  <Icon name="chevron-down" size={16} />
                </button>
                <span className="library-route__local-note">
                  <Icon name="leaf" size={14} />
                  Tes histoires restent sur ton ordinateur.
                </span>
              </div>
            </>
          }
          center={center}
          bottomBar={
            (activeSection === "device"
              ? selectedDeviceUuids.size
              : presentSelectedIds.size) > 0 ? (
              <SelectionActionBar
                selectedCount={
                  activeSection === "device"
                    ? selectedDeviceUuids.size
                    : presentSelectedIds.size
                }
                primaryAction={
                  activeSection === "device"
                    ? {
                        label: multipleDeviceSelection
                          ? `Copier ${copyableDeviceStories.length} histoires`
                          : "Copier dans ma bibliothèque",
                        icon: "download",
                        onClick: copySelectedDeviceStories,
                        disabled: deviceMutationInFlight || !deviceCopyEnabled,
                        disabledReason: deviceMutationInFlight
                          ? "Opération en cours…"
                          : deviceCopyReason,
                      }
                    : bulkSendGate !== null
                      ? {
                          // Several stories selected: the batch says how
                          // many it will send, like the bulk copy does.
                          label:
                            bulkSendGate.kind === "ready"
                              ? bulkSendLabel(
                                  bulkSendGate.stories.length,
                                  deviceFamily,
                                )
                              : deviceFamily === "flam"
                                ? "Restaurer sur le FLAM"
                                : "Ajouter à la Lunii",
                          onClick: handleSendSelected,
                          disabled:
                            deviceMutationInFlight ||
                            bulkSendGate.kind !== "ready",
                          disabledReason: deviceMutationInFlight
                            ? "Opération en cours…"
                            : bulkSendGate.kind === "unavailable"
                              ? bulkSendGate.reason
                              : undefined,
                        }
                      : {
                          label:
                            deviceFamily === "flam"
                              ? "Restaurer sur le FLAM"
                              : "Ajouter à la Lunii",
                          onClick: handleSendSelected,
                          disabled:
                            deviceMutationInFlight ||
                            transferView.kind !== "ready",
                          disabledReason: deviceMutationInFlight
                            ? "Opération en cours…"
                            : transferView.kind === "unavailable"
                              ? transferView.reason
                              : "Consulte le résultat du transfert dans Détails.",
                        }
                }
                onDetails={() => setDetailsOpen(true)}
                onDelete={
                  activeSection === "device"
                    ? requestDeleteDeviceSelection
                    : requestDeleteLibrarySelection
                }
                deleteLabel={
                  activeSection === "device"
                    ? multipleDeviceSelection
                      ? `Supprimer ${selectedDeviceStories.length} histoires de l'appareil`
                      : "Supprimer de l'appareil"
                    : "Supprimer la sélection"
                }
                deleteDisabled={
                  deleteSelectionBusy ||
                  (activeSection === "device" && deviceSelectionUndeletable)
                }
                deleteDisabledReason={
                  deleteSelectionBusy
                    ? "Opération en cours…"
                    : "Suppression indisponible pour le profil de cet appareil."
                }
                onClearSelection={clearCurrentSelection}
                progress={
                  activeSection !== "device" &&
                  bulkSendGate?.kind === "ready" ? (
                    bulkSendNote(
                      selectedCards.length -
                        bulkSendGate.stories.length -
                        bulkSendGate.upToDate,
                      bulkSendGate.stories.filter((s) =>
                        onDeviceStoryIds.has(s.id),
                      ).length,
                      bulkSendGate.upToDate,
                      deviceFamily,
                    )
                  ) : activeSection !== "device" &&
                    bulkSendGate === null &&
                    !deviceMutationInFlight &&
                    transferView.kind === "ready" &&
                    singleSelectedStoryId !== null &&
                    onDeviceStoryIds.has(singleSelectedStoryId) ? (
                    // ONE story, already on the device, that nothing vouches
                    // for: its send is offered, and the bar says what it
                    // will do — compare, and write only what differs.
                    <p>{sendReplaceNote(deviceFamily)}</p>
                  ) : activeSection === "device" &&
                  multipleDeviceSelection &&
                  canImportDeviceStory && (
                    <p>
                      {
                        selectedDeviceStories.filter((s) => s.alreadyImported)
                          .length
                      }{" "}
                      déjà dans ta bibliothèque ·{" "}
                      {
                        selectedDeviceStories.filter((s) => !s.contentPresent)
                          .length
                      }{" "}
                      au contenu incomplet
                    </p>
                  )
                }
              />
            ) : undefined
          }
        />
      )}
      {detailsOpen && (
        <Dialog
          open
          title="Détails de la sélection"
          closeLabel="Fermer les détails"
          onClose={closeDetails}
        >
          {/* 2+ device stories selected → the bulk-import surface replaces
                the single-story inspector; 0 or 1 → the inspector as before
                (its own placeholder covers the empty case). */}
          {activeSection === "device" ? (
            canInspect && selectedDeviceStories.length >= 2 ? (
              <DeviceBulkImportPanel
                actionsDisabled={deviceMutationInFlight}
                stories={selectedDeviceStories}
                canImport={canImportDeviceStory}
                status={deviceBulkImport.status}
                onImport={handleBulkImportDeviceStories}
                onClearSelection={handleClearDeviceSelection}
                onDismissStatus={deviceBulkImport.dismiss}
                onConsultSupportProfile={openSupportProfile}
              />
            ) : (
              <DeviceStoryInspector
                actionsDisabled={deviceMutationInFlight}
                story={selectedDeviceStory}
                supportedOperations={supportedDeviceOperations}
                importState={selectedDeviceImportState}
                onImport={
                  canImportDeviceStory ? handleImportDeviceStory : undefined
                }
                onRetryImport={() => {
                  if (!deviceMutationInFlight) void deviceImport.retryImport();
                }}
                onDismissImportStatus={deviceImport.dismissStatus}
                onConsultSupportProfile={openSupportProfile}
                onSetTitle={handleSetDeviceStoryTitle}
                titleState={selectedDeviceTitleState}
                onDismissTitleError={deviceTitle.reset}
                onDelete={
                  canDeleteDeviceStory
                    ? handleRequestDeleteDeviceStory
                    : undefined
                }
                deleteState={selectedDeviceDeleteState}
                onDismissDeleteStatus={deviceDelete.dismissStatus}
              />
            )
          ) : null}
          {activeSection !== "device" ? (
            <LuniiDecisionPanel
              actionsDisabled={deviceMutationInFlight}
              deviceState={deviceState}
              deviceLabel={deviceLabel}
              deviceReason={deviceReason}
              supportedOperations={supportedOperations}
              deviceFamily={deviceFamily}
              selectedCount={presentSelectedIds.size}
              comparison={transferComparison}
              onRetryComparison={transferPreview.refresh}
              validation={validationView}
              onRetryValidation={storyValidation.refresh}
              transfer={panelTransferView}
              onSend={handleSendSelected}
              onRetryTransfer={canRetrySend ? handleSendSelected : undefined}
              onDismissTransfer={handleDismissTransfer}
              onEdit={handleEditSelected}
              onDeleteSelected={() => {
                void handleDeleteSelected();
              }}
              isDeletingSelection={deleteState.kind === "deleting"}
              deleteSelectionError={
                deleteState.kind === "failed" ? deleteState.message : null
              }
              onRefreshDevice={device.refresh}
              onConsultSupportProfile={openSupportProfile}
            />
          ) : null}
        </Dialog>
      )}
      {operationDetails && (
        <Dialog
          open
          title={
            operationDetails === "transfer"
              ? "Détails du transfert"
              : "Détails de la copie"
          }
          closeLabel="Fermer les détails"
          onClose={closeOperationDetails}
        >
          {operationDetails === "transfer" ? (
            <>
              {trackedTransferView && (
                <>
                  <TransferStatus
                    actionsDisabled={deviceMutationInFlight}
                    view={trackedTransferView}
                    deviceFamily={deviceFamily}
                    onRetryTransfer={
                      writableDeviceId ? retryTrackedTransfer : undefined
                    }
                    onDismissTransfer={storyTransfer.dismiss}
                  />
                  {/* A success is read by closing the window; a transport
                      failure is dismissed by its own gesture. */}
                  {trackedTransferView.kind === "error" && (
                    <Button variant="quiet" onClick={storyTransfer.dismiss}>
                      Fermer le compte rendu de transfert
                    </Button>
                  )}
                </>
              )}
              {trackedArchiveView && (
                <TransferStatus
                  actionsDisabled={deviceMutationInFlight}
                  view={trackedArchiveView}
                  deviceFamily={deviceFamily}
                  onRetryTransfer={
                    sendableDeviceId ? retryTrackedArchive : undefined
                  }
                  onDismissTransfer={
                    trackedArchiveView.kind === "sent" ||
                    trackedArchiveView.kind === "upToDate"
                      ? undefined
                      : devicePackSend.dismissStatus
                  }
                />
              )}
              <DevicePackBulkSendStatusPanel
                status={devicePackBulkSend.status}
                deviceFamily={deviceFamily}
                onStop={devicePackBulkSend.requestStop}
                onDismiss={
                  bulkSendSettledWell ? undefined : devicePackBulkSend.dismiss
                }
                note={
                  droppedBatch !== null &&
                  devicePackBulkSend.status.kind === "done"
                    ? droppedArchiveOutcomeNote(
                        devicePackBulkSend.status.results,
                        droppedBatch.added,
                      )
                    : undefined
                }
              />
              {!trackedTransferView &&
                !trackedArchiveView &&
                devicePackBulkSend.status.kind === "idle" && (
                  <p>Aucun transfert en cours.</p>
                )}
            </>
          ) : (
            <>
              <DeviceImportStatusSurface
                actionsDisabled={deviceMutationInFlight}
                status={deviceImport.status}
                onRetry={() => {
                  if (!deviceMutationInFlight) void deviceImport.retryImport();
                }}
                onDismiss={deviceImport.dismissStatus}
                onConsultSupportProfile={openSupportProfile}
              />
              <RecoveryProgress
                status={deviceBulkImport.status}
                onDismiss={deviceBulkImport.dismiss}
              />
            </>
          )}
        </Dialog>
      )}
      <CreateStoryDialog
        initialStep={createInitialStep}
        onImportArtifactRequest={storyImport.pickAndAnalyze}
        isImportArtifactUnavailable={
          isImportBusy ||
          isCreateFromFolderBusy ||
          isCreateFromArchiveBusy ||
          isRssCreationActive ||
          isWebCreationActive
        }
        open={isCreateOpen}
        onClose={() => setIsCreateOpen(false)}
        onCreated={handleCreated}
        onCreateFromFolderRequest={() => {
          void structuredCreation.pickAndAnalyze();
        }}
        isCreateFromFolderUnavailable={
          isImportBusy ||
          isCreateFromFolderBusy ||
          isCreateFromArchiveBusy ||
          isRssCreationActive ||
          isWebCreationActive
        }
        onCreateFromArchiveRequest={() => {
          void handlePickArchives();
        }}
        isCreateFromArchiveUnavailable={
          isImportBusy ||
          isCreateFromFolderBusy ||
          isCreateFromArchiveBusy ||
          isRssCreationActive ||
          isWebCreationActive
        }
        onCreateFromRssRequest={() => {
          setIsRssCreationOpen(true);
        }}
        isCreateFromRssUnavailable={
          isImportBusy ||
          isCreateFromFolderBusy ||
          isCreateFromArchiveBusy ||
          isRssCreationActive ||
          isWebCreationActive
        }
        onCreateFromWebRequest={(url) => {
          // The wizard has collected the address without network access. The
          // explicit fetch gesture now hands it to the existing preview flow.
          setWebCreationInitialUrl(url);
          setIsWebCreationOpen(true);
          void webCreation.fetchPreview(url);
        }}
        isCreateFromWebUnavailable={
          isImportBusy ||
          isCreateFromFolderBusy ||
          isCreateFromArchiveBusy ||
          isRssCreationActive ||
          isWebCreationActive
        }
        isSubmitUnavailable={
          storyImport.isOsOpenSettling || storyImport.isDropSettling
        }
        onSubmittingChange={setIsCreateSubmitting}
        contentSourcePolicy={contentSourcePolicy}
      />
      {storyMenu !== null ? (
        <ContextMenu
          x={storyMenu.x}
          y={storyMenu.y}
          ariaLabel={`Actions pour ${
            overview?.stories.find((s) => s.id === storyMenu.id)?.title ??
            "l'histoire"
          }`}
          onClose={() => setStoryMenu(null)}
          items={[
            {
              label: "Éditer",
              onSelect: () => handleOpenStory(storyMenu.id),
            },
            {
              // The story as a ready-to-use archive, to share with another
              // Rustory or another pack tool. Rust decides whether THIS
              // story can become one and says why not; one export at a
              // time, so the row waits while another is in flight.
              label: "Exporter en archive",
              disabled: archiveExport.isExporting,
              onSelect: () => {
                const title =
                  overview?.stories.find((s) => s.id === storyMenu.id)
                    ?.title ?? "";
                void archiveExport.triggerExport(storyMenu.id, title);
              },
            },
            {
              label: "Supprimer",
              danger: true,
              onSelect: () => setConfirmDeleteIds([storyMenu.id]),
            },
          ]}
        />
      ) : null}
      {confirmDeleteIds !== null ? (
        <Dialog
          open
          onClose={() => setConfirmDeleteIds(null)}
          title={
            confirmDeleteIds.length > 1
              ? `Supprimer ${confirmDeleteIds.length} histoires ?`
              : "Supprimer l'histoire ?"
          }
          initialFocusRef={confirmDeleteButtonRef}
          ariaDescribedBy={confirmDeleteId}
        >
          <p id={confirmDeleteId}>
            {confirmDeleteIds.length === 1
              ? `« ${
                  overview?.stories.find((s) => s.id === confirmDeleteIds[0])
                    ?.title ?? "Cette histoire"
                } » sera définitivement supprimée de la bibliothèque, avec ses brouillons, médias et mémoires de transfert associés.`
              : `Ces ${confirmDeleteIds.length} histoires seront définitivement supprimées de la bibliothèque, avec leurs brouillons, médias et mémoires de transfert associés.`}
          </p>
          <div className="library-route__confirm-actions">
            <Button
              variant="primary"
              buttonRef={confirmDeleteButtonRef}
              onClick={() => {
                const ids = confirmDeleteIds;
                setConfirmDeleteIds(null);
                void deleteIds(ids);
              }}
            >
              Confirmer la suppression
            </Button>
            <Button variant="quiet" onClick={() => setConfirmDeleteIds(null)}>
              Annuler
            </Button>
          </div>
        </Dialog>
      ) : null}
      {confirmDeleteDeviceStory !== null ? (
        <Dialog
          open
          onClose={() => setConfirmDeleteDeviceStory(null)}
          title="Supprimer de l'appareil ?"
          initialFocusRef={confirmDeleteDeviceButtonRef}
          ariaDescribedBy={confirmDeleteDeviceId}
        >
          <p id={confirmDeleteDeviceId}>
            {`« ${
              confirmDeleteDeviceStory.title ?? "Cette histoire"
            } » sera retirée de l'appareil : son entrée est délistée et son contenu supprimé du support. Cette action est définitive et ne touche pas ta bibliothèque locale.`}
          </p>
          <div className="library-route__confirm-actions">
            <Button
              variant="destructive"
              buttonRef={confirmDeleteDeviceButtonRef}
              disabled={
                deviceMutationInFlight ||
                !canDeleteDeviceStory ||
                readableDeviceId !== confirmDeleteDeviceTarget.current
              }
              onClick={handleConfirmDeleteDeviceStory}
            >
              Supprimer de l'appareil
            </Button>
            <Button
              variant="quiet"
              onClick={() => setConfirmDeleteDeviceStory(null)}
            >
              Annuler
            </Button>
          </div>
        </Dialog>
      ) : null}
      {deviceDrop.status.kind === "analyzing" ||
      deviceDrop.status.kind === "review" ? (
        <SendDroppedArchivesDialog
          status={deviceDrop.status}
          deviceFamily={deviceFamily}
          unavailableReason={deviceDropUnavailableReason}
          onAnswer={handleDeviceDropAnswer}
          onAbandon={handleDeviceDropAbandon}
        />
      ) : null}
      {confirmDeleteDeviceStories !== null ? (
        <Dialog
          open
          onClose={() => setConfirmDeleteDeviceStories(null)}
          title={`Supprimer ${confirmDeleteDeviceStories.length} histoires de l'appareil ?`}
          initialFocusRef={confirmDeleteDeviceStoriesButtonRef}
          ariaDescribedBy={confirmDeleteDeviceStoriesId}
        >
          <p id={confirmDeleteDeviceStoriesId}>
            {`Ces ${confirmDeleteDeviceStories.length} histoires seront retirées de l'appareil : leurs entrées sont délistées et leur contenu supprimé du support. Cette action est définitive et ne touche pas ta bibliothèque locale.`}
          </p>
          <ul className="library-route__confirm-list">
            {confirmDeleteDeviceStories.map((story) => (
              <li key={story.uuid}>{deviceStoryLabel(story)}</li>
            ))}
          </ul>
          <div className="library-route__confirm-actions">
            <Button
              variant="destructive"
              buttonRef={confirmDeleteDeviceStoriesButtonRef}
              disabled={
                deviceMutationInFlight ||
                !canDeleteDeviceStory ||
                readableDeviceId !== confirmDeleteDeviceTarget.current
              }
              onClick={handleConfirmDeleteDeviceStories}
            >
              {`Supprimer ${confirmDeleteDeviceStories.length} histoires de l'appareil`}
            </Button>
            <Button
              variant="quiet"
              onClick={() => setConfirmDeleteDeviceStories(null)}
            >
              Annuler
            </Button>
          </div>
        </Dialog>
      ) : null}
    </>
  );
}

/** The device's stories with the VISIBLE ones in `order` (the wheel order
 *  asked for); a hidden story keeps the slot it had. The inventory comes
 *  back untouched when `order` is not exactly its visible stories — an order
 *  asked of another device, or of a device whose stories changed since. */
function inWheelOrder(
  stories: readonly DeviceStoryDto[],
  order: readonly string[],
): DeviceStoryDto[] {
  const visible = stories.filter((story) => !story.hidden);
  const byUuid = new Map(visible.map((story) => [story.uuid, story]));
  if (
    visible.length !== order.length ||
    byUuid.size !== order.length ||
    !order.every((uuid) => byUuid.has(uuid))
  ) {
    return [...stories];
  }
  let next = 0;
  return stories.map((story) =>
    story.hidden ? story : (byUuid.get(order[next++] as string) as DeviceStoryDto),
  );
}

/** The name the device screen gives a device story where a list must tell
 *  entries apart: its title, or — unrecognized — its short identifier. */
function deviceStoryLabel(story: DeviceStoryDto): string {
  return story.title ?? `Histoire non reconnue, identifiant ${story.shortId}`;
}

type LibraryState = ReturnType<typeof useLibraryOverview>["state"];

interface DevicePanelMapping {
  deviceState: LuniiDeviceState;
  deviceLabel?: string;
  deviceReason?: string;
  /** Authoritative per-profile operation matrix surfaced to the panel
   *  so the user sees, in the device area, which capabilities the
   *  detected Lunii actually exposes (AC1 — "affiche le profil
   *  détecté et les opérations officiellement supportées"). */
  supportedOperations?: SupportedOperationsDto;
  /** Family of the detected supported device — drives only the
   *  family-correct transfer capability label in the panel. */
  deviceFamily?: SupportedFamilyDto;
}

/**
 * Pure mapper from the `useConnectedLunii` state to the props
 * `LuniiDecisionPanel` expects. Pure so it stays testable in isolation
 * — the route owns no behavior beyond passing the props through.
 *
 * `isRefreshing` lets the route surface a transient `scanning` state
 * even when a cached snapshot is rendered behind it: the UX rule is
 * "show that detection is in flight even if the previous result is
 * still visible".
 */
export function mapDeviceForPanel(
  state: ReturnType<typeof useConnectedLunii>["state"],
  isRefreshing: boolean,
): DevicePanelMapping {
  if (state.kind === "loading") {
    return { deviceState: "scanning" };
  }
  if (state.kind === "error") {
    return {
      deviceState: "error",
      deviceReason:
        state.error.userAction ??
        "Détection indisponible: vérifie que la Lunii est branchée et réessaie.",
    };
  }
  if (isRefreshing) {
    return { deviceState: "scanning" };
  }
  return mapDeviceDtoForPanel(state.device);
}

/**
 * Pure mapper from the `useTransferPreview` state to the `comparison` prop
 * `LuniiDecisionPanel` expects. Pure so it stays testable in isolation. Only
 * reached when a single story is selected against a readable device; `idle`
 * therefore means the live re-read folded away (`noDevice` / `unsupported`)
 * — surfaced as the sober `no-device` hint, never an error.
 */
export function mapTransferPreviewToComparison(
  state: ReturnType<typeof useTransferPreview>["state"],
): TransferComparisonView {
  switch (state.kind) {
    case "idle":
      return { kind: "none", reason: "no-device" };
    case "loading":
      return { kind: "loading" };
    case "ready":
      return {
        kind: "ready",
        onDevice: state.onDevice,
        unchangedCount: state.unchangedCount,
      };
    case "error":
      return { kind: "error", error: state.error };
  }
}

/**
 * Pure mapper from the `useStoryValidation` state to the `validation` prop
 * `LuniiDecisionPanel` expects. Pure so it stays testable in isolation. Only
 * reached when a single story is selected against a readable device; `idle`
 * therefore means the live re-read folded away — surfaced as the sober `none`
 * state, never an error.
 */
export function mapStoryValidationToView(
  state: ReturnType<typeof useStoryValidation>["state"],
): StoryValidationView {
  switch (state.kind) {
    case "idle":
      return { kind: "none" };
    case "loading":
      return { kind: "loading" };
    case "ready":
      return {
        kind: "ready",
        verdict: state.verdict,
        blockers: state.blockers,
      };
    case "error":
      return { kind: "error", error: state.error };
  }
}

/**
 * Pure mapper from the `useStoryTransfer` state (+ the send-gate context) to the
 * `transfer` prop `LuniiDecisionPanel` expects. Pure so it stays testable in
 * isolation. FAIL-CLOSED: the `Envoyer vers la Lunii` CTA is `ready` ONLY for a
 * single selection + a write-authorized device (V1/V2) + a transferable story
 * (owns a device-format pack); every other case is a standardized "Envoi
 * indisponible: …" reason. The write job prepares internally. An active /
 * terminal transfer is shown ONLY for the story it targets (so it stays
 * consultable while that story is selected; the card badge keeps the other story
 * flagged). The success terminal `verified` (`transférée et vérifiée`) appears
 * only after the verify proof; `partial` / the verify `failed` verdict are honest
 * non-successes.
 *
 * A native story (no device-format pack) is detected BEFORE click via the
 * prepared state's `transferable` flag and disables the CTA with its own reason.
 * A stale descriptor (the prepared device has since changed) still cannot be told
 * apart client-side, so it is enforced by the BACKEND as a `retryable` terminal
 * (cause `deviceChanged`), surfaced in-context.
 */
/**
 * Map the V3 archive-send status (+ selection gating) into the SAME
 * `TransferView` the round-trip uses, so the single "Envoyer vers la Lunii"
 * CTA renders both backends uniformly. The status is assumed already SCOPED to
 * the selected story by the caller. A settled/in-flight send takes precedence
 * over gating (its terminal stays visible for the selected story); otherwise
 * the gate decides `ready` vs a standardized `unavailable` reason. The success
 * is `sent` (NOT `verified`): the V3 write is not re-read.
 */
export function mapArchiveSendToTransferView(
  status: DevicePackSendStatus,
  selectedStoryId: string | null,
  selectionCount: number,
  sendable: boolean,
  sendBlocker?: SendBlocker,
  /** The device already holds the selected story as it is now (Rust's
   *  `upToDate` stamp): there is nothing to send. */
  upToDate = false,
  family?: SupportedFamilyDto | null,
): TransferView {
  switch (status.kind) {
    case "sending":
      // The send streams an integer percent (0..99) over a channel as the pack
      // is normalized then written; convert to the fraction the bar expects.
      // `null` before the first tick keeps the bar honestly indeterminate.
      // The bar says `Envoi en cours…` only once Rust writes to the device:
      // until then the pack is being prepared, then compared with what the
      // device holds, and a story found there is never "sent".
      return {
        kind: "transferring",
        progress: status.progress == null ? null : status.progress / 100,
        phase:
          status.phase === "writing"
            ? "transfer"
            : status.phase === "comparing"
              ? "compare"
              : "prepare",
      };
    case "sent":
      // Rust settled the send without a write: the device already held
      // this exact story.
      if (status.alreadyUpToDate) return { kind: "upToDate" };
      return {
        kind: "sent",
        imageCount: status.imageCount,
        audioCount: status.audioCount,
      };
    case "failed":
      return { kind: "error", error: status.error };
    case "idle":
      break;
  }
  if (selectionCount === 0) {
    return {
      kind: "unavailable",
      reason: "Envoi indisponible: aucune histoire sélectionnée",
    };
  }
  if (selectionCount > 1) {
    return {
      kind: "unavailable",
      reason: "Envoi indisponible: sélection multiple",
    };
  }
  if (selectedStoryId === null || !sendable) {
    return { kind: "unavailable", reason: sendBlockerReason(sendBlocker) };
  }
  if (upToDate) {
    return { kind: "unavailable", reason: sendNeedlessReason(family) };
  }
  return { kind: "ready" };
}

/** The pre-click reason for a story the device already holds as it is: a
 *  send would write nothing new. `Envoi inutile`, not `indisponible` — the
 *  device could take it, there is simply nothing to send. */
export function sendNeedlessReason(
  family: SupportedFamilyDto | null | undefined,
): string {
  return `Envoi inutile: déjà à jour ${family === "flam" ? "sur l'appareil" : "sur la Lunii"}`;
}

/** Said on the device's screen when it receives packs: a pack archive
 *  dropped there is bound for the device. */
export function deviceDropHint(
  family: SupportedFamilyDto | null | undefined,
): string {
  return `Dépose une archive d'histoire dans cette fenêtre pour l'ajouter ${family === "flam" ? "à l'appareil" : "à la Lunii"}.`;
}

/** What the send of ONE story the device already holds — and that nothing
 *  vouches for — will do, said under the bar before the click: the story is
 *  compared with the device's, and written only when they differ. */
export function sendReplaceNote(
  family: SupportedFamilyDto | null | undefined,
): string {
  return `Déjà ${family === "flam" ? "sur l'appareil" : "sur la Lunii"} : elle ne sera remplacée que si elle est différente`;
}

/** Stamp the comparison of the selected story with Rust's `upToDate`: the
 *  panel then says a send would change nothing, instead of announcing a
 *  replacement that would write the same pack. */
function withUpToDate(
  view: TransferComparisonView,
  upToDate: boolean,
): TransferComparisonView {
  return view.kind === "ready" && view.onDevice && upToDate
    ? { ...view, upToDate: true }
    : view;
}

/** The pre-click reason for a story a V3 cannot receive, per the card's
 *  closed blocker set (Rust decides; this only words it). */
export function sendBlockerReason(blocker: SendBlocker | undefined): string {
  switch (blocker) {
    case "devicePack":
      return "Envoi indisponible: histoire copiée depuis une Lunii, non convertible pour ce modèle";
    case "missingAudio":
      return "Envoi indisponible: un ou plusieurs épisodes n'ont pas d'audio";
    case "missingAnnouncements":
      return "Envoi indisponible: génère d'abord les annonces du menu depuis l'histoire";
    case "optionWithoutDestination":
      return "Envoi indisponible: une option de l'histoire ne mène à aucun nœud";
    case "empty":
      return "Envoi indisponible: l'histoire n'a aucun épisode";
    case "malformed":
      return "Envoi indisponible: structure de l'histoire illisible";
    case undefined:
      return "Envoi indisponible: cette histoire ne peut pas être préparée pour l'appareil";
  }
}

export function mapTransferView(
  state: ReturnType<typeof useStoryTransfer>["state"],
  selectedStoryId: string | null,
  selectionCount: number,
  deviceState: LuniiDeviceState,
  writable: boolean,
  transferable: boolean,
  flamPreview?: ReturnType<typeof useTransferPreview>["state"],
): TransferView {
  // The active / failure terminal is shown in the panel ONLY for the SELECTED
  // target story. The StoryCard badge is the persistent anchor across selection
  // changes; the full panel context (alert + Relancer/Abandonner) is restored by
  // re-selecting the faulty story (C5/T7).
  if (state.kind !== "idle" && state.storyId === selectedStoryId) {
    switch (state.kind) {
      case "transferring":
        // The final `verify` phase gets its own TRANSIENT "écriture effectuée —
        // vérification à venir" view, distinct from the calm "en transfert".
        return state.phase === "verify"
          ? { kind: "verifying" }
          : {
              kind: "transferring",
              progress: state.progress,
              phase: state.phase,
            };
      case "verified":
        return {
          kind: "verified",
          changed: state.summary.changed,
          unchanged: state.summary.unchanged,
        };
      case "partial":
        return {
          kind: "partial",
          message: state.message,
          userAction: state.userAction,
        };
      case "retryable":
        return {
          kind: "retryable",
          message: state.message,
          userAction: state.userAction,
        };
      case "incomplete":
        return {
          kind: "incomplete",
          message: state.message,
          userAction: state.userAction,
        };
      case "error":
        return { kind: "error", error: state.error };
    }
  }
  // Single-flight (F4): while a transfer is in flight for ANY story, refuse to
  // start another — the hook tracks one job and the device volume must never see
  // two concurrent writes. The selected-and-transferring case already returned in
  // the branch above; every OTHER selection is blocked here.
  if (state.kind === "transferring") {
    return {
      kind: "unavailable",
      reason: "Envoi indisponible: un transfert est déjà en cours",
    };
  }
  if (selectionCount === 0) {
    return {
      kind: "unavailable",
      reason: "Envoi indisponible: aucune histoire sélectionnée",
    };
  }
  if (selectionCount > 1) {
    return {
      kind: "unavailable",
      reason: "Envoi indisponible: sélection multiple",
    };
  }
  if (!writable) {
    return { kind: "unavailable", reason: formatSendDeviceReason(deviceState) };
  }
  if (!transferable && flamPreview) {
    const reason =
      flamPreview.kind === "ready"
        ? flamPreview.onDevice
          ? "Cette histoire est déjà sur le FLAM."
          : "Seule une histoire copiée depuis ce FLAM peut être restaurée."
        : flamPreview.kind === "error"
          ? "Impossible de vérifier l’origine de cette histoire. Réessaie."
          : "Vérification de la sauvegarde…";
    return { kind: "unavailable", reason };
  }
  if (!transferable) {
    return {
      kind: "unavailable",
      reason:
        "Envoi indisponible: histoire native non transférable (pas de pack appareil)",
    };
  }
  return { kind: "ready" };
}

/** Standardized "Envoi indisponible: …" reason for a non-writable device. A
 *  supported-but-not-writable device (`idle`, i.e. V3 in MVP) reports "profil non
 *  supporté" — the write capability, not the cohort name, is authoritative. */
/** Whether SEVERAL selected stories can be sent in one gesture, and which
 *  ones the batch will send. */
export type BulkSendGate =
  | {
      kind: "ready";
      /** The stories the batch sends. */
      stories: BulkSendStory[];
      /** Selected stories the device already holds as they are: left out,
       *  there is nothing to send. */
      upToDate: number;
    }
  | { kind: "unavailable"; reason: string };

/**
 * The gate of the batch send — pure, like the single send's mappers. A
 * batch goes through the pack engine only (`sendable`: a device that
 * receives packs): the round-trip of a writable V1/V2 takes ONE story at a
 * time and keeps its `sélection multiple` reason. The batch sends every
 * selected story that can become a pack AND that the device does not already
 * hold as it is (`upToDateIds`, Rust's stamp); it is unavailable when none
 * can be sent, and when there is nothing left to send.
 */
export function mapBulkSendGate(
  selected: readonly { id: string; title: string; sendable?: boolean }[],
  deviceState: LuniiDeviceState,
  writable: boolean,
  sendable: boolean,
  upToDateIds: ReadonlySet<string> = EMPTY_STORY_ID_SET,
  family?: SupportedFamilyDto | null,
): BulkSendGate {
  if (!sendable) {
    return {
      kind: "unavailable",
      reason: !writable
        ? formatSendDeviceReason(deviceState)
        : family === "flam"
          ? "Sélectionne une seule histoire à restaurer sur ce FLAM."
          : "Envoi indisponible: sélection multiple",
    };
  }
  const sendableStories = selected.filter((story) => story.sendable === true);
  if (sendableStories.length === 0) {
    return {
      kind: "unavailable",
      reason:
        "Envoi indisponible: aucune des histoires sélectionnées ne peut être envoyée",
    };
  }
  const stories = sendableStories
    .filter((story) => !upToDateIds.has(story.id))
    .map((story) => ({ id: story.id, title: story.title }));
  const upToDate = sendableStories.length - stories.length;
  if (stories.length === 0) {
    return {
      kind: "unavailable",
      reason: `Envoi inutile: les histoires sélectionnées sont déjà à jour ${family === "flam" ? "sur l'appareil" : "sur la Lunii"}`,
    };
  }
  return { kind: "ready", stories, upToDate };
}

/** `Ajouter 3 histoires à la Lunii` — the batch names how many stories it
 *  sends, like the bulk copy names how many it copies. */
export function bulkSendLabel(
  count: number,
  family: SupportedFamilyDto | null | undefined,
): string {
  const where = family === "flam" ? "à l'appareil" : "à la Lunii";
  return `Ajouter ${count} ${count > 1 ? "histoires" : "histoire"} ${where}`;
}

/** What the batch will NOT do as asked, said before the click: the selected
 *  stories the device is KNOWN to hold as they are, which are not sent
 *  again; the ones on the device nothing vouches for, which a send compares
 *  with the device and replaces only when they differ (no confirmation
 *  modal — the bar says it instead); and the ones it cannot send. `null`
 *  when there is nothing to say. */
function bulkSendNote(
  leftOut: number,
  alreadyOnDevice: number,
  upToDate: number,
  family: SupportedFamilyDto | null | undefined,
): React.JSX.Element | null {
  const parts: string[] = [];
  const where = family === "flam" ? "sur l'appareil" : "sur la Lunii";
  if (upToDate > 0) {
    parts.push(
      `${upToDate} déjà à jour ${where}, ${upToDate > 1 ? "elles ne seront pas renvoyées" : "elle ne sera pas renvoyée"}`,
    );
  }
  if (alreadyOnDevice > 0) {
    parts.push(
      `${alreadyOnDevice} déjà ${where}, ${alreadyOnDevice > 1 ? "elles ne seront remplacées que si elles sont différentes" : "elle ne sera remplacée que si elle est différente"}`,
    );
  }
  if (leftOut > 0) {
    parts.push(
      `${leftOut} ${leftOut > 1 ? "ne peuvent pas être envoyées" : "ne peut pas être envoyée"}`,
    );
  }
  return parts.length > 0 ? <p>{parts.join(" · ")}</p> : null;
}

function formatSendDeviceReason(state: LuniiDeviceState): string {
  switch (state) {
    case "absent":
      return "Envoi indisponible: aucun appareil connecté";
    case "idle":
    case "unsupported":
      return "Envoi indisponible: profil non supporté";
    case "ambiguous":
      return "Envoi indisponible: profil ambigu";
    case "scanning":
      return "Envoi indisponible: détection en cours";
    case "error":
      return "Envoi indisponible: détection en échec";
  }
}

function mapDeviceDtoForPanel(dto: ConnectedDeviceDto): DevicePanelMapping {
  switch (dto.kind) {
    case "none":
      return { deviceState: "absent" };
    case "supported":
      return {
        deviceState: "idle",
        deviceLabel: formatSupportedLabel(dto.firmwareCohort),
        supportedOperations: dto.supportedOperations,
        deviceFamily: dto.family,
      };
    case "unsupported":
      return {
        deviceState: "unsupported",
        deviceReason: formatUnsupportedReason(dto.reason, dto.firmwareHint),
      };
    case "ambiguous":
      return {
        deviceState: "ambiguous",
        deviceReason: `Profil ambigu: ${dto.candidateCount} candidats détectés. Débranche les autres puis réessaie.`,
      };
  }
}

function formatSupportedLabel(cohort: FirmwareCohortDto): string {
  switch (cohort) {
    case "origineV1":
      return "Lunii Origine";
    case "midGenV2":
      return "Lunii";
    case "v3":
      return "Lunii V3";
    case "flamGen1":
      return "FLAM";
  }
}

function formatUnsupportedReason(reason: string, hint: string | null): string {
  switch (reason) {
    case "metadataUnsupported":
      // Only a genuine version hint (`metadata_v{n}`, the Lunii
      // classifier's shape) is rendered as a version. Any other hint —
      // e.g. the FLAM family tag `"flam"` carried by an incomplete
      // FLAM structure (`str/`/`etc/` missing) — would read as a fake
      // version (`format métadonnées flam non géré`), so it folds into
      // the standard copy instead.
      return hint && /^metadata_v\d+$/.test(hint)
        ? `Profil non supporté: format métadonnées ${hint.replace("metadata_v", "v")} non géré`
        : "Profil non supporté: format métadonnées non géré";
    case "metadataCorrupt":
      return "Profil non supporté: marqueurs appareil incomplets";
    case "firmwareUnsupported":
      return hint
        ? `Profil non supporté: firmware ${hint} non géré`
        : "Profil non supporté: firmware non géré";
    case "familyUnknown":
      return "Profil non supporté: famille d'appareil non reconnue";
    case "operationNotAuthorized":
      return "Lecture appareil indisponible: profil non autorisé";
    case "multipleCandidates":
      return "Profil ambigu: plusieurs appareils candidats détectés. Débranche les autres puis réessaie.";
    default:
      return "Profil non supporté";
  }
}

function renderCenter(
  state: LibraryState,
  retry: () => void,
  selectedStoryIds: ReadonlySet<string>,
  onSelectStory: (id: string, mode: "replace" | "toggle") => void,
  onOpenStory: (id: string) => void,
  query: string,
  sort: "titre-asc" | "titre-desc",
  onQueryChange: (q: string) => void,
  onSortChange: (s: "titre-asc" | "titre-desc") => void,
  onResetFilters: () => void,
  onCreateStoryRequest: () => void,
  preparationBadges: ReadonlyMap<string, StoryPreparationBadge>,
  onDeviceStoryIds: ReadonlySet<string>,
  deviceStampLabel: string,
  onImportArtifactRequest: () => void,
  isImportBusy: boolean,
  onStoryContextMenu: (id: string, x: number, y: number) => void,
  view: "grid" | "list",
  onViewChange: (view: "grid" | "list") => void,
  variant: "library" | "drafts",
  onCatalogRequest: () => void,
  onImportRequest: () => void,
  onSelectStories: (ids: readonly string[], mode: "replace" | "add") => void,
  onClearSelection: () => void,
  onDeleteSelection: () => void,
): React.JSX.Element {
  switch (state.kind) {
    case "error": {
      const title =
        state.error.code === "LIBRARY_INCONSISTENT"
          ? "Bibliothèque incohérente, recharge nécessaire"
          : "Bibliothèque indisponible";
      return (
        <LibraryErrorBanner error={state.error} onRetry={retry} title={title} />
      );
    }
    case "loading":
      return (
        <StoryCollection
          variant={variant}
          onCatalogRequest={onCatalogRequest}
          onImportRequest={onImportRequest}
          view={view}
          onViewChange={onViewChange}
          stories={[]}
          isLoading={true}
          query={query}
          sort={sort}
          onQueryChange={onQueryChange}
          onSortChange={onSortChange}
          onResetFilters={onResetFilters}
          selectedStoryIds={selectedStoryIds}
          preparationBadges={preparationBadges}
          onDeviceStoryIds={onDeviceStoryIds}
          deviceStampLabel={deviceStampLabel}
          onSelectStory={onSelectStory}
          onSelectStories={onSelectStories}
          onClearSelection={onClearSelection}
          // No Delete key while the stories are read: none is shown.
          onOpenStory={onOpenStory}
          onStoryContextMenu={onStoryContextMenu}
          onCreateStoryRequest={onCreateStoryRequest}
          onImportArtifactRequest={onImportArtifactRequest}
          isImportBusy={isImportBusy}
        />
      );
    case "ready":
      return (
        <StoryCollection
          variant={variant}
          onCatalogRequest={onCatalogRequest}
          onImportRequest={onImportRequest}
          view={view}
          onViewChange={onViewChange}
          stories={state.overview.stories}
          isLoading={false}
          query={query}
          sort={sort}
          onQueryChange={onQueryChange}
          onSortChange={onSortChange}
          onResetFilters={onResetFilters}
          selectedStoryIds={selectedStoryIds}
          preparationBadges={preparationBadges}
          onDeviceStoryIds={onDeviceStoryIds}
          deviceStampLabel={deviceStampLabel}
          onSelectStory={onSelectStory}
          onSelectStories={onSelectStories}
          onClearSelection={onClearSelection}
          onDeleteSelection={onDeleteSelection}
          onOpenStory={onOpenStory}
          onStoryContextMenu={onStoryContextMenu}
          onCreateStoryRequest={onCreateStoryRequest}
          onImportArtifactRequest={onImportArtifactRequest}
          isImportBusy={isImportBusy}
        />
      );
  }
}

function isCreatedStory(story: StoryCardDto): boolean {
  return story.importState === undefined && story.transferable !== true;
}
