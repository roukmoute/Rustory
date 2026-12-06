import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../ipc/commands/device-send", () => ({
  sendArchiveFileToDevice: vi.fn(),
  sendPackToDevice: vi.fn(),
}));
vi.mock("../../ipc/commands/import-export", () => ({
  acceptStructuredArchiveCreation: vi.fn(),
}));

import {
  sendArchiveFileToDevice,
  sendPackToDevice,
} from "../../ipc/commands/device-send";
import { acceptStructuredArchiveCreation } from "../../ipc/commands/import-export";
import type { ArchiveBatchItem } from "../import-export/hooks/use-archive-batch-creation";
import {
  droppedArchiveOutcomeNote,
  droppedArchiveSendJobs,
  droppedArchiveUnavailableReason,
} from "./dropped-archive-jobs";
import type {
  BulkSendProgress,
  BulkSendResult,
} from "./hooks/use-device-pack-bulk-send";

const DEVICE = "0123456789abcdef0123456789abcdef";
const OUTCOME = {
  packUuid: "abababab-abab-abab-abab-ababfac5562d",
  imageCount: 1,
  audioCount: 2,
  alreadyUpToDate: false,
  deviceIdentifier: "fedcba9876543210fedcba9876543210",
};

/** An analyzed archive of the batch: one that holds a pack (`title`), or
 *  one that does not (`null`). */
function analyzed(index: number, name: string, title: string | null): ArchiveBatchItem {
  return {
    index,
    archiveName: name,
    archivePath: `/packs/${name}`,
    step: {
      kind: "analyzed",
      verdict: {
        kind: "analyzed",
        quality: title === null ? "unusable" : "clean",
        state: title === null ? "blocked" : "recognized",
        findings: [],
        ...(title === null
          ? {}
          : {
              creatableSummary: {
                title,
                nodeCount: 3,
                retainedMedia: ["a.mp3"],
                discardedMedia: [],
              },
            }),
        archiveName: name,
        archivePath: `/packs/${name}`,
      },
    },
  };
}

const ITEMS: ArchiveBatchItem[] = [
  analyzed(0, "renard.zip", "Le renard"),
  analyzed(1, "photos.zip", null),
  {
    index: 2,
    archiveName: "perdue.7z",
    archivePath: null,
    step: { kind: "unreadable", message: "Fichier introuvable." },
  },
  analyzed(3, "lune.7z", "La lune"),
];

