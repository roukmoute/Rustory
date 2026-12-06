import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  // The progress-streaming facades construct `new Channel<number>()`; the
  // command mock ignores it, so a bare stand-in with the `.onmessage` slot
  // is enough.
  Channel: class {
    onmessage: ((msg: number) => void) | null = null;
  },
}));

import { invoke } from "@tauri-apps/api/core";

import {
  ContentSourcePolicyContractDriftError,
  DropContractDriftError,
  ExportStoryArchiveContractDriftError,
  ExportStoryContractDriftError,
  ImportArtifactContractDriftError,
  OsOpenContractDriftError,
  RssCreationContractDriftError,
  StructuredCreationContractDriftError,
  acceptArtifactImport,
  acceptRssStoryCreation,
  acceptStructuredCreation,
  analyzeArtifactForImport,
  analyzeDropRequest,
  analyzeOsOpenRequest,
  analyzeStructuredArchiveAt,
  analyzeStructuredArchiveForCreation,
  analyzeStructuredFolderForCreation,
  discardDropRequest,
  discardOsOpenRequest,
  exportStoryArchiveWithSaveDialog,
  exportStoryWithSaveDialog,
  fetchRssSourcePreview,
  fetchWebPodcastPreview,
  readContentSourcePolicy,
  acceptWebPodcastCreation,
  WebCreationContractDriftError,
} from "./import-export";

const STORY_ID = "0197a5d0-0000-7000-8000-000000000000";
const SUGGESTED = "Mon histoire.rustory";

describe("exportStoryWithSaveDialog", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
  });

  it("calls the export_story_with_save_dialog command with the expected payload shape", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({
      kind: "exported",
      destinationPath: "/tmp/histoire.rustory",
      bytesWritten: 451,
      contentChecksum: "a".repeat(64),
    });
    const result = await exportStoryWithSaveDialog({
      storyId: STORY_ID,
      suggestedFilename: SUGGESTED,
    });
    expect(invoke).toHaveBeenCalledWith("export_story_with_save_dialog", {
      input: { storyId: STORY_ID, suggestedFilename: SUGGESTED },
    });
    expect(result.kind).toBe("exported");
  });

  it("returns a cancelled outcome when Rust reports the user cancelled the dialog", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ kind: "cancelled" });
    const result = await exportStoryWithSaveDialog({
      storyId: STORY_ID,
      suggestedFilename: SUGGESTED,
    });
    expect(result).toEqual({ kind: "cancelled" });
  });

  it("rejects with ExportStoryContractDriftError (carrying the raw payload) on a shape drift", async () => {
    const raw = {
      kind: "exported",
      destinationPath: "/tmp/histoire.rustory",
      // bytesWritten missing
      contentChecksum: "a".repeat(64),
    };
    vi.mocked(invoke).mockResolvedValueOnce(raw);
    const err = (await exportStoryWithSaveDialog({
      storyId: STORY_ID,
      suggestedFilename: SUGGESTED,
    }).then(
      () => {
        throw new Error("expected rejection");
      },
      (e: unknown) => e,
    )) as ExportStoryContractDriftError;
    expect(err).toBeInstanceOf(ExportStoryContractDriftError);
    expect(err.raw).toEqual(raw);
  });

  it("propagates an EXPORT_DESTINATION_UNAVAILABLE error verbatim", async () => {
    const rustError = {
      code: "EXPORT_DESTINATION_UNAVAILABLE",
      message: "Écriture refusée par le système pour ce dossier.",
      userAction: "Choisis un dossier où tu as les droits en écriture.",
      details: { source: "temp_create", kind: "permission_denied" },
    };
    vi.mocked(invoke).mockRejectedValueOnce(rustError);
    await expect(
      exportStoryWithSaveDialog({
        storyId: STORY_ID,
        suggestedFilename: SUGGESTED,
      }),
    ).rejects.toEqual(rustError);
  });

  it("propagates a LIBRARY_INCONSISTENT error verbatim", async () => {
    const rustError = {
      code: "LIBRARY_INCONSISTENT",
      message: "Export impossible: histoire introuvable.",
      userAction: "Retourne à la bibliothèque et recharge la liste.",
      details: { source: "story_missing", id: STORY_ID },
    };
    vi.mocked(invoke).mockRejectedValueOnce(rustError);
    await expect(
      exportStoryWithSaveDialog({
        storyId: STORY_ID,
        suggestedFilename: SUGGESTED,
      }),
    ).rejects.toEqual(rustError);
  });
});

/** Structural view of the fake channel the mocked `invoke` receives. */
type ChannelLike = { onmessage?: ((msg: number) => void) | null };

