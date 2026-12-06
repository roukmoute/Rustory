import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../ipc/commands/import-export", () => ({
  analyzeStructuredArchiveAt: vi.fn(),
  acceptStructuredArchiveCreation: vi.fn(),
}));

vi.mock("../../library/hooks/use-library-overview", () => ({
  invalidateLibraryOverviewCache: vi.fn(),
}));

import {
  acceptStructuredArchiveCreation,
  analyzeStructuredArchiveAt,
} from "../../../ipc/commands/import-export";
import { invalidateLibraryOverviewCache } from "../../library/hooks/use-library-overview";
import type { ArchiveBatchEntry } from "../../../shared/ipc-contracts/import-export";
import { useArchiveBatchCreation } from "./use-archive-batch-creation";

function entry(name: string): ArchiveBatchEntry {
  return { kind: "archive", archiveName: name, archivePath: `/packs/${name}` };
}

/** The wire verdict of a creatable archive. */
function creatable(name: string, title: string) {
  return {
    kind: "analyzed" as const,
    quality: "clean" as const,
    state: "recognized" as const,
    findings: [
      {
        aspect: "envelope" as const,
        category: "recognized" as const,
        message: "Le pack de l'archive est présent et lisible.",
      },
    ],
    creatableSummary: {
      title,
      nodeCount: 3,
      retainedMedia: ["cover.png", "intro.mp3"],
      discardedMedia: [],
    },
    archiveName: name,
    archivePath: `/packs/${name}`,
  };
}

/** The wire verdict of an archive that holds no pack. */
function blocked(name: string) {
  return {
    kind: "analyzed" as const,
    quality: "unusable" as const,
    state: "blocked" as const,
    findings: [
      {
        aspect: "envelope" as const,
        category: "blocking" as const,
        message:
          "L'archive ne contient pas de pack lisible : ni descripteur story.json, ni fichiers de pack en clair. Corrige l'archive puis relance l'analyse.",
      },
    ],
    archiveName: name,
    archivePath: `/packs/${name}`,
  };
}

function story(id: string, title: string) {
  return { id, title } as never;
}

/** A promise settled from outside, to hold a call in flight. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Start a batch and wait for its review. */
async function reviewed(
  entries: ArchiveBatchEntry[],
  options?: Parameters<typeof useArchiveBatchCreation>[0],
) {
  const hook = renderHook(() => useArchiveBatchCreation(options));
  act(() => {
    hook.result.current.start(entries, "picker");
  });
  await waitFor(() => expect(hook.result.current.status.kind).toBe("review"));
  return hook;
}

beforeEach(() => {
  vi.mocked(analyzeStructuredArchiveAt).mockReset();
  vi.mocked(acceptStructuredArchiveCreation).mockReset();
  vi.mocked(invalidateLibraryOverviewCache).mockReset();
});