describe("droppedArchiveSendJobs", () => {
  beforeEach(() => {
    vi.mocked(sendArchiveFileToDevice).mockReset();
    vi.mocked(sendPackToDevice).mockReset();
    vi.mocked(acceptStructuredArchiveCreation).mockReset();
  });

  it("makes one job per archive that holds a pack, named by its story", () => {
    const jobs = droppedArchiveSendJobs(ITEMS, false, vi.fn());
    expect(jobs.map(({ id, title }) => ({ id, title }))).toEqual([
      { id: "dropped-archive-0", title: "Le renard" },
      { id: "dropped-archive-3", title: "La lune" },
    ]);
    expect(droppedArchiveSendJobs([ITEMS[1]!, ITEMS[2]!], true, vi.fn())).toEqual(
      [],
    );
    // An archive that could not be read is left out even when its file is
    // known: there is no story to name, nothing to send.
    const unread: ArchiveBatchItem = {
      index: 4,
      archiveName: "cassee.zip",
      archivePath: "/packs/cassee.zip",
      step: { kind: "unreadable", message: "Lecture impossible." },
    };
    expect(droppedArchiveSendJobs([unread], false, vi.fn())).toEqual([]);
  });

  it("sends the FILE as it is when nothing is to be kept in the library", async () => {
    vi.mocked(sendArchiveFileToDevice).mockImplementation(
      async (_input, onProgress) => {
        onProgress?.({ percent: 12, phase: "preparing" });
        onProgress?.({ percent: 70, phase: "writing" });
        return OUTCOME;
      },
    );
    const onStoryAdded = vi.fn();
    const [job] = droppedArchiveSendJobs(ITEMS, false, onStoryAdded);
    const ticks: BulkSendProgress[] = [];
    await expect(job!.run!(DEVICE, (tick) => ticks.push(tick))).resolves.toEqual(
      OUTCOME,
    );
    expect(sendArchiveFileToDevice).toHaveBeenCalledWith(
      { deviceIdentifier: DEVICE, archivePath: "/packs/renard.zip" },
      expect.any(Function),
    );
    // The library was never asked for anything.
    expect(acceptStructuredArchiveCreation).not.toHaveBeenCalled();
    expect(sendPackToDevice).not.toHaveBeenCalled();
    expect(onStoryAdded).not.toHaveBeenCalled();
    expect(ticks).toEqual([
      { percent: 12, phase: "preparing" },
      { percent: 70, phase: "writing" },
    ]);
  });

  it("adds the story to the library first, then sends that story, when it is to be kept", async () => {
    const order: string[] = [];
    vi.mocked(acceptStructuredArchiveCreation).mockImplementation(
      async (_input, onProgress) => {
        order.push("added");
        onProgress?.(40);
        return { id: "story-1", title: "Le renard" } as never;
      },
    );
    vi.mocked(sendPackToDevice).mockImplementation(async (_input, onProgress) => {
      order.push("sent");
      onProgress?.({ percent: 55, phase: "comparing" });
      return OUTCOME;
    });
    const onStoryAdded = vi.fn((_jobId: string) => {
      order.push("library re-read");
    });
    const [job] = droppedArchiveSendJobs(ITEMS, true, onStoryAdded);
    const ticks: BulkSendProgress[] = [];
    await expect(job!.run!(DEVICE, (tick) => ticks.push(tick))).resolves.toEqual(
      OUTCOME,
    );
    expect(acceptStructuredArchiveCreation).toHaveBeenCalledWith(
      { archivePath: "/packs/renard.zip" },
      expect.any(Function),
    );
    expect(sendPackToDevice).toHaveBeenCalledWith(
      { deviceIdentifier: DEVICE, storyId: "story-1" },
      expect.any(Function),
    );
    expect(sendArchiveFileToDevice).not.toHaveBeenCalled();
    expect(order).toEqual(["added", "library re-read", "sent"]);
    // The library is told WHICH item of the batch landed in it.
    expect(onStoryAdded).toHaveBeenCalledWith("dropped-archive-0");
    // What it is doing is said at every step: the library first.
    expect(ticks).toEqual([
      { percent: null, phase: "adding" },
      { percent: 40, phase: "adding" },
      { percent: null, phase: "preparing" },
      { percent: 55, phase: "comparing" },
    ]);
  });

  it("never calls a send in progress an addition when a creation tick lands late", async () => {
    let lateTick: ((percent: number) => void) | undefined;
    vi.mocked(acceptStructuredArchiveCreation).mockImplementation(
      async (_input, onProgress) => {
        lateTick = onProgress;
        onProgress?.(40);
        return { id: "story-1", title: "Le renard" } as never;
      },
    );
    const ticks: BulkSendProgress[] = [];
    vi.mocked(sendPackToDevice).mockImplementation(async (_input, onProgress) => {
      onProgress?.({ percent: 10, phase: "preparing" });
      // A tick of the creation that settled arrives only now.
      lateTick?.(95);
      onProgress?.({ percent: 60, phase: "writing" });
      return OUTCOME;
    });
    const [job] = droppedArchiveSendJobs(ITEMS, true, vi.fn());
    await job!.run!(DEVICE, (tick) => ticks.push(tick));
    expect(ticks).toEqual([
      { percent: null, phase: "adding" },
      { percent: 40, phase: "adding" },
      { percent: null, phase: "preparing" },
      { percent: 10, phase: "preparing" },
      { percent: 60, phase: "writing" },
    ]);
  });

  it("sends nothing when the story could not be added, and says why", async () => {
    const refusal = {
      code: "IMPORT_FAILED",
      message: "Création impossible.",
      userAction: null,
      details: null,
    };
    vi.mocked(acceptStructuredArchiveCreation).mockRejectedValue(refusal);
    const onStoryAdded = vi.fn();
    const [job] = droppedArchiveSendJobs(ITEMS, true, onStoryAdded);
    await expect(job!.run!(DEVICE, vi.fn())).rejects.toBe(refusal);
    expect(sendPackToDevice).not.toHaveBeenCalled();
    expect(onStoryAdded).not.toHaveBeenCalled();
  });

  it("leaves the story in the library when its send is refused", async () => {
    vi.mocked(acceptStructuredArchiveCreation).mockResolvedValue({
      id: "story-1",
      title: "Le renard",
    } as never);
    const refusal = {
      code: "DEVICE_WRITE_FAILED",
      message: "Envoi impossible.",
      userAction: null,
      details: null,
    };
    vi.mocked(sendPackToDevice).mockRejectedValue(refusal);
    const onStoryAdded = vi.fn();
    const [job] = droppedArchiveSendJobs(ITEMS, true, onStoryAdded);
    await expect(job!.run!(DEVICE, vi.fn())).rejects.toBe(refusal);
    expect(onStoryAdded).toHaveBeenCalledTimes(1);
    expect(onStoryAdded).toHaveBeenCalledWith("dropped-archive-0");
  });
});

