import { useCallback, useEffect, useRef, useState } from "react";

import {
  acceptStructuredArchiveCreation,
  analyzeStructuredArchiveAt,
} from "../../../ipc/commands/import-export";
import { invalidateLibraryOverviewCache } from "../../library/hooks/use-library-overview";
import type { AppError } from "../../../shared/errors/app-error";
import { toAppError } from "../../../shared/errors/app-error";
import type { ArchiveBatchEntry } from "../../../shared/ipc-contracts/import-export";
import type { StoryCardDto } from "../../../shared/ipc-contracts/library";
import type {
  AnalyzedArchiveVerdict,
  ArchiveCreationOrigin,
  ExternalArchiveVerdict,
} from "./use-archive-creation";

/** Where one archive of a batch stands. */
export type ArchiveBatchItemStep =
  /** Listed, not analyzed yet. */
  | { kind: "waiting" }
  /** It cannot be analyzed (a path that cannot be read, a file that is
   *  gone): the reason, as Rust worded it. Nothing will be created. */
  | { kind: "unreadable"; message: string }
  /** Analyzed: its verdict. It will be created iff the verdict carries a
   *  `creatableSummary`. */
  | { kind: "analyzed"; verdict: AnalyzedArchiveVerdict }
  /** Its story is in the library. */
  | { kind: "created"; story: StoryCardDto }
  /** Its creation failed — the batch went on with the next archive. */
  | { kind: "failed"; error: AppError };

/** One archive of a batch, as the surface lists it. */
export interface ArchiveBatchItem {
  /** Its rank in the batch — the stable key of its row. */
  index: number;
  /** The archive's basename — the only name the surface renders. */
  archiveName: string;
  /** The archive's pointer, round-tripped to the analysis and to the
   *  accept ONLY — never rendered. `null` for an element that cannot be
   *  handed to them at all. */
  archivePath: string | null;
  step: ArchiveBatchItemStep;
}

export type ArchiveBatchStatus =
  | { kind: "idle" }
  /** The archives are analyzed one after the other; `analyzed` counts the
   *  ones already settled. */
  | { kind: "analyzing"; items: ArchiveBatchItem[]; analyzed: number }
  /** Every archive is analyzed: the batch waits for the ONE decision. */
  | { kind: "review"; items: ArchiveBatchItem[] }
  /** The creatable archives are created one after the other: `total` of
   *  them, `done` already settled, the one at `currentIndex` in progress
   *  (`progress` is its integer percent, `null` before its first tick). */
  | {
      kind: "creating";
      items: ArchiveBatchItem[];
      currentIndex: number;
      done: number;
      total: number;
      progress: number | null;
      /** The user asked to stop once the archive in progress is settled. */
      stopRequested: boolean;
    }
  /** The batch settled: `created` stories, `failed` creations, and
   *  `notProcessed` archives left untouched by a requested stop. */
  | {
      kind: "done";
      items: ArchiveBatchItem[];
      created: number;
      failed: number;
      notProcessed: number;
    };

export interface UseArchiveBatchCreation {
  status: ArchiveBatchStatus;
  /** Origin of the current batch (meaningful while `status` is not idle). */
  origin: ArchiveCreationOrigin;
  /** Take a batch — several archives picked, dropped or opened in one
   *  gesture — and analyze each archive, one after the other. Nothing is
   *  mutated. DECLINED (returns `false`, nothing touched) while this
   *  machine is analyzing or creating; a batch under review, or a settled
   *  one, steps aside for the newest gesture. */
  start(
    entries: readonly ArchiveBatchEntry[],
    origin: ArchiveCreationOrigin,
  ): boolean;
  /** Take ONE archive whose verdict an external channel already settled
   *  (a single archive dropped on the window): the batch of that archive
   *  lands DIRECTLY in `review` — it is not analyzed a second time.
   *  DECLINED like [`start`] while this machine is analyzing or creating. */
  startWithVerdict(
    verdict: ExternalArchiveVerdict,
    origin: ArchiveCreationOrigin,
  ): boolean;
  /** Create every creatable archive of the reviewed batch, one after the
   *  other (`Créer les N histoires`). One archive's failure never aborts
   *  the batch. No-op outside `review`, or with nothing to create. */
  acceptCreation(): Promise<void>;
  /** Ask the running creation to stop once the archive in progress is
   *  settled — a creation in flight is never interrupted. */
  requestStop(): void;
  /** Abandon the batch while it is analyzed or reviewed (pure frontend,
   *  NO mutation). */
  abandon(): void;
  /** Reset the machine IFF its batch came from an EXTERNAL channel and is
   *  only DISPLAYED (under review, or settled) — called by the route when
   *  a newer settlement landed in a sibling machine (the last gesture
   *  wins across channels). A picker-origin batch is never touched, nor
   *  a machine analyzing or creating. */
  clearExternal(): void;
  /** Dismiss the settled batch back to idle. */
  dismiss(): void;
}