describe("exportStoryArchiveWithSaveDialog", () => {
  const ARCHIVE_INPUT = {
    storyId: STORY_ID,
    suggestedFilename: "Mon histoire.zip",
  };
  const ARCHIVE_OUTCOME = {
    kind: "exported",
    destinationPath: "/home/moi/Mon histoire.zip",
    bytesWritten: 12_345_678,
    imageCount: 1,
    audioCount: 2,
  };

  beforeEach(() => {
    vi.mocked(invoke).mockReset();
  });

  it("calls the command with the input and a progress channel", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(ARCHIVE_OUTCOME);
    const result = await exportStoryArchiveWithSaveDialog(ARCHIVE_INPUT);
    expect(invoke).toHaveBeenCalledTimes(1);
    const [command, args] = vi.mocked(invoke).mock.calls[0];
    expect(command).toBe("export_story_archive_with_save_dialog");
    expect((args as { input: unknown }).input).toEqual(ARCHIVE_INPUT);
    expect((args as { onProgress: unknown }).onProgress).toBeDefined();
    expect(result).toEqual(ARCHIVE_OUTCOME);
  });

  it("forwards the streamed percent, clamping out-of-range and dropping non-finite ticks", async () => {
    vi.mocked(invoke).mockImplementationOnce(async (_cmd, args) => {
      const channel = (args as { onProgress?: ChannelLike } | undefined)
        ?.onProgress;
      channel?.onmessage?.(12);
      channel?.onmessage?.(150); // out of range → clamped to 99
      channel?.onmessage?.(Number.NaN); // non-finite → dropped
      channel?.onmessage?.(41.6); // rounded
      return ARCHIVE_OUTCOME;
    });
    const seen: number[] = [];
    await exportStoryArchiveWithSaveDialog(ARCHIVE_INPUT, (p) => seen.push(p));
    expect(seen).toEqual([12, 99, 42]);
  });

  it("returns a cancelled outcome when the user cancelled the dialog", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ kind: "cancelled" });
    await expect(
      exportStoryArchiveWithSaveDialog(ARCHIVE_INPUT),
    ).resolves.toEqual({ kind: "cancelled" });
  });

  it("rejects with a drift error (carrying the raw payload) on a shape drift", async () => {
    const raw = { ...ARCHIVE_OUTCOME, audioCount: "deux" };
    vi.mocked(invoke).mockResolvedValueOnce(raw);
    const err = (await exportStoryArchiveWithSaveDialog(ARCHIVE_INPUT).then(
      () => {
        throw new Error("expected rejection");
      },
      (e: unknown) => e,
    )) as ExportStoryArchiveContractDriftError;
    expect(err).toBeInstanceOf(ExportStoryArchiveContractDriftError);
    expect(err.raw).toEqual(raw);
  });

  it("propagates an EXPORT_FAILED refusal verbatim", async () => {
    const rustError = {
      code: "EXPORT_FAILED",
      message:
        "Export impossible: un ou plusieurs épisodes de cette histoire n'ont pas d'audio.",
      userAction: "Ajoute un audio à chaque épisode, puis réessaie l'export.",
      details: { source: "story_pack", cause: "missing_audio" },
    };
    vi.mocked(invoke).mockRejectedValueOnce(rustError);
    await expect(
      exportStoryArchiveWithSaveDialog(ARCHIVE_INPUT),
    ).rejects.toEqual(rustError);
  });

  it("normalizes a non-AppError rejection to UNKNOWN", async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error("boom"));
    await expect(
      exportStoryArchiveWithSaveDialog(ARCHIVE_INPUT),
    ).rejects.toMatchObject({ code: "UNKNOWN" });
  });
});

const IMPORTABLE_CONTENT = {
  title: "Le Soleil",
  structureJson: '{"schemaVersion":1,"nodes":[]}',
  contentChecksum: "a".repeat(64),
  createdAt: "2026-06-20T10:00:00.000Z",
  updatedAt: "2026-06-24T14:15:00.000Z",
};

const ANALYZED = {
  kind: "analyzed",
  quality: "partial",
  state: "needsReview",
  findings: [
    { aspect: "title", category: "ambiguous", message: "Titre normalisé." },
  ],
  importableContent: IMPORTABLE_CONTENT,
  sourceName: "histoire.rustory",
  artifactChecksum: "b".repeat(64),
};

describe("analyzeArtifactForImport", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
  });

  it("calls analyze_artifact_for_import and returns the verdict", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(ANALYZED);
    const result = await analyzeArtifactForImport();
    expect(invoke).toHaveBeenCalledWith("analyze_artifact_for_import");
    expect(result.kind).toBe("analyzed");
  });

  it("returns a cancelled verdict when the dialog was dismissed", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ kind: "cancelled" });
    expect(await analyzeArtifactForImport()).toEqual({ kind: "cancelled" });
  });

  it("rejects with ImportArtifactContractDriftError on a shape drift", async () => {
    const raw = { kind: "analyzed", quality: "weird" };
    vi.mocked(invoke).mockResolvedValueOnce(raw);
    const err = (await analyzeArtifactForImport().then(
      () => {
        throw new Error("expected rejection");
      },
      (e: unknown) => e,
    )) as ImportArtifactContractDriftError;
    expect(err).toBeInstanceOf(ImportArtifactContractDriftError);
    expect(err.raw).toEqual(raw);
  });

  it("normalizes a non-AppError transport rejection", async () => {
    vi.mocked(invoke).mockRejectedValueOnce("boom");
    await expect(analyzeArtifactForImport()).rejects.toMatchObject({
      code: "UNKNOWN",
    });
  });
});

