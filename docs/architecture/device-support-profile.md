# Device Support Profile

## Purpose

Authoritative public matrix of the device families, firmware cohorts
and operations Rustory is officially allowed to perform. Every line
here MUST have a corresponding test in
`src-tauri/src/application/device/mod.rs::tests::check_operation_*`
and a domain entry in `src-tauri/src/domain/device/profile.rs`.

The device matrix and the local-artifact registry below are ENUMERABLE
in the pure domain (`src-tauri/src/domain/device/support_matrix.rs`,
`src-tauri/src/domain/import/local_artifact.rs`) and served in-app by
the pure `read_support_profile` command: the classifiers and the
`Profil de support` section in `Aide et réglages` (route `/settings`, see
[ui-states.md#Support Profile Screen Contract](./ui-states.md)) consult
the SAME single truth. The `Consulter le profil de support` gesture
targets that internal settings screen — this document stays the detailed
developer reference.

This document is the source of truth that the
`application::device::check_operation_allowed` capability gate
implements. Any divergence between the matrix below and the gate
behavior is a bug.

## MVP Phase 1 Matrix

| Famille | Cohort firmware | Format métadonnées | Lecture biblio | Inspection histoire | Import histoire | Écriture (transfert) | Envoi archive (STUdio ZIP) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Lunii | Origine v1 (fw 1.x / 2.x) | v3 | ✅ | ✅ | ✅ | ✅ (round-trip d'une histoire importée) | ✅ |
| Lunii | Mid-Gen v2 (fw 3.0 – 3.1) | v6 | ✅ | ✅ | ✅ | ✅ (round-trip d'une histoire importée) | ✅ |
| Lunii | V3 (fw 3.2.x +) | v7 | ✅ | ✅ | ❌ (RE actif — corruption risk) | ❌ (RE actif — même rationale que l'import) | ✅ |
| FLAM | Gen1 (flam_gen1) | — | ✅ | ✅ | ✅ | ✅ (restauration sur le FLAM d’origine) | ✅ |

For a FLAM, the transfer service requires both provenance fields to match.
The backup must come from the connected FLAM and its bytes must match its
stored checksum. The device identifier is independent of the story list.
A transfer writes to a staging directory and publishes the full UUID under
`str/` before updating `etc/library/list`. There is no Lunii `.pi` file.
A deletion reverses that order. The last story may be removed.
A reorder must be an exact permutation of the visible UUIDs. All three
operations use the same mount lock and refuse ambiguous or malformed lists.
Rustory invalidates only the derived `usr/0/library.cache` after publication.

On Linux, closing a writable file on the FLAM's FAT volume mounted with
`flush` took about 100 ms per file in USB tests. Rustory copies files in
order, checks their contents and calls `sync_all` on each one. Up to eight
workers close those synchronized files while the next file is copied.
The writer waits for every close before syncing the staging tree, publishing
the story or cleaning up a failed copy. The post-transfer verification still
checks the full story. Lunii and non-Linux writes close files inline.

The UI keeps the detected family during a refresh to avoid reading the entire
story again. It waits for the current FLAM background scan to settle or time
out before polling again. Explicit refreshes stay available.

`deleteStory` and `reorderStories` are available on both families.
`sendArchive` (STUdio ZIP) is available on every family with a proven
writer: all Lunii cohorts (V1/V2 as well as V3) and the FLAM.
`WriteStory` is available on Origine v1, Mid-Gen v2 and the FLAM
(its round-trip is the restore of its own backups). The realistic
write is the **round-trip of an imported story** (re-writing the opaque
pack bytes back to the device, zero decryption); a story with no
device-format pack for the connected device is not transferable through
that path — but it is sent the same way on **every** supported cohort
through the `SendArchive` pack engine, which synthesizes the pack from
the story's structure — on V1/V2 under the shared XXTEA key (the
per-device key forging the `bt`), on V3 under the device's own content
key, and on the FLAM under the story key/IV its `.mdf` carries (see
"FLAM archive send" below). The single "Envoyer vers la Lunii" gesture
picks the path by the story: a transferable story on a `WriteStory`
device takes the round-trip, every other sendable story takes the pack
engine. The send surface is flat across families — the CTA, the reasons
and the drop copy never name the device differently (the device keeps
naming itself in its chip, its stamps and the round-trip phase names).

The command layer allows 20 seconds for a cold inventory read and up to four hours per FLAM USB copy or verification. The Lunii copy limit remains five minutes.

The writer reports **progress** (bytes / files copied) during the measurable
content-copy step so the UI can show an honest fraction — a named phase otherwise,
never a fabricated value, never 100 % before the terminal. It also signals whether
the **device mutation has started** (`reached_device_mutation`): the staging copy
on the device volume is pre-mutation (the device is untouched), while the atomic
`rename` promotion to `.content/<SHORT_ID>`, the `fsync` of the promoted tree, and
the `.pi` index update are post-mutation. From this the flow derives the two honest
interruption terminals — **`échoué`** (untouched → recoverable) vs **`incomplet`**
(mutation started → the device may hold a partial copy). The invariant stays
**files first, index last** (a pack is never indexed without its content present);
there is **no resume** (a relaunch is a full cycle, and the writer PROVES the
state of an existing target pack — reusing it, replacing it, or refusing an
unprovable one, see "Write on an already-present pack" below — so it converges
safely); orphan staging directories (`.rustory-staging-*`) and set-aside
replaced packs (`.rustory-replaced-*`) are swept best-effort.

**Room on the device, checked before any byte** (the V3 pack engine). The
writer stages the WHOLE pack on the volume, promotes it by `rename`, and only
THEN drops the pack it replaces — so the peak need is the full NEW pack,
whatever the old one weighed, and a replacement discounts nothing. The send
therefore reads the volume's free bytes ONCE (the enumerated mount point that
is the longest prefix of the mount path) and refuses before writing:

| Check | When | What it compares | Wording |
| --- | --- | --- | --- |
| Lower bound | after each asset is normalized, inside the asset loop | the device-ready bytes produced so far, which the assembled pack necessarily carries | `Envoi impossible: il manque au moins {taille} d'espace libre sur l'appareil.` |
| Exact | after the assembly, before the first device byte | the assembled files, summed — each one has a path of its own (a media referenced by several stages is one file, and no two media share a file: see "One file per media on the device" below) | `Envoi impossible: il manque {taille} d'espace libre sur l'appareil.` |

Both carry `details.source = "device_space"`, `cause = "not_enough_space"`, the
`exact` flag and the raw `required_bytes` / `available_bytes` /
`missing_bytes`; the next gesture is `Supprime une histoire de l'appareil puis
relance l'envoi.` The lower-bound check exists to stop a hopeless send DURING
the transcoding instead of at the end of it, and it never overstates what it
knows — hence `au moins`. Neither check ever produces a false refusal: a pack
refused here could not have fitted. The converse is not promised — the model
ignores filesystem slack (cluster rounding, directory entries), so a pack that
fits by a hair can still be refused by the device itself, which keeps its own
`write_rejected` reason. A volume whose free space cannot be read answers
`None`, meaning UNKNOWN and never "full": both checks stand down rather than
refuse a send they cannot justify. Neither check runs while the device may
ALREADY hold the very pack (every file compared so far is the one about to be
written — see "A story the device already holds is not sent again"): a pack
that is not written needs no room. The V1/V2 round-trip write keeps its
reactive terminal (`write_rejected`, whose next gesture already names the
device's free space): it rewrites a pack the device held before, so the case
barely arises there.

**One file per media on the device** (the V3 pack engine). A device pack keeps
its pictures under `rf/000/` and its sounds under `sf/000/`, one file per
media, and its two asset indices — `ri` for the pictures, `si` for the sounds
— list those files as fixed 12-byte entries `000\XXXXXXXX`, in the order the
node index counts them: entry `i` is the 12 bytes found at `12 × i`. The name
of each file is settled ONCE, when the pack's graph is transcoded, and
everything downstream reads that one answer: the `ri` / `si` entry, the
assembled file, the room check.

A DEVICE NAME is exactly 8 characters, each an ASCII digit or an uppercase
ASCII letter (`0-9`, `A-Z`). Every media is written under one, whatever its
source file is called. Its NATURAL name — the last 8 characters of the stem of
its source file name, uppercased — is the starting point:

| The media | Its file name on the device |
| --- | --- |
| Its natural name is a device name, and it is the first picture — or the first sound — of the pack to bear it | That natural name. For a hash-named file (the tools that write the format, the library's media store, an archive Rustory exported) it is the last 8 hexadecimal characters of the file name — the name a device pack has always been written with. |
| Its natural name is a device name that another picture of the pack already bears — and likewise among the sounds | A DERIVED name: 8 uppercase hexadecimal characters taken from a SHA-256 of the media's kind and source reference, drawn again (a salt) for as long as the name drawn is taken. The same pack always gets the same names. |
| Its natural name is NOT a device name | A derived name, drawn the same way. |

"First" is the index order — the order in which the stages first reference
their media. Names are unique WITHIN a kind: pictures and sounds live in two
folders and two indices, so a picture and a sound may bear the same 8
characters, as they always could. The natural names that are kept are settled
before any name is derived, so a derived name never takes the natural name of
another media, wherever that media stands in the pack.

A natural name is no device name in four cases. The first three are packs
that a name written as it stood left unreadable somewhere; the fourth is
replaced as a precaution:

| The natural name | For instance | Written as it stood |
| --- | --- | --- |
| Is shorter than 8 characters | `a.bmp` → `A`, `cover.png` → `COVER` | Its index entry was shorter than 12 bytes, so every entry after it was read from the wrong offset: two pictures `a.bmp` and `assets/cover.png` made the 17-byte table `000\A000\TS/COVER`, where the device reads two entries of 12. |
| Holds a folder separator — a reference inside a folder whose file name is short | `assets/cover.png` → `TS/COVER` | The media landed in a folder of its own, `rf/000/TS/COVER`, instead of the asset folder. |
| Holds a character that is not ASCII | `éé123456.png` → `é123456` | Its 8 bytes were not 8 characters. And when the last 8 bytes began INSIDE a character (`xé1234567.png`, `écoutons.mp3`), cutting the name there stopped the send — and the archive export, which runs the same transcoding — on a crash. The natural name is now cut at the next whole character, and is shorter. |
| Is 8 ASCII characters, one of which is neither a digit nor a letter | `my_story.png` → `MY_STORY`, `le conte.mp3` → `LE CONTE` | Its entry was well formed. It is replaced all the same: the rule keeps digits and letters only, rather than weigh each other character against what a device volume accepts. |

The natural name also remains the short tag a refusal names a media by
(`details.asset`), whatever the media is called on the device.

What it guarantees, for a pack sent from its retained archive and for a pack
laid out from the library alike:

- **Two different media never land on one device file.** Named by their last
  8 characters alone, two media whose names end alike were assembled onto the
  same path: the second replaced the first without an error, and a stage
  showed or played another stage's media. The odds are small for one pack but
  grow with the square of its media count — a collection of thousands of
  media is where they stop being negligible.
- **Every index entry is 12 bytes and every media sits directly in its asset
  folder**, whatever the source files are called: a pack made by hand with
  `cover.png` and `story.mp3`, a reference written `assets/<name>`, an
  accented file name are all sent as a pack the device reads entry by entry.
- **A pack whose natural names are all device names, none of them shared, is
  written byte for byte as before** — every pack of hash-named files without
  a clash: its media keep their natural names, so the format proven against
  real hardware is untouched. Beside the hardware ground-truth tests (which
  need a capture of a real device), a test freezes the assembled files of
  such a pack — their paths, their order, their bytes. A pack with a natural
  name that is no device name is NOT written as it was: the media concerned
  are the same bytes under another name, and their index entries name that
  file.
- **The cover of the device panel follows the name.** It is read back through
  the same index (the `ri` entry of the entry stage, then `rf/000/<name>`),
  so a derived name reads exactly like the natural name of a hash-named file.
  That read-back accepts 8 uppercase HEXADECIMAL characters only: a pack whose
  entry picture keeps a natural name with a letter past `F` (`IMAGE001`) is
  written and indexed like any other, and listed by the panel without its
  cover.
- **The writer never lets one file of a pack replace another.** It stages
  every file with an exclusive create, on the device volume itself — so the
  volume, the only authority on which names it holds for one file, has the
  last word. A file bound for a path that is already taken refuses the send
  (`write_rejected`) while the device still holds what it held before; it is
  never written over the first.

## Detection Strategy

Rustory recognizes a Lunii in two stages:

1. **Auto-mount (Linux only)**: before each scan, Rustory asks
   udisks2 (over D-Bus, via the `zbus` blocking client) to mount any
   block device whose `Drive` path contains "STM" (the signature of
   the STM32-based USB bridge every observed Lunii ships with), whose
   `IdType` is `vfat`, whose `IdUsage` is `filesystem`, and whose
   `MountPoints` are empty. This filter intentionally rejects generic
   USB sticks (SanDisk, Kingston, …) so Rustory never mutates
   unrelated media without the user's intent. macOS and Windows mount
   USB Mass Storage volumes automatically — the auto-mount path is a
   no-op on those platforms. Set `RUSTORY_DEVICE_AUTOMOUNT=0` to
   disable it entirely.
2. **Filesystem scan**: Rustory enumerates mounted USB Mass Storage
   volumes (via `sysinfo::Disks` and the optional
   `RUSTORY_DEVICE_MOUNT_ROOTS` env-injected list) and probes each one
   for the canonical marker set at the volume root:

| Marker | Required | Purpose |
| --- | --- | --- |
| `.md` | ✅ | Primary identifier; first byte = metadata format version |
| `.pi` | ✅ | Device-id payload; hashed (SHA-256, truncated to 32 hex chars) into the opaque `device_identifier` |
| `.bt` | informational | Binary token marker; surfaced for diagnostics but does NOT gate classification — a real Lunii V3 fw 3.3.2 was observed without `.bt` |
| `.ri` | informational | ROM info — not required by the MVP scan |
| `.li` | informational | Library info — not required by the MVP scan |

References (cross-checked across public OSS reverse-engineering
projects AND validated against a physical Lunii V3 sample, 2026-04-26):

- `marian-m12l/studio` (Java) — supports metadata v3 / v6 / v7.
- `o-daneel/Lunii.QT` (Python+Qt) — README documents the marker set
  for V1 / V2 / V3 cross-platform.
- `o-daneel/Lunii.RE` — Ghidra reverse engineering of the STM32
  firmwares; binary constants source.
- physical Lunii V3 fw 3.3.2 (2026-04-26): `.md` 128 B (first byte
  `0x07`) + `.pi` 32 B + `.pi.hidden` + `.cfg` + `.content/` + `.logo`
  + `etc/` — NO `.bt` present. This sample is the empirical proof
  that `.bt` cannot be a required marker.

### FLAM recognition markers

FLAM volumes are recognized during the same stage-2 filesystem scan,
with their own marker set at the volume root. **Lunii precedence is
fixed**: a volume carrying a regular `.md` file is probed as a Lunii
candidate even when `.mdf` coexists — the Lunii probe path is never
altered by FLAM detection. Only a volume WITHOUT a `.md` entry and
WITH `.mdf` enters the FLAM probe: a `.md` entry of any OTHER shape
(directory, broken symlink, special file) keeps the volume out of
BOTH probes — ignored, exactly the pre-FLAM behavior.

| Marker | Required | Rule |
| --- | --- | --- |
| `.mdf` | ✅ | Primary FLAM identifier. Must be a REGULAR file, read no-follow (`symlink_metadata` refusal of symlinks/irregular files, open with `O_NOFOLLOW \| O_NONBLOCK` on Unix, then a `(dev, ino)` re-check of the opened handle against the lstat), within `MAX_METADATA_FILE_BYTES` (4 KiB). An EMPTY `.mdf` still surfaces the candidate (classified `metadataCorrupt` so a broken FLAM is SEEN and explained, never silently skipped); an OVERSIZE `.mdf` means "not a plausible FLAM" and the volume is ignored; a per-volume I/O error (open/read failure) IGNORES the volume and the scan continues — it never escalates to a scan-level error, so a failing FLAM volume cannot mask a healthy candidate on another mount (only the shared scan deadline escalates). |
| `str/` | ✅ | Story content directory. Must be a REAL directory (`symlink_metadata(...).is_dir()`, no-follow — a symlink does not count). Missing ⇒ `metadataUnsupported`. |
| `etc/` | ✅ | Device configuration directory. Same real-directory rule. Missing ⇒ `metadataUnsupported`. |

Knowledge source: public FLAM observations from the `o-daneel/Lunii.QT`
project (the same OSS reference already used for the Lunii marker set).
Detection reads the `.mdf` bytes only to hash the opaque
`device_identifier` (same SHA-256 + volume-serial recipe as `.pi` —
each family's PRIMARY marker is the hashed payload) and deliberately
does NOT parse a version byte. Inventing one would fake a firmware
cohort. Real FLAM cohorts are deferred until the format is confirmed on
physical hardware; the single conservative `Gen1` cohort (`flam_gen1`)
covers every recognized FLAM until then. The internal structure of
`.mdf` is NOT publicly documented: the archive-send pipeline parses its
keying fields (firmware block, SNU, story key/IV — see "FLAM archive
send" below), fail-closed, mirroring the reference implementation
branch-for-branch and hex-validated against a live 2.4.2 device; the
detection path never does.

Linux auto-mount also recognizes an unmounted VFAT filesystem on
the FLAM USB bridge (`303a:819e` in sysfs). Rustory checks the FLAM
markers after mounting. Manual mounts and `RUSTORY_DEVICE_MOUNT_ROOTS`
remain supported.

## Library Inventory

Reading the installed-story inventory of a connected Lunii reuses the
same volume that detection already classified — it does not re-open a
second bridge. The `mount_path` discovered during the scan stays
Rust-side and is handed to the inventory reader; it never crosses IPC.

The `.pi` marker carries **two** readings of the same bytes:

| Reading | Used by | Interpretation |
| --- | --- | --- |
| Opaque payload | detection | hashed (with the volume serial when available) into the `device_identifier` |
| Pack index | inventory | an ORDERED list of installed pack UUIDs, **16 bytes each**, read back to back until EOF |

`.pi.hidden` (same 16-byte layout) lists packs the user hid; it is
optional and read best-effort. The two lists are disjoint: `.pi` =
visible, `.pi.hidden` = hidden.

Each pack owns a sub-folder under `.content/`, named with the **uppercase
last 8 hexadecimal characters** of its UUID (the tail of the canonical
`xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx` form). The inventory reader probes
`.content/<SHORT_ID>` per pack: a missing folder flags an
orphan/ambiguous entry rather than dropping it.

Key properties:

- **No decryption.** Enumerating the inventory touches only the index
  files and folder names. Media ciphering is irrelevant to listing —
  which is why `Lecture biblio` is `✅` for every supported cohort,
  including V3 / metadata v7 (only import/write stay gated for V3).
- **No durable mirror.** The inventory is a transient, instant truth.
  It is held in memory for the current view and re-read on demand; it is
  never persisted into SQLite as a device-content mirror.
- **No on-device title.** The device stores no human-readable title or
  cover for official packs — only the UUID. The inventory reader surfaces
  each entry by its opaque short identifier; the human title is composed
  on top by the title-recognition layer (see below), never asserted by the
  reader itself.

Read bounds (separate from detection):

| Bound | Value | Why |
| --- | --- | --- |
| Detection `.md` / `.pi` cap | `4 KB` (`MAX_METADATA_FILE_BYTES`) | sized for the short marker reads on the scan path |
| Inventory `.pi` cap | `64 KB` (`MAX_PACK_INDEX_BYTES`) | a library over 256 packs has a `.pi` bigger than 4 KB (256 × 16 = 4096); reusing the detection cap would silently truncate the inventory |

> **Known ceiling.** The detection scanner still reads `.pi` under the
> 4 KB cap to compute the identifier, so a device whose `.pi` exceeds
> 4 KB (more than ~256 packs) is not classified as supported and never
> reaches the inventory reader. Raising the detection cap for very large
> libraries is deferred; realistic household libraries stay well under
> this ceiling.

References cross-checked against the same public OSS reverse-engineering
projects as the marker set above (notably the pack-index format: 16-byte
UUIDs in `.pi`, the `.content/<SHORT_ID>` folder convention, and the
"listing needs no key" property).

## Title Recognition & Catalog Policy

The device exposes only UUIDs, so recognizing a story means looking its
UUID up in a LOCAL `UUID → title` index. Resolution is Rust-authoritative
and applies a fixed priority; the wire DTO carries the resolved `title` +
`titleSource`, and the frontend never recomposes the truth.

| Priority | Source (`titleSource`) | Origin | Trust |
| --- | --- | --- | --- |
| 1 | `user` | a name the user typed for the pack | highest — never silently overwritten |
| 2 | `official` | Lunii's commercial catalog, cached locally | verified — the only label shown as "officiel" |
| 3 | `unofficial` | inferred offline from a local story linked to the pack: its import provenance (`story_imports`), the send link written at every successful send (`story_device_packs`), or a local story named by the pack UUID (a synthesized pack) | local-library truth |
| — | (none) | no index covers the pack | shown as "non reconnue" |

The `user > official > unofficial` order is enforced once, in the
application layer; the persistence table (`pack_metadata`) holds one row per
`(pack_uuid, source)` so a user title and an official title can coexist for
the same pack without collision.

**Catalog policy (offline-first / anti-catalog).**

- The `Catalogue officiel` management panel lives in `Aide et réglages`
  (`/settings`). The empty-library `Voir le catalogue` card opens that screen;
  device details expose no catalogue action. This is a metadata cache for title
  and cover recognition, not a source of downloadable audio stories.
- The official catalog is fetched ONLY on an explicit user action ("Récupérer
  / mettre à jour"). There is no implicit network traffic and never any fetch
  during a device read. A 100%-offline alternative imports the catalog from a
  user-provided file.
- The official cache is **disposable**: a refresh replaces every `official`
  row wholesale and never touches `user` rows.
- A downloaded or imported catalog is **untrusted input**: every title is
  normalized + validated with the local-story title rules (NFC + trim +
  denylist + ≤120), every UUID must be canonical; invalid entries are
  skipped, never executed.
- A refresh that parses to **zero** recognized entries is refused (the
  previous cache is kept) so a server blip / wrong-shaped response can never
  silently wipe good titles. Network reads are byte-bounded; the whole
  auth + packs + covers cycle shares one wall-clock budget.
- Honesty: a user-typed or community title is NEVER presented as "officiel".
- A successful refresh or committed file import invalidates frontend cover and
  device-inventory caches even if it settles after leaving settings. Mounted
  consumers re-read the metadata; older pending responses cannot restore stale
  cache entries. Failure or cancellation does not invalidate the existing cache.

**Covers.** The catalog references covers as RELATIVE paths
(`/public/images/packs/…`) under a CDN host. Offline-first forbids fetching
them on display, so covers are downloaded EAGERLY during the explicit network
refresh into a disposable local cache (`{app_data}/catalog-covers/<uuid>.<ext>`):
downloaded bytes are validated by image magic-bytes and bounded, the path is a
fixed `<uuid>.<ext>` (no traversal), and `pack_metadata.thumbnail` stores ONLY
the local file name — never a remote URL. The UI loads a cover via the
`read_pack_cover` command (a local read returning a `data:` URL, no network).
Cover download is best-effort (a failure leaves a pack cover-less, never fails
the catalog); the offline FILE import path caches no cover (that would be
network).

The `unofficial` source is also reserved for a future opt-in community index;
its governance/licensing is out of current scope.

## Story Import Contract

Importing a device story ("Copier dans ma bibliothèque") is a **raw,
structurally validated acquisition without decryption**: Rustory copies
the pack bytes as-is from `.content/<SHORT_ID>` into its managed local
storage and never interprets the ciphered content. This prolongs the
"No decryption" property above — decoding (XXTEA, `ni/li/ri/si` parsing,
media) is the transfer/edition scope of later phases, not the import.

The import is **all-or-nothing per pack**. The declared supported subset
below is the LUNII pack format (a KNOWN format, so its entry names are
validated); the FLAM pack is an UNKNOWN format and follows its own
opaque contract (see "FLAM library inventory & story import"). Closed
set of entry names at the Lunii pack root:

| Entry | Status | Rule |
| --- | --- | --- |
| `ni`, `li`, `ri`, `si` | required | must exist as non-empty regular files |
| `nm`, `bt` | optional | copied when present (regular files) |
| `rf/`, `sf/` | optional asset trees | regular files only, depth ≤ 2 below the tree root |
| `Thumbs.db`, `.DS_Store`, `._*` | OS cruft ignore-list | silently skipped, never copied |
| anything else | refused | unknown entry ⇒ explicit `pack_invalid` refusal, no blind copy |

Bounds (validated before and during the copy):

| Bound | Value | Why |
| --- | --- | --- |
| `MAX_IMPORT_PACK_BYTES` | 2 GiB | a pack beyond this is outside any observed real library |
| `MAX_IMPORT_PACK_FILES` | 4096 | bounds enumeration and manifest size |
| `MAX_PACK_ASSET_DEPTH` | 2 | `rf/` and `sf/` trees are flat in practice (`rf/000/…`) |
| File kind | regular files only | symlinks and special files are refused (`symlink_metadata`) |

Atomicity & provenance:

- Sequence: staging copy (`{app_data_dir}/imports/.staging/`) →
  structural validation → atomic `rename` promotion to
  `{app_data_dir}/imports/<story_id>/` → SQLite commit (canonical
  `stories` row + `story_imports` provenance row). Files first, DB
  second: a DB row must never reference files that are not known to
  exist and be valid. Any intermediate failure cleans the staging and
  leaves no DB row and no orphan folder.
- Provenance is persisted in `story_imports` (link `pack_uuid ↔
  story_id`, source device identifier, SOURCE FAMILY — the closed
  `source_family` set, `'lunii'` here; every row that predates the
  column is backfilled `'lunii'`, the only family the import flow ever
  acquired before it existed — timestamp, file count, total bytes,
  aggregate SHA-256 checksum). The link is UNIQUE on
  `pack_uuid`: re-importing the same pack is refused
  (`already_imported`) while the link exists — even across devices,
  the pack UUID is the content identity.
- **A pack is a device-format pack ONLY for its source family**
  (fail-closed): the preparation and transfer flows read
  `source_family` and treat an imported pack whose family does not
  match the TARGET device's family exactly like a native story — no
  device-format artifact exists for that target, so it is never marked
  transferable and the write plan refuses it (`notTransferable`)
  before a single byte reaches the device.
- The device mount is **never written** (read-only end to end), and
  the import never blocks the UI (async command, bounded budget).
- The wall-clock budget (300 s) is enforced **cooperatively**: the
  deadline is checked between files and between copy chunks. A single
  `read`/`write` syscall blocked by a stalled mount (dying USB bridge,
  hung FUSE) cannot be interrupted mid-call — an accepted MVP residual.
  The copy runs on a background worker, so the UI stays responsive
  regardless; a physically yanked device surfaces as a kernel I/O error
  on the next call. Hard per-syscall bounding is deferred to the
  transfer job contract (post-MVP), which will own cancellable I/O.
- After the atomic promotion, the promoted directory tree AND its
  parent are fsynced BEFORE the SQLite commit, so a post-commit crash
  cannot leave a committed row pointing at directory entries the
  filesystem never persisted (files-first invariant holds across power
  loss).
- A hidden pack (`.pi.hidden`) is importable: hidden is a device-side
  display state, not a content defect.

V3 (metadata v7) stays ❌ for import — the matrix above is unchanged
and the capability gate (`check_operation_allowed(ImportStory)`) is
consulted before any acquisition.

## FLAM library inventory & story import

Sibling of the Lunii "Library Inventory" and "Story Import Contract"
sections above: the FLAM read-side capabilities go through the SAME
shared pipelines (`read_device_library`, `import_device_story` — one
bridge, no parallel flow); only the family-dispatched adapter behind the
`DeviceLibraryReader` / `DevicePackReader` traits changes how the
inventory and the pack bytes are located on the volume. The family is
taken from the re-scanned `DeviceProfile` (Rust authority), never
re-sniffed from the mount.

Knowledge source & certainty: the layout below comes from public FLAM
observations in the `o-daneel/Lunii.QT` project (`pkg/api/device_flam.py`:
`str/` and `str.hidden/` story base dirs, `etc/library/` holding the text
index files `list` and `list.hidden`, story folders named by full
lowercase UUID, ciphered content) — the same OSS reference as the FLAM
recognition markers, with the visible layout confirmed on a physical FLAM running 2.4.2. Every behavior below is therefore fail-closed: if real
hardware diverges, the worst outcome is an EMPTY inventory or an
explicit typed refusal (`pack_missing` / `pack_invalid`) — never a
corruption, never a mount write, never a lying success.

### Inventory (index-founded, like Lunii)

The FLAM inventory is INDEX-FOUNDED: `etc/library/list` plays the role
the `.pi` index plays on a Lunii — the index is authoritative for what
the device library contains.

| Property | Rule |
| --- | --- |
| Visible index | `etc/library/list` — an UTF-8 TEXT file, one canonical lowercase hyphenated pack UUID per line |
| Hidden index | `etc/library/list.hidden` — same shape, read best-effort (like `.pi.hidden`) |
| Read bound | `MAX_PACK_INDEX_BYTES` (64 KiB), read NO-FOLLOW end to end (lstat → `O_NOFOLLOW \| O_NONBLOCK` open on Unix → `(dev, ino)` handle re-check — the hardened reader shared with the `.mdf` probe) |
| Line tolerance | a trailing `\r` is tolerated (CRLF-edited index); empty lines are ignored |
| Malformed line | ignored AND counted into the existing "trailing bytes" diagnostic flag (never a hard failure — the healthy lines still list) |
| Duplicates | deduplicated FIRST-OCCURRENCE (within an index, and across the two indexes — a visible entry wins over a hidden duplicate). The FLAM contract is born hardened here; the Lunii `.pi` duplicate behavior is deliberately NOT changed (family isolation) |
| `list` absent, device still present | the inventory is legitimately EMPTY (a fresh FLAM may not have written it yet — the index is NOT a recognition marker, and the hidden index is not consulted either: the primary index owns the inventory). "Still present" is PROVEN, not assumed: the required recognition markers (`.mdf` regular, real `str/` and `etc/`) are re-probed no-follow when the index reads NotFound |
| `list` absent, markers gone | the same NotFound is also the signature of a mount that vanished mid-read (unplug between the authoritative re-scan and the read): when the marker re-probe fails, the read surfaces a RECOVERABLE failure (`fs_read` / not_found — the honest Lunii behavior), never a lying empty inventory |
| `list` unreadable / not a regular file / oversize | a RECOVERABLE read failure (`DEVICE_SCAN_FAILED`, same error contract as the Lunii inventory read) — never silently folded into an empty inventory |
| Story content | a story's payload is the REAL directory `str/<uuid>/` (visible) or `str.hidden/<uuid>/` (hidden), probed no-follow |
| Index entry without its folder | surfaced as `Contenu incomplet` (visible, not importable) — the index stays authoritative |
| Folder without an index entry | INVISIBLE (never invented into the inventory — symmetric with the Lunii orphan rule) |
| Order | the index order is preserved, visible entries first |
| Budget | the shared 20 s read budget, checked between entries |

### Story import (raw & OPAQUE — structural validation only)

The public documentation of the FLAM story format says it plainly: the
internal format is UNKNOWN. Any per-entry-name whitelist would therefore
be an invention. The honest contract is a RAW, OPAQUE, all-or-nothing
acquisition of the ONE story directory the selected index entry owns —
`str/<uuid>/` for a visible entry, `str.hidden/<uuid>/` for a hidden one
(the index is authoritative: the other root is NEVER consulted, so a
same-UUID folder sitting on the wrong root can never be acquired in its
place) — with STRUCTURAL validation only:

| Property | Rule |
| --- | --- |
| Entry kinds | regular files and real directories ONLY — any symlink or special file refuses the whole pack (`pack_invalid`, no-follow walk end to end; born stricter than the historical Lunii walker). The walk re-probes each directory IMMEDIATELY before recursing into it (shared with the Lunii walk): a directory swapped for a symlink between its lstat and the recursive listing refuses (`details.cause = "dir_swapped_between_stat_and_recursion"`) instead of being followed |
| Entry names | NO whitelist, NO ignore-list — the format is unknown, every regular file is copied verbatim (the pack is opaque) |
| Bounds | reused from the Lunii import: `MAX_IMPORT_PACK_BYTES` (2 GiB), `MAX_IMPORT_PACK_FILES` (4096), `MAX_PACK_ASSET_DEPTH` (2) |
| Empty pack | a story folder holding zero files refuses (`pack_invalid`, `details.cause = "empty_pack"`) |
| Empty directory | a directory with NO file anywhere below it refuses (`pack_invalid`, `details.cause = "empty_directory"`): the manifest/checksum represent files only, so an empty directory cannot round-trip — refused rather than silently importing an altered tree |
| Staging collision | staging writes are EXCLUSIVE, for files (`create_new`) AND directories (`create_dir` tracked per acquisition): two distinct source paths — file or directory — colliding onto one staging path (case-insensitive / Unicode-normalizing local filesystem) refuse (`pack_invalid`, `details.cause = "staging_path_collision"`) — never a silent truncation or a silently merged tree behind an intact-looking manifest |
| Decryption | NONE — the ciphered bytes are copied as-is, never interpreted (no embedded title, no cover, no structure is ever derived) |
| Atomicity & provenance | the SHARED import pipeline unchanged: staging → atomic `rename` → fsync → single SQLite commit. `story_imports.pack_uuid` carries the FLAM story UUID verbatim (the UNIQUE content identity — `already_imported` dedup inherited as-is, across devices too); `source_device_identifier` is the hashed FLAM identifier; `source_family` records `'flam'` durably — the fail-closed fact the transfer/preparation flows consult so an opaque FLAM pack can NEVER be treated as a Lunii device-format pack (it stays `notTransferable` toward a Lunii, exactly like a native story) |
| Default title | `Histoire de mon FLAM ({SHORT_ID})` — the family-correct sibling of the Lunii copy, revalidated by the same title rules; `SHORT_ID` stays the uppercase last 8 hex chars of the UUID |
| Mount | READ-ONLY end to end, never written |
| Refusals | the CLOSED `IMPORT_FAILED` taxonomy is reused verbatim (`already_imported`, `pack_missing`, `pack_invalid`, `pack_oversize`, `device_changed`, `fs_read`, `read_timeout`, …) — no new reason, no new code |
| Bound divergence | if real hardware exceeds a bound (deeper trees…), the refusal is EXPLICIT and actionable; the bound will be adjusted on evidence, never silently |

## FLAM archive send

Sibling of the "Story Import Contract" and the V3 pack-engine sections
above: a STUdio archive dropped on the FLAM's screen — or sent from the
library — goes through the SAME `SendArchive` pack engine as every
Lunii cohort: one gesture, one refusal taxonomy, one known-send memory.
Only the family-dispatched adapters change how the pack is composed and
where it lands. The FLAM is a LUNII-regime family whose pack the device
cipher-checks under the story key/IV, so the engine reads the FLAM's
`.mdf` (below) and hands a `FlamPackAssembler` the device's own keying.
The UI shows no family difference on the send surface (see the matrix
notes above).

### The `.mdf` gives the keying (fail-closed)

The archive-send pipeline — and only it — parses the `.mdf` (126 B on
the live device; the parser accepts anything at least 0x6E bytes):

| Offset | Field | Rule |
| --- | --- | --- |
| `2..0x32` | firmware block | NUL-padded ASCII; the first line is `<version>-<hash>`, the `main: ` / `comm: ` prefixes OPTIONAL (the live 2.4.2 device carries a bare `2.4.2-bc9881da`). The version is the cohort fact: `1.*` is fw 1, everything else fw 2+ |
| `0x32..0x4A` | SNU | NUL-padded ASCII hex, exactly 7 bytes once decoded |
| `0x4A..0x4C` / `0x4C..0x4E` | VID / PID | little-endian (`0x303a` / `0x819e` on the live device) |
| `0x4E..0x6E` | fw 1: the RAW 32-byte `key` file | the story key/IV are SNU-derived (key = `hex(snu) ‖ 2×0x00`, iv = `8×0x00 ‖ hex(snu)[..8]`) |
| `0x4E` / `0x5E` | fw 2+: the raw story key / IV | the 32-byte `key` file is SNU-derived: `hex(snu)(14) ‖ 10×0x00 ‖ hex(snu)[..8]` — the same shape as a V3 forged `bt` |

Fail-closed: a payload too short, a non-ASCII firmware block or SNU, or
an SNU that is not exactly 7 bytes refuses the send before any write —
never guessed. The parser mirrors Lunii.QT's `FlamDevice.__mdf_parse`
branch-for-branch and is hex-validated against the live 2.4.2 device.

### The FLAM pack (what lands under `str/<uuid>`)

| Entry | State | Note |
| --- | --- | --- |
| `ni` | cleartext | the transcoded node index |
| `key` | cleartext, RAW | the 32-byte `key` file content, never ciphered |
| `nm` | cleartext, empty | iff the pack has a night mode |
| `li`, `ri`, `si` | ciphered | pad + cipher, like every LUNII-regime family |
| `rf/000/…`, `sf/000/…` | ciphered | one file per media, the V3 `device_asset_basename` naming |
| `info` | cleartext | `unidecode(title)\n` TWICE, then `0\n`, then `unidecode(title)\n`, then `unidecode(author)` — no trailing newline (the byte-exact layout of the STUdio reference); an absent title takes `Unknown story (maybe a User created story)...`, an absent author `No authors.` |
| `img/thumbnail.lif` | cleartext | iff the source offers a decodable `thumbnail.png` (below) |
| `bt` | — | never present |

Ciphering reuses the V3 512-region regime (`pad_short_ciphered_file` +
`v3_cipher_in_place`) with the story key and IV **word-swapped**
(`reverse_bytes_per_u32`) at cipher time for BOTH firmware cohorts —
the LUNII import regime.

**Identity written onto the device.** The FLAM is the only family that
WRITES the pack's identity on the device — its `info` file (title +
author) and `img/thumbnail.lif` (the cover) — so the engine hands the
assembler a `PackIdentity` for it: the pack's declared title/author (the
planner rides the library title onto synthesized packs; an archive keeps
its declared metadata) and the source's `thumbnail.png`; every other
family ignores it. A missing thumbnail is skipped (a story without a
picture still plays, the pack is sent without its `img/`); an oversize
one is refused like any asset. The send fingerprint (`rustory-send-2`)
sums the title, the author and the cover identity too: they are written
on the FLAM, so a change to them is a change to the write and must
never settle as already there.

### LIF thumbnails

`img/thumbnail.lif` is a QOI-fork stream: a 13-byte header (`"liff"`,
big-endian width/height, the channel byte `0xA2` = RGB565), then one
`0xFE` literal-RGB chunk per pixel (the 5/6/5 value as TWO LSB-FIRST
bytes, alpha dropped, never premultiplied), then the 8-byte end marker
(7×`0x00` + `0x01`). The source is fit into a 104×104 box, shrink-only,
aspect kept (CatmullRom — the closest cubic in the `image` tree to the
reference's PIL BICUBIC). The encoder is validated byte-for-byte against
the STUdio reference (`convert_image.py image_to_liff`); the all-`0xFE`
literal stream is valid on the device: the reference emits exactly this,
and store-synced FLAM stories carry COMPRESSED streams of the same
chunks.

### The write (`str/<uuid>` + text index)

The FLAM branch of `SystemDeviceV3PackWriter` writes the pack to
`str/<FULL-dashed-lowercase-uuid>` with the same staging + exclusive
create + fsync + set-aside + atomic `rename` promotion as the V3 path
(never `.content/<SHORT_ID>`), then publishes the UUID in the
`etc/library/list` TEXT index on a FRESH re-read AFTER the promotion
(the device may have touched the index during the long copy) — an
idempotent append of the single-line entry; the `.pi` binary index is
never created or touched. A story already listed VISIBLE is replaced in
place (the index entry stays one, no set-aside residue); a story listed
HIDDEN is refused — a visible copy would show it twice, and a send never
repairs that ambiguity. The in-flight checks follow the same family
branch: `holds_pack` / `pack_files` / `pack_file_holds` look at
`str/<uuid>` on a FLAM volume and at `.content/<short>` everywhere else.

The known-send memory is family-aware too: the device key a settled
send is compared against is computed from the family's PRIMARY marker
bytes (a FLAM `.mdf`, a Lunii `.md`), so a FLAM send never reads as its
own previous send on a Lunii, or the reverse.

## Refusal Reasons (closed set)

When classification refuses a candidate, the wire DTO carries a
`reason` value from this fixed set. Each value maps to one canonical
panel copy in `docs/architecture/ui-states.md#Disabled Actions and
Reasons`.

| Wire `reason` | Domain `UnsupportedReason` | Trigger |
| --- | --- | --- |
| `firmwareUnsupported` | `FirmwareUnsupported` | Reserved for future per-firmware blocklists |
| `metadataUnsupported` | `MetadataUnsupported` | `.md` first byte is not in `{3, 6, 7}`; FLAM volume missing the required `str/` or `etc/` directory |
| `metadataCorrupt` | `MetadataCorrupt` | `.pi` missing or empty, `.md` empty / oversize, FLAM `.mdf` empty, FS read failed (Lunii probe only — a FLAM `.mdf` I/O failure IGNORES the volume instead, see the FLAM recognition markers; `.bt` is informational only and never gates this reason) |
| `familyUnknown` | `FamilyUnknown` | Reserved for genuinely unknown families. A RECOGNIZED family (Lunii, FLAM) NEVER maps here — FLAM classification failures reuse the same `metadataCorrupt` / `metadataUnsupported` reasons as Lunii |
| `operationNotAuthorized` | `OperationNotAuthorized` | Capability gate refusal at Epic 3 wiring time |
| `multipleCandidates` | `MultipleCandidates` | More than one supported device detected at once — any families: two Lunii, but also a Lunii + a recognized FLAM |

## Capability Gate Contract

`application::device::check_operation_allowed(profile, operation)`:

- Returns `Ok(())` only when `profile.supported_operations.{operation}` is `true`.
- Returns `Err(AppError::DeviceUnsupported)` otherwise, with
  `details = { source: "capability_gate", operation: "<tag>",
  family: "<tag>", firmware_cohort: "<tag>" }`.
- MUST be called BEFORE any device write attempt. NFR17 + NFR18
  fail-closed.
- Its refusal is actionable, never opaque: the `message` and
  `userAction` are both non-empty. The `import_story` refusal (the V3
  case: inspectable but not importable) is surfaced in the device-story
  inspector as `Copie indisponible: profil non supporté` plus a
  `Consulter le profil de support` next gesture — parity with the
  detection panel (see
  [ui-states.md#Device Story Inspection Contract](./ui-states.md)).

Read vs. write coherence (transfer preview): the pre-send comparison
(`read_transfer_preview`, see
[ui-states.md#Transfer Decision / Comparison Contract](./ui-states.md)) is a
**read-only** snapshot. It passes the `ReadLibrary` gate (allowed for every
supported MVP cohort) to enumerate the device inventory; it never attempts a
write. The transfer CTA it sits beside is governed by the `WriteStory`
operation (Origine v1, Mid-Gen v2 and the FLAM): the preview can show *what
would change* while the send stays disabled with its standardized reason. The
preview's `transferable` is the FLAM round-trip fact — the selected backup
came from the connected FLAM (`story_imports` provenance) and is absent from
it; on a Lunii it is `false` by construction, because the Lunii round-trip
gate reads the story card's device-pack flag and the capability matrix, not
the preview.

Read vs. write coherence (story validation / preflight): the per-story
validation (`read_story_validation`, see
[ui-states.md#Story Validation / Preflight Contract](./ui-states.md)) is
also a **read-only** snapshot. Its Lunii-compatibility axis reuses
`read_device_library` (the `ReadLibrary` gate + `classify_lunii`): a verdict is
composed ONLY for a CONFIRMED readable supported device (the `Readable`
outcome, whose identity matched the request), which is compatible by
construction — so no `deviceProfile` blocker is ever emitted in MVP. A re-scan
that no longer resolves to that device (none / unsupported / ambiguous) cannot
prove the present device is the requested one, so it surfaces a recoverable
`device_changed` (a `DEVICE_SCAN_FAILED` transport error), never a compatibility
verdict on an unconfirmed device. The `deviceProfile` axis and its
`UnsupportedReason`-derived causes stay DECLARED in the closed wire taxonomy
(ready for a future device-format validation) but have no live emitter in MVP
Phase 1 — exactly like the `media` / `filesystem` axes. The validation verdict
NEVER consults `WriteStory` — transfer activation stays governed by that gate
(authorized for V1/V2 and same-device FLAM restores, closed on V3) and is orthogonal
to the verdict: a `présumée transférable` verdict never enables the send by itself
(preparation + the write gate do).

Read vs. write coherence (story preparation): the preparation step
(`start_prepare_story` / `read_preparation_state`, see
[ui-states.md#Story Preparation Contract](./ui-states.md)) is a **local**
operation that produces **derived** artifacts. It does NOT require the
`WriteStory` capability and never attempts a device write. It depends on the
device only for its `preflight` phase, which reuses the `ReadLibrary` gate (a
re-scan + identity guard + the read-only validation) to confirm the requested
device before assembly; the assembly phase itself is local and does not need the
device to stay plugged in. Transfer activation stays governed by `WriteStory`
(write-authorized for V1/V2 in MVP Phase 1) and is orthogonal to preparation — a
story can be fully prepared while the send stays gated on the write capability. No
new `SupportedOperation` is introduced: preparation is not a device capability, it
is local derived work. The media transformer it would host is declared but has no
live implementation in MVP (no story type requires transcoding yet).

Read vs. write coherence (story transfer): the transfer step
(`start_transfer_story` / `read_transfer_state`, see
[ui-states.md#Story Transfer Contract](./ui-states.md)) is the FIRST real device
**write**, the pendant of preparation: preparation assembles, locally, what a
transfer would need; the transfer writes it to the device. The `WriteStory`
capability is checked **before any write I/O** (fail-closed): a re-scan + identity
guard confirm the requested device, then `check_operation_allowed(profile,
WriteStory)` must pass. It covers Origine v1, Mid-Gen v2 and same-device FLAM restores.

The writer reuses the safe-write pattern from import: stage on the device volume
(`tempdir_in` at the mount root, never `app_data_dir`) → copy the opaque pack bytes
(read-only from `imports/<story_id>/`, re-checksummed, TOCTOU `lstat`→`fstat`) →
promote atomically (`rename`) to `.content/<SHORT_ID>` → `fsync` the promoted tree
+ parent → update the device index (`.pi`) atomically (append the 16-byte pack
UUID, write a temp + `rename`). Files first, index after: a pack UUID is never
added to `.pi` until its content is safely present. The write is idempotent (a UUID
already present with content is not duplicated), offline (USB only — no network),
and never decrypts.

**Write on an already-present pack (update flow, FR23).** When something sits at
`.content/<SHORT_ID>`, the writer PROVES its state and resolves to exactly one of
THREE provable outcomes — the comparison that matters runs INSIDE the write job
(fresh preflight + state proof), never from a cache or the read-only preview. The
proof is exhaustive and no-follow at every level: the target ROOT itself is
probed `lstat`-first (a symlinked root — dangling or not —, a regular file or a
special entry where the pack folder should be is unprovable; `exists()` would
follow or hide those), then every entry is enumerated AND read in full —
readability is part of the proof, because a replacement verdict leads to deleting
the old content. A non-empty unplanned directory is a CONTAINER, not an entry of
its own: it is traversed and its files decide (only an EMPTY directory — nothing
a files-only pack can explain — is unprovable; refusing every out-of-plan
directory would kill the nominal "another version re-installed" update). And
because the initial proof ages across the staging phase (copy + fsync can be
long), the state is RE-PROVEN ADJACENT to the set-aside mutation — a residual
window of the order of the `rename` itself remains (not eliminable with stdlib
primitives), the same honesty class as the FAT index-without-content window
below.

1. **Identical** (`reused_identical`): every planned file present as a regular
   file with the exact size + SHA-256, and NOT A SINGLE extra entry → the pack is
   already the plan's bytes. Idempotent re-index only; zero content byte written.
2. **Divergent-but-sound** (`replaced_divergent`): any content drift (missing,
   differing or extra files) where EVERY entry encountered is a regular file
   PROVEN readable (opened and read in full during the proof), AND the folder is
   ATTRIBUTABLE to the target UUID: the device index must reference that UUID,
   and NO OTHER indexed UUID may share the target SHORT_ID (the folder name is
   only the last 8 hex — an unindexed divergent folder is an unknown residue or
   a collision with an unindexed UUID, and a BI-INDEXED SHORT_ID collision means
   the folder may hold the other story's only content; both are REFUSED, never
   replaced). When authorized → controlled atomic replacement. The F2
   spirit is preserved — "the old content is never lost before the replacement
   is complete": the new pack is staged IN FULL and fsynced BEFORE any mutation
   (the budget is re-checked after that durability sync AND after the re-proof —
   a mutation never starts over budget); then the state is re-proven, the old
   `.content/<SHORT_ID>` is set aside by a same-volume `rename` to a sweepable
   `.rustory-replaced-*` name (the device mutation starts HERE —
   `reached_device_mutation = true`), the staging is promoted to
   `.content/<SHORT_ID>`, the tree is fsynced, the `.pi` index is converged
   idempotently (the UUID is already there), and the set-aside folder is removed
   best-effort AFTER the fsyncs. An interruption between set-aside and promotion
   is an HONEST `transfert incomplet` (never a false success); a relaunch (always
   a full cycle) converges. Orphan `.rustory-replaced-*` residues are swept with
   the staging residues before any write.
3. **Unprovable** (`device_pack_unprovable`): a non-directory target root, an
   irregular entry (symlink, unplanned EMPTY directory, special file), an entry
   whose bytes could not be read, an unreadable I/O during the proof, or a
   divergent folder that cannot be attributed to the target UUID (not referenced
   by the index, or another indexed UUID shares the SHORT_ID) → REFUSAL with the
   dedicated cause, ZERO device byte modified. Rustory never deletes what it
   cannot understand or attribute (fail-closed); the copy explicitly says
   Rustory is protecting the present content — never that the device refused.

The outcome the writer CONSTATED (`created_new` / `reused_identical` /
`replaced_divergent`) travels to the job's `verified` terminal, where the summary
names it (first send / update / already up to date — see
[ui-states.md#Story Verification Contract](./ui-states.md)). Every outcome —
including `reused_identical` — passes through the SAME full `verify` phase (no
success without verification). A FAT volume has no atomic directory swap: the
index-without-content window between set-aside and promotion is assumed and
classified honestly, exactly like the existing post-promotion interruption.

`SHORT_ID` is the **last 8 hex characters, UPPERCASED**, of the canonical pack
UUID — the same `.content/<SHORT_ID>` folder the library reader enumerates. Cohort
coherence is enforced: the descriptor's target cohort must match the connected
device's cohort. No new `SupportedOperation` is added — `WriteStory` already
exists; the transfer only flips it to `true` for the write-authorized cohorts.

Verification (story transfer, final phase): after a successful write the same job
runs a read-only **`verify`** phase. It re-scans the device and re-reads its
inventory through the `ReadLibrary` gate (true for every supported cohort) — **no
new `SupportedOperation`**: verification is a *re-read*, not a new capability. For
an opaque imported pack it proves, offline and key-free: the UUID is indexed in
`.pi`, the `.content/<SHORT_ID>` folder is present, and the written bytes
re-checksum to the prepared artifact's baseline (the exact import aggregation). It
**cannot** decrypt, parse `ni/li/ri/si`, or inspect media — `transférée et
vérifiée` means byte fidelity + indexing confirmed, never a semantic content
validation. Because `verify` only runs after a write (gated `WriteStory`), the
success path is demonstrable on **Origine v1 / Mid-Gen v2 or a fake mount only**;
**V3 stays write-blocked**, so it never reaches `verify` (it keeps refusing before
the write). The verify verdicts (`verified` / `partial` / `failed`) are job states,
never new `SupportedOperation`s or error codes.

Resume / relaunch (story transfer): the durable `transfer_jobs` memory that lets the
panel re-offer `Relancer` after an app restart (see
[ui-states.md#Transfer Resume Contract](./ui-states.md)) introduces **no new
`SupportedOperation`**. A `Relancer` re-runs the WHOLE transfer cycle through the
same `start_transfer_story` path, so it reuses the `WriteStory` gate unchanged
(Origine v1, Mid-Gen v2 and same-device FLAM restores) with a FRESH
device identity re-validated before any write — never the stored, now-stale
`device_identifier`. Reading / writing / purging the memory is a local SQLite
operation, gated by nothing device-side.

Adding a new operation:

1. Add a boolean field on `SupportedOperations`.
2. Add the matching `SupportedOperation` enum variant + diagnostic tag.
3. Update the matrix above with the per-cohort allow value.
4. Add a per-cohort × per-operation test in `tests::check_operation_*`.

Adding a new cohort:

1. Add a `LuniiFirmwareCohort` variant + diagnostic tag.
2. Add the metadata-version → cohort branch in `classify_lunii`.
3. Update the matrix above with the operation values.
4. Add a per-version classification test.

Adding a new family:

1. Add a `DeviceFamily` variant, a per-family firmware-cohort enum
   wired into the `FirmwareCohort` sum (with its diagnostic tags), and
   a per-family `CandidateFacts` variant (a candidate is mono-family by
   construction — a bi-family candidate must stay unrepresentable).
2. Add the family's marker probe to the scanner (documented in a
   "recognition markers" table above) and the pure classification
   function (`classify_<family>`) producing a `DeviceProfile`.
3. Update the matrix above with one line per cohort. A recognized
   family with zero activated capability keeps every operation ❌ —
   recognition and capability are separate facts.
4. Extend the gate tests in `tests::check_operation_*` (one matrix
   line = one test, all four operations covered), the wire DTO
   variants (+ contract tests), the TS guard family⇔cohort⇔version
   combinations, and the UI labels (`product-language.md` Change
   Control first).
5. When a READ capability activates, the adapter contract covers the
   DOWNSTREAM too: implement the family's inventory reader and pack
   acquirer as internal dispatch branches behind the SHARED
   `DeviceLibraryReader` / `DevicePackReader` traits (one implementation
   per trait, family passed as a parameter from the re-scanned profile —
   never re-sniffed from the mount). The shared pipelines
   (`read_device_library`, `import_device_story`) stay family-agnostic:
   only the source location/walk is family-dispatched, and the historical
   family paths stay verbatim (isolation between families is the adapter
   contract). Document the family's inventory & import section in this
   file FIRST (sibling of "FLAM library inventory & story import").

Both or none, never one without the other (the `family.rs` invariant):
a family variant without its matrix/registry entries — or the reverse —
is a bug.

A line in the matrix that has no test is a bug — the test enforces
that the gate behavior matches the published policy.

## Deleting stories from the device

`DeleteStory` authorizes ONE kind of device mutation: delisting a pack from
the device's index and removing its content folder. It is `true` for every
Lunii cohort and FLAM Gen1. One story (`delete_device_story`) and
several in one gesture (`delete_device_stories`) follow the same contract
(`application::device::delete`):

| Step | Rule |
| --- | --- |
| Input | the device identifier + one canonical pack UUID, or a list of them (distinct, 1 ≤ n ≤ 4096) in the order they are deleted; validated client-side and again at the command boundary |
| Authority | ONE live re-scan must resolve to the requested device (`device_changed` otherwise), then the `DeleteStory` gate runs BEFORE any byte is touched. A batch is one engagement: the device's identifier follows its pack index, so a batch driven as one command per pack would have to re-detect the device between two deletions |
| Per pack | INDEX FIRST (the pack is delisted by an atomic index rewrite: temp file → fsync → rename), CONTENT SECOND (its `.content/<short id>` folder is removed, no-follow), under the mount write lock. An interruption can only orphan content, never leave an index entry pointing at deleted content |
| Hidden packs | a pack the wheel index (`.pi`) does not list is looked up among the packs another tool masked (`.pi.hidden`) and deleted from there the same way; the wheel index stays byte-identical. A hidden index that is absent or unreadable lists nothing |
| Already absent | a pack listed in neither index is an idempotent no-op (`wasPresent = false`; `notPresent` in a batch), never an error |
| Last story | the ONLY pack `.pi` lists is never deleted: `last_story` (`Suppression impossible: c'est la dernière histoire de l'appareil.` → `Ajoute une autre histoire à l'appareil avant de supprimer celle-ci.`), ZERO byte written. A volume is recognized as a device by the packs its `.pi` lists (see "Detection Strategy"): emptied, it would read as a volume whose markers are incomplete and could no longer be added to. The hidden index may be emptied — no device is recognized by it |
| Batch stop | a pack the device refuses (`delete_rejected`) or the last story STOPS the batch. The outcome lists every requested pack as `deleted`, `notPresent`, `failed` (the one it stopped on) or `notAttempted`, with the refusal. The packs already deleted stay deleted, which is why a stop is part of the outcome and not a rejection |
| Outcome | single: `{ packUuid, wasPresent }` + a `DeviceStoryDeleted` diagnostics event; batch: `{ results, failure }` + `DeviceStoriesDeleted` (`family`, `firmware_cohort`, `requested`, `deleted`, `not_present`, `stopped`, `elapsed_ms` — counts only, never a pack identifier). A refusal before the first write logs `DeviceStoryDeleteFailed { source, elapsed_ms }` |
| Progress | a batch streams how many packs are settled over a channel — a signal only; the settled outcome is the returned value |
| Budget | 60 s for the re-scan (`DELETE_DEVICE_STORY_BUDGET`), same timeout discipline as the other device writes |

The local library is never touched: deleting a story from the device is
independent of any local copy (see
[ui-states.md#Deleting from the device](./ui-states.md)).

## A story the device already holds is not sent again

The pack engine (`SendArchive`) never writes twice the same story to the same
device. It finds out in one of two ways, the second being the authority of
last resort: BEFORE a single byte is written, what the device holds is
compared with what the send is about to write.

### What the library remembers

What tells "the same" is computed and remembered locally:

| Fact | What it is | Where it comes from |
| --- | --- | --- |
| Source fingerprint | ONE SHA-256 of what a send is built FROM: a pipeline version, the pack's identity, its transcoded graph (the four index files, the night mode), and for each media the name it takes on the device and the IDENTITY of its source bytes | `application::device::send::source_fingerprint`, BEFORE any media is read or converted — so it costs the same for a 3 GB pack as for a small one. A media of the library is named by its content, so its file name is its identity; a media of a retained archive is identified by the CRC-32 and size the archive's own directory records (no entry is decompressed) |
| Device key | SHA-256 of the device's metadata marker (`.md`) | `compute_device_key`. The detection identifier hashes `.pi` and changes with every pack added or removed; the metadata marker carries what makes a device itself (its serial and, on a V3, its content key) and no pack rewrites it. Local only: it never crosses the wire and appears in no log |
| Content manifest | ONE SHA-256 of the paths and sizes of the files the pack folder held when the device was last KNOWN to hold the story | `pack_manifest`, compared without ASCII case (a FAT volume may hand a name back in another case) |

A send records the three, per story AND device (`story_device_sends`, one row
per pair, the last send to that device wins; it cascades with the story),
whenever it leaves the device KNOWN to hold the story: it wrote the pack, or
it found it there (see below). `story_device_packs` keeps one row per story
and could not say whether a SECOND device holds the story as it is now.

A record says "this device holds this pack as THAT story was sent". It stops
being true the moment the pack is WRITTEN there from anything else, and the
manifest it keeps (names and sizes) would not tell the rewritten pack from
the one it replaced. So a write FORGETS what was remembered of that pack on
that device for every other story (`forget_sends_of_pack`): a story of the
library written there forgets the records of the other stories bearing the
same pack; a pack archive file written there without a story (see "Sending
a pack archive file without adding it to the library") forgets them all. The
next send of a forgotten story looks at the device itself again. A send that
wrote nothing forgets nothing.

`send_pack_to_device` settles at once — `alreadyUpToDate: true`, nothing
read, converted or written — when ALL of this holds, checked at the moment of
the send:

1. a send of this story to this device key is remembered, as this pack;
2. its source fingerprint equals the one computed now;
3. the device still lists the pack on the wheel and its folder holds exactly
   the files of the remembered manifest — same paths, same sizes
   (`DeviceV3PackWriter::holds_pack`: names and sizes only, no file content is
   read; a link or a special file in the folder is never followed and answers
   "not held"; the files an operating system drops in a folder it browsed —
   macOS `._<name>` and `.DS_Store`, Windows `Thumbs.db` and `desktop.ini` —
   are not counted: the device ignores them).

### What the device holds

When the library remembers nothing that settles it — the story went to the
device before sends were remembered or from another computer, it changed, the
folder is no longer the remembered one, or the local record cannot be read (a
record that cannot be read is a record that is not there: the send never
fails, and never skips, on a broken local store) — the pack is prepared as
for any send, and the device is compared with it, cheapest proof first
(`application::device::device_copy::DeviceCopy`):

| Step | What is compared | What it costs |
| --- | --- | --- |
| 1. Before any media is read | The pack is listed on the wheel. The files that need no media — `ni`, `bt`, `li`, `ri`, `si` — are BYTE FOR BYTE the ones about to be written. The night-mode marker `nm` is there exactly when the pack has one. A file is there for every media | One listing of the pack folder and five small reads. Those files say everything of a pack but the bytes of its media: its graph, the device it is ciphered for (`bt`, and the ciphering of `li` / `ri` / `si`), the name of each media |
| 2. As each media reaches its device format | The device's file of that name has the same SIZE | Nothing: the listing of step 1 told the sizes |
| 3. Once every media is ready and none differed | Each media, read back from the device, BYTE FOR BYTE (`DeviceV3PackWriter::pack_file_holds`) | One read of the pack from the device — the only step that costs one, run only for a pack that passed the two others |

The first difference settles it: the pack is written exactly as it always
was, and nothing more is read from the device. Without one, NOTHING is
written, the outcome is `alreadyUpToDate: true`, and the send is recorded —
with the manifest of the folder as it stands — so the next send of that
story to that device settles at once.

Rules of that comparison:

- The media are read back WHOLE. Names and sizes alone would not do: a media
  edited in its middle keeps its name (a hand-named archive, a device pack
  imported as it was) and may keep its size, and the device would then be
  called up to date for good while it plays the old one. Reading a pack back
  costs less than writing it — the same bus, without the flash write — and
  it is paid once per story and device.
- A file the pack does not name is IGNORED, as the device ignores it: it
  never makes a pack "another pack", and rewriting everything to drop it
  would be the very waste this avoids. The one exception is `nm`, which the
  device does read: a pack without a night mode must find nothing under
  that name, file or folder.
- A pack the device may already hold needs no room there: the free-space
  checks of the send ("Room on the device, checked before any byte" above)
  only apply from the first file known to differ — and then to everything
  normalized so far, since all of it will be written. A device full to the
  last byte is therefore still told to hold a story it holds.
- Nothing is skipped on the strength of this comparison without the
  preparation: converting a media is what tells its device bytes. A story
  whose sounds are transcoded is therefore transcoded once to be recognized,
  and settles at once from then on.
- A source file that a picture AND a sound both name is one asset: it is
  normalized once, as the picture it is met as first, and both files of the
  pack carry those bytes — what the whole-pack assembly always gave.
- The device volume is untrusted input: a folder that is no plain tree of
  regular files, that holds more files (65 536), more folders (1 024) or
  more levels (8) than any pack, is "nothing provably there".

### The stamp of the inventory

The device inventory stamps a pack `upToDate` on the three remembered facts
(`application::device::send_record::packs_held_as_sent`): the library uses
the stamp to withhold the send before the click (see
[ui-states.md](./ui-states.md)), so the stamp must never say more than the
send would. A pack the device lost a file of, whose file changed size, that
gained a file or that another tool rewrote is NOT stamped: the story is
offered for sending, and the send — which looks at the device — puts it back
or finds it whole. A story nothing is remembered of is not stamped either:
no cheap look at the device proves the bytes of its media, so the proof is
left to its send. The stamp costs one directory walk per pack sent from this
library and unchanged since (names and sizes only), run after the library
read and off the async runtime; a walk that cannot run stamps nothing.

### Pipeline version and diagnostics

`SEND_PIPELINE_VERSION` is part of every fingerprint. It MUST be bumped
whenever the same source would be written differently (graph transcoding,
image or audio normalization, pack assembly): every remembered fingerprint
then differs, each story is prepared once more, and the comparison with the
device decides, byte for byte — a pack the new pipeline writes differently
is rewritten, one it writes the same is recognized.

Every send event says what was sent through `sent_from`: `library` (a story
of the library) or `file` (a pack archive sent as a file, see below).
A send settled without a write logs `DevicePackAlreadyUpToDate` with its
`proof` — `remembered_send` or `device_files`. A send that wrote logs
`DevicePackSent` with `device_copy`, what the device held of the pack before
the write: `absent`, `other_index` (another graph, another device's
ciphering, other media names) or `other_media` (the same index files, a
media missing or different). Tags, counts and elapsed time only — no pack
identifier.

## Sending a pack archive file without adding it to the library

`send_archive_file_to_device` sends a pack archive FILE to the connected
device and keeps nothing of it in the library — the story ends up on the
device only. It is the answer `Non, seulement sur la Lunii` to the question
asked when pack archives are dropped on the device's screen (see
[ui-states.md#Drop Intent Contract](./ui-states.md)). A library story costs
its row, its media in the store and, for a pack archive, the archive itself:
about twice the size of the pack on the computer. A pack that is only meant
for the device needs none of it.

| Aspect | Rule |
| --- | --- |
| Input | `{ deviceIdentifier, archivePath }`, closed (`deny_unknown_fields`). `archivePath` is the pointer the drop analysis handed the frontend, round-tripped: never rendered, persisted or logged, and no authority — the archive is analyzed from zero |
| Gate | The device is re-scanned and gated on `SendArchive` BEFORE the archive is touched (an archive to convert can take minutes; a device that is gone is known before them), then again by the send itself |
| The documented archive (a zip carrying `story.json` and its `assets/`) | Sent straight from the dropped file: NOTHING is written on the computer |
| Any other archive that holds a pack (the same pack in a 7z, a device pack in the clear, one ciphered under the shared V1/V2 key) | Written as the documented archive in the staging area of the archive store (`source-archives/.staging/send-*`, the same volume, never the system's temporary folder), sent from there, and REMOVED once the send settled — sent, found on the device, or refused. A crash leaves it to the boot sweep of that staging area |
| Engine | The very engine of `send_pack_to_device`, with nothing remembered: the pack is prepared, the device is compared with it byte for byte, and it is written unless the device already holds it (`alreadyUpToDate`) |
| What the library keeps | Nothing: no story, no retained archive, no media, no record of the send (`story_device_sends` and `story_device_packs` are keyed by a story). The only local trace is the pack's TITLE (`pack_metadata`, keyed by the pack UUID, `source = Unofficial`: `set_archive_title`) — the title the creation flow would give the story (the descriptor's, else the archive's name) — so the device's list names a story no library row names. It is an archive's title, never passed off as one the user typed: a typed title, the official catalog and a library story of that pack all outrank it, and the list labels it `Titre non-officiel`. A send that WROTE the pack also forgets what the library remembered of that pack on that device (see "What the library remembers") |
| Outcome | The outcome of `send_pack_to_device` (`packUuid`, counts, `alreadyUpToDate`, the identifier the device answers to once settled) |
| Progress | The ticks of `send_pack_to_device`. Writing the documented archive of a converted one is part of `preparing` and takes the first 20 % of the scale; the send's own scale then fills the rest |
| Refusals | The send's own, plus, all `DEVICE_WRITE_FAILED` with `details.source = "archive"`: `invalid_path` (`Envoi impossible: l'emplacement de l'archive est invalide.`), `missing_file` (`… le fichier de l'archive est introuvable.` — the file was looked at when it was dropped, and in a batch its turn can come much later: a file that is gone is said to be gone, never to hold no pack), `archive_name` (`… le nom de l'archive ne peut pas être utilisé par Rustory.`), `not_a_pack` (`… cette archive ne contient pas une histoire que Rustory sait lire.`), `conversion` (`… l'archive n'a pas pu être préparée sur cet ordinateur.` — `Vérifie l'espace libre de ton disque puis réessaie.`) |
| Diagnostics | The three send events, with `sent_from: "file"` (`"library"` for a story of the library). Tags, counts and elapsed time only — never a path |

A story sent this way cannot be taken back from the device by Rustory when
the device's profile closes `ImportStory` (every V3): the dropped file is
the only way to send it again, which the question says before the answer.

## Reordering the wheel order

`ReorderStories` is the seventh operation of the capability matrix: it
authorizes ONE device mutation — rewriting the visible pack index (`.pi`
on a Lunii) in a new order, the order the device plays / the child scrolls
through. It is `true` for every Lunii cohort (Origine v1, Mid-Gen v2, V3 —
the index rewrite is the exact write already proven by the delete and send
flows) and for FLAM Gen1, which uses `etc/library/list`.

Contract of `reorder_device_stories` (`application::device::reorder_device_stories`):

| Step | Rule |
| --- | --- |
| Input | the device identifier + the COMPLETE list of the device's visible pack UUIDs in the new order (canonical lowercase hyphenated, distinct, 1 ≤ n ≤ 4096); validated client-side and again at the command boundary |
| Authority | a live re-scan must resolve to the requested device (`device_changed` otherwise), then the `ReorderStories` gate runs BEFORE any byte is touched |
| Permutation check | the requested list must be a STRICT permutation of the index just read under the mount write lock — same UUIDs, same count, no extra, no missing. Any drift is refused as `reorder_diverged` (`Réorganisation impossible: la liste des histoires de l'appareil a changé entre-temps.` → `Relance la lecture de l'appareil, puis déplace à nouveau l'histoire.`), ZERO byte written |
| Identity | an order identical to the device's answers `changed = false` and writes nothing |
| Write | the new index is produced by `domain::transfer::reorder_pack_index` (pure: bytes in, bytes out; the 16-byte entries are moved, never re-encoded) and written through the same atomic `.pi` writer as the send / delete flows (temp file → fsync → rename), under the mount write lock. Hidden entries (`.pi.hidden`) are never touched |
| Outcome | `{ count, changed, deviceIdentifier }` + a `DeviceStoriesReordered` diagnostics event (`family`, `firmware_cohort`, `count`, `changed`, `elapsed_ms`); a refusal logs `DeviceStoriesReorderFailed { source, elapsed_ms }` |
| Identifier after the write | `deviceIdentifier` is the identifier the device answers to ONCE the order is written — it follows the pack index, which a reorder rewrites. Read back by a re-scan of the same mount after a write; the engaged identifier when nothing was written (`changed = false`); `null` when the device can no longer be read as that volume (unplugged right after the write, another device in its place). It lets the next move name the same device at once, with no detection in between |
| Budget | 60 s (`REORDER_DEVICE_STORIES_BUDGET`), same timeout discipline as the other device writes |

Content folders are never moved, renamed or rewritten: the wheel order is
the index order alone, so a reorder can never leave the device with a
partial pack — the two honest terminals of a send (`échoué` / `incomplet`)
do not exist here. The frontend shows the order asked for at once, as a
request and never as a truth: it is dropped on a refusal, and the inventory
read after the write stays the authority (see
[ui-states.md#Order on the device (wheel order)](./ui-states.md)).

## Node Media Source Formats

The support profile also covers the **source media** a parent may associate with
a node while editing a native story (see
[ui-states.md#Story Node Editor Contract](./ui-states.md)). These are the user's
own local files; the editor stores them as-is and **never transcodes** them.

| Media | Accepted source formats | Recognized by |
| --- | --- | --- |
| Image | PNG, JPEG | magic bytes (signature), never the file extension |
| Audio | MP3, WAV, OGG | magic bytes (signature), never the file extension |

- The set is **closed**: anything not listed is refused at attach time as a real
  block (`MEDIA_INVALID`, surfaced inline at the media slot), never written.
- Each file is read **bounded** by a byte ceiling; an oversize or unreadable file
  is refused the same way.
- **This is an EDITING contract, never an import one**: the attach is
  slot-directed and single-phase (the `Ajouter`/`Remplacer` gesture ON the slot
  is the consent, the filtered picker is the selection, the mutation is
  direct). A media file dropped on the WINDOW is therefore NOT a supported
  import artifact — it receives the calm envelope verdict of the file-import
  flow (see [ui-states.md#Drop Intent Contract](./ui-states.md)); dropping a
  media ON A NODE SLOT would need slot inference plus a "visible before
  mutation" confirmation surface and stays a dedicated deferred workstream.
- **No transcoding happens here.** Converting a source media to a device-format
  pack (`rf/` images, `sf/` sounds) remains a transfer/preparation concern — the
  media transformer stays declared but not implemented (no story type requires
  transcoding yet). Associating a source media to a node is editing, not a device
  capability: it introduces no `SupportedOperation`.
- **The native canonical model is a node graph** — one or more ordered nodes, a
  designated start node, and per-node option links toward other nodes. Editing
  that graph (adding, moving, deleting nodes; linking options) is pure local
  editing and introduces no device capability either. Converting the canonical
  node graph to a device pack layout (stage/action nodes, transitions) remains
  EXPLICITLY out of scope: the story transcoder stays declared but not
  implemented, and a native story — single-node or multi-node — stays
  non-transferable at the write-plan gate until it exists. Editing an imported
  story within its declared edit scope — and resolving its import review by
  doing so — changes NOTHING at that gate: a corrected `.rustory` import stays
  non-transferable (no pack files), a locally renamed device pack stays
  transferable.

## Local Artifact Import Contract

The support profile covers **local artifacts** as well as devices. A local
artifact is imported through the file flow (`Importer une histoire`, see
[ui-states.md#Local Artifact Import Contract](./ui-states.md)) — the inverse of
the `.rustory` export — never through the device flow. Each supported artifact
type is documented here with its format contract: what is recognized, what is
ambiguous, and what blocks the import. Anything not explicitly listed is refused
(no implicit format).

The **OS open channel** (a file opened through the operating system, see
[ui-states.md#OS Open Contract](./ui-states.md)) routes into the SAME registry
flows, by the NAME of the opened file: a `.zip`, `.7z` or `.pk` file is a
pack archive and feeds the archive-creation review (the picker's analysis,
unchanged — the same verdicts, the same copies, the same acceptance); SEVERAL
files opened in one gesture that are all pack archives are a BATCH of them
(each analyzed, then created, on its own — see
[ui-states.md#Structured Folder Creation Contract](./ui-states.md)); any
other file feeds
this import pipeline, gated by the same `is_supported_artifact_source_name`
authority and producing the same verdicts and copies. The `.rustory` artifact
stays the only DOUBLE-CLICKABLE file of the registry: a structured folder is
not a file, and no association is declared for `.zip`, `.7z` or `.pk` — an
archive reaches this channel through an explicit "open with Rustory" gesture
or a
command-line argument. The declarative REGISTRATION of Rustory as an OS
handler for its file types (`bundle.fileAssociations`, macOS `exportedType`,
Linux MIME) stays OUTSIDE this channel — it belongs to the
[File Association Contract](#file-association-contract) below.

The **drop channel** (a file or folder dropped on the window, see
[ui-states.md#Drop Intent Contract](./ui-states.md)) routes into the SAME
registry flows, with the same authorities and the same verdicts: a dropped
`.rustory` FILE feeds the import review above (same
`is_supported_artifact_source_name` gate, same findings); a dropped
STRUCTURED FOLDER feeds the folder-creation review (the drop replaces the
picker — the folder is the drop channel's added value, since a folder is
not double-clickable); a dropped PACK ARCHIVE (a regular file named `.zip`,
`.7z` or `.pk`) feeds the archive-creation review the same way — the
picker's analysis, unchanged, so an archive that is not a pack gets the
archive's own calm envelope verdict; SEVERAL pack archives dropped together
are a BATCH of them, as in the OS-open channel and in the archive dialog
(which lets several archives be picked at once). The channel grants the
registry NO new capability — same
types, new gesture. Media files (PNG/JPEG/MP3/WAV/OGG) remain **Node Media
Source Formats** (see that section): an EDITING contract (slot-directed
attach), never an import artifact — a dropped media receives the calm
envelope verdict of the file flow; the "drop on a node slot" gesture is a
dedicated deferred workstream.

### Supported local artifact types

| Type | Extension | Format version | Status |
| --- | --- | --- | --- |
| Rustory story artifact | `.rustory` | `formatVersion == 1` | ✅ supported (import + export) |
| Structured folder (`histoire.json` + referenced media) | — (a local folder) | `formatVersion == 1` | ✅ supported (creation) |
| Structured archive (`story.json` + `assets/`, zipped) | `.zip` | `formatVersion == 1` (OUR reader-support revision — the foreign format declares none) | ✅ supported (creation + export) — creation activated 2026-07-22, the zero-dependency rationale lifted (the zip reader crate was already compiled in the tree); export added 2026-11-21 (see [Structured archive export contract](#structured-archive-export-contract)) |
| The same pack in a 7z, and a device pack IN THE CLEAR in a zip or a 7z — both read as the structured archive above | `.zip`, `.7z`, `.pk` | none of their own (the structured archive's) | ✅ supported (creation) — added 2026-12-05 (see [Other containers and layouts](#other-containers-and-layouts-read-as-the-documented-archive)). A device pack ciphered under the key every Lunii V1/V2 shares is deciphered under that key and read as the same pack in the clear; one ciphered under a key Rustory does not hold is refused with its reason. |

### `.rustory` v1 format contract

A `.rustory` v1 artifact is a single UTF-8 JSON file with a fixed envelope:

```
{ "rustoryArtifact": { "formatVersion": 1, "exportedAt", "exportedBy" },
  "story": { "schemaVersion", "title", "structureJson", "contentChecksum", "createdAt", "updatedAt" } }
```

`deny_unknown_fields` applies to every object — an unknown field fails the parse.
The importer analyzes the following aspects and classifies each as recognized,
ambiguous, or blocking:

| Aspect | Recognized | Blocking |
| --- | --- | --- |
| Envelope | JSON parses, all required fields present, no unknown field | malformed JSON, missing field, unknown field |
| Format version | `formatVersion == 1` | `formatVersion != 1` (a newer/older artifact this build does not understand) |
| Schema version | `schemaVersion` is the supported canonical version | a `structureJson` that fails canonical validation (`validate_canonical`) — unsupported / incoherent schema |
| Structure | `structureJson` is canonically valid per `validate_canonical` (the current canonical schema — an ordered node graph with a start node and option links) | non-canonical / corrupt structure |
| Integrity | `SHA-256(structureJson)` equals the declared `contentChecksum` | checksum divergent (silent corruption) — never recomputed/overwritten, only verified |
| Title | normalizable to a non-empty valid title | empty after normalization / invalid characters |
| Timestamps | `createdAt` / `updatedAt` are ISO-8601 UTC ms | — (a malformed timestamp is **ambiguous**, preserved and flagged, never blocking) |

Ambiguous (importable with a durable marker): a title that had to be **normalized**
(the stored value differs from `normalize_title(value)`), or a carried timestamp
not in the expected ISO-8601 UTC ms shape. Because Rustory's own export always
writes a normalized title and canonical timestamps, an ambiguous verdict is only
reachable from a hand-edited artifact.

Provenance: a successful import records a `story_local_imports` row (source
format `rustory`, format version, source file basename only — never an absolute
path, artifact SHA-256, import state, optional findings summary, import
timestamp) linked to the new `stories` row by `ON DELETE CASCADE`. It is distinct
from `story_imports` (the device-pack provenance): a file artifact has neither a
pack UUID nor a source device. The canonical row **preserves** the artifact's
`createdAt` / `updatedAt` (a re-openable story keeps its history);
`imported_at = now`.

Bounds & safety: the chosen file is read bounded (`MAX_ARTIFACT_BYTES`); the
import is offline, adds zero dependency, never writes a device, and is atomic
(one SQLite transaction — a failure leaves the previous library state intact).

### Structured folder v1 format contract

The structured folder is an **author format**, not a machine artifact: it is the
entry point for content prepared OUTSIDE Rustory (FR30) and it CREATES a brand
new canonical story — it does not round-trip an exported one. It converges to
the exact same canonical v3 model as an interactive creation. Only the folder
shape below is recognized; anything else is a named blocking verdict, never a
half-support (no implicit format).

A structured folder v1 is a **local folder** containing:

- **`histoire.json`** (required, UTF-8 JSON) — the author manifest. One exact
  name, no alias.
- **optional media files** (image/audio), flat in the folder, referenced by the
  manifest by **simple basename** (never a path, never a subfolder in v1).

Manifest v1 schema:

```json
{
  "formatVersion": 1,
  "title": "Le voyage de Nour",
  "startNodeId": "debut",
  "nodes": [
    {
      "id": "debut",
      "text": "Il était une fois…",
      "label": "Départ",
      "image": "couverture.png",
      "audio": "intro.mp3",
      "options": [
        { "label": "Aller à la mer", "target": "mer" },
        { "label": "Aller à la montagne", "target": "montagne" }
      ]
    },
    { "id": "mer", "text": "…", "options": [] },
    { "id": "montagne", "text": "…", "options": [] }
  ]
}
```

Rules: `formatVersion` required and `== 1` (forward guard: anything else blocks,
like the `.rustory` envelope); `title` required; `startNodeId` optional
(default: the first node's `id`); `nodes` required, non-empty; per node: `id`
required, `text` / `label` optional (default `""`), `image` / `audio` optional
(sober basenames), `options` optional (default `[]`) with `label` required and
`target` optional/nullable. **An unknown field does not reject: it produces an
`Ambiguous` finding** — a DELIBERATE difference with the `.rustory` machine
artifact (`deny_unknown_fields`): an author format tolerates a typo but FLAGS
it. The manifest is transcoded to the canonical v3 structure (ids preserved,
`image` / `audio` resolved to asset ids at acceptance); `validate_canonical`
stays the final oracle.

The folder flow analyzes its OWN aspect set (documented separately from the
`.rustory` set — each flow owns its contract). Exactly one finding per JUDGED
aspect; one matrix cell = one test:

| Aspect | Recognized | Ambiguous (`ambiguïté`) | Missing (`information manquante`) | Blocking (`blocage réel`) |
| --- | --- | --- | --- | --- |
| `Envelope` | `histoire.json` present, readable as a regular file, valid JSON | — | — | manifest absent, unreadable, or malformed JSON |
| `FormatVersion` | `formatVersion == 1` | — | — | absent or `!= 1` |
| `Title` | valid as-is | normalizable (`value != normalize_title(value)`) | — | absent, empty after normalization, or invalid |
| `Structure` | transcodable and canonically valid | unknown manifest field; an option `target` pointing at an unknown node (preserved broken — `BrokenOptionLink` is `Fixable`, repairable in the editor) | — | `nodes` absent/empty, duplicate `id`, `startNodeId` given but unknown, a node text or label over its bound, untranscodable structure |
| `Media` (`RecognitionAspect::Media`) | every referenced media present, regular, sniffed inside the closed set, in the right slot | a media present but unusable (magic bytes outside the set, wrong slot, symlink/irregular, non-sober basename) — the media is discarded | a referenced media ABSENT from the folder — the media is discarded | — |
| `MediaSize` (`RecognitionAspect::MediaSize`) | no referenced media over the per-media bound, and the retained media together within the aggregate bound | a media present but over the per-media bound — the media is discarded, never loaded | — | the retained media together over the aggregate bound — nothing is created |
| `MediaCount` (`RecognitionAspect::MediaCount`) | — (within the bound the count has no line) | — | — | more DISTINCT referenced media than `MAX_FOLDER_MEDIA_FILES` — decided on the manifest alone, without reading a single media; nothing is created |

No `SchemaVersion` / `Integrity` / `Timestamps` aspects: an author manifest has
no declared canonical schema, no checksum and no timestamps (the story is BORN
at acceptance — see provenance below). The three media aspects are judged ONLY
when the declared `formatVersion` is the listed one: an unlisted format never
triggers a single media read, its references are not even counted, and its
verdict carries no media finding at all (no implicit / partial support). For
the listed format the references are COUNTED first:

- within the reference bound, `Media` and `MediaSize` are analyzed TOGETHER —
  and the count, which has nothing to report, gets no line;
- beyond it, the verdict carries the `MediaCount` block ALONE: no media is
  read, so neither `Media` nor `MediaSize` is asserted (see
  [The number of media has its own line](#the-number-of-media-has-its-own-line)).

A discarded media (`Ambiguous` or `Missing`, on `Media` or `MediaSize`) never
prevents the creation: the node is born with the empty slot, repairable in the
editor.

**The size of the media is an aspect of its own.** The weight of a media is a
fact independent of its presence, of its format and of the story's structure,
so it is judged — and worded — on its own line (see
[Size has its own line](#size-has-its-own-line) below for the rule shared with
the structured archive):

- a media over the per-media bound is THERE: it is left out under
  `MediaSize × Ambiguous`, never under `Media × Missing` (the file exists) nor
  under a `Media × Ambiguous` that would leave the cause to be guessed;
- `Media` and `MediaSize` never hide each other. Only the header of a
  too-large file is read, and that is enough for `Media` to judge its format
  and its slot like any other file's: a file both too large and of an unknown
  format is reported on BOTH lines, so one pass of the report says everything
  there is to fix. A missing file and a too-large one are each named too;
- the aggregate bound blocks on `MediaSize`, and on it alone: the manifest and
  its structure are sound and their lines say so. `Structure × Blocking` keeps
  meaning that the manifest itself has to be corrected.

One finding per aspect still holds: when the retained media block together,
that is what the `MediaSize` line says (a media also left out for its own size
shows once the folder is lightened and analyzed again).

**So is their number.** How many media a manifest references is read off the
manifest alone, and says nothing against the structure that references them:
a manifest over its reference bound blocks on `MediaCount × Blocking`, whose
copy names the number — never on `Structure × Blocking`, which keeps meaning
that the manifest itself has to be corrected. The rule, shared with the
structured archive, and the reasons for it:
[The number of media has its own line](#the-number-of-media-has-its-own-line).

State derivation (folder flow — extends the shared derivation without changing
the `.rustory` one): any `Blocking` → `Unusable` → nothing is created (the
`blocked` verdict is never persisted); else any `Missing` → quality `Partial` →
durable state `partial` (the first real emitter of `ImportState::Partial`);
else any `Ambiguous` → quality `Partial` → `needs_review`; else `Clean` →
`recognized` (no report, no marker).

Named bounds (anti-DoS, tested): `MAX_MANIFEST_BYTES` = 1 MiB;
`MAX_FOLDER_MEDIA_FILES` = 64 DISTINCT referenced media, inclusive (a file
referenced by several nodes counts once; crossing it is the `MediaCount`
finding, whose copy names the number — `64 fichiers différents`); per-media
bound = `MAX_FOLDER_MEDIA_BYTES`, 32 MiB — the node-media store's local-attach
ceiling (`MAX_MEDIA_BYTES`, the bound of a media added by hand in the editor,
deliberately NOT the wider one of a story archive below; the domain names the
bound for the verdict and its copy, and the equality with the store's ceiling
is asserted at compile time); `MAX_FOLDER_TOTAL_MEDIA_BYTES` = 256 MiB,
inclusive, summed over the DISTINCT retained media (a file referenced twice
weighs once; a media left out weighs nothing). Crossing one of the two byte
bounds is a `MediaSize` finding whose copy names the bound in decimal units
(`34 Mo par fichier`, `268 Mo`). Only `histoire.json` and the files it
references are ever read — the folder is NEVER listed (no recursive walk);
unreferenced files are ignored by construction (never opened). Referenced
basenames are validated for sobriety BEFORE any path join; a symlink or
non-regular file is refused at probe time.

Provenance: acceptance records a `story_local_imports` row with
`source_format = 'structured-folder'`, `source_format_version = 1`,
`source_name` = the folder's basename (validated for sobriety, no extension
requirement — never an absolute path), `artifact_checksum` = SHA-256 of the
manifest bytes, the derived import state and its findings summary. A folder
whose NAME cannot be carried as a sober provenance source (no real UTF-8
basename, a name over the length bound or containing `/` `` `:` / control
characters / only blanks) is refused as an honest TRANSPORT error
(`file_read` / `folder_name`) BEFORE any read — never disguised as a manifest
problem: the `Envelope × Blocking` cell of the matrix keeps meaning exactly
"manifest absent, unreadable, or malformed JSON". The
canonical row is a BIRTH: `created_at = updated_at = now`, exactly like
`create_story` — a DELIBERATE difference with the `.rustory` import (which
PRESERVES the timestamps of an exported story). The card renders the existing
`Importée` provenance marker (the content does come from outside Rustory);
no new provenance label. The edit scope is `Full` BY CONSTRUCTION (the scope
derivation only consults `story_imports` — device packs — never
`story_local_imports`), so the created story opens in the editor with every
control, exactly like a native one, and inherits the import-review resolution
cycle (a real write that leaves the canonical fully sound settles a pending
`partial` / `needs_review` review; media are never part of that oracle).

Acceptance is **files first, DB second** (same discipline as the device
import): the retained media are validated + promoted into the content-addressed
node-media store OUTSIDE the DB lock, then ONE `BEGIN IMMEDIATE` transaction
inserts the `stories` row (fresh UUIDv7, transcoded v3 structure with the asset
ids wired, recomputed checksum), the provenance row and the `assets` rows. A
transaction failure compensates the promoted files (refcounted GC; the boot
sweep stays the net). Acceptance RE-ANALYZES the folder from zero (the disk may
have changed since the analysis) — the re-analysis is authoritative; a verdict
that turned blocking refuses and creates nothing.

Bounds & safety: offline, zero dependency, never writes a device, analysis is
strictly read-only (no row, no promoted file), and the commit is atomic (a
failure leaves the previous library state intact, media files compensated).

### Structured archive v1 format contract

The community `.zip` pack (a `story.json` stage/action graph plus an
`assets/` directory) is the creation entry point for the files users actually
hold. It rides the folder flow's analysis, findings and commit discipline —
the SAME media judgement counts the references, then decides what each probe
means — on its own aspect set: `Envelope`, `Title`, `Structure`, `Media` and
`MediaSize` (the pack format declares no format version, so `FormatVersion` is
never asserted), with the single `MediaCount` block in place of the last two
when the descriptor references more media than its bound. Only the bounds
below are its own, and for each of them ONE constant governs the analysis
verdict, the promotion and the copy that names it, so the three can never
disagree. The same pack in a 7z, and the files of a device pack in the clear,
are read AS this archive and judged by this contract (see
[Other containers and layouts](#other-containers-and-layouts-read-as-the-documented-archive)).

| Bound | Value | Why |
| --- | --- | --- |
| Distinct referenced media | 8192, inclusive | A real pack carries one image + one sound per stage node — hundreds to a few thousand. An anti-runaway guard, sized for real packs. Crossing it blocks on `MediaCount × Blocking`, with the number as the stated reason, without a single entry read (see [The number of media has its own line](#the-number-of-media-has-its-own-line)). |
| Aggregate referenced media bytes | 32 GiB, inclusive | A COMPLETE audio collection (a whole podcast series, a long narrated collection) exceeds a few gigabytes while every single media stays well under the per-file bound. ZIP64 carries such an archive; the user should not have to split the collection or lower its audio quality to import it. Only REFERENCED media count, and a media referenced twice counts once. |
| One media file | 128 MiB, inclusive | A MEMORY guard: every reader loads a media whole. See "One media, one bound" below. |
| Archive entries | 32 768 | Bounds the enumeration of a hostile or runaway archive. |
| `story.json` | 4 MiB | The descriptor is a graph, never a payload. |

**One media, one bound.** `MAX_ARCHIVE_MEDIA_BYTES` (128 MiB) is the ONLY
per-media bound of a story archive, applied everywhere one of its media is
read whole — and to every media Rustory writes into one:

| Where | What the bound does |
| --- | --- |
| Creation — probe | An entry whose declared size is over the bound is present but too large: left out under the `MediaSize` aspect, never extracted (its first header bytes alone are read, to judge its format). |
| Creation — extraction and promotion | Re-applied to the bytes actually read (a lying header gains nothing). A media the probe retained is never refused further down for its size alone. |
| Device send and archive export of a story that RETAINED its archive | The same bound reads the archive back: every media the creation admitted can be sent and exported again. |
| Archive export — what it writes | No media over the bound is ever written (see [Structured archive export contract](#structured-archive-export-contract)), so an archive Rustory exported is always one Rustory imports whole. |

The value is the widest ceiling of the node-media store (the web-import
ceiling, also the store's read-back bound) — an equality asserted at compile
time, because it holds in both directions: a media the library holds fits an
archive as is, and a media an archive carries fits the library and stays
readable from it. In the device sound format (bare MP3, 128 kbps) it is about
2 h 20 of listening for ONE sound; a sound that is already a device MP3 at a
lower bitrate lasts longer within the same bound. The bound stays finite on
purpose: every one of these readers loads a media whole. The creation and the
export work on one media at a time (the media and, for the export, its
converted form — a few times the bound in memory at the very most); the send
keeps every device-ready asset of the pack until the write.

A media over the bound is THERE, and is named for its size from the review to
the send:

- the creation leaves it out under `MediaSize × Ambiguous`, whose copy names
  the size and the bound — `Certains fichiers audio ou image référencés
  dépassent la taille autorisée (134 Mo par fichier). …` — and creates the
  story without it. Never under `information manquante`, which stays the copy
  of a referenced file that is not in the archive, and never under the `Media`
  ambiguity, which now speaks of format and name only;
- the retained archive still carries it, so a send or an export from that
  archive refuses on it with the size as the stated reason:
  `details.cause = "asset_oversize"` (with `max_bytes`), `Envoi impossible: un
  média du pack dépasse la taille autorisée (134 Mo).` — distinct from
  `asset_missing` / `… est introuvable dans l'archive.`, whose next gesture is
  not the same. The refusal lands when the pack's assets are sized, before
  any conversion and before any device or destination byte. The review's copy
  already gives the gesture that avoids it: replace the media IN the archive
  (the story is sent from its archive, so adding a lighter file in the editor
  would not reach the device).

The review and the refusals of the send and of the export speak the editor's
own words — `dépasse la taille autorisée` — and name the bound in decimal
units.

The folder creation and the media added by hand in the editor keep their own
32 MiB bound (`MAX_MEDIA_BYTES`): a media picked one at a time is a narration
or an illustration, and nothing an archive needs depends on raising it.

What the aggregate bound actually protects is the LOCAL DISK, never the
device: at import only images are transcoded (audio is stored verbatim), and a
structured-archive import ALSO retains the original `.zip` (for a 7z or a
device pack in the clear: the documented archive written from it) so the V3
send can reuse it without re-picking the file. One imported archive therefore
costs
roughly twice its size, durably — up to about 64 GiB at the ceiling. Device
capacity is a separate constraint, checked at send time (see "Room on the
device, checked before any byte"), and so are the device-pack import bounds
(`MAX_IMPORT_PACK_BYTES`, 2 GiB) and the free space of the user's own disk.

An archive over the AGGREGATE bound blocks on `MediaSize × Blocking`, with the
size as the stated reason — `Les fichiers audio et image référencés dépassent
ensemble la taille autorisée (34,4 Go). Allège l'archive (moins de médias ou
des fichiers plus légers) puis relance l'analyse.` — and on that line alone:
the descriptor's structure and the media themselves read as recognized.
Nothing is created, nothing is extracted (the acceptance re-analyzes and
refuses first).

#### Size has its own line

How the finding matrix carries a size reason, for the two flows that read
media from a source the user prepared (structured folder, structured
archive). The matrix is shared by every import flow, so the choice was made
against the three ways it could have been extended:

| Candidate | Verdict |
| --- | --- |
| A new CATEGORY (`too large`) | Rejected. A category is a SEVERITY: it drives the quality, the durable state and the chip of every flow. A size reason has two severities (a media left out, media blocking together) — it is not a severity. |
| A CAUSE attached to the existing finding | Rejected. A verdict carries ONE finding per aspect, so one `Media` line would have to tell several simultaneous reasons apart (a file missing, another too large, a third of an unknown format): either one reason hides the others — the very defect to fix — or the copy becomes a combinatorial table. And the aggregate block would still be filed under an aspect that is in fact sound. |
| A new ASPECT, `MediaSize` | Retained. An aspect is "what part of the input the finding is about", and the weight of the media is such a part: independent of their presence, of their format and of the structure, with a severity of its own in each case. It composes with every other line without a rule of precedence, and it gives `Structure` and `Media` back their exact meaning. |

What the choice costs and what it leaves untouched:

- **`.rustory`, RSS and web flows: nothing changes.** They never emit the
  aspect (a `.rustory` artifact embeds no media — a negative test locks it),
  their wire and their stored summaries are byte-identical to before. Their
  message tables only gain figure-less defensive copies, so a foreign pair
  stays renderable without naming a bound that is not theirs.
- **Folder and archive verdicts gain one line.** A verdict whose media were
  analyzed carries `Media` AND `MediaSize` — both or neither, a rule the
  TypeScript guards enforce (six aspects on a creatable folder verdict, five
  on an archive one). The recognized copy is one more line under `Ce que
  Rustory a reconnu`.
- **The message stays Rust-authoritative.** The wire finding keeps its
  `{ aspect, category, message }` shape; the bound is spelled inside the
  message, from the very constant the analysis applies
  (`format_device_bytes`, decimal units, French comma). The UI renders it
  verbatim and never words a size.
- **Each flow names ITS bound, everywhere its report renders.** The folder
  and the archive each own their `MediaSize` copies. The card returned at
  creation and the durable card report use the same table as the review
  (the projection branches on the provenance's `source_format`, the archive
  included): an archive story never reads the folder's bound, nor a copy
  about a manifest it does not have.

**Stored summaries stay readable.** `story_local_imports.findings_summary`
keeps its shape — a JSON array of `{ aspect, category }` codes, never a copy
— and only gains the `mediaSize` code. A summary persisted BEFORE the aspect
existed is recognizable: it carries a `media` pair and no `mediaSize` pair
(the two are always stored together since). Back then `Media × Ambiguous`
could stand for a media left out for its size, and nobody recorded which
cause applied, so such a summary keeps the copy it was written under — `…
(format non reconnu, fichier trop volumineux ou nom invalide) …` — instead of
the present `Media × Ambiguous` copy, which would deny a size reason that may
have been the real one. Nothing is rewritten in the database, nothing is
invented at read time, and that line of an older story's report says exactly
what it said. (Read by a version older than the aspect, a newer summary
degrades to an empty report — the marker still shows from the state column.)

#### The number of media has its own line

How the finding matrix carries a COUNT reason, for the same two flows. A
source that references more DISTINCT media than its reference bound
(`MAX_FOLDER_MEDIA_FILES` = 64 for a folder, `MAX_ARCHIVE_MEDIA_FILES` = 8192
for an archive) is never read: the application is handed an empty list to
probe, and the verdict blocks. For an archive the bound is an anti-runaway
guard honest content does not reach; for a folder an honest long story reaches
it (33 nodes with a picture and a sound each are 66 files). So the refusal has
to say what it is — the number allowed, and what to do — instead of `La
structure du manifest est incomplète ou incohérente.`, the copy of a structure
that is in fact sound.

| Candidate | Verdict |
| --- | --- |
| Keep `Structure × Blocking` and reword its copy | Rejected. One pair has ONE copy within a flow, so the structure line would have to list the count among its causes ("incomplete, incoherent, or too many media") — the "one cause among others" the size line was created to end — and it would still read `blocage réel` on a structure that has nothing to correct. |
| `MediaSize × Blocking`, emitted without a `Media` finding | Rejected. It is not a size: the verdict is reached by counting references, without measuring a byte, and `MediaSize` is never asserted for media that were not read. One pair, one copy: `MediaSize × Blocking` already says "too heavy together (268 Mo)", so a second meaning would need a copy chosen by which sibling findings are present, or one that says "too many or too heavy". And the rule the guards enforce — `Media` and `MediaSize` together or not at all — would gain an exception exactly where it protects: a size line standing without the media line it is judged with. |
| A new ASPECT, `MediaCount` | Retained. How many media a source references is a part of the input of its own: read off the manifest or the descriptor alone, independent of the presence, of the format and of the weight of the media, and of the structure that references them. Its own line gives the count its own copy, bound and gesture, and leaves `Structure × Blocking` its exact meaning. |

**`MediaCount` is the line of a bound that is CROSSED.** It is emitted only
as `Blocking`, and only by the two flows that have a reference bound:

- **Beyond the bound**, the verdict carries the `MediaCount` block and NEITHER
  `Media` NOR `MediaSize`: no media was read, so nothing is said of their
  presence, of their format or of their size — no finding asserts work that
  was not done. Every other aspect is judged for what it is: the review shows
  ONE `blocage réel` chip, on the count line, and the structure under `Ce que
  Rustory a reconnu`. The count hides nothing either: an invalid title or a
  broken structure still blocks on its own line, in the same pass.
- **Within the bound** (inclusive), the count has NO line — the media are
  read and `Media` and `MediaSize` say what they found. The size has a
  `Recognized` cell because it has a durable middle state to be read against
  (a media left out, kept in the stored report); the count has none: either
  it blocks and nothing is created, or the story is created exactly as if the
  bound did not exist. A `Recognized` count line could never read otherwise
  in a stored report (a blocked verdict is never persisted): it would add a
  code to every stored summary, and an empty report on a downgrade, to state
  a limit the user did not meet.
- **An unlisted folder format** is not counted at all: its references are
  never evaluated, so its verdict blocks on `FormatVersion` and neither the
  count nor the structure is blamed for them.

What the choice costs and what it leaves untouched:

- **Creatable verdicts and stored summaries: nothing changes.** A creatable
  folder verdict keeps its six aspects, an archive one its five, and
  `story_local_imports.findings_summary` is byte-identical to before: no
  summary Rustory stores carries the `mediaCount` code, since the aspect only
  ever blocks. Nothing to migrate, nothing to recognize at read time, and a
  downgrade reads today's summaries exactly as it read yesterday's.
- **`.rustory`, RSS and web flows: nothing changes.** They never emit the
  aspect (a negative test locks it for the `.rustory` flow); their message
  tables only gain figure-less defensive copies, so a foreign or forged pair
  stays renderable without naming a bound that is not theirs.
- **The TypeScript guards mirror the rule.** On a folder or an archive
  verdict `mediaCount` is accepted only as `blocking`, and only without
  `media` and `mediaSize`; a creatable verdict never carries it. A verdict
  that says "too many to be read" AND words the media is refused as a drift.
- **The message stays Rust-authoritative**, the number spelled in digits
  from the very constant the analysis applies. The wire finding keeps its
  `{ aspect, category, message }` shape (`aspect: "mediaCount"`).
- **Each flow names ITS bound and ITS gesture.** A folder: `… dépassent le
  nombre autorisé (64 fichiers différents). Réduis le nombre de médias
  référencés par le manifest puis relance l'analyse ; tu pourras ajouter les
  autres dans l'éditeur.` — the editor has no such bound, so the story the
  user wanted is not lost. An archive: `… (8192 fichiers différents). Réduis
  le nombre de médias de l'archive (par exemple en répartissant le pack sur
  plusieurs archives) puis relance l'analyse.` — an archive story is sent
  from its archive, so the gesture is on the pack, never in the editor.
  `différents` says what is counted: a file referenced by several nodes
  counts once.

STILL GENERIC — bounds that are neither media-size nor media-count reasons,
and whose refusal does not name them: a descriptor (or a manifest) over its
byte bound and an archive over its entry count block on `Envelope` (`… ne
contient pas de pack lisible …` for an archive); a folder node text or
label over its bound (the editor's own write bounds) blocks on `Structure`.
The first two are anti-runaway guards honest content does not reach (32 768
entries, a 4 MiB descriptor, a 1 MiB manifest).

The `.rustory` artifact is unaffected: it stays a JSON document that embeds NO
media (see its contract above), so a portable story WITH its images and sounds
travels as a structured archive, not as a `.rustory` — which is exactly what
the export below writes.

#### Other containers and layouts, read as the documented archive

The documented archive is a zip carrying `story.json` at its root. Other
shapes reach users just as often, and each is created as a story through the
SAME review, the same findings and the same commit — because each is READ AS
the documented archive, never through a second pipeline:

| What is picked | How it is read |
| --- | --- |
| The same pack in a **7z** (`story.json` at the root of the archive; each referenced media under `assets/`, else at the root) | The descriptor verbatim, each media where the zip reader would look for it. |
| The files of a **device pack in the clear**, in a zip or a 7z — as the tools that export a pack "plain" write them, or as the folder of a pack once deciphered | The four index files are read back into the pack's graph — the exact inverse of the layout the device send writes — and written as the descriptor of that same pack. |
| The files of a **device pack ciphered under the key every Lunii V1/V2 shares**, in a zip or a 7z — the copy of a pack as such a device stores it | Deciphered under that shared key (the tables at the look, the head of every media as it is judged and written), and read as the same pack in the clear. |

The CONTAINER is told by the first bytes of the file, never by its name (the
7z signature, else the zip reader, which finds its directory wherever the file
starts). The name only routes the gesture: `.zip`, `.7z` and `.pk` — the
extension of the zip a pack exported in the clear is named with (`.plain.pk`)
— are the picker's filter and the names the OS-open and drop channels send to
this review. A zip carrying `story.json` at its root keeps its own reader,
untouched: everything above this section describes it, and nothing of it
changed.

**A device pack in the clear.** At the root of the archive or under ONE
folder (the pack's own, as a device names it) — never deeper, and one pack per
archive:

| File | Read as |
| --- | --- |
| `ni` | The stages: for each, its picture, its sound, its OK and HOME transitions (the option list entered and the entry it is entered on), its five controls. Always in the clear, on a device too. |
| `li` or `li.plain` | The option lists, as stage indices. |
| `ri` / `si`, or `ri.plain` / `si.plain` | The names of the pictures and of the sounds: 12-byte `NNN\XXXXXXXX` entries. Bytes past the announced entries are padding (a device pads a short table to a whole cipher block, and a tool that deciphers it keeps the padding). |
| `rf/NNN/NAME`, `sf/NNN/NAME` — bare, or with the `.bmp` / `.mp3` a plain export adds | The media, found whatever the case of their name (a FAT volume does not tell `005feb36` from `005FEB36`). |
| `uuid.bin` (16 bytes), optional | The pack identity. |
| `_metadata.json`, optional | `uuid`, `title`, `description` — what the exporting tool knew of the pack. |
| `nm`, optional | Its presence marks the night mode as available. |
| anything else (`bt`, a thumbnail, a note) | Ignored. A device authorization file is neither read nor carried. |

- **Graph.** One stage is one stage node, in the same order (a stage's index
  IS its identity on a device); one action node per DISTINCT option list, in
  `li` order. Laid out again by the device send, that graph gives the same
  `ni` and the same `li`, byte for byte, whenever the option lists tile `li`
  without a gap or an overlap (how the writers of the format lay them) —
  otherwise the same stages, reached through the same lists, laid out
  afresh: the send of a story created from such a pack writes the stages it
  read. The media are carried byte for byte,
  and a media already in the device format is sent as it is. Only the NAMES
  of the media files on the device may differ from the original pack's: they
  follow the rule of every send ("One file per media on the device", in the
  matrix section above), applied to the names the documented archive gives
  its media.
- **Identity**, in this order: `uuid.bin`; else the folder the pack lives in,
  when it is a UUID (with or without its hyphens, whatever its case); else the
  `uuid` of `_metadata.json`; else an identity DERIVED from the index files
  (the first 16 bytes of a SHA-256 over them, stamped as a version-8 UUID) —
  so the same pack picked twice is the same pack.
- **Title**: the `title` of `_metadata.json`; a pack that carries none is
  named after the archive (its name minus ONE of `.plain.pk`, `.zip`, `.7z`,
  `.pk`), and the review says so on `Title × Ambiguous`, exactly as for a
  descriptor without a title. Its nodes are labelled `Étape N`.

**A pack ciphered under the key every Lunii V1/V2 shares is deciphered, and
read as the same pack in the clear.** The copy of a pack as such a device
stores it carries the tables and the head of every media ciphered with XXTEA
under ONE key shared by every Lunii V1 and V2 (`ni` and `nm` in the clear).
The decipher IS the test: the tables are deciphered under that key and read
again — a table that reads is one the key held, and the pack is the same pack
in the clear, from its look to the writing of the documented archive (the
head of every media deciphered, its tail as it is). NO DEVICE IS CONSULTED
and no authorization file is fabricated: the decipher is a pure function of
the bytes. A pack ciphered under a key Rustory does not hold is named for
what it is, and read no further: it is recognized — the first entry of its
picture or sound table is not an entry in the clear, nor does it decipher to
one — and the verdict blocks on `Envelope × Blocking` with a copy of its
own: `L'archive contient un pack chiffré, tel qu'un appareil le stocke.
Rustory ne déchiffre pas ce type de pack : choisis une archive de pack en
clair.` (The device send still ciphers the pack it WRITES with the key of
the device it writes to, as for any pack.) That copy is kept for THAT case
alone: a pack whose tables the shared key does open, and that then does not
hold together (an option list naming a stage the pack lacks, a stage using
an entry its table does not list), is an unreadable pack like the same pack
in the clear — `Envelope × Blocking` with the envelope's own copy, never
blamed on a cipher that was not the trouble.

**A picture or sound table is read for what it HOLDS, not for what the node
index declares.** The header of `ni` carries a count of pictures and a count
of sounds. A device never reads them: it finds an asset by its rank in `ri`
or `si`. A pack may declare fewer assets than its tables list and its stages
use — seen on a pack of the official catalog, which declares 49 sounds,
lists 50, and whose last stage plays the fiftieth. So the declared count is
a FLOOR: the table must hold that many well-formed entries (a table shorter
than its count, or a declared entry that is not one, is still refused), and
every further whole entry in the clear is read too, up to the first bytes
that are not an entry — the padding. A stage may use any entry its table
holds; one that uses an entry the table does not hold is refused as before.
The pack created from it declares its true counts when it is laid out again.

**Bounds of the look at an archive**, on top of the contract's own (the entry
count, the descriptor, the media):

| Bound | Value | What crossing it does |
| --- | --- | --- |
| One index file (`ni`, `li`, `ri`, `si`) | 4 MiB | The archive is not read: `Envelope × Blocking`. The largest node index walked (65 536 stages) is under 3 MiB. |
| `uuid.bin`, `nm`, `_metadata.json` | 256 KiB each | Same. |
| All the control files one look keeps in memory (an archive may name one under each of thousands of folders) | 32 MiB | Same. One pack's own fit in 17 MiB. |
| What a 7z DECLARES to hold, all entries together | 33 GiB (the aggregate media bound plus 1 GiB) | Same, before any entry is decompressed. A solid 7z is decompressed THROUGH — an entry is reached through every one before it —, so the declared content is the work of one pass; a few kilobytes of 7z can declare terabytes. |
| Memory one 7z decoder may claim for its dictionary | 512 MiB | Same. |

A 7z is read with the LZMA and LZMA2 methods and the filters paired with them
(BCJ, Delta) — what 7-Zip writes by default. An archive packed with another
method, or protected by a password, is not read (`Envelope × Blocking`): no
password is ever asked for.

**Passes, not random access.** The entries of a solid 7z only come in
sequence, so an archive that is not the documented one is read in whole
passes, whatever its container:

- the ANALYSIS is one pass — the control files whole (bounded as above), the
  first 16 bytes of every other entry (what the media sniffer needs), nothing
  extracted, nothing written;
- the CREATION re-analyzes from zero (one pass), then writes the documented
  archive in one more pass: `story.json` first, then every media the analysis
  RETAINS under `assets/`, byte for byte. Each is copied to the size the
  analysis read for it — not one byte more, and a media that turns out
  shorter or longer fails the creation —, so what is written is exactly what
  was weighed against the aggregate bound: a header that lies writes nothing
  beyond it. It is written in the staging area of the retained-archive store
  (`source-archives/.staging/` — the volume that will keep it, never the
  system's temporary folder: a pack can weigh gigabytes), and the rest of the
  creation reads THAT zip exactly as it reads a picked one.

KNOWN ROUGH EDGE: a media the analysis leaves out — over the per-media bound,
or neither a picture nor a sound — is not written into the documented
archive, where a picked `.zip` keeps everything it holds. The review names it
the same (`MediaSize × Ambiguous` or `Media × Ambiguous`) and the story is
created without it; but a later send or export of that story finds the media
absent from its archive (`asset_missing`) instead of naming its size
(`asset_oversize`). Such a media cannot be sent either way.

**What is retained is the documented archive**, not the picked file: at commit
the archive written above is MOVED to `source-archives/<story_id>.zip` (one
rename, never a second copy). The device send and the archive export of such
a story therefore read the one format they always read; the story is sendable
as soon as it is created; and the picked file is never modified. The
provenance keeps the name of the picked archive (`source_format =
'structured-archive'`). The staging folder is removed when the creation ends,
committed or abandoned, and a boot-time sweep empties the staging area of what
a crash left there.

What is NOT read: a pack buried deeper than one folder; an archive holding
several packs; a device pack whose tables are ciphered (above); a container
other than zip and 7z.

### Structured archive export contract

A library story is exported to the SAME structured archive the creation flow
reads (`Exporter en archive`, see
[ui-states.md#Story Archive Export Contract](./ui-states.md)), media included,
so it can be handed to another Rustory library or to another tool that reads
the community pack format.

**The archive is the pack the device send writes.** One source selection,
shared with the single send gesture:

- a story that RETAINED its source archive is exported from that archive (its
  own descriptor, its own assets);
- any other story (created from a web page, an RSS feed, a folder or the
  editor) has its pack SYNTHESIZED from its structure and its node media — the
  sequential or the menu layout its presentation selects, or the layout of
  its own graph when the story has choices (below).

The export therefore refuses what the send refuses, for the same reasons
(worded for the export, see the refusal table below). It involves **no
device**: the pack is never ciphered, nothing is read from or written to a
device, and no device needs to be connected.

**A story with choices is laid out by its own graph**, for the send and the
export alike. A story has choices as soon as ONE node offers an option; its
presentation (`À la suite` / `Au choix`) then does not apply — the options
ARE the navigation. The layout
is the exact inverse of the reading the creation flow makes of a pack (see
"Structured archive v1 format contract": every stage a node, the targets of a
stage's OK action its options), so a story created from a pack whose archive
was NOT retained — a retention that failed, a library moved without its
`source-archives/` folder — goes back out as the pack it came from:

| The story | The pack |
| --- | --- |
| Every node, the start node first, the others in their node order | One stage each, carrying the node's stored picture and sound. Either may be absent: unlike an episode, a node needs no sound — a pack stage may be a picture alone, and a story created from a pack goes back out with the stages it had. Sent to a device, a node without sound is a SILENT stage (no sound index, its navigation intact). |
| The options of a node, in their order | The action node its OK transition enters: ONE option, its destination comes next; SEVERAL, they are the entries of a wheel. Nodes that offer the same options share one action node. |
| The start node | The cover (`squareOne`): wheel + OK, no home. |
| A node offered beside at least one other (an entry of a wheel) | Waits for the listener: wheel + OK + home, no autoplay. |
| Every other node | Plays through: autoplay, pause + home. A node without options ends the pack. |

What the story does not carry is settled by the conventions of the tools
that write the format — the same ones the menu layout follows:

- **Where a wheel is entered.** On its first entry — except when the listener
  CAME THROUGH one of its entries (the first walk from the start node,
  breadth-first, options in order): the wheel is then entered on that entry.
  A story that returns to the wheel it was picked on lands on its own title,
  not on the first one.
- **Where HOME leads.** Back to the last wheel the listener chose from on the
  way to the node, on the entry chosen — from a story, the wheel it was picked
  on; from a wheel entry, the wheel one level up. With no wheel above, HOME is
  the device's own "back to the pack selection" (no home transition).
- **The pack identity.** The start node's own id when it is a well-formed
  UUID — a story created from a pack is exported, and sent, under that pack's
  identity, exactly as its retained archive would be — else the story id,
  like the other layouts.

**One verdict, read before any click.** The send and the export read a
story with choices exactly as the library card does (`sendBlocker`, see
[ui-states.md](./ui-states.md)): a usable structure, every option a
destination, a pack identity. A node without sound is no reason, for either
gesture: it is written as a silent stage, as the same pack sent from its
retained archive would carry it. What a device does on a stage without
sound has not been observed on real hardware — the editor says so plainly
(`Un nœud sans audio reste silencieux sur la Lunii.`), and an EPISODE still
needs its audio (a story without choices is nothing but its sounds).

A menu pack written by the menu layout and read back as a story lays out as
that very graph again, with one difference: its question stage, played with
every control off, comes back as a node that plays through (pause and home
on). What does NOT travel in an archive, whatever the layout: the narrative
text of the nodes, and the label typed for an option (an importing library
labels each option after the node it leads to).

| Entry | Content |
| --- | --- |
| `story.json` | The pack descriptor — ALWAYS the first entry, so a reader that streams the archive meets the graph before the assets it attaches to it. UTF-8 JSON, pretty-printed, trailing newline. |
| `thumbnail.png` | The story's cover (its START node's stored picture), when it has one. Decoration: an unreadable cover is omitted, never a failure. |
| `assets/<40 hex>.bmp` | One entry per DISTINCT picture the stages reference, in first-reference order. |
| `assets/<40 hex>.mp3` | One entry per DISTINCT sound the stages reference, in first-reference order, after the pictures. |

What makes the archive ready to use elsewhere, with no converter on the other
side:

- **Every asset is in the format a device plays** — the send engine's own
  normalization: pictures as BMP 320×240, 4-bit, RLE4 (letterboxed, never
  stretched); sounds as bare MPEG-1 Layer III, 44 100 Hz, mono (128 kbps when
  transcoded). An asset that already is in that format passes byte for byte
  (an ID3 wrapper is stripped, losslessly).
- **Every stage `uuid` and every action `id` is a well-formed UUID.** The
  synthesis names its inner nodes `<pack>-episode-<n>` and the like; a reader
  that parses every stage id as a UUID rejects those, and the tools that
  write the format only ever emit UUIDs, so each one is replaced by a UUID
  derived from the pack identity and the original id (version 8,
  deterministic, one namespace per node kind) and every option and transition
  follows. A well-formed id is carried verbatim. The ENTRY stage keeps its
  uuid: it is the pack's identity, and for a synthesized pack it is the story
  id — sent from any library, the story lands on a device as the SAME pack.
- **Every asset reference is a bare `<40 hex>.<ext>` name** carrying the
  device format's extension (readers pick the media type from it). A device
  keeps only the LAST 8 characters of the stem as the on-device file name:
  those 8 characters are unique across the archive by construction. Rustory's
  own send does not depend on it (it gives every media a device file of its
  own whatever the names end with, see "One file per media on the device");
  a tool that names the device files by those 8 characters alone does.
- **The pack metadata is always present**: `format` (`v1`), `version`, `title`
  (the story's CURRENT library title — a story renamed after its import is
  shared under its new name), `description`, `nightModeAvailable`. Whatever
  else a retained descriptor carries (node names, positions, types) is
  preserved; a synthesized one names its stages (the story title for the
  cover, the episode labels, `Question` and `Choix : <titre>` for a menu; for
  a story with choices, each node's label, else the story title for the start
  node and `Nœud N` for any other).
- **The export is reproducible**: entry timestamps are pinned, so exporting
  the same story twice yields the same bytes.
- **No media exceeds the per-media bound of the creation flow** (128 MiB,
  `MAX_ARCHIVE_MEDIA_BYTES` — see "One media, one bound" above). The check is
  made on the CONVERTED bytes, the ones actually written: transcoding to the
  fixed device bitrate makes a long, lightly encoded sound LARGER than its
  source (a 3-hour episode at 64 kbps weighs 82 MiB in the library and
  165 MiB as a device MP3), so no bound on the source could promise it. An
  export that would cross the bound is refused (see the refusal table) rather
  than write an archive whose importer would leave that sound out.

Round trip: an exported archive goes back through the structured-archive
creation flow with a clean verdict — whatever the size of its media, since the
export writes nothing the creation would discard —, is retained there, and
exports again with its device-ready assets carried byte for byte and its pack
identity unchanged. It can be sent to a device from either library.
The layout above also follows the reader rules of the tools that consume the
community pack — the STUdio archive reader, and the STUdio-archive import of
Lunii.QT (UUID-shaped stage ids, a `v1` format tag, the media type taken from
the asset extension, an `.mp3` already mono at 44 100 Hz taken as is, a
320×240 RLE4 bitmap taken as is). That conformance is established against
their published source, not by running them: a release that changes those
rules is outside what this contract can promise.

| Refusal (`EXPORT_FAILED`) | `details.source` / `details.cause` |
| --- | --- |
| The story has no episode | `story_pack` / `empty` |
| The story's structure is unreadable | `story_pack` / `malformed` |
| An episode has no audio (a story WITHOUT choices: every node is an episode) | `story_pack` / `missing_audio` |
| A story with choices has an option that leads nowhere — not linked yet, or its destination is gone (`details.node`) | `story_pack` / `option_without_destination` |
| The menu layout lacks a spoken announcement | `story_pack` / `missing_announcements` |
| A device-copied pack (its content is the copied pack, not converted) | `story_pack` / `device_pack` |
| A media or a spoken announcement the structure references is no longer backed by the library | `story_pack` / `asset_missing`, `announcement_missing` |
| The retained source pack cannot be read back | `source_archive` / `open`, `not_a_zip`, `too_many_entries`, `descriptor_missing`, `descriptor_invalid` |
| The pack's graph cannot be described (no stage, a dangling reference, an entry stage without a UUID identity) | `source_archive` or `media_store` / `descriptor_unreadable`, `descriptor_empty`, `descriptor_inconsistent`, `pack_identity` |
| A media is not where the pack says it is | `source_archive` or `media_store` / `asset_missing` |
| A media is where the pack says, but over the per-media bound — never loaded (`details.max_bytes`) | `source_archive` or `media_store` / `asset_oversize` |
| A media cannot be converted to the device format | `asset_convert` / `image_undecodable`, `audio_unsupported` |
| A media, once converted to the device format, is over the per-media bound — in practice a transcoded sound longer than about 2 h 20 (`details.byte_size`, `details.max_bytes`) | `asset_convert` / `oversize` |

The send gives the `story_pack` reasons above as `DEVICE_WRITE_FAILED`
(`Envoi impossible: …`), with the same `details`.

Every story-level refusal is decided BEFORE a destination is asked for. A
media that is missing or too large to be read is refused when the pack's
assets are sized, before anything is staged. A problem with the destination
itself is NOT this code: it stays `EXPORT_DESTINATION_UNAVAILABLE`, with the
taxonomy of the `.rustory` export. Whatever fails, the destination is either
the complete archive or untouched (the archive is staged beside it and
promoted with an atomic rename).

KNOWN LIMIT: one sound of an archive weighs at most 128 MiB — about 2 h 20 in
the device format. A longer episode that has to be transcoded (anything that
is not already a mono 44 100 Hz MP3) cannot be exported: the export stops
when that sound has been converted, with `Export impossible: un son de
l'histoire est trop long pour une archive (plus de 2 h 20 environ).` and the
next gesture of its source (shorter episodes in the library, or shorter sounds
in the archive the story was imported from). No finite bound on the READING
side could close that case — the lower the source bitrate, the larger the
device form — and the bound itself stays a memory guard, so the export
refuses instead of writing an archive that would not come back whole. The
DIRECT send of such a story to a device is not concerned: it writes its
converted sounds without a per-media bound of their own.

## File Association Contract

Registering Rustory as the OS handler for its supported file types is a
DECLARATIVE, packaging-time fact — never a runtime mutation. This contract
owns that declaration and its honest visibility. The RECEPTION of an opened
file stays entirely in the OS Open Contract (see
[ui-states.md#OS Open Contract](./ui-states.md)): registration makes the OS
PROPOSE Rustory, reception makes Rustory HANDLE the gesture — two contracts,
one channel.

### Associated types

The `.rustory` story artifact is the ONLY associated type — the single
double-clickable file of the local-artifact registry above:

- a structured folder is not a file (nothing to associate);
- the pack archive is READ but not associated: `.zip` and `.7z` are
  general-purpose containers and `.pk` is another tool's name for one, and no
  association is declared for any of them, so Rustory is never proposed as a
  handler for every archive on the machine.
  An archive handed to Rustory anyway (an explicit "open with", a
  command-line argument) is received and routed to its creation review (see
  the OS Open Contract);
- media files (PNG/JPEG/MP3/WAV/OGG) are node-media SOURCE formats — an
  EDITING contract (see `Node Media Source Formats`), never import
  artifacts: claiming them would make Rustory an invasive default candidate
  for every image and sound on the machine.

Exactly ONE `bundle.fileAssociations` entry therefore exists:
`ext ["rustory"]`; `name "RustoryStory"` (it becomes the Windows registry
ProgId — no space — AND the macOS `CFBundleTypeName`); `description
"Histoire Rustory"` (Windows-only, VISIBLE in the Explorer `Type` column and
the "Open with" dialog — a presentable label, not an internal code);
`mimeType "application/x-rustory"` (Linux `MimeType=` of the desktop entry;
macOS UTI tag); `role "Editor"`; `rank "Owner"` (Rustory creates this type);
`exportedType { identifier fr.roukmoute.rustory.story, conformsTo
[public.json] }` (a `.rustory` v1 IS a UTF-8 JSON file — the format contract
above). The `RUSTORY_ARTIFACT_EXTENSION` domain constant stays the single
truth of the extension literal.

### What each official channel does

The four official distribution channels of the release runbook
([release-runbook.md](../release-runbook.md)), decided line by line — the
device support-matrix pattern: every line carries its own justification. The
registry lives in pure domain (`file_association` module), is serialized by
the support-profile wire and renders on the support-profile screen:

| Channel | Registration | Why |
| --- | --- | --- |
| Linux system package (`.deb` / `.rpm`) | ✅ registered at install time | The package installs the desktop entry (custom template carrying `Exec={{exec}} %F`) plus the shared-mime-info XML under `/usr/share/mime/packages/`; the `shared-mime-info` / `desktop-file-utils` package triggers run the database updates — no maintainer script of our own. |
| Linux AppImage | ❌ not registered by default | An AppImage installs NOTHING into the system at launch; integration belongs to an external tool (AppImageLauncher, appimaged) or a manual desktop entry — the documented honest limit of this channel. To make that integration OPERATIVE, the AppDir embeds the same desktop entry (`%F` template) and the same shared-mime-info XML as the system packages (`appimage.files`): a tool extracting them has real material to register (desktop entry + MIME declaration), the manual path being the same two files plus `update-mime-database`. |
| Windows installer (`.msi` / `.exe`) | ✅ registered at install time | NSIS `APP_ASSOCIATE` / WiX `ProgId` declare the type at install; Rustory becomes a CANDIDATE handler. Windows PROTECTS an existing user default (`UserChoice`, hash-sealed): the user confirms through the OS dialog — respected, never fought. The generated NSIS installer does not call `SHChangeNotify` (the `UPDATEFILEASSOC` macro): Explorer may show the `.rustory` icon and type with a delay right after install — a cosmetic, documented fact, never worked around (no false bug report on a first Windows install). |
| macOS app (`.dmg`) | ✅ registered by the system | The bundler injects `CFBundleDocumentTypes` + `UTExportedTypeDeclarations` into the app's `Info.plist`; Launch Services registers the app when it lands in Applications (the DMG itself plays no role). |

A local/dev build (a bare `cargo` run, the dev server, an unbundled binary)
registers NOTHING on any platform — there is no package, no installer, no
bundle copy for the system to index.

### Packaging mechanics (the two Linux pitfalls)

- The bundler generates the desktop entry from an embedded template that has
  NO field code: without a custom `desktopTemplate` adding `%F`, the
  launcher would never pass the opened file to the app (it would open bare).
  The custom template (`src-tauri/bundle/linux/rustory.desktop`) reproduces
  the embedded skeleton EXACTLY, plus `%F`.
- The bundler generates NO shared-mime-info XML: without one shipped through
  the deb/rpm `files` map (target
  `/usr/share/mime/packages/fr.roukmoute.rustory.xml`), Linux never
  recognizes the `.rustory` extension at all. The XML declares
  `application/x-rustory`, `glob *.rustory` and `sub-class-of
  application/json`. The SAME XML is embedded into the AppImage's AppDir
  (`appimage.files`, same target path) so the not-registered-by-default
  channel keeps an operative integration path (see the channel table).
- `%F` (paths) rather than `%U` (URIs): the receiver treats raw paths
  natively, and its frontier normalization already covers `%U`-style
  launchers handing `file://` URIs (see the OS Open Contract reception).
- A packaging-contract test locks `tauri.conf.json` and the bundle files
  coherent with each other (the verify pipeline never bundles — this guard
  is the only net against a silent packaging regression).

### Honest visibility (the support-profile screen)

The support-profile screen renders a fifth read-only section, `Association
de fichiers` (see
[ui-states.md#Support Profile Screen Contract](./ui-states.md)): the four
channel lines above with their frozen labels, status and details — the
AppImage line carrying its frozen reason — plus, on Linux ONLY, a
current-install notice derived from a PURE probe whose every claim needs
CORROBORATION: the `APPIMAGE` variable handed by the AppImage runtime,
corroborated by an executable inside an AppImage mount point (`.mount_*`
component — an inherited/polluted marker contradicted by the executable, or
an executable that cannot corroborate it, yields NO claim) → AppImage; an
executable under `/usr/` — excluding `/usr/local`, which the FHS reserves
for local, non-packaged installs — AND the package's own shared-mime-info
XML installed (the package artifact witnessing the declared association — a
bare `/usr` path proves nothing, a hand-copied binary lands there too, and
a `/usr/local` copy is never package-provided even when the official
package is independently installed elsewhere) →
system package; any other known executable → local build (its notice speaks
only of what THIS copy provides — it never denies an association added
manually); an indeterminable executable → NO claim (the notice is simply
absent). Windows and macOS carry NO runtime claim: their lines document the
channel, the probe stays silent — the screen never asserts a state it
cannot prove.

The wire of this section follows the OMISSION discipline of the whole
support-profile wire — keys are omitted, never `null`: `reason` is present
IFF a channel does not register by default, `currentInstall` is ABSENT
whenever the probe made no claim. The Rust serializer, the TS guard and the
contract tests all lock this shape (a `null` there is a drift, not a
compatible spelling).

NO toggle exists: activation and acceptance belong to the OS gesture
(installing the official package, answering the OS "Open with" / "Always
open with" dialog) — Rustory declares (packaging) and observes (screen), it
never mutates the user's OS preferences (`xdg-mime default`, the Windows
registry and Launch Services defaults stay untouched by construction).

## Update Availability Contract

Knowing that a newer OFFICIAL Rustory version exists is a CONSULTATION of
public information — a bounded read of the latest published release on the
official repository's releases page — and NOTHING else. This contract owns
that consultation, its gate and its bounds. It is NOT an updater: no feed is
consulted, no manifest is applied, no byte is downloaded beyond the single
informational response, no installation ever starts. The release runbook's
manual posture stays UNCHANGED ([release-runbook.md](../release-runbook.md)):
its exit criteria (signing secrets, release workflows, the signed updater
feed) belong to the update GESTURE, which is a separate capability this
contract deliberately excludes.

### Decision table — which installed copy checks

The check is gated by a PURE decision fed by the existing Linux install
probe (see `Honest visibility` above — the probe is REUSED as-is, never a
second one). One decision per launch, decided BEFORE any network dispatch:

| Installed copy | Check | Why |
| --- | --- | --- |
| Distributed copy — Linux system package, AppImage, Windows installer, macOS app — or a SILENT probe (Windows/macOS release, an indeterminable Linux executable) | ✅ executed | Consulting a public page CLAIMS nothing about the channel: the no-unprovable-claims rule governs claims, not public reads. A release copy whose channel cannot be proven is treated as distributed. |
| PROVEN local build (`localBuild` probe verdict) | ❌ not executed | The copy does not come from an official distribution channel: no current channel exists to inform about. A frozen reason, rendered calmly — never an error state. |
| Development build (`debug_assertions`) | ❌ not executed | A developer workstation must work offline without noise; the skip is decided before the probe is even consulted. |

A skipped check is a CALM, DURABLE state of this copy (`checkNotRun` on the
wire) — the same regime as a distribution limit, never a failure.

### Engraved bounds

- **ONE check per launch.** The verdict is memoized for the session; no
  periodic re-check, no manual "check now" gesture, no persistence of the
  verdict (a relaunch simply checks again).
- **Wall-clock budget: 10 seconds** for the whole consultation, connection
  to last body byte.
- **Response cap: 1 MiB** (cap+1 bounded read — a hostile or runaway
  response is refused, never buffered unboundedly).
- **A single request, no redirection** (`Policy::none`): the endpoint is
  canonical; any redirect is treated as a transport failure.
- **No data leaves the machine beyond the standard HTTP request** (method,
  path, standard headers including the product's `Rustory/{version}`
  User-Agent). No telemetry, no identifier, no payload — the PRD's
  no-telemetry posture holds byte-for-byte.
- **Strictly newer only**: a verdict names an update IFF
  `latest > current` under the strict `vMAJOR.MINOR.PATCH` convention.
  Equality and downgrades NEVER surface as an available update; a tag
  outside the convention yields NO verdict (fail-closed parsing) — the
  check reports it as not doable, never as a guess.
- **Absence of a published release is NOT a failure**: a repository with no
  published release answers "no newer version is published" — logically
  true, rendered with the same calm as "up to date".

The four wire states are SEALED (the verdict ≠ transport ≠ policy regime):
`updateAvailable` (a strictly newer published version exists) ≠ `upToDate`
(no newer version is published — including the no-release-yet world) ≠
`checkUnavailable` (the consultation could not be done: transport failure,
hostile status, unparsable answer — retried at the next launch, never
alarming) ≠ `checkNotRun` (this copy does not check — the decision table
above). The user-facing rendering of these states belongs to
[ui-states.md#Update Availability Contract](./ui-states.md); the frozen
copies live in [product-language.md](./product-language.md).

## Update Apply Contract

Applying an official Rustory update is a GESTURE — a user-triggered
MUTATION of the installed copy — and the strict inverse of the consultation
above. This contract owns the gesture: its mechanism, its per-copy gate,
its session bounds and its failure regime. The availability contract stays
INTACT: the information verdict (public releases API) only decides WHETHER
the gesture surface exists; the gesture itself trusts a different, signed
authority.

### Mechanism

- The gesture rides the OFFICIAL Tauri updater exclusively, Rust-side only:
  the feed is a `latest.json` manifest attached to the latest PUBLISHED
  GitHub release
  (`https://github.com/roukmoute/Rustory/releases/latest/download/latest.json`),
  signed with a minisign Ed25519 key pair.
- The PUBLIC key is embedded in the binary AT COMPILE TIME through the
  `RUSTORY_UPDATER_PUBKEY` build variable. A build without it (or with an
  empty value) has NO configured trust chain — fail-closed into manual
  guidance, never a permissive default.
- Signature verification is MANDATORY and cannot be disabled: an artifact
  whose authenticity is not confirmed is NEVER applied. There is no
  "install anyway" path.
- The feed is the SINGLE authority of the gesture. The information verdict
  never short-circuits the feed check: a published release whose manifest
  does not (yet) cover this target is the honest "not yet offered for this
  installation" state, never a fabricated coverage.

### Decision table — which installed copy gets the integrated gesture

The gate of the gesture is STRICTER than the gate of the information check
— a deliberate, documented inverse of the public-read rule above: reading a
public page claims nothing, but MUTATING the installation requires a PROVEN
channel. The decision is pure, fed by the SAME Linux install probe (reused
as-is, never a second probe), and re-decided Rust-side at every start
(never trusting the frontend):

| Installed copy | Gesture | Why |
| --- | --- | --- |
| PROVEN AppImage + configured trust chain (embedded public key) | ✅ integrated | The only channel the Tauri updater can mutate on Linux, with a verifiable signature path. |
| PROVEN AppImage, NO configured trust chain | ❌ manual guidance | The copy cannot verify update authenticity: fail-closed to the releases page. |
| PROVEN system package (`.deb` / `.rpm`) | ❌ manual guidance | The package manager owns the installation; the Tauri updater updates NO deb/rpm — Linux integrated updates are AppImage-only. |
| PROVEN local build | ❌ manual guidance | No official distribution channel exists for this copy. |
| SILENT probe (Windows/macOS release, an indeterminable Linux executable) | ❌ manual guidance | The channel cannot be proven, so the mutation is refused. Extending the gesture to Windows/macOS requires DEDICATED install probes — named deferred work, not a permissive default. |
| Development build (`debug_assertions`) | ❌ never | Short-circuited BEFORE the probe is even consulted (the availability pattern); the surface does not even exist in a dev build. |

A manual verdict is a CALM, DURABLE state of this copy (the
durable-distribution-limit regime), carried with a per-reason guidance —
never an error.

### Gesture bounds

- **User-triggered ONLY.** No auto-download, no silent installation, no
  automatic restart, no periodic retry. The restart is its OWN user
  gesture, guarded Rust-side (a no-op unless an update is ready).
- **One gesture in flight per session** (single-flight): a running or
  ready-to-restart gesture refuses a new start calmly; a failed gesture
  re-opens the right to start. No cancellation (the transfer pattern);
  closing the app abandons naturally — nothing is ever applied without a
  complete, verified artifact.
- **Honest progress**: an integer percentage is shown IFF the content
  length is known; otherwise the progress is indeterminate. Never an
  invented fraction.
- **Failure leaves the installation INTACT.** The closed failure stages —
  `feed` (the signed feed could not be consulted), `not_applicable` (feed
  consulted, no update applicable to this target/version), `download`,
  `verification` (authenticity not confirmed — nothing applied), `install`
  (applying failed, current copy untouched) — all land on manual guidance
  plus retry; the running version line always names the version that RUNS.
- **No persistence.** The gesture state is session truth only: no table,
  no migration, no dismissed-state memory. After a restart, the running
  version IS the proof.

### Delivery chain

The release runbook ([release-runbook.md](../release-runbook.md)) owns the
operational side: signed multi-OS draft builds, human promotion (publishing
the draft is what makes the feed public), and the signing key lifecycle
([update-signing.md](../update-signing.md)). The manual posture REMAINS the
current posture until the signing secrets are provisioned and a release is
built AND promoted through the workflows; activating the integrated channel
is an OPERATOR act — the code never changes for it.