describe("useArchiveBatchCreation", () => {
  it("analyzes each archive in order, then waits for the one decision", async () => {
    const first = deferred<ReturnType<typeof creatable>>();
    vi.mocked(analyzeStructuredArchiveAt)
      .mockImplementationOnce(() => first.promise as never)
      .mockResolvedValueOnce(blocked("b.7z") as never);
    const { result } = renderHook(() => useArchiveBatchCreation());

    let accepted = false;
    act(() => {
      accepted = result.current.start(
        [
          entry("a.zip"),
          entry("b.7z"),
          {
            kind: "unreadable",
            archiveName: "c.zip",
            message: "Création impossible: le système a renvoyé un emplacement non local.",
          },
        ],
        "drop",
      );
    });
    expect(accepted).toBe(true);
    expect(result.current.origin).toBe("drop");
    // Listed at once: the element that cannot be read is already settled.
    expect(result.current.status).toMatchObject({
      kind: "analyzing",
      analyzed: 1,
    });
    // One analysis at a time: the second waits for the first.
    expect(analyzeStructuredArchiveAt).toHaveBeenCalledTimes(1);
    expect(analyzeStructuredArchiveAt).toHaveBeenLastCalledWith({
      archivePath: "/packs/a.zip",
    });

    await act(async () => {
      first.resolve(creatable("a.zip", "Le premier"));
    });
    await waitFor(() => expect(result.current.status.kind).toBe("review"));
    expect(analyzeStructuredArchiveAt).toHaveBeenCalledTimes(2);
    expect(analyzeStructuredArchiveAt).toHaveBeenLastCalledWith({
      archivePath: "/packs/b.7z",
    });
    const status = result.current.status;
    if (status.kind !== "review") throw new Error("review expected");
    expect(status.items.map((item) => item.step.kind)).toEqual([
      "analyzed",
      "analyzed",
      "unreadable",
    ]);
    expect(status.items[2]!.archivePath).toBeNull();
    // Nothing was mutated: an analysis only reads.
    expect(acceptStructuredArchiveCreation).not.toHaveBeenCalled();
    expect(invalidateLibraryOverviewCache).not.toHaveBeenCalled();
  });

  it("holds an already settled verdict as the analyzed one, whatever tag it was handed over with", () => {
    const { result } = renderHook(() => useArchiveBatchCreation());
    // The drop channel hands the verdict over with its own wire tag.
    const wire = { ...creatable("renard.zip", "Le renard"), kind: "archive" };
    act(() => {
      result.current.startWithVerdict(wire as never, "drop");
    });
    const status = result.current.status;
    expect(status.kind).toBe("review");
    if (status.kind !== "review") return;
    const step = status.items[0]!.step;
    expect(step.kind).toBe("analyzed");
    if (step.kind !== "analyzed") return;
    expect(step.verdict.kind).toBe("analyzed");
  });

  it("takes ONE archive whose verdict is already settled straight to the review, without analyzing it again", () => {
    const { result } = renderHook(() => useArchiveBatchCreation());
    const { kind: _kind, ...verdict } = creatable("renard.zip", "Le renard");
    let taken = false;
    act(() => {
      taken = result.current.startWithVerdict(verdict, "drop");
    });
    expect(taken).toBe(true);
    expect(analyzeStructuredArchiveAt).not.toHaveBeenCalled();
    expect(result.current.origin).toBe("drop");
    expect(result.current.status).toEqual({
      kind: "review",
      items: [
        {
          index: 0,
          archiveName: "renard.zip",
          archivePath: "/packs/renard.zip",
          step: { kind: "analyzed", verdict: creatable("renard.zip", "Le renard") },
        },
      ],
    });
  });

  it("declines an already-analyzed archive while a batch is analyzed, and replaces a displayed one", async () => {
    const pending = new Promise<never>(() => {});
    vi.mocked(analyzeStructuredArchiveAt).mockReturnValueOnce(pending);
    const { result } = renderHook(() => useArchiveBatchCreation());
    const { kind: _kind, ...verdict } = creatable("renard.zip", "Le renard");
    act(() => {
      result.current.start([entry("a.zip")], "drop");
    });
    expect(result.current.status.kind).toBe("analyzing");
    let taken = true;
    act(() => {
      taken = result.current.startWithVerdict(verdict, "drop");
    });
    expect(taken).toBe(false);
    expect(result.current.status.kind).toBe("analyzing");

    // Abandoned, then a first verdict shown: a newer one replaces it.
    act(() => result.current.abandon());
    act(() => {
      result.current.startWithVerdict(verdict, "drop");
    });
    const { kind: _other, ...newer } = creatable("lune.zip", "La lune");
    act(() => {
      taken = result.current.startWithVerdict(newer, "drop");
    });
    expect(taken).toBe(true);
    expect(result.current.status).toMatchObject({
      kind: "review",
      items: [{ archiveName: "lune.zip" }],
    });
  });

  it("lists an archive that cannot be read with its reason and goes on", async () => {
    vi.mocked(analyzeStructuredArchiveAt)
      .mockRejectedValueOnce({
        code: "IMPORT_FAILED",
        message: "Import impossible: fichier illisible.",
        userAction: null,
        details: null,
      })
      .mockResolvedValueOnce(creatable("b.zip", "Le second") as never);
    const { result } = await reviewed([entry("a.zip"), entry("b.zip")]);

    const status = result.current.status;
    if (status.kind !== "review") throw new Error("review expected");
    expect(status.items[0]!.step).toEqual({
      kind: "unreadable",
      message: "Import impossible: fichier illisible.",
    });
    expect(status.items[1]!.step.kind).toBe("analyzed");
  });

  it("creates every creatable archive in order and re-reads the library as each lands", async () => {
    vi.mocked(analyzeStructuredArchiveAt)
      .mockResolvedValueOnce(creatable("a.zip", "Le premier") as never)
      .mockResolvedValueOnce(blocked("b.zip") as never)
      .mockResolvedValueOnce(creatable("c.7z", "Le troisième") as never);
    const firstCreation = deferred<never>();
    let firstTick: ((percent: number) => void) | undefined;
    vi.mocked(acceptStructuredArchiveCreation)
      .mockImplementationOnce((_input, onProgress) => {
        firstTick = onProgress;
        return firstCreation.promise;
      })
      .mockResolvedValueOnce(story("s-3", "Le troisième"));
    const onStoryCreated = vi.fn();
    const { result } = await reviewed(
      [entry("a.zip"), entry("b.zip"), entry("c.7z")],
      { onStoryCreated },
    );

    let done!: Promise<void>;
    act(() => {
      done = result.current.acceptCreation();
    });
    // The first creatable archive is in progress: two to create in all —
    // the blocked one is not counted.
    expect(result.current.status).toMatchObject({
      kind: "creating",
      currentIndex: 0,
      done: 0,
      total: 2,
      progress: null,
      stopRequested: false,
    });
    expect(acceptStructuredArchiveCreation).toHaveBeenCalledTimes(1);
    expect(vi.mocked(acceptStructuredArchiveCreation).mock.calls[0]![0]).toEqual({
      archivePath: "/packs/a.zip",
    });
    act(() => firstTick?.(40));
    expect(result.current.status).toMatchObject({ kind: "creating", progress: 40 });

    await act(async () => {
      firstCreation.resolve(story("s-1", "Le premier"));
      await done;
    });
    expect(vi.mocked(acceptStructuredArchiveCreation).mock.calls[1]![0]).toEqual({
      archivePath: "/packs/c.7z",
    });
    const status = result.current.status;
    if (status.kind !== "done") throw new Error("done expected");
    expect(status).toMatchObject({ created: 2, failed: 0, notProcessed: 0 });
    expect(status.items.map((item) => item.step.kind)).toEqual([
      "created",
      "analyzed",
      "created",
    ]);
    // The library is re-read as EACH story lands.
    expect(onStoryCreated).toHaveBeenCalledTimes(2);
    expect(invalidateLibraryOverviewCache).toHaveBeenCalledTimes(2);
  });

  it("keeps a late progress tick away from the next archive's bar", async () => {
    vi.mocked(analyzeStructuredArchiveAt)
      .mockResolvedValueOnce(creatable("a.zip", "Le premier") as never)
      .mockResolvedValueOnce(creatable("b.zip", "Le second") as never);
    let firstTick: ((percent: number) => void) | undefined;
    const second = deferred<never>();
    vi.mocked(acceptStructuredArchiveCreation)
      .mockImplementationOnce((_input, onProgress) => {
        firstTick = onProgress;
        return Promise.resolve(story("s-1", "Le premier"));
      })
      .mockImplementationOnce(() => second.promise);
    const { result } = await reviewed([entry("a.zip"), entry("b.zip")]);

    let done!: Promise<void>;
    await act(async () => {
      done = result.current.acceptCreation();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(result.current.status).toMatchObject({
        kind: "creating",
        currentIndex: 1,
      }),
    );
    // A tick of the FIRST archive arriving late does not move the second's.
    act(() => firstTick?.(90));
    expect(result.current.status).toMatchObject({ currentIndex: 1, progress: null });
    await act(async () => {
      second.resolve(story("s-2", "Le second"));
      await done;
    });
    expect(result.current.status.kind).toBe("done");
  });

  it("never aborts the batch on one archive's failure", async () => {
    vi.mocked(analyzeStructuredArchiveAt)
      .mockResolvedValueOnce(creatable("a.zip", "Le premier") as never)
      .mockResolvedValueOnce(creatable("b.zip", "Le second") as never);
    vi.mocked(acceptStructuredArchiveCreation)
      .mockRejectedValueOnce({
        code: "IMPORT_FAILED",
        message: "Création impossible: l'archive est illisible.",
        userAction: "Vérifie le fichier puis réessaie.",
        details: null,
      })
      .mockResolvedValueOnce(story("s-2", "Le second"));
    const onStoryCreated = vi.fn();
    const { result } = await reviewed([entry("a.zip"), entry("b.zip")], {
      onStoryCreated,
    });

    await act(async () => {
      await result.current.acceptCreation();
    });
    const status = result.current.status;
    if (status.kind !== "done") throw new Error("done expected");
    expect(status).toMatchObject({ created: 1, failed: 1, notProcessed: 0 });
    expect(status.items[0]!.step).toMatchObject({
      kind: "failed",
      error: { message: "Création impossible: l'archive est illisible." },
    });
    expect(status.items[1]!.step.kind).toBe("created");
    expect(onStoryCreated).toHaveBeenCalledTimes(1);
    // The overview snapshot is dropped after a failure too: a creation
    // that failed late may still have written.
    expect(invalidateLibraryOverviewCache).toHaveBeenCalledTimes(2);
  });

  it("lets the archive in progress finish on a requested stop and leaves the rest untouched", async () => {
    vi.mocked(analyzeStructuredArchiveAt)
      .mockResolvedValueOnce(creatable("a.zip", "Le premier") as never)
      .mockResolvedValueOnce(creatable("b.zip", "Le second") as never)
      .mockResolvedValueOnce(creatable("c.zip", "Le troisième") as never);
    const first = deferred<never>();
    vi.mocked(acceptStructuredArchiveCreation).mockImplementationOnce(
      () => first.promise,
    );
    const { result } = await reviewed([
      entry("a.zip"),
      entry("b.zip"),
      entry("c.zip"),
    ]);

    let done!: Promise<void>;
    act(() => {
      done = result.current.acceptCreation();
    });
    act(() => result.current.requestStop());
    expect(result.current.status).toMatchObject({
      kind: "creating",
      stopRequested: true,
    });
    await act(async () => {
      first.resolve(story("s-1", "Le premier"));
      await done;
    });
    // The creation in flight was never interrupted; the next ones never
    // started.
    expect(acceptStructuredArchiveCreation).toHaveBeenCalledTimes(1);
    const status = result.current.status;
    if (status.kind !== "done") throw new Error("done expected");
    expect(status).toMatchObject({ created: 1, failed: 0, notProcessed: 2 });
    expect(status.items.map((item) => item.step.kind)).toEqual([
      "created",
      "analyzed",
      "analyzed",
    ]);
  });

  it("drops an abandoned batch and ignores its late verdict", async () => {
    const pending = deferred<ReturnType<typeof creatable>>();
    vi.mocked(analyzeStructuredArchiveAt).mockImplementationOnce(
      () => pending.promise as never,
    );
    const { result } = renderHook(() => useArchiveBatchCreation());
    act(() => {
      result.current.start([entry("a.zip"), entry("b.zip")], "picker");
    });
    expect(result.current.status.kind).toBe("analyzing");

    act(() => result.current.abandon());
    expect(result.current.status).toEqual({ kind: "idle" });
    await act(async () => {
      pending.resolve(creatable("a.zip", "Le premier"));
    });
    // The verdict of the abandoned batch settles into the void, and the
    // second archive is never analyzed.
    expect(result.current.status).toEqual({ kind: "idle" });
    expect(analyzeStructuredArchiveAt).toHaveBeenCalledTimes(1);
  });

  it("declines a batch while one is analyzed or created, and replaces a displayed one", async () => {
    const pending = deferred<ReturnType<typeof creatable>>();
    vi.mocked(analyzeStructuredArchiveAt)
      .mockImplementationOnce(() => pending.promise as never)
      .mockResolvedValue(creatable("x.zip", "Une histoire") as never);
    const { result } = renderHook(() => useArchiveBatchCreation());
    act(() => {
      result.current.start([entry("a.zip"), entry("b.zip")], "picker");
    });
    // Analyzing: the machine is not rewritten.
    let accepted = true;
    act(() => {
      accepted = result.current.start([entry("c.zip"), entry("d.zip")], "drop");
    });
    expect(accepted).toBe(false);
    expect(result.current.origin).toBe("picker");

    await act(async () => {
      pending.resolve(creatable("a.zip", "Le premier"));
    });
    await waitFor(() => expect(result.current.status.kind).toBe("review"));
    // Under review: the newest gesture replaces it.
    act(() => {
      accepted = result.current.start([entry("c.zip"), entry("d.zip")], "drop");
    });
    expect(accepted).toBe(true);
    expect(result.current.origin).toBe("drop");
    await waitFor(() => expect(result.current.status.kind).toBe("review"));

    // Creating: declined again.
    const creation = deferred<never>();
    vi.mocked(acceptStructuredArchiveCreation).mockImplementation(
      () => creation.promise,
    );
    act(() => {
      void result.current.acceptCreation();
    });
    act(() => {
      accepted = result.current.start([entry("e.zip"), entry("f.zip")], "osOpen");
    });
    expect(accepted).toBe(false);
    expect(result.current.status.kind).toBe("creating");
  });

  it("creates nothing when no archive of the batch can become a story", async () => {
    vi.mocked(analyzeStructuredArchiveAt)
      .mockResolvedValueOnce(blocked("a.zip") as never)
      .mockResolvedValueOnce(blocked("b.zip") as never);
    const { result } = await reviewed([entry("a.zip"), entry("b.zip")]);
    await act(async () => {
      await result.current.acceptCreation();
    });
    expect(result.current.status.kind).toBe("review");
    expect(acceptStructuredArchiveCreation).not.toHaveBeenCalled();
  });

  it("steps aside for a sibling's newer settlement only when fed by an external channel and merely displayed", async () => {
    vi.mocked(analyzeStructuredArchiveAt).mockResolvedValue(
      creatable("x.zip", "Une histoire") as never,
    );
    // A picked batch is never touched.
    const picked = await reviewed([entry("a.zip"), entry("b.zip")]);
    act(() => picked.result.current.clearExternal());
    expect(picked.result.current.status.kind).toBe("review");

    // A dropped batch under review steps aside…
    const dropped = renderHook(() => useArchiveBatchCreation());
    act(() => {
      dropped.result.current.start([entry("a.zip"), entry("b.zip")], "drop");
    });
    await waitFor(() =>
      expect(dropped.result.current.status.kind).toBe("review"),
    );
    act(() => dropped.result.current.clearExternal());
    expect(dropped.result.current.status).toEqual({ kind: "idle" });

    // …but never while its stories are being created.
    act(() => {
      dropped.result.current.start([entry("a.zip"), entry("b.zip")], "drop");
    });
    await waitFor(() =>
      expect(dropped.result.current.status.kind).toBe("review"),
    );
    const creation = deferred<never>();
    vi.mocked(acceptStructuredArchiveCreation).mockImplementation(
      () => creation.promise,
    );
    act(() => {
      void dropped.result.current.acceptCreation();
    });
    act(() => dropped.result.current.clearExternal());
    expect(dropped.result.current.status.kind).toBe("creating");
  });

  it("dismisses a settled batch back to idle, and only a settled one", async () => {
    vi.mocked(analyzeStructuredArchiveAt).mockResolvedValue(
      creatable("x.zip", "Une histoire") as never,
    );
    vi.mocked(acceptStructuredArchiveCreation).mockResolvedValue(
      story("s", "Une histoire"),
    );
    const { result } = await reviewed([entry("a.zip"), entry("b.zip")]);
    act(() => result.current.dismiss());
    expect(result.current.status.kind).toBe("review");
    await act(async () => {
      await result.current.acceptCreation();
    });
    expect(result.current.status.kind).toBe("done");
    act(() => result.current.abandon());
    expect(result.current.status.kind).toBe("done");
    act(() => result.current.dismiss());
    expect(result.current.status).toEqual({ kind: "idle" });
  });
});