describe("acceptArtifactImport", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
  });

  it("calls accept_artifact_import with the input payload and returns the card", async () => {
    const card = {
      id: "0197a5d0-0000-7000-8000-000000000001",
      title: "Le Soleil",
      importState: "needsReview",
    };
    vi.mocked(invoke).mockResolvedValueOnce(card);
    const input = {
      content: IMPORTABLE_CONTENT,
      sourceName: "histoire.rustory",
      artifactChecksum: "b".repeat(64),
    };
    const result = await acceptArtifactImport(input);
    expect(invoke).toHaveBeenCalledWith("accept_artifact_import", { input });
    expect(result.id).toBe("0197a5d0-0000-7000-8000-000000000001");
  });

  it("rejects with a drift error when the returned card is malformed", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ id: "", title: "" });
    await expect(
      acceptArtifactImport({
        content: IMPORTABLE_CONTENT,
        sourceName: "histoire.rustory",
        artifactChecksum: "b".repeat(64),
      }),
    ).rejects.toBeInstanceOf(ImportArtifactContractDriftError);
  });

  it("propagates an IMPORT_FAILED error verbatim", async () => {
    const rustError = {
      code: "IMPORT_FAILED",
      message: "Import impossible: enregistrement local refusé.",
      userAction:
        "Réessaie ; si le problème persiste, consulte les traces locales.",
      details: { source: "db_commit", stage: "insert_story" },
    };
    vi.mocked(invoke).mockRejectedValueOnce(rustError);
    await expect(
      acceptArtifactImport({
        content: IMPORTABLE_CONTENT,
        sourceName: "histoire.rustory",
        artifactChecksum: "b".repeat(64),
      }),
    ).rejects.toEqual(rustError);
  });
});

describe("analyzeOsOpenRequest", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
  });

  it("calls analyze_os_open_request and returns the validated verdict", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(ANALYZED);
    const result = await analyzeOsOpenRequest();
    expect(invoke).toHaveBeenCalledWith("analyze_os_open_request");
    expect(result.kind).toBe("analyzed");
  });

  it("resolves the none and multipleFiles kinds as-is", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ kind: "none" });
    expect(await analyzeOsOpenRequest()).toEqual({ kind: "none" });

    const limit = {
      kind: "multipleFiles",
      message:
        "Rustory ouvre plusieurs fichiers ensemble seulement si ce sont tous des archives de pack. Rouvre les autres fichiers un par un.",
    };
    vi.mocked(invoke).mockResolvedValueOnce(limit);
    expect(await analyzeOsOpenRequest()).toEqual(limit);
  });

  it("rejects with OsOpenContractDriftError (carrying the raw payload) on a shape drift", async () => {
    const raw = { kind: "multipleFiles", message: "" };
    vi.mocked(invoke).mockResolvedValueOnce(raw);
    const err = (await analyzeOsOpenRequest().then(
      () => {
        throw new Error("expected rejection");
      },
      (e: unknown) => e,
    )) as OsOpenContractDriftError;
    expect(err).toBeInstanceOf(OsOpenContractDriftError);
    expect(err.raw).toEqual(raw);
  });

  it("propagates an IMPORT_FAILED read error verbatim (the intent stays pending Rust-side)", async () => {
    const rustError = {
      code: "IMPORT_FAILED",
      message: "Import impossible: fichier illisible.",
      userAction:
        "Vérifie que le fichier existe, qu'il s'agit bien d'un artefact Rustory, puis réessaie.",
      details: { source: "file_read", stage: "metadata" },
    };
    vi.mocked(invoke).mockRejectedValueOnce(rustError);
    await expect(analyzeOsOpenRequest()).rejects.toEqual(rustError);
  });

  it("normalizes a non-AppError transport rejection", async () => {
    vi.mocked(invoke).mockRejectedValueOnce("boom");
    await expect(analyzeOsOpenRequest()).rejects.toMatchObject({
      code: "UNKNOWN",
    });
  });
});

describe("discardOsOpenRequest", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
  });

  it("calls discard_os_open_request and resolves", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(null);
    await expect(discardOsOpenRequest()).resolves.toBeUndefined();
    expect(invoke).toHaveBeenCalledWith("discard_os_open_request");
  });

  it("normalizes a transport rejection", async () => {
    vi.mocked(invoke).mockRejectedValueOnce("boom");
    await expect(discardOsOpenRequest()).rejects.toMatchObject({
      code: "UNKNOWN",
    });
  });
});

// ===== Drop channel facades =====

describe("analyzeDropRequest", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
  });

  it("calls analyze_drop_request and returns a validated artifact verdict", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ ...ANALYZED, kind: "artifact" });
    const result = await analyzeDropRequest();
    expect(invoke).toHaveBeenCalledWith("analyze_drop_request");
    expect(result.kind).toBe("artifact");
  });

  it("returns a validated folder verdict", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({
      ...FOLDER_ANALYZED,
      kind: "folder",
    });
    const result = await analyzeDropRequest();
    expect(result.kind).toBe("folder");
  });

  it("resolves the none and multipleItems kinds as-is", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ kind: "none" });
    expect(await analyzeDropRequest()).toEqual({ kind: "none" });

    const limit = {
      kind: "multipleItems",
      message:
        "Rustory traite plusieurs éléments déposés ensemble seulement si ce sont tous des archives de pack. Dépose les autres éléments un par un.",
    };
    vi.mocked(invoke).mockResolvedValueOnce(limit);
    expect(await analyzeDropRequest()).toEqual(limit);
  });

  it("rejects with DropContractDriftError (carrying the raw payload) on a shape drift", async () => {
    const raw = { kind: "multipleItems", message: "" };
    vi.mocked(invoke).mockResolvedValueOnce(raw);
    const err = (await analyzeDropRequest().then(
      () => {
        throw new Error("expected rejection");
      },
      (e: unknown) => e,
    )) as DropContractDriftError;
    expect(err).toBeInstanceOf(DropContractDriftError);
    expect(err.raw).toEqual(raw);
  });

  it("rejects the sibling channels' own kinds as a drift", async () => {
    // A drifted backend answering with the OS-open tag must never render.
    vi.mocked(invoke).mockResolvedValueOnce(ANALYZED);
    await expect(analyzeDropRequest()).rejects.toBeInstanceOf(
      DropContractDriftError,
    );
  });

  it("propagates an IMPORT_FAILED read error verbatim (the intent stays pending Rust-side)", async () => {
    const rustError = {
      code: "IMPORT_FAILED",
      message: "Import impossible: fichier illisible.",
      userAction:
        "Vérifie que le fichier existe, qu'il s'agit bien d'un artefact Rustory, puis réessaie.",
      details: { source: "file_read", stage: "metadata" },
    };
    vi.mocked(invoke).mockRejectedValueOnce(rustError);
    await expect(analyzeDropRequest()).rejects.toEqual(rustError);
  });

  it("normalizes a non-AppError transport rejection", async () => {
    vi.mocked(invoke).mockRejectedValueOnce("boom");
    await expect(analyzeDropRequest()).rejects.toMatchObject({
      code: "UNKNOWN",
    });
  });
});