describe("droppedArchiveOutcomeNote", () => {
  const story = (id: string) => ({ id, title: id });
  const sent = (id: string): BulkSendResult => ({
    kind: "sent",
    story: story(id),
    packUuid: "abababab-abab-abab-abab-ababfac5562d",
  });
  const upToDate = (id: string): BulkSendResult => ({
    kind: "upToDate",
    story: story(id),
    packUuid: "abababab-abab-abab-abab-ababfac5562d",
  });
  const failed = (id: string): BulkSendResult => ({
    kind: "failed",
    story: story(id),
    error: {
      code: "DEVICE_WRITE_FAILED",
      message: "Envoi impossible.",
      userAction: null,
      details: null,
    },
  });
  const notSent = (id: string): BulkSendResult => ({
    kind: "notSent",
    story: story(id),
  });

  it("says nothing entered the library when nothing did, sent or not", () => {
    expect(droppedArchiveOutcomeNote([sent("a"), failed("b")], new Set())).toBe(
      "Rien n'a été ajouté à ta bibliothèque.",
    );
    expect(droppedArchiveOutcomeNote([], new Set())).toBe(
      "Rien n'a été ajouté à ta bibliothèque.",
    );
  });

  it("counts the stories that DID enter the library, never the answer given", () => {
    expect(droppedArchiveOutcomeNote([sent("a")], new Set(["a"]))).toBe(
      "1 histoire a été ajoutée à ta bibliothèque.",
    );
    expect(
      droppedArchiveOutcomeNote(
        [sent("a"), upToDate("b"), sent("c")],
        new Set(["a", "b", "c"]),
      ),
    ).toBe("3 histoires ont été ajoutées à ta bibliothèque.");
    // One could not be created, one was never reached: neither is counted.
    expect(
      droppedArchiveOutcomeNote(
        [sent("a"), failed("b"), notSent("c")],
        new Set(["a"]),
      ),
    ).toBe("1 histoire a été ajoutée à ta bibliothèque.");
  });

  it("says where to send again a story that entered the library but did not reach the device", () => {
    expect(
      droppedArchiveOutcomeNote([sent("a"), failed("b")], new Set(["a", "b"])),
    ).toBe(
      "2 histoires ont été ajoutées à ta bibliothèque. Relance depuis la bibliothèque l'envoi qui a échoué.",
    );
    expect(
      droppedArchiveOutcomeNote(
        [failed("a"), failed("b"), sent("c")],
        new Set(["a", "b", "c"]),
      ),
    ).toBe(
      "3 histoires ont été ajoutées à ta bibliothèque. Relance depuis la bibliothèque les envois qui ont échoué.",
    );
    // A failure of the creation itself leaves nothing to send again.
    expect(
      droppedArchiveOutcomeNote([sent("a"), failed("b")], new Set(["a"])),
    ).toBe("1 histoire a été ajoutée à ta bibliothèque.");
  });
});

describe("droppedArchiveUnavailableReason", () => {
  it("holds nothing back in front of a free device that receives packs", () => {
    expect(droppedArchiveUnavailableReason(true, false)).toBeUndefined();
  });

  it("says the device is gone, whatever else is true", () => {
    expect(droppedArchiveUnavailableReason(false, false)).toBe(
      "Aucun appareil ne peut recevoir l'envoi pour l'instant : rebranche le tien pour pouvoir répondre.",
    );
    expect(droppedArchiveUnavailableReason(false, true)).toBe(
      "Aucun appareil ne peut recevoir l'envoi pour l'instant : rebranche le tien pour pouvoir répondre.",
    );
  });

  it("says an operation runs on the device", () => {
    expect(droppedArchiveUnavailableReason(true, true)).toBe(
      "Une opération est en cours sur l'appareil : attends qu'elle se termine.",
    );
  });
});