export interface UseArchiveBatchCreationOptions {
  /** Called after each story of the batch is created, while the hook is
   *  still mounted — the route re-reads the library so the stories appear
   *  as they land, not all at once at the end. */
  onStoryCreated?: () => void;
}

type Phase = ArchiveBatchStatus["kind"];

/**
 * Orchestrates the creation of SEVERAL stories from a batch of pack
 * archives. The batch is a list: each archive goes through the SAME Rust
 * boundary as a single one — `analyze_structured_archive_at` (the picker's
 * analysis without its dialog), then `accept_structured_archive_creation`
 * — sequentially, because each is a full read of an archive and a write to
 * the same library.
 *
 * The single flow's contract holds for the batch as a whole: no mutation
 * before the ONE explicit acceptance; the library cache is invalidated as
 * each story lands; `abandon` is a pure frontend reset.
 */
export function useArchiveBatchCreation(
  options?: UseArchiveBatchCreationOptions,
): UseArchiveBatchCreation {
  const [status, setStatusState] = useState<ArchiveBatchStatus>({
    kind: "idle",
  });
  const [origin, setOrigin] = useState<ArchiveCreationOrigin>("picker");

  // The phase, readable synchronously: the rendered status only flips
  // after a state flush, and two gestures of the same tick must not both
  // see `idle`.
  const phaseRef = useRef<Phase>("idle");
  // The batch as last written — the creation loop reads it without waiting
  // for a render.
  const itemsRef = useRef<ArchiveBatchItem[]>([]);
  const setStatus = useCallback((next: ArchiveBatchStatus): void => {
    phaseRef.current = next.kind;
    itemsRef.current = next.kind === "idle" ? [] : next.items;
    setStatusState(next);
  }, []);

  const onStoryCreatedRef = useRef<
    UseArchiveBatchCreationOptions["onStoryCreated"]
  >(options?.onStoryCreated);
  onStoryCreatedRef.current = options?.onStoryCreated;

  // StrictMode-safe mount flag.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Identity of the batch in hand: every explicit gesture that replaces or
  // drops it moves the epoch, so a settlement of an EARLIER batch (an
  // analysis still in flight when the user abandoned) is dropped — never
  // a resurrected surface.
  const epochRef = useRef(0);
  const stopRequestedRef = useRef(false);

  const analyzeAll = useCallback(
    async (initial: ArchiveBatchItem[], epoch: number): Promise<void> => {
      let items = initial;
      let analyzed = items.filter((item) => item.step.kind !== "waiting").length;
      for (const item of initial) {
        if (item.step.kind !== "waiting" || item.archivePath === null) continue;
        let step: ArchiveBatchItemStep;
        try {
          const verdict = await analyzeStructuredArchiveAt({
            archivePath: item.archivePath,
          });
          step = { kind: "analyzed", verdict };
        } catch (err) {
          // A read failure is THIS archive's: the batch goes on.
          step = { kind: "unreadable", message: toAppError(err).message };
        }
        if (!mountedRef.current || epochRef.current !== epoch) return;
        items = items.map((other) =>
          other.index === item.index ? { ...other, step } : other,
        );
        analyzed += 1;
        setStatus({ kind: "analyzing", items, analyzed });
      }
      if (!mountedRef.current || epochRef.current !== epoch) return;
      setStatus({ kind: "review", items });
    },
    [setStatus],
  );

  const start = useCallback(
    (
      entries: readonly ArchiveBatchEntry[],
      batchOrigin: ArchiveCreationOrigin,
    ): boolean => {
      if (!mountedRef.current) return false;
      // An operation in flight OWNS the machine.
      if (phaseRef.current === "analyzing" || phaseRef.current === "creating") {
        return false;
      }
      if (entries.length === 0) return false;
      epochRef.current += 1;
      const epoch = epochRef.current;
      const items: ArchiveBatchItem[] = entries.map((entry, index) =>
        entry.kind === "archive"
          ? {
              index,
              archiveName: entry.archiveName,
              archivePath: entry.archivePath,
              step: { kind: "waiting" },
            }
          : {
              index,
              archiveName: entry.archiveName,
              archivePath: null,
              step: { kind: "unreadable", message: entry.message },
            },
      );
      setOrigin(batchOrigin);
      setStatus({
        kind: "analyzing",
        items,
        analyzed: items.filter((item) => item.step.kind !== "waiting").length,
      });
      void analyzeAll(items, epoch);
      return true;
    },
    [analyzeAll, setStatus],
  );

  const startWithVerdict = useCallback(
    (
      verdict: ExternalArchiveVerdict,
      batchOrigin: ArchiveCreationOrigin,
    ): boolean => {
      if (!mountedRef.current) return false;
      if (phaseRef.current === "analyzing" || phaseRef.current === "creating") {
        return false;
      }
      // Whatever an earlier gesture left settling is ignored from here on.
      epochRef.current += 1;
      setOrigin(batchOrigin);
      setStatus({
        kind: "review",
        items: [
          {
            index: 0,
            archiveName: verdict.archiveName,
            archivePath: verdict.archivePath,
            // The tag LAST: a verdict handed over with its wire tag
            // (`archive`) is still the analyzed one here.
            step: { kind: "analyzed", verdict: { ...verdict, kind: "analyzed" } },
          },
        ],
      });
      return true;
    },
    [setStatus],
  );

  const acceptCreation = useCallback(async (): Promise<void> => {
    if (phaseRef.current !== "review") return;
    const creatable = itemsRef.current.filter(
      (item) =>
        item.step.kind === "analyzed" &&
        item.step.verdict.creatableSummary !== undefined &&
        item.archivePath !== null,
    );
    const total = creatable.length;
    if (total === 0) return;

    stopRequestedRef.current = false;
    let items = itemsRef.current;
    let created = 0;
    let failed = 0;

    for (let done = 0; done < total; done += 1) {
      if (stopRequestedRef.current) break;
      const item = creatable[done]!;
      setStatus({
        kind: "creating",
        items,
        currentIndex: item.index,
        done,
        total,
        progress: null,
        stopRequested: false,
      });
      let step: ArchiveBatchItemStep;
      try {
        const story = await acceptStructuredArchiveCreation(
          { archivePath: item.archivePath! },
          (percent) => {
            if (!mountedRef.current) return;
            // Only refresh the bar of the archive in progress — a late
            // tick must never move another archive's bar, nor resurrect
            // a settled batch.
            setStatusState((prev) =>
              prev.kind === "creating" && prev.currentIndex === item.index
                ? { ...prev, progress: percent }
                : prev,
            );
          },
        );
        created += 1;
        step = { kind: "created", story };
      } catch (err) {
        failed += 1;
        step = { kind: "failed", error: toAppError(err) };
      }
      // The canonical store may have changed either way (a contract drift
      // still committed in Rust): drop the stale overview snapshot BEFORE
      // the mounted guard, so an unmount mid-batch still reconciles on the
      // next library mount.
      invalidateLibraryOverviewCache();
      items = items.map((other) =>
        other.index === item.index ? { ...other, step } : other,
      );
      // An unmounted route no longer shows the batch: the archive in
      // flight has settled, the next ones are not started blind.
      if (!mountedRef.current) return;
      if (step.kind === "created") {
        try {
          onStoryCreatedRef.current?.();
        } catch {
          // A throwing callback never reclassifies a committed story.
        }
      }
    }

    if (!mountedRef.current) return;
    setStatus({
      kind: "done",
      items,
      created,
      failed,
      notProcessed: total - created - failed,
    });
  }, [setStatus]);

  const requestStop = useCallback((): void => {
    if (phaseRef.current !== "creating") return;
    stopRequestedRef.current = true;
    setStatusState((prev) =>
      prev.kind === "creating" ? { ...prev, stopRequested: true } : prev,
    );
  }, []);

  const abandon = useCallback((): void => {
    // Pure frontend reset — nothing was mutated before acceptance. An
    // analysis still in flight settles into the void (its epoch is gone).
    if (phaseRef.current === "analyzing" || phaseRef.current === "review") {
      epochRef.current += 1;
      setStatus({ kind: "idle" });
    }
  }, [setStatus]);

  const dismiss = useCallback((): void => {
    if (phaseRef.current === "done") {
      epochRef.current += 1;
      setStatus({ kind: "idle" });
    }
  }, [setStatus]);

  const originRef = useRef<ArchiveCreationOrigin>(origin);
  originRef.current = origin;
  const clearExternal = useCallback((): void => {
    if (originRef.current === "picker") return;
    if (phaseRef.current !== "review" && phaseRef.current !== "done") return;
    epochRef.current += 1;
    setStatus({ kind: "idle" });
  }, [setStatus]);

  return {
    status,
    origin,
    start,
    startWithVerdict,
    acceptCreation,
    requestStop,
    abandon,
    clearExternal,
    dismiss,
  };
}