describe("discardDropRequest", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
  });

  it("calls discard_drop_request and resolves", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(null);
    await expect(discardDropRequest()).resolves.toBeUndefined();
    expect(invoke).toHaveBeenCalledWith("discard_drop_request");
  });

  it("normalizes a transport rejection", async () => {
    vi.mocked(invoke).mockRejectedValueOnce("boom");
    await expect(discardDropRequest()).rejects.toMatchObject({
      code: "UNKNOWN",
    });
  });
});

// ===== Structured-folder creation facades =====

const FOLDER_ANALYZED = {
  kind: "analyzed",
  quality: "clean",
  state: "recognized",
  findings: [
    {
      aspect: "envelope",
      category: "recognized",
      message: "Manifest lisible.",
    },
    { aspect: "formatVersion", category: "recognized", message: "Version ok." },
    { aspect: "title", category: "recognized", message: "Titre valide." },
    {
      aspect: "structure",
      category: "recognized",
      message: "Structure reconnue.",
    },
    { aspect: "media", category: "recognized", message: "Médias présents." },
    {
      aspect: "mediaSize",
      category: "recognized",
      message: "Aucun fichier ne dépasse la taille autorisée.",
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

describe("analyzeStructuredFolderForCreation", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
  });

  it("calls the analyze_structured_folder_for_creation command with no payload", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(FOLDER_ANALYZED);
    const result = await analyzeStructuredFolderForCreation();
    expect(invoke).toHaveBeenCalledWith(
      "analyze_structured_folder_for_creation",
    );
    expect(result.kind).toBe("analyzed");
  });

  it("returns a cancelled outcome as a silent value", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ kind: "cancelled" });
    await expect(analyzeStructuredFolderForCreation()).resolves.toEqual({
      kind: "cancelled",
    });
  });

  it("resolves a verdict blocked on the media size as a typed value, never a drift", async () => {
    // Media too large together: a content verdict the surface renders —
    // every aspect judged, the block on the `mediaSize` line, no summary.
    const { creatableSummary: _dropped, ...rest } = FOLDER_ANALYZED;
    const blocked = {
      ...rest,
      quality: "unusable",
      state: "blocked",
      findings: [
        ...FOLDER_ANALYZED.findings.slice(0, 5),
        {
          aspect: "mediaSize",
          category: "blocking",
          message:
            "Les fichiers audio et image référencés dépassent ensemble la taille autorisée (268 Mo). Allège le dossier (moins de médias ou des fichiers plus légers) puis relance l'analyse.",
        },
      ],
    };
    vi.mocked(invoke).mockResolvedValueOnce(blocked);
    await expect(analyzeStructuredFolderForCreation()).resolves.toEqual(blocked);
  });

  it("rejects with a drift error when the verdict lacks folderPath", async () => {
    const { folderPath: _dropped, ...raw } = FOLDER_ANALYZED;
    vi.mocked(invoke).mockResolvedValueOnce(raw);
    const err = (await analyzeStructuredFolderForCreation().then(
      () => {
        throw new Error("expected rejection");
      },
      (e: unknown) => e,
    )) as StructuredCreationContractDriftError;
    expect(err).toBeInstanceOf(StructuredCreationContractDriftError);
    expect(err.raw).toEqual(raw);
  });

  it("propagates an IMPORT_FAILED transport error verbatim", async () => {
    const rustError = {
      code: "IMPORT_FAILED",
      message:
        "Création impossible: la fenêtre de sélection n'a pas pu s'ouvrir.",
      userAction:
        "Relance Rustory ; si le problème persiste, consulte les traces locales.",
      details: { source: "dialog_failed" },
    };
    vi.mocked(invoke).mockRejectedValueOnce(rustError);
    await expect(analyzeStructuredFolderForCreation()).rejects.toEqual(
      rustError,
    );
  });
});

// ===== Structured-archive creation facade =====

const ARCHIVE_ANALYZED_SIZE_LEFT_OUT = {
  kind: "analyzed",
  quality: "partial",
  state: "needsReview",
  findings: [
    {
      aspect: "envelope",
      category: "recognized",
      message: "Le pack de l'archive est présent et lisible.",
    },
    { aspect: "title", category: "recognized", message: "Titre valide." },
    {
      aspect: "structure",
      category: "recognized",
      message: "La structure du pack est reconnue et convertie en histoire.",
    },
    { aspect: "media", category: "recognized", message: "Médias présents." },
    {
      aspect: "mediaSize",
      category: "ambiguous",
      message:
        "Certains fichiers audio ou image référencés dépassent la taille autorisée (134 Mo par fichier). L'histoire sera créée sans eux ; pour les garder, remplace-les dans l'archive par des fichiers plus légers puis relance l'analyse.",
    },
  ],
  creatableSummary: {
    title: "Un long son",
    nodeCount: 2,
    retainedMedia: ["a.mp3"],
    discardedMedia: ["trop.mp3"],
  },
  archiveName: "un-long-son.zip",
  archivePath: "/home/user/un-long-son.zip",
};

describe("analyzeStructuredArchiveForCreation", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
  });

  it("resolves a verdict whose media was left out for its size, message verbatim", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(ARCHIVE_ANALYZED_SIZE_LEFT_OUT);
    const result = await analyzeStructuredArchiveForCreation();
    expect(invoke).toHaveBeenCalledWith(
      "analyze_structured_archive_for_creation",
    );
    expect(result).toEqual(ARCHIVE_ANALYZED_SIZE_LEFT_OUT);
  });

  it("resolves a verdict blocked on the media size as a typed value, never a drift", async () => {
    const { creatableSummary: _dropped, ...rest } =
      ARCHIVE_ANALYZED_SIZE_LEFT_OUT;
    const blocked = {
      ...rest,
      quality: "unusable",
      state: "blocked",
      findings: [
        ...ARCHIVE_ANALYZED_SIZE_LEFT_OUT.findings.slice(0, 4),
        {
          aspect: "mediaSize",
          category: "blocking",
          message:
            "Les fichiers audio et image référencés dépassent ensemble la taille autorisée (34,4 Go). Allège l'archive (moins de médias ou des fichiers plus légers) puis relance l'analyse.",
        },
      ],
    };
    vi.mocked(invoke).mockResolvedValueOnce(blocked);
    await expect(analyzeStructuredArchiveForCreation()).resolves.toEqual(
      blocked,
    );
  });

  it("rejects a creatable verdict that judged the media without their size as a drift", async () => {
    // What a backend older than the `mediaSize` aspect would send: the
    // four former archive aspects. The facade refuses it — a review must
    // never render with the size line silently missing.
    const drifted = {
      ...ARCHIVE_ANALYZED_SIZE_LEFT_OUT,
      quality: "clean",
      state: "recognized",
      findings: ARCHIVE_ANALYZED_SIZE_LEFT_OUT.findings.slice(0, 4),
    };
    vi.mocked(invoke).mockResolvedValueOnce(drifted);
    const err = (await analyzeStructuredArchiveForCreation().then(
      () => {
        throw new Error("expected rejection");
      },
      (e: unknown) => e,
    )) as StructuredCreationContractDriftError;
    expect(err).toBeInstanceOf(StructuredCreationContractDriftError);
    expect(err.raw).toEqual(drifted);
  });
});

describe("acceptStructuredCreation", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
  });

  it("calls the accept_structured_creation command with the folder pointer wrapped in input", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({
      id: "0197a5d0-0000-7000-8000-000000000001",
      title: "Le voyage de Nour",
      importState: "recognized",
    });
    const card = await acceptStructuredCreation({
      folderPath: "/home/user/mon-dossier",
    });
    expect(invoke).toHaveBeenCalledWith("accept_structured_creation", {
      input: { folderPath: "/home/user/mon-dossier" },
      onProgress: expect.anything(),
    });
    expect(card.title).toBe("Le voyage de Nour");
  });

  it("rejects with a drift error when the returned card is malformed", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ id: "", title: "" });
    await expect(
      acceptStructuredCreation({ folderPath: "/home/user/mon-dossier" }),
    ).rejects.toBeInstanceOf(StructuredCreationContractDriftError);
  });

  it("propagates a Rust refusal verbatim (revalidation)", async () => {
    const rustError = {
      code: "IMPORT_FAILED",
      message: "Création impossible: le dossier n'a pas pu être revalidé.",
      userAction:
        "Le contenu du dossier a peut-être changé. Relance l'analyse du dossier puis réessaie.",
      details: { source: "other", cause: "revalidation" },
    };
    vi.mocked(invoke).mockRejectedValueOnce(rustError);
    await expect(
      acceptStructuredCreation({ folderPath: "/home/user/mon-dossier" }),
    ).rejects.toEqual(rustError);
  });
});

// ===== RSS external-source facades =====

const RSS_FEED_URL = "https://exemple.fr/flux.xml";

const RSS_PREVIEW_WIRE = {
  sourceHost: "exemple.fr",
  channelTitle: "Mon flux",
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
};

describe("fetchRssSourcePreview", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
  });

  it("calls fetch_rss_source_preview with the feed address and returns the validated preview", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(RSS_PREVIEW_WIRE);
    const preview = await fetchRssSourcePreview(RSS_FEED_URL);
    expect(invoke).toHaveBeenCalledWith("fetch_rss_source_preview", {
      feedUrl: RSS_FEED_URL,
    });
    expect(preview.sourceHost).toBe("exemple.fr");
    expect(preview.items).toHaveLength(1);
  });

  it("resolves a blocked verdict (typed content problem, never a rejection)", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({
      sourceHost: "exemple.fr",
      channelTitle: null,
      items: [],
      findings: [
        {
          aspect: "envelope",
          category: "blocking",
          message:
            "Ce contenu n'est pas un flux RSS lisible. Relance la récupération du flux.",
        },
      ],
      state: "blocked",
      blocked: true,
    });
    const preview = await fetchRssSourcePreview(RSS_FEED_URL);
    expect(preview.blocked).toBe(true);
    expect(preview.items).toHaveLength(0);
  });

  it("normalizes a transport rejection into an AppError shape", async () => {
    vi.mocked(invoke).mockRejectedValueOnce({
      code: "RSS_SOURCE_UNREACHABLE",
      message: "Récupération du flux impossible: la source est injoignable.",
      userAction: "Vérifie l'adresse du flux et ta connexion, puis réessaie.",
      details: { source: "network", stage: "request" },
    });
    const err = (await fetchRssSourcePreview(RSS_FEED_URL).then(
      () => {
        throw new Error("expected rejection");
      },
      (e: unknown) => e,
    )) as { code: string };
    expect(err.code).toBe("RSS_SOURCE_UNREACHABLE");
  });

  it("rejects with RssCreationContractDriftError on a shape drift", async () => {
    const raw = { ...RSS_PREVIEW_WIRE, state: "recognized" };
    vi.mocked(invoke).mockResolvedValueOnce(raw);
    const err = (await fetchRssSourcePreview(RSS_FEED_URL).then(
      () => {
        throw new Error("expected rejection");
      },
      (e: unknown) => e,
    )) as RssCreationContractDriftError;
    expect(err).toBeInstanceOf(RssCreationContractDriftError);
    expect(err.raw).toBe(raw);
  });
});

describe("acceptRssStoryCreation", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
  });

  it("calls accept_rss_story_creation with the address + the item references (in order) + a progress channel, and returns the created card", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({
      kind: "created",
      story: {
        id: "0197a5d0-0000-7000-8000-000000000000",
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
      report: [
        {
          aspect: "source",
          category: "ambiguous",
          message:
            "Contenu ingéré depuis une source externe (RSS). Relis le texte et complète l'histoire avant de l'utiliser.",
        },
      ],
    });
    const refs = [
      { kind: "guid" as const, guid: "g-1", fingerprint: "a".repeat(64) },
      { kind: "guid" as const, guid: "g-2", fingerprint: "b".repeat(64) },
    ];
    const outcome = await acceptRssStoryCreation(RSS_FEED_URL, refs);
    expect(invoke).toHaveBeenCalledWith("accept_rss_story_creation", {
      feedUrl: RSS_FEED_URL,
      itemRefs: refs,
      onProgress: expect.anything(),
    });
    expect(outcome.kind).toBe("created");
    if (outcome.kind === "created") {
      expect(outcome.story.title).toBe("Episode 1");
      expect(outcome.story.importState).toBe("needsReview");
    }
  });

  it("resolves the honest sourceChanged refusal (typed, never a rejection)", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ kind: "sourceChanged" });
    const outcome = await acceptRssStoryCreation(RSS_FEED_URL, [
      {
        kind: "titleLink",
        title: "Episode",
        link: null,
        fingerprint: "a".repeat(64),
      },
    ]);
    expect(outcome).toEqual({ kind: "sourceChanged" });
  });

  it("forwards the streamed percent, clamped to 0..99, to onProgress", async () => {
    vi.mocked(invoke).mockImplementationOnce(async (_cmd, args) => {
      const channel = (args as { onProgress: { onmessage: (n: number) => void } })
        .onProgress;
      channel.onmessage(33);
      channel.onmessage(120);
      channel.onmessage(Number.NaN);
      return { kind: "sourceChanged" };
    });
    const ticks: number[] = [];
    await acceptRssStoryCreation(
      RSS_FEED_URL,
      [{ kind: "guid", guid: "g-1", fingerprint: "a".repeat(64) }],
      (pct) => ticks.push(pct),
    );
    expect(ticks).toEqual([33, 99]);
  });

  it("rejects with RssCreationContractDriftError on a drifted story payload", async () => {
    const raw = { kind: "created", story: { id: "x" }, report: [] };
    vi.mocked(invoke).mockResolvedValueOnce(raw);
    const err = (await acceptRssStoryCreation(RSS_FEED_URL, [
      { kind: "guid", guid: "g-1", fingerprint: "a".repeat(64) },
    ]).then(
      () => {
        throw new Error("expected rejection");
      },
      (e: unknown) => e,
    )) as RssCreationContractDriftError;
    expect(err).toBeInstanceOf(RssCreationContractDriftError);
    expect(err.raw).toBe(raw);
  });

  it("rejects a sourceChanged refusal that leaks extra fields", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({
      kind: "sourceChanged",
      leaked: true,
    });
    const err = (await acceptRssStoryCreation(RSS_FEED_URL, [
      { kind: "guid", guid: "g-1", fingerprint: "a".repeat(64) },
    ]).then(
      () => {
        throw new Error("expected rejection");
      },
      (e: unknown) => e,
    )) as RssCreationContractDriftError;
    expect(err).toBeInstanceOf(RssCreationContractDriftError);
  });
});

describe("readContentSourcePolicy", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
  });

  const OFFICIAL_POLICY = {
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

  it("resolves the validated policy from the pure read", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(OFFICIAL_POLICY);
    const policy = await readContentSourcePolicy();
    expect(invoke).toHaveBeenCalledWith("read_content_source_policy");
    expect(policy.sources).toHaveLength(4);
    expect(policy.sources[3]).toEqual({
      kind: "web",
      label: "Page web",
      activation: "enabled",
      activationMarker: "Activée par la distribution officielle",
    });
    expect(policy.sources[0]).toEqual({
      kind: "rss",
      label: "Flux RSS",
      activation: "enabled",
      activationMarker: "Activée par la distribution officielle",
    });
    expect(policy.sources[1].reason).toBe(
      "Source indisponible: non activée dans la distribution officielle",
    );
  });

  it("rejects with ContentSourcePolicyContractDriftError on a drifted payload", async () => {
    const raw = { sources: [{ kind: "torrent", activation: "enabled" }] };
    vi.mocked(invoke).mockResolvedValueOnce(raw);
    const err = (await readContentSourcePolicy().then(
      () => {
        throw new Error("expected rejection");
      },
      (e: unknown) => e,
    )) as ContentSourcePolicyContractDriftError;
    expect(err).toBeInstanceOf(ContentSourcePolicyContractDriftError);
    expect(err.raw).toBe(raw);
  });

  it("normalizes an IPC rejection into an AppError (fail-closed upstream)", async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error("ipc down"));
    const err = (await readContentSourcePolicy().then(
      () => {
        throw new Error("expected rejection");
      },
      (e: unknown) => e,
    )) as { code: string };
    expect(err.code).toBe("UNKNOWN");
  });
});

// ===== Web external-source facades =====

const WEB_PAGE_URL =
  "https://www.radiofrance.fr/franceinter/podcasts/serie-tina-et-le-serpent-a-plumes";

const WEB_PAGE_CHECKSUM = "c".repeat(64);

const WEB_PREVIEW_WIRE = {
  sourceHost: "www.radiofrance.fr",
  pageChecksum: WEB_PAGE_CHECKSUM,
  items: [
    {
      title: "Tina et le Serpent à plumes — Épisode 1",
      summary: "Premier texte.",
      audioUrl: "https://media.radiofrance.fr/e1.mp3",
      imageUrl: null,
    },
    {
      title: "Tina et le Serpent à plumes — Épisode 2",
      summary: "Deuxième texte.",
      audioUrl: "https://media.radiofrance.fr/e2.mp3",
      imageUrl: "https://media.radiofrance.fr/e2.jpg",
    },
  ],
};

describe("fetchWebPodcastPreview", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
  });

  it("calls fetch_web_podcast_preview with the page address and returns the validated preview", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(WEB_PREVIEW_WIRE);
    const preview = await fetchWebPodcastPreview(WEB_PAGE_URL);
    expect(invoke).toHaveBeenCalledWith("fetch_web_podcast_preview", {
      webUrl: WEB_PAGE_URL,
    });
    expect(preview.sourceHost).toBe("www.radiofrance.fr");
    expect(preview.pageChecksum).toBe(WEB_PAGE_CHECKSUM);
    expect(preview.items).toHaveLength(2);
  });

  it("normalizes a transport rejection into an AppError shape", async () => {
    vi.mocked(invoke).mockRejectedValueOnce({
      code: "RSS_SOURCE_UNREACHABLE",
      message: "Récupération de la page impossible: l'adresse n'est pas valide.",
      userAction: "Saisis une adresse http(s) complète puis réessaie.",
      details: { source: "network", stage: "url_invalid" },
    });
    const err = (await fetchWebPodcastPreview(WEB_PAGE_URL).then(
      () => {
        throw new Error("expected rejection");
      },
      (e: unknown) => e,
    )) as { code: string };
    expect(err.code).toBe("RSS_SOURCE_UNREACHABLE");
  });

  it("rejects with WebCreationContractDriftError on a missing page checksum", async () => {
    const raw = { ...WEB_PREVIEW_WIRE, pageChecksum: "pas-un-sha256" };
    vi.mocked(invoke).mockResolvedValueOnce(raw);
    const err = (await fetchWebPodcastPreview(WEB_PAGE_URL).then(
      () => {
        throw new Error("expected rejection");
      },
      (e: unknown) => e,
    )) as WebCreationContractDriftError;
    expect(err).toBeInstanceOf(WebCreationContractDriftError);
    expect(err.raw).toBe(raw);
  });

  it("rejects with WebCreationContractDriftError on an empty episode list", async () => {
    const raw = { ...WEB_PREVIEW_WIRE, items: [] };
    vi.mocked(invoke).mockResolvedValueOnce(raw);
    const err = (await fetchWebPodcastPreview(WEB_PAGE_URL).then(
      () => {
        throw new Error("expected rejection");
      },
      (e: unknown) => e,
    )) as WebCreationContractDriftError;
    expect(err).toBeInstanceOf(WebCreationContractDriftError);
  });

  it("rejects with WebCreationContractDriftError on an episode without audio", async () => {
    const raw = {
      ...WEB_PREVIEW_WIRE,
      items: [
        {
          title: "Épisode 1",
          summary: "",
          audioUrl: null,
          imageUrl: null,
        },
      ],
    };
    vi.mocked(invoke).mockResolvedValueOnce(raw);
    const err = (await fetchWebPodcastPreview(WEB_PAGE_URL).then(
      () => {
        throw new Error("expected rejection");
      },
      (e: unknown) => e,
    )) as WebCreationContractDriftError;
    expect(err).toBeInstanceOf(WebCreationContractDriftError);
  });
});

describe("acceptWebPodcastCreation", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
  });

  it("calls accept_web_podcast_creation with the address + page checksum and returns the created card", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({
      kind: "created",
      story: {
        id: "0197a5d0-0000-7000-8000-000000000000",
        title: "Tina et le Serpent à plumes",
        importState: "needsReview",
        importReport: [
          {
            aspect: "source",
            category: "ambiguous",
            message:
              "Contenu ingéré depuis une page web. Relis le texte et complète l'histoire avant de l'utiliser.",
          },
        ],
      },
      report: [
        {
          aspect: "source",
          category: "ambiguous",
          message:
            "Contenu ingéré depuis une page web. Relis le texte et complète l'histoire avant de l'utiliser.",
        },
      ],
    });
    const outcome = await acceptWebPodcastCreation(
      WEB_PAGE_URL,
      WEB_PAGE_CHECKSUM,
    );
    expect(invoke).toHaveBeenCalledWith("accept_web_podcast_creation", {
      webUrl: WEB_PAGE_URL,
      pageChecksum: WEB_PAGE_CHECKSUM,
    });
    expect(outcome.kind).toBe("created");
    if (outcome.kind === "created") {
      expect(outcome.story.title).toBe("Tina et le Serpent à plumes");
      expect(outcome.story.importState).toBe("needsReview");
    }
  });

  it("resolves the honest sourceChanged refusal (typed, never a rejection)", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ kind: "sourceChanged" });
    const outcome = await acceptWebPodcastCreation(
      WEB_PAGE_URL,
      WEB_PAGE_CHECKSUM,
    );
    expect(outcome).toEqual({ kind: "sourceChanged" });
  });

  it("rejects with WebCreationContractDriftError on a drifted story payload", async () => {
    const raw = { kind: "created", story: { id: "x" }, report: [] };
    vi.mocked(invoke).mockResolvedValueOnce(raw);
    const err = (await acceptWebPodcastCreation(
      WEB_PAGE_URL,
      WEB_PAGE_CHECKSUM,
    ).then(
      () => {
        throw new Error("expected rejection");
      },
      (e: unknown) => e,
    )) as WebCreationContractDriftError;
    expect(err).toBeInstanceOf(WebCreationContractDriftError);
    expect(err.raw).toBe(raw);
  });
});

// SEVERAL pack archives handed in one gesture: the batch is a list, and
// each archive is then analyzed on its own.
describe("a batch of pack archives", () => {
  const BATCH = {
    kind: "archives",
    archives: [
      { kind: "archive", archiveName: "a.zip", archivePath: "/home/moi/a.zip" },
      { kind: "archive", archiveName: "b.7z", archivePath: "/home/moi/b.7z" },
    ],
  };

  beforeEach(() => {
    vi.mocked(invoke).mockReset();
  });

  it("is resolved as-is by the picker, the drop and the OS-open facades", async () => {
    vi.mocked(invoke).mockResolvedValue(BATCH);
    await expect(analyzeStructuredArchiveForCreation()).resolves.toEqual(BATCH);
    await expect(analyzeDropRequest()).resolves.toEqual(BATCH);
    await expect(analyzeOsOpenRequest()).resolves.toEqual(BATCH);
  });

  it("is a drift when it holds a single archive", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({
      kind: "archives",
      archives: BATCH.archives.slice(0, 1),
    });
    await expect(analyzeStructuredArchiveForCreation()).rejects.toBeInstanceOf(
      StructuredCreationContractDriftError,
    );
  });

  it("analyzes ONE archive of the batch through its own command, by its pointer", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(ARCHIVE_ANALYZED_SIZE_LEFT_OUT);
    const verdict = await analyzeStructuredArchiveAt({
      archivePath: "/home/moi/a.zip",
    });
    expect(invoke).toHaveBeenCalledWith("analyze_structured_archive_at", {
      input: { archivePath: "/home/moi/a.zip" },
    });
    expect(verdict).toEqual(ARCHIVE_ANALYZED_SIZE_LEFT_OUT);
  });

  it("refuses anything but an analyzed verdict for one archive of a batch", async () => {
    // The per-archive analysis opens no dialog and lists no batch: a
    // `cancelled` or an `archives` answer is a drift, like a broken shape.
    for (const raw of [{ kind: "cancelled" }, BATCH, { kind: "analyzed" }]) {
      vi.mocked(invoke).mockResolvedValueOnce(raw);
      const err = (await analyzeStructuredArchiveAt({
        archivePath: "/home/moi/a.zip",
      }).then(
        () => {
          throw new Error("expected rejection");
        },
        (e: unknown) => e,
      )) as StructuredCreationContractDriftError;
      expect(err).toBeInstanceOf(StructuredCreationContractDriftError);
      expect(err.raw).toEqual(raw);
    }
  });

  it("normalizes the read failure of one archive into an AppError", async () => {
    vi.mocked(invoke).mockRejectedValueOnce({
      code: "IMPORT_FAILED",
      message: "Import impossible: fichier illisible.",
      userAction: "Vérifie que le fichier existe, puis réessaie.",
      details: { source: "file_read", stage: "metadata" },
    });
    await expect(
      analyzeStructuredArchiveAt({ archivePath: "/home/moi/parti.zip" }),
    ).rejects.toMatchObject({
      code: "IMPORT_FAILED",
      message: "Import impossible: fichier illisible.",
    });
  });
});
