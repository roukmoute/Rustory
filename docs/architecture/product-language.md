# Product Language

## Purpose

This document is the authoritative glossary for Rustory's user-facing language.

It exists to keep the same product concepts named the same way across:
- UI copy
- UX specifications
- architecture documents
- logs and diagnostics when they surface user-visible messages
- tests and acceptance criteria

## Language Principles

- Prefer parent-friendly language over internal jargon.
- One stable product concept must map to one preferred label.
- Use French product terms in user-facing copy.
- Keep internal code names and wire formats separate from displayed wording.
- When a term becomes visible in more than one screen, it must be defined here first.

## Canonical Terms

| Concept | Preferred Term | Definition | Avoid in UI |
| --- | --- | --- | --- |
| Main working area | `bibliothèque` / `bibliothèque locale` | Durable local home where the user finds and resumes stories | `dashboard`, `workspace`, `home screen` |
| Story unit | `histoire` | Main content unit manipulated by the user | `story project`, `content item` |
| Local editable state | `brouillon local` | Canonical local work state kept on the computer | `workspace local`, `draft file` |
| Connected hardware target | `appareil` | Connected storytelling device in generic copy | `device target`, `mount point` |
| Specific supported family | `Lunii` | Explicit device family name when the distinction matters | generic aliases that hide the family |
| Validated target scope | `profil d’appareil validé` | Supported family + firmware + authorized operations | `compatible target` used loosely |
| Detected device profile | `profil détecté` | Stable description of family + firmware cohort + authorized operations | `device profile`, `compat info` |
| Unsupported reason | `raison de non-support` | Standardized cause closed-set surfaced in the panel | `error`, `failure` (when used loosely) |
| Device candidate | `appareil candidat` | A volume that may be a Lunii but is not yet classified | `mount`, `partition`, `drive` |
| Refresh detection | `Réessayer la détection` | User-triggered re-scan from the library decision panel | `Refresh`, `Reload`, `Sync` |
| Device-side library | `bibliothèque de l'appareil` / `histoires sur l'appareil` | The stories currently installed on the connected device, read live | `device library`, `remote library` |
| Device-resident story without verified title | `histoire non reconnue` | A device story Rustory can list by its opaque identifier but cannot name without a catalog | `unknown story`, `untitled` |
| Provenance marker (device) | `Sur l'appareil` | Marks an item as living on the device, distinct from the local library | `remote`, `external`, `cloud` |
| Hidden device pack | `Masquée` | A device story listed as hidden by the user | `hidden`, `archived` |
| Incomplete device pack | `Contenu incomplet` | A listed device story whose payload folder is missing/ambiguous | `corrupt`, `broken`, `orphan` |
| Device story under inspection | `Histoire sélectionnée` | Heading of the explicitly opened inspector for the device story being consulted before import | `selected item`, `current pack` |
| Device story provenance note | `Cette histoire vit sur l'appareil, pas encore dans ta bibliothèque locale` | Reminds the user that a consulted device story is not yet a local draft | wording implying it is already imported |
| Device story provenance note (copy exists) | `Cette histoire vit sur l'appareil et une copie existe déjà dans ta bibliothèque locale` | Variant of the provenance note once a local copy exists (`alreadyImported`) | `pas encore` wording on an already-copied story |
| Order on the device (help) | `Sélectionner et déplacer des histoires` → `Fais glisser une histoire pour changer sa place sur l'appareil. Au clavier : Alt+flèche sur l'histoire. Une recherche en cours doit être effacée pour déplacer une histoire.` | Disclosure above the device list, when the profile lets its stories be moved: a story is carried to its new place in the device's own play order (the wheel order), or stepped with the keyboard. Without that capability the disclosure is named `Sélectionner plusieurs histoires` and says nothing of moving | per-entry arrows (`Monter` / `Descendre` stay the editor's node verbs), `Trier`, `Réorganiser` as a CTA, `drag and drop` |
| Selecting several stories (help) | `Sélectionner plusieurs histoires` → `Clique une carte pour la sélectionner. Ctrl+clic (ou Cmd+clic sur macOS) pour en ajouter ou en retirer une. Maj+clic (ou Alt+clic) pour sélectionner toutes les histoires entre deux clics. Ctrl+A pour sélectionner toutes les histoires affichées, Échap pour tout désélectionner. Double-clic pour ouvrir l'édition.` — on the device, the same gestures after `Clique une histoire pour l'inspecter.`, and `Plusieurs histoires sélectionnées se copient ou se suppriment en une fois.` Then, in both: `Au clavier, les flèches passent d'une histoire à l'autre et la sélectionnent. Maj+flèche étend la sélection, Ctrl+flèche se déplace sans la changer.` and, only where the key deletes, `Suppr supprime la sélection, après confirmation.` (`Suppr supprime la sélection de l'appareil, après confirmation.` on the device) | The gestures of a file manager, named by their keys as a French keyboard prints them (`Maj`, `Échap`, `Suppr`); `histoires affichées` says that a search narrows `Ctrl+A`; `après confirmation` says the key never deletes by itself | `plage`, `sélection étendue`, `Shift`, `Esc`, `Del`, `Delete`, `tout cocher`, `efface` for a deletion |
| Order on the device (place said) | `« <titre> » : place <k> sur <n>` | Said in a polite status region once a story is moved, followed by ` — enregistrement de l'ordre sur l'appareil…` while the order is being written; an unrecognized pack is named `Histoire non reconnue, identifiant <shortId>` | `position`, `rang`, `index`, zero-based places |
| Order on the device — stale list refusal (message) | `Réorganisation impossible: la liste des histoires de l'appareil a changé entre-temps.` | The `reorder_diverged` refusal: the device index read by Rustory no longer matches the one on the device, nothing was written | `conflit`, `erreur de synchronisation`, blaming the device |
| Order on the device — stale list refusal (next gesture) | `Relance la lecture de l'appareil, puis déplace à nouveau l'histoire.` | The real gesture after a stale-list refusal | `réessaie` alone, `débranche l'appareil` |
| Copy a device story into the library (action) | `Copier dans ma bibliothèque` | User-visible act of bringing a device story from the connected device into the local library | `importer` (reserved for file artifacts), `download`, `sync` |
| Device story already copied locally | `Dans ta bibliothèque` | Marker on a device story card: a local copy of this device story exists (imported from a device, sent from this library, or named by the pack) | `imported`, `synced`, `duplicate` |
| Library story already on the connected device (stamp) | `Sur la Lunii` (Lunii families) / `Sur l'appareil` (non-Lunii) | Info chip on a LIBRARY card, folded into its accessible name (`<titre>, Sur la Lunii`): the connected device holds a copy of this story, so the user need not look for it in the device list. Presence only — never a claim that the device copy is up to date | `synchronisée`, `à jour`, `envoyée` (asserts a past send), `transférée` |
| Default title of a copied device story (Lunii) | `Histoire de ma Lunii (XXXXXXXX)` | Title given to the local draft created by a Lunii device copy — `XXXXXXXX` is the opaque short identifier; renamable immediately in the editor. VERBATIM, family-frozen | titles asserting unverified content (`Histoire non reconnue` is a device-side state, never a local title) |
| Default title of a copied device story (FLAM) | `Histoire de mon FLAM (XXXXXXXX)` | Family-correct sibling of the Lunii default title for a FLAM device copy — same short identifier, same renaming path | reusing the Lunii wording on a FLAM copy |
| Complete device pack | `Contenu présent` | A listed device story whose payload folder is present on the device — a verified fact about the folder, never a claim about content quality | `valid`, `complete`, `ok`, asserting content quality |
| Recognized device-story facts (inspector group) | `Ce que Rustory reconnaît` | Inspector header grouping the verified facts Rustory can vouch for before a copy (identifiers, content present) | `infos`, `metadata`, anything implying a recognized title |
| Copy-blocking device-story facts (inspector group) | `Ce qui bloque la copie` | Inspector header grouping the verified facts that prevent a copy (incomplete content, copy already exists) | `erreurs`, `problèmes`, `blockers` |
| Device-story facts to review (inspector group) | `À revoir avant de copier` | Inspector header grouping the verified facts to weigh before copying (hidden). Distinct from the Post-MVP `à revoir` import-state chip | `warnings`, `alertes`, reusing the Post-MVP `à revoir` chip |
| Consult the official support profile (action) | `Consulter le profil de support` | Affordance opening the official device-support profile; shown on the detection panel and, on a profile-based copy refusal, in the device-story inspector | `aide`, `docs`, `support`, `FAQ` |
| Pre-send comparison (panel section) | `Comparaison avant envoi` | Read-only comparison of the selected local story against the live device inventory, shown before any transfer | `diff`, `preview`, `dry-run` |
| Selected story is not yet on the device | `Nouvelle sur l'appareil` | Comparison verdict: a send would ADD this story to the device | `nouvelle` used loosely, `à transférer`, `manquante` |
| Selected story already lives on the device | `Déjà présente sur l'appareil` | Comparison verdict: a send would REPLACE the copy already on the device | `existe`, `doublon`, `déjà transférée` (asserts a past send) |
| Other device stories left untouched by a send | `resteront inchangées` | Reassurance that a transfer touches only the selected story, not the rest of the device library | `non affectées`, `safe`, technical counts without the verb |
| Preparation step | `préparation` | Pre-transfer work needed to make the story sendable | `pipeline`, `build`, `compile assets` |
| Start the preparation (action) | `Préparer` | User-visible action that starts assembling the artifacts a transfer would need, locally | `Lancer`, `Commencer`, `Build`, `Compiler` |
| Preparation in flight | `Préparation en cours…` | Calm feedback while the preparation is running | `job en cours`, `traitement`, `processing` |
| Story is prepared (indicator) | `Préparée` | Discreet marker that the artifacts were assembled and are fresh — never implies the transfer is enabled | `Prête`, `prête à transférer`, `prête à l'envoi` |
| Send operation | `transfert` / `Envoyer vers la Lunii` | User-visible act of sending a story to the device. The CTA label is flat across families on purpose: a send to the FLAM shows the SAME surface as a send to a Lunii (the device keeps naming itself in its chip, its stamps and the round-trip phase names) | `deploy`, `sync job`, `push`, a `Restaurer sur le FLAM` CTA (retired — the FLAM's round-trip of its own backups is offered through the same CTA) |
| Post-send confirmation | `vérification` | Explicit check that confirms what really happened on device | `post-check`, `validation finale` when it means something else |
| Verified summary — first send (changed line) | `« <Titre> » est maintenant sur la Lunii.` | The `verified` summary line when the write CREATED the pack on the device (Lunii VERBATIM — the historical literal; a non-Lunii family panel reads `« <Titre> » est maintenant sur l'appareil.`). Also the present-state wording of the passive re-read (which proves presence, never a write outcome) | celebratory copy, `envoyée`, `uploadée` |
| Verified summary — update (changed line) | `« <Titre> » a été mise à jour sur la Lunii.` | The `verified` summary line when the write REPLACED a divergent pack already on the device (non-Lunii: `« <Titre> » a été mise à jour sur l'appareil.`). `mise à jour` appears ONLY inside this summary sentence — never as a CTA, a chip or a state label; distinct from `Récupérer / mettre à jour` (the official-catalog action) and from `Remplacer` (the node-media action) | a `Mettre à jour` CTA, `remplacée`, `écrasée`, `synchronisée` |
| Verified summary — already up to date (changed line) | `« <Titre> » était déjà à jour sur la Lunii.` | The `verified` summary line when the pack on the device was byte-identical — no content byte rewritten, named honestly (non-Lunii: `« <Titre> » était déjà à jour sur l'appareil.`) | claiming a replacement, `rien à faire`, `ignorée` |
| Send refused — the device lacks room (message) | `Envoi impossible: il manque {taille} d'espace libre sur l'appareil.` (`il manque au moins {taille}` when the send stops early, during the transcoding, on what it can already prove) | The pre-write room check: the connected device cannot hold the pack, refused before a single device byte. Sizes are spelled in decimal units with a French comma (`250 Mo`, `1,4 Go`, `moins de 1 Mo`), like the voice-download line | `espace insuffisant` alone, `disque plein`, `erreur d'écriture`, binary units (`Gio`), a raw byte count |
| Send refused — the device lacks room (next gesture) | `Supprime une histoire de l'appareil puis relance l'envoi.` | The real gesture: free room on the device, then send again | `libère de l'espace` (vague), `formate l'appareil`, `réessaie` alone |
| Send or archive export refused — a media too large to be read (message) | `Envoi impossible: un média du pack dépasse la taille autorisée ({taille}).` / `Export impossible: un média du pack dépasse la taille autorisée ({taille}).` (`un média de l'histoire` when the media is the library's own) | A media that is THERE but over the per-media bound is named for what it is, with the bound in decimal units (`134 Mo`) — the editor's own `dépasse la taille autorisée`. Its next gesture replaces the media (`… remplace ce média par un fichier plus léger …`), where a missing media asks to check or re-import | `introuvable`, `manquant` (the media is present), `corrompu`, binary units (`128 Mio`), a raw byte count |
| Creation review — media too large (finding copy) | `… dépassent la taille autorisée ({taille} par fichier). …` (a media left out) / `… dépassent ensemble la taille autorisée ({taille}). …` (media blocking together) | The review of a structured folder or archive names a SIZE reason on its own line (`MediaSize`), with the bound of the flow in decimal units: `34 Mo par fichier` / `268 Mo` for a folder, `134 Mo par fichier` / `34,4 Go` for an archive. `par fichier` and `ensemble` keep the two bounds apart. Frozen copies: the two recognition tables below | `fichier trop volumineux` without the bound, `introuvable` (the media is there), `structure … incohérente` for a size reason, binary units (`128 Mio`, `32 Gio`), a raw byte count |
| Creation review — too many media (finding copy) | `… dépassent le nombre autorisé ({nombre} fichiers différents). …` | The review of a structured folder or archive names a COUNT reason on its own line (`MediaCount`), with the reference bound of the flow in digits: `64 fichiers différents` for a folder, `8192 fichiers différents` for an archive. `différents` says what is counted: a file used by several nodes counts once. Always a `blocage réel` (no media is read beyond the bound), closed by the gesture of the flow. Frozen copies: the two recognition tables below | `structure … incohérente` for a count reason, `trop de médias` without the number, `taille` / `volumineux` (nothing was weighed), `introuvable` (nothing was looked for) |
| Archive export refused — a sound too long for an archive (message) | `Export impossible: un son de l'histoire est trop long pour une archive (plus de {durée} environ).` | The sound, once converted to the device format, would cross the per-media bound of an archive. `{durée}` is that bound in listening time (`2 h 20`) — the figure a parent can act on; the next gesture asks for shorter episodes (or shorter sounds in the archive the story came from) | a size alone for a sound (`134 Mo`), `trop volumineux`, `introuvable` |
| Unprovable device pack — refusal (message) | `Envoi interrompu : la copie présente sur l'appareil est dans un état que Rustory ne reconnaît pas, rien n'a été modifié.` | The dedicated `devicePackUnprovable` refusal: RUSTORY protects the present content (fail-closed) — never worded as the device refusing | `la Lunii a refusé…` (reserved for the pure write-I/O `writeRejected`), `corrompu`, technical jargon |
| Unprovable device pack — refusal (next gesture) | `Vérifie l'appareil, débranche-le puis rebranche-le, puis relance l'envoi.` | The real gesture for an unprovable on-device state | `Vérifie l'espace disponible…` (the `writeRejected` gesture), `nettoie l'appareil` |
| Write interrupted after the device was touched | `transfert incomplet` | The write STARTED then was interrupted; the device may hold a partial copy and a relaunch (full cycle) restores a safe state. Distinct from `état partiel` (a verification verdict) and from `Contenu incomplet` (a device pack with a missing payload) | `incomplete`, `partial`, `corrupt`, `staging` |
| Inspect the in-flight transfer detail (action) | `Consulter le détail` | Non-destructive disclosure of the running transfer's phase / progress, in-context (never a modal); distinct from any cancel (out of MVP scope) | `détails`, `debug`, `logs` |
| Abandon a failed / incomplete transfer (action) | `Abandonner` | Returns to a stable library after a failed / incomplete transfer; the local draft stays intact | `annuler`, `cancel`, `supprimer` |
| Supported local input/output | `artefact local supporté` | Project, archive, or local file explicitly supported by Rustory | `payload`, `package`, `blob` |
| Availability policy | `profil de support` | Official support statement for devices and local artifacts | `matrix` in user-facing copy |
| Settings screen (title + nav entry) | `Aide et réglages` | The `<h1>` and accessible main-region name of `/settings`, also the label of its permanent library navigation entry; uses a compact header, voice and catalogue cards, and disclosures for library location, updates and compatibility facts | `Paramètres`, `Support` alone |
| Library location | `Emplacement de la bibliothèque` / `Copier le chemin` | Shows the local folder containing the stories, drafts and media. For a full backup, close Rustory and copy the whole folder. | `AppData` as a section title, copying a single database file as a full backup |
| Support profile disclosure | `Compatibilité et informations` | Closed by default within `Aide et réglages`; reveals the existing five read-only support groups. An unavailable support read keeps its existing calm status visible in the summary | `matrice`, activation toggles |
| Settings — running version summary | `Version {version}` | Visible in the `Version et mises à jour` summary, even while folded; carries the running app version via `getVersion()`. Omitted if that read fails — never invented | `v{version}` alone, build hashes |
| Settings — updates disclosure | `Version et mises à jour` | Groups the existing status, explicit check and update actions. Opens for `updateAvailable`, `running`, `readyToRestart` or `failed`; opening it starts no operation, and folding it does not unmount the update components | automatic checking, downloading, installing or restarting on disclosure |
| Support profile — fact-group headers | `Appareils` / `Artefacts locaux` / `Association de fichiers` / `Sources de contenu` / `Politique de distribution` | The five frozen group headings within `Compatibilité et informations`, in this order | `Matrice`, `Devices`, `Flux`, `Légal` |
| Support profile — capability available (state) | `Disponible` | Calm state chip (`success` tone) of a capability or artifact the distribution supports on this line | `OK`, `activée` (reserved for content sources), `supportée` used loosely |
| Support profile — capability not available (state) | `Non disponible dans cette version` | Calm state chip (`neutral` tone, NEVER `error`/`warning`) of a capability or artifact the current distribution does not offer — the FOURTH vocabulary: a durable distribution limit, never a runtime error | `indisponible` (runtime policy refusal), `échoué` (transport), `bloquée`, `erreur` |
| Support profile — V3 limit reason | `Rétro-ingénierie du format en cours` | Frozen Rust-carried reason on the Lunii V3 import and write capability lines (same rationale as the documented matrix) | `corruption risk` verbatim, `en développement`, `bientôt` |
| FLAM write capability label (support profile) | `Restauration sur le FLAM d’origine` | The frozen `WriteStory` label of the FLAM matrix line: its round-trip restores only a story copied from that device. The archive send is its OWN capability line (`Envoi d'un pack (.zip)`) — never folded into this label | the Lunii transfer label on a FLAM line, an `Envoyer…` in this line |
| Support profile — device cohort labels | `Origine v1` / `Mid-Gen v2` / `V3` / `Gen1` | Frozen user-facing labels of the firmware cohorts, aligned with the documented matrix; family labels stay `Lunii` / `FLAM` | raw wire tags (`origineV1`, `flamGen1`) in UI |
| Support profile — metadata format label | `Format métadonnées v3` / `Format métadonnées v6` / `Format métadonnées v7` | Frozen per-cohort metadata-format line; OMITTED for a family without a documented version byte (FLAM) — never invented | `v3` alone, `metadata_v3`, inventing a FLAM version |
| Support profile — device capability labels | `Lecture bibliothèque appareil` / `Inspection d'histoire` / `Copie dans la bibliothèque locale` / `Transfert vers la Lunii` (Lunii lines) / `Transfert vers l'appareil` (non-Lunii lines) / `Suppression sur l'appareil` / `Envoi d'un pack (.zip)` / `Réordonner les histoires sur l'appareil` | The operation labels of a device matrix line — REUSED VERBATIM from the detection panel's capability lines (same operations, same words); the write label bifurcates family-correctly by construction | inventing a second capability vocabulary for the screen |
| Local artifact type labels (support profile) | `Artefact d'histoire Rustory (.rustory)` / `Dossier structuré` / `Archive structurée` | Frozen labels of the three registry lines of the documented `Supported local artifact types` table | `fichier .rustory`, `zip`, `package` |
| Local artifact capability labels (support profile) | `Import et export` (`.rustory`) / `Création d'une histoire` (dossier structuré) / `Création d'une histoire et export` (archive structurée) | Frozen capability wording of an AVAILABLE artifact line — aligned word for word with the documented table. The archive is never an `import`: it CREATES a story through the reviewed creation flow, and a library story is exported back to it | `lecture/écriture`, `I/O`, `Import et export` on the archive line |
| Local artifact format label (support profile) | `Format v1` | Frozen format-version line of an artifact registry line that documents one — the three official lines do (for the archive it is Rustory's reader-support revision: the pack format declares none); omitted on a line that documents none | `formatVersion == 1` verbatim in UI |
| Export a library story as a shareable archive (action) | `Exporter en archive` | Row of the library card's action menu: writes the story WITH its pictures and its sounds, already in the format a device plays, as a structured archive to hand to another Rustory or another pack tool. Needs no device. Distinct from `Exporter l'histoire` (the `.rustory` file of the edit route, structure only) — see [ui-states.md#Story Archive Export Contract](./ui-states.md) | `Partager`, `Télécharger`, `Sauvegarder`, `Exporter le zip`, `Exporter le pack` |
| Archive export — story being exported (panel title) | `Export de « <titre> » en archive` | Names the story an in-flight export concerns, since the export is tracked in the library, away from the card that started it | `Export en cours` without the story, a bare file name |
| Archive export — what happens meanwhile | `Les images et les sons sont convertis au format de la Lunii. Tu peux continuer à utiliser Rustory pendant ce temps.` | Explains why a long story takes time and that the library stays usable — the export is never a modal | `Transcodage`, `Encodage`, `Veuillez patienter` |
| Archive export — settled (chip) | `Archive exportée` | Success chip of the archive export; the polite announcement reads `Archive exportée : <titre>`. Deliberately NOT the bare `Exporté` of the `.rustory` export: two artifacts, two words | `Exporté`, `Terminé`, `Succès` |
| Archive export — what the archive carries | `N sons et M images · <taille>` | One line under the story title: the DISTINCT sounds, the pictures when there are any (`1 son`, `1 image` in the singular), and the size in decimal units with a French comma (`moins de 1 Mo`, `12 Mo`, `1,4 Go`) | `fichiers`, `assets`, `médias` as a bare count, a size in bytes |
| Archive export — where it went | `Exportée vers <chemin>` | The destination the user picked, echoed verbatim (feminine: the archive) | a canonicalized or shortened path |
| Archive export — what it is for | `Cette archive s'importe telle quelle dans un autre Rustory et dans les outils qui lisent ce format de pack.` | The one sentence that says what to do with the file — no tool is named (a name would promise a compatibility Rustory does not control) | naming a third-party tool, `compatible avec tout` |
| Archive export — save dialog filter | `Archive d'histoire` | Name of the `.zip` filter of the native save dialog (the creation picker keeps `Archive de pack`) | `Fichier zip`, `Pack` |
| Archive export — refusal (message prefix) | `Export impossible: …` | Every refusal of the export starts this way and is followed by its real next gesture — the exact parallel of `Envoi impossible: …`, with the SAME reasons (an episode without audio, a device-copied pack, a media that is gone, too large or cannot be converted) plus one reason of its own: a sound too long for an archive. A story with choices is exported and sent by the same graph, so an option that leads nowhere refuses both, and a node without audio refuses neither (it is a silent stage) | reusing `Envoi impossible` for an export, a bare `Erreur` |
| Archive export refused — an option that leads nowhere (message) | `Export impossible: une option de cette histoire ne mène à aucun nœud.` | A story with choices is exported by its own graph, and an option that is `non liée` (or whose destination is `à corriger`) cannot be an entry of a wheel. Next gesture: `Rouvre l'histoire pour lier chaque option à un nœud (ou la retirer), puis réessaie l'export.` | `lien cassé`, `choix invalide`, naming the node by its id |
| Send refused — an option that leads nowhere (message) | `Envoi impossible: une option de cette histoire ne mène à aucun nœud.` | A story with choices is sent by its own graph, and an option that is `non liée` (or whose destination is `à corriger`) cannot be an entry of a wheel. Next gesture: `Rouvre l'histoire pour lier chaque option à un nœud (ou la retirer), puis réessaie l'envoi.` Pre-click reason on the card: `Envoi indisponible: une option de l'histoire ne mène à aucun nœud` | `lien cassé`, `choix invalide`, naming the node by its id |
| Stage names carried by an exported archive | the story title (cover) / the episode's label, else `Épisode N` / `Question` / `Choix : <titre>` / for a story with choices: the node's label, else the story title (start node) or `Nœud N` | Names written in the archive so another library or tool lists the stages by name: the cover, each episode, and — for the menu presentation — the spoken question and each wheel entry; for a story with choices, one name per node. Never shown in Rustory's own screens | opaque ids as names, `Stage node`, `Menu node` |
| File association (section header) | `Association de fichiers` | Read-only group within `Profil de support`: whether each official distribution channel registers Rustory as the OS handler for its supported file type — see [device-support-profile.md#File Association Contract](./device-support-profile.md) | `types de fichiers`, `handler`, `enregistrement OS` |
| File association — extension label | `.rustory` | The frozen extension label of the file-association section (the single associated type) | listing several extensions, `*.rustory`, `rustory` bare |
| File association — channel labels | `Paquet Linux (.deb / .rpm)` / `AppImage (Linux)` / `Installeur Windows (.msi / .exe)` / `Application macOS (.dmg)` | Frozen Rust-carried labels of the four official-channel lines of the file-association registry | raw wire tags (`linuxSystemPackage`, `macosAppBundle`…) in UI |
| File association — registered at install (state) | `Enregistrée à l'installation` | Calm status label (`success` chip) of a channel whose package/installer declares the association at install time (Linux system package, Windows installer) | `activée` (reserved for content sources), `Disponible` (reserved for capabilities) |
| File association — registered by the system (state) | `Enregistrée par le système` | Calm status label (`success` chip) of the macOS channel: Launch Services registers the app when it is dropped into Applications | `automatique`, `Disponible` |
| File association — not registered by default (state) | `Non enregistrée d'office` | Calm status label (`neutral` chip) of the AppImage channel — the durable-distribution-limit regime (never `error`/`warning`, never `role="alert"`), yet a NEW literal: it never recycles `Non disponible dans cette version`, `indisponible` or `échoué` | reusing the fourth-vocabulary chip copy, `désactivée`, `impossible` |
| File association — channel details (per-channel, Rust-carried) | `L'association est déclarée par le paquet et active dès l'installation.` / `Une AppImage ne modifie pas ton système : rien n'est enregistré automatiquement.` / `L'installeur déclare l'association. Windows peut te demander de confirmer et respecte ton choix existant.` / `macOS enregistre l'association quand l'application est déposée dans Applications.` | The frozen one-line explanation under each channel line, rendered verbatim | recomposing these copies in the frontend |
| File association — AppImage limit reason (Rust-carried) | `Tu peux ajouter l'association avec un outil d'intégration AppImage ou une entrée d'application manuelle.` | The frozen reason accompanying the AppImage `Non enregistrée d'office` line — a real next gesture, calm tone | `impossible`, transport wording, `échoué` |
| File association — current-install notice (AppImage) | `Ton installation actuelle est une AppImage : l'association n'est pas enregistrée d'office.` | Frozen `role="status"` notice heading the section when the Linux install probe identifies an AppImage run | asserting a state on Windows/macOS |
| File association — current-install notice (system package) | `Ton installation actuelle provient d'un paquet système : l'association est enregistrée.` | Frozen `role="status"` notice when the Linux install probe identifies a system-package install (executable under `/usr/`) | asserting a state on Windows/macOS |
| File association — current-install notice (local build) | `Cette version de Rustory n'a pas été installée par un paquet officiel : elle n'enregistre pas d'association d'office.` | Frozen `role="status"` notice when the Linux install probe identifies an unpackaged local run — it speaks only of what THIS copy provides (no default registration) and never denies an association the user may have added manually; the notice is ABSENT when the executable is indeterminable — never an invented claim | asserting a state on Windows/macOS, guessing on an unknown executable, denying a manual association (`aucune association n'est enregistrée`) |
| Support profile — distribution posture (frozen copy) | `La distribution officielle autorise par défaut les histoires créées dans Rustory, tes contenus personnels et les contenus explicitement libres. Elle n'active jamais de flux orientés vers des contenus protégés non autorisés et n'intègre aucun contournement de protections techniques.` | The 2-sentence posture copy of the `Politique de distribution` section, derived from the PRD official distribution policy; rendered verbatim, never blocking | legalese, consent gates, softening either sentence |
| Support profile — section could not be read (profile) | `Le profil de support n'a pas pu être lu.` | Calm honest copy of the `unavailable` state of the devices + artifacts sections when the pure profile read fails (`role="status"`, no retry) | `erreur`, `échec`, `indisponible`, offering `Réessayer` |
| Support profile — section could not be read (sources) | `Les sources de contenu n'ont pas pu être lues.` | Calm honest copy of the `unavailable` state of the sources section when the pure policy read fails (`role="status"`, no retry) | `erreur`, `échec`, `indisponible`, offering `Réessayer` |
| Settings — update status line | *(the four Rust-carried headline/notice couples below)* | One `role="status"` line inside `Version et mises à jour`; the summary keeps the running `Version {version}` visible, `getVersion()`-fed and omitted on failure. Renders the update-availability verdict when it exists, NOTHING before — see [ui-states.md#Update Availability Contract](./ui-states.md) | a spinner, a waiting state, replacing or rewording the `Version {version}` line |
| Update availability — update available (headline, Rust-carried) | `Nouvelle version disponible : {latest}.` | Frozen composed headline of the `updateAvailable` state (`info` chip — the only chipped state); `{latest}` renders `MAJOR.MINOR.PATCH`, never a `v` prefix | `Mise à jour requise`, urgency wording, `!` |
| Update availability — update available (notice, Rust-carried) | `Ta version actuelle est {current}. Récupère la nouvelle version depuis la page officielle des versions : github.com/roukmoute/Rustory/releases.` | Frozen composed notice of the `updateAvailable` state; the releases-page address is plain TEXT (the product ships no external-browser opener) — the update GESTURE itself is out of scope | a clickable external link, `Télécharger`, `Installer` |
| Update availability — up to date (headline, Rust-carried) | `Aucune version plus récente n'est publiée.` | Frozen headline of the `upToDate` state — logically true INCLUDING when no release is published yet (the no-release world is never presented as an error) | `Tu es à jour !`, celebratory copy, treating no-release as a failure |
| Update availability — up to date (notice, Rust-carried) | `Aucune action n'est nécessaire.` | Frozen notice of the `upToDate` state | `tout va bien`, empty string |
| Update availability — check unavailable (headline, Rust-carried) | `La vérification de version n'a pas pu être faite.` | Frozen headline of the `checkUnavailable` state (transport failure, hostile status, unparsable answer) — calm information, never an alarm | `erreur`, `échec réseau`, `hors ligne`, `réessayer` as a CTA |
| Update availability — check unavailable (notice, Rust-carried) | `Rustory reste pleinement utilisable. La vérification réessaiera au prochain lancement.` | Frozen notice of the `checkUnavailable` state — names the visible bound (one check per launch) and the intact core flow | offering a retry button, apologizing, alarming |
| Update availability — check not run (headline, Rust-carried) | `La vérification de version n'est pas exécutée pour cette copie.` | Frozen headline of the `checkNotRun` state (a development build or a proven unofficial install — the internal motive lives in the diagnostics log, never on the wire: ONE copy couple) | naming the internal motive on the wire, `désactivée`, `impossible` |
| Update availability — check not run (notice, Rust-carried) | `Cette copie de Rustory ne provient pas d'un canal de distribution officiel : aucune vérification réseau n'est effectuée.` | Frozen notice of the `checkNotRun` state — speaks of THIS copy's channel, never a judgment of the copy itself | `version pirate`, `non supportée`, error wording |
| Update availability — library signal gesture (frontend-frozen literal) | `Voir les détails` | The ONE text button of the library's discreet update signal (foot of the left navigation column, rendered ONLY on `updateAvailable`), navigating in-app to `/settings`; `aria-label` `Consulter les détails de la mise à jour` | `Mettre à jour`, `Télécharger`, an external link, a toast |
| Update apply — integrated plan (headline, Rust-carried) | `Cette copie peut installer les mises à jour de Rustory.` | Frozen headline of the integrated plan of the update-apply zone (`ui-states.md#Update Apply Contract`) — names the capability, never urges | urgency wording, `automatique` |
| Update apply — integrated plan (guidance, Rust-carried) | `Le téléchargement vérifie l'authenticité de la mise à jour avant de l'installer.` | Frozen guidance of the integrated plan — names the verification promise of the mechanism | security jargon (`signature Ed25519`), `sécurisé` as a vague claim |
| Update apply — manual plan, package manager (headline, Rust-carried) | `La mise à jour de Rustory passe par ton gestionnaire de paquets.` | Frozen headline of the `package_manager_owned` manual plan — the package manager owns the installation | `impossible`, `non supporté`, error wording |
| Update apply — manual plan, package manager (guidance, Rust-carried) | `Cette copie a été installée comme paquet système : mets-la à jour avec l'outil de ton système, puis relance Rustory.` | Frozen guidance of the `package_manager_owned` manual plan — a real next gesture | naming a specific package manager, `apt`, `dnf` |
| Update apply — manual plan, unofficial install (headline, Rust-carried) | `La mise à jour intégrée n'est pas disponible pour cette copie.` | Frozen headline of the `unofficial_install` manual plan — speaks of THIS copy's channel, never judges the copy | `version pirate`, `non officielle` as a reproach |
| Update apply — manual plan, unofficial install (guidance, Rust-carried) | `Cette copie n'est pas passée par un canal de distribution officiel. La page officielle des versions reste disponible : github.com/roukmoute/Rustory/releases.` | Frozen guidance of the `unofficial_install` manual plan; the releases-page address is plain TEXT (no external-browser opener) | a clickable external link |
| Update apply — manual plan, unproven channel (headline, Rust-carried) | `La mise à jour intégrée n'est pas encore disponible pour cette installation.` | Frozen headline of the `channel_unproven` manual plan (Windows/macOS release, an indeterminable Linux executable) — `pas encore` names the deferred extension honestly | `impossible`, blaming the platform |
| Update apply — manual plan, unproven channel (guidance, Rust-carried) | `Rustory ne peut pas confirmer le canal de cette copie. La page officielle des versions reste disponible : github.com/roukmoute/Rustory/releases.` | Frozen guidance of the `channel_unproven` manual plan | transport wording, `échoué` |
| Update apply — manual plan, unconfigured trust chain (headline, Rust-carried) | `La mise à jour intégrée n'est pas encore activée pour cette copie.` | Frozen headline of the `trust_chain_not_configured` manual plan (a proven AppImage without an embedded public key) | `clé manquante`, security jargon |
| Update apply — manual plan, unconfigured trust chain (guidance, Rust-carried) | `Cette copie ne peut pas vérifier l'authenticité des mises à jour. La page officielle des versions reste disponible : github.com/roukmoute/Rustory/releases.` | Frozen guidance of the `trust_chain_not_configured` manual plan — names the fail-closed reason calmly | `dangereux`, alarming wording |
| Update apply — manual plan, development build (headline, Rust-carried) | `La mise à jour intégrée n'est pas disponible pour un build de développement.` | Frozen headline of the `development_build` manual plan — defensive only (the zone never renders in a dev build: the verdict does not exist there) | `debug`, internal jargon |
| Update apply — manual plan, development build (guidance, Rust-carried) | `Reconstruis Rustory depuis les sources pour obtenir la dernière version.` | Frozen guidance of the `development_build` manual plan | releases-page guidance (a dev build rebuilds, it does not download) |
| Update apply — running, checking (headline, Rust-carried) | `Vérification de la mise à jour en cours…` | Frozen phase headline of the `checking` phase of the gesture in flight | `connexion…`, spinner-only wording |
| Update apply — running, downloading (headline, Rust-carried) | `Téléchargement de la mise à jour en cours…` | Frozen phase headline of the `downloading` phase | `patiente`, apologizing |
| Update apply — running, installing (headline, Rust-carried) | `Installation de la mise à jour en cours…` | Frozen phase headline of the `installing` phase | `presque fini`, celebratory wording |
| Update apply — running (common notice, Rust-carried) | `Tu peux continuer à utiliser Rustory pendant cette opération.` | Frozen common notice of the gesture in flight — names the non-tunnel promise | `ne ferme pas l'application`, blocking wording |
| Update apply — ready to restart (headline, Rust-carried) | `La mise à jour de Rustory est prête.` | Frozen headline of the `readyToRestart` state — sober, no celebration | `Bravo`, `!` |
| Update apply — ready to restart (notice, Rust-carried) | `Redémarre Rustory pour terminer l'installation. Ton travail local reste en place.` | Frozen notice of the `readyToRestart` state — names the needed gesture AND the local-first promise | `redémarrage requis` as an alarm, auto-restart wording |
| Update apply — failed, feed (headline, Rust-carried) | `Le canal de mise à jour n'a pas répondu.` | Frozen headline of the `feed` failure stage (the signed feed could not be consulted) — calm cause | `erreur réseau`, `échec critique` |
| Update apply — failed, feed (notice, Rust-carried) | `Rustory reste sur sa version actuelle. Réessaie plus tard ; la page officielle des versions reste disponible : github.com/roukmoute/Rustory/releases.` | Frozen notice of the `feed` stage — impact (installation intact) + next gesture | alarming, apologizing |
| Update apply — failed, not applicable (headline, Rust-carried) | `La mise à jour n'est pas encore proposée pour cette installation.` | Frozen headline of the `not_applicable` stage (feed consulted, no update applicable to this target/version — the honest divergence window between the information verdict and the feed) | treating the divergence as an error, `incohérence` |
| Update apply — failed, not applicable (notice, Rust-carried) | `La nouvelle version n'est pas encore publiée sur le canal de mise à jour de cette copie. La page officielle des versions reste disponible : github.com/roukmoute/Rustory/releases.` | Frozen notice of the `not_applicable` stage | blaming the release process |
| Update apply — failed, download (headline, Rust-carried) | `Le téléchargement de la mise à jour n'a pas abouti.` | Frozen headline of the `download` failure stage | `erreur`, `échec réseau` |
| Update apply — failed, download (notice, Rust-carried) | `Rustory reste sur sa version actuelle. Vérifie ta connexion, puis réessaie.` | Frozen notice of the `download` stage — impact + next gesture | apologizing, alarming |
| Update apply — failed, verification (headline, Rust-carried) | `L'authenticité de la mise à jour n'a pas pu être confirmée.` | Frozen headline of the `verification` failure stage — NOTHING was applied; never an "install anyway" | `signature invalide`, `fichier corrompu`, alarming security wording |
| Update apply — failed, verification (notice, Rust-carried) | `Rien n'a été installé : Rustory reste sur sa version actuelle. Réessaie plus tard ; la page officielle des versions reste disponible : github.com/roukmoute/Rustory/releases.` | Frozen notice of the `verification` stage — the intact-installation promise leads | minimizing (`petit problème`), blaming |
| Update apply — failed, install (headline, Rust-carried) | `L'installation de la mise à jour n'a pas abouti.` | Frozen headline of the `install` failure stage (applying failed; the current installation stays intact) | `système endommagé`, alarming wording |
| Update apply — failed, install (notice, Rust-carried) | `Ta version actuelle de Rustory reste en place et utilisable. Réessaie, ou passe par la page officielle des versions : github.com/roukmoute/Rustory/releases.` | Frozen notice of the `install` stage | `réinstalle tout`, drastic guidance |
| Update apply — start gesture (frontend-frozen literal) | `Mettre à jour Rustory` | The ONE primary CTA of the integrated plan at rest (`ui-states.md#Update Apply Contract`), visible only because executable; `aria-label` `Télécharger et installer la mise à jour de Rustory`. The `Mettre à jour` interdiction is LIFTED for this single contract — the object is ALWAYS named (`Rustory`), never a bare `Mettre à jour` | a bare `Mettre à jour`, `Télécharger` alone, `Installer` alone |
| Update apply — restart gesture (frontend-frozen literal) | `Redémarrer maintenant` | The restart CTA of the `readyToRestart` state; `aria-label` `Redémarrer Rustory pour terminer la mise à jour` | `Relancer` (reserved for retry vocabulary), auto-restart wording |
| Update apply — defer gesture (frontend-frozen literal) | `Plus tard` | Folds the restart invite into a sober consultable line — the state stays rendered, never re-proposed insistently | `Ignorer`, `Annuler` |
| Update apply — retry gesture (frontend-frozen literal) | `Réessayer la mise à jour` | The retry CTA of a failed gesture (a NEW full cycle) | a bare `Réessayer` (reserved for transport-failure surfaces), `Relancer` (transfer vocabulary) |
| Library left column (accessible name) | `Navigation bibliothèque` | Generalized `aria-label` of the library layout's `<nav>` — the column now carries filters AND navigation entries | `Filtres bibliothèque` (superseded), `menu`, `sidebar` |
| Import a local artifact (action) | `Importer une histoire` | User-visible act of bringing a supported local artifact (`.rustory`) from the computer into the local library; opens a native file picker | `Charger`, `Ouvrir`, `Copier` (reserved for the device flow) |
| Local artifact recognition — clean | `Propre` | Analysis verdict: every aspect of the artifact is recognized; it imports as a canonical story with no marker | `valide`, `ok`, `parfait` |
| Local artifact recognition — partially usable | `Partiellement exploitable` | Analysis verdict: the artifact imports, but one or more aspects need attention (a discreet marker + an on-demand report) | `partiel` used loosely, `dégradé`, `warning` |
| Local artifact recognition — unusable | `Inexploitable` | Analysis verdict: a real blocker prevents a safe import; nothing is added to the library | `corrompu`, `cassé`, `erreur` |
| Import report finding — recognized aspect | `reconnu` | Per-aspect report category: this aspect of the artifact is understood and accepted. Distinct from the per-story import-state chip below | `ok`, `valide` |
| Import report finding — ambiguity | `ambiguïté` | Per-aspect report category: the aspect is usable but had to be adjusted or could not be fully trusted (e.g. a normalized title) | `warning`, `bizarre` |
| Import report finding — missing information | `information manquante` | Per-aspect report category: an expected aspect is absent. Emitted by the structured-folder creation flow (a referenced media absent from the folder); never emitted by the `.rustory` flow | `vide`, `null`, `absent` |
| Import report finding — real blocker | `blocage réel` | Per-aspect report category: the aspect makes the artifact unusable as-is | `erreur`, `fatal` |
| Import state chip (Story Card) | `reconnu` / `partiel` / `à revoir` | Durable per-story import state surfaced as a discreet card chip, reserved for the file-provenance flows (`.rustory` import, structured-folder creation) — see [ui-states.md#Post-MVP Import State Contract](./ui-states.md), `#Local Artifact Import Contract` and `#Structured Folder Creation Contract`. Never reuse the transfer/verification `partiel` / `état partiel` sense | reusing the transfer `partial` / `état partiel` chip |
| Accept the recognized result of an import (action) | `Importer ce qui est reconnu` | User-visible act of committing the recognized story (with its points of attention) from an analyzed artifact; pairs with `Abandonner` | `valider`, `confirmer`, `OK` |
| Imported-artifact provenance (Story Card) | `Importée` | Discreet origin marker on a library card whose story came from a local artifact import — distinct from a native story and from a device copy | `import`, `external`, `fichier` |
| Import report — recognized facts header | `Ce que Rustory a reconnu` | On-demand import report header grouping the global outcome + the recognized aspects | `résumé`, `rapport`, `détails` |
| Import report — attention header | `Points d'attention` | On-demand import report header grouping the aspects to review | `warnings`, `problèmes`, `erreurs` |
| OS open intent | `intention d'ouverture` | A file opened through the operating system ("Ouvrir avec Rustory", CLI launch, second launch) delivered to the app; always lands on the library's existing artifact-import review — see [ui-states.md#OS Open Contract](./ui-states.md) | `deep link`, `handler`, `argv`, `événement système` |
| OS open — several files at once (calm limit, Rust-carried by the DTO, rendered verbatim) | `Rustory ouvre plusieurs fichiers ensemble seulement si ce sont tous des archives de pack. Rouvre les autres fichiers un par un.` | Frozen copy when one OS gesture hands several files that are NOT all pack archives: a calm named limit (`role="status"`), the intent is consumed, NOTHING is partially processed. Several pack archives opened together are a batch, not a limit — the copy says so, and gives the gesture left for the rest | `erreur`, `échoué`, a toast, processing the first file silently, `un fichier à la fois` (no longer true) |
| OS open — more pack archives than a batch holds (calm limit, Rust-carried by the DTO, rendered verbatim) | `Rustory ouvre au plus 100 archives de pack à la fois. Ouvre-les en plusieurs fois.` | Frozen copy when one OS gesture hands more than 100 pack archives: the same calm regime, nothing is processed; it names the bound and the gesture left | `trop de fichiers`, `limite dépassée`, an error |
| OS open — a library flow is busy (calm limit, frontend-frozen literal, unique) | `Une opération est déjà en cours dans la bibliothèque. Termine-la, puis rouvre le fichier.` | Frozen copy when an OS open intent arrives while an import/creation/transfer is in flight: the intent is declined calmly (`role="status"`) and the LIVING flow is never interrupted | `indisponible` (policy refusal), `échoué` (transport), interrupting or queuing the intent |
| Drop intent | `intention de dépôt` | A file or folder dropped on the Rustory window (native drag-and-drop) delivered to the app; lands on the library's existing import / folder-creation review — except pack archives dropped while the device's screen shows a device that receives packs, which are bound for the device and asked one question — the gesture sibling of `intention d'ouverture`, see [ui-states.md#Drop Intent Contract](./ui-states.md) | `drag-and-drop event`, `DnD`, `glisser-déposer` as a state name |
| Drop — several elements at once (calm limit, Rust-carried by the DTO, rendered verbatim) | `Rustory traite plusieurs éléments déposés ensemble seulement si ce sont tous des archives de pack. Dépose les autres éléments un par un.` | Frozen copy when one drop gesture hands several elements that are NOT all pack archives (several pack archives dropped together are a batch, not a limit): a calm named limit (`role="status"`), the intent is consumed, NOTHING is processed (neither the first nor the rest). IDENTITY ≠ COPY: a SISTER literal of the OS-open multi-file copy, never the same words (reopening ≠ dropping) | reusing the OS-open copy, `erreur`, `échoué`, processing the first element silently |
| Drop — more pack archives than a batch holds (calm limit, Rust-carried by the DTO, rendered verbatim) | `Rustory traite au plus 100 archives de pack à la fois. Dépose-les en plusieurs fois.` | Frozen copy when one drop gesture hands more than 100 pack archives: the same calm regime, nothing is processed; it names the bound and the gesture left. SISTER literal of the OS-open one | `trop d'éléments`, `limite dépassée`, an error |
| Drop — a library flow is busy (calm limit, frontend-frozen literal, unique) | `Une opération est déjà en cours dans la bibliothèque. Termine-la, puis dépose à nouveau ton fichier ou ton dossier.` | Frozen copy when a drop intent arrives while an import/creation/transfer/OS-open settlement is in flight: the intent is declined calmly (`role="status"`) and the LIVING flow is never interrupted. SISTER literal of the OS-open busy copy — same family, distinct words | reusing the OS-open busy copy verbatim, `indisponible` (policy refusal), `échoué` (transport), queuing the intent |
| Drop hover overlay (frontend-frozen literal, `aria-hidden`) | `Dépose ton fichier ou ton dossier pour l'analyser` | Frozen copy of the global hover overlay while a drag hovers the window — honest: the drop triggers an ANALYSIS, never a direct import; purely decorative (`aria-hidden`, no focus, no pointer events) | `Déposer pour importer` (a drop never imports directly), `lâcher`, `drop here` |
| Structured input folder | `dossier structuré` | A local folder (`histoire.json` + referenced media) explicitly supported as a story-creation entry point; its format contract lives in [device-support-profile.md#Structured folder v1 format contract](./device-support-profile.md) | `dossier projet`, `archive`, `template` |
| Create from a structured folder (dialog secondary entry) | `Ou démarre depuis un dossier préparé hors de Rustory` | Structured-folder entry on the import step, separate from the title form | a third bar CTA, `Importer un dossier` |
| Pick the structured folder (action) | `Choisir un dossier…` | Opens the native folder picker for the structured-folder creation | `Parcourir`, `Browse`, `Ouvrir` |
| Pick the pack archive (action, import step) | `Choisir une archive de pack (.zip, .7z, .pk)…`, described `Un ou plusieurs packs, communautaires ou d'appareil` | Opens the native file picker (filter `Archive de pack`: `zip`, `7z`, `pk`) for the pack-archive creation. The label names the three file names the picker shows; the description names the layouts read — a pack with its `story.json` descriptor, the files of a device pack in the clear, or a device pack ciphered under the key every Lunii V1/V2 shares (deciphered, and read as the same pack) | `Importer un zip`, `Pack chiffré`, `Déchiffrer un pack`, `Pack officiel` |
| Batch-of-archives creation surface (title) | `Création depuis plusieurs archives de pack` | In-context surface of a BATCH: several pack archives picked in the same dialog, dropped together or opened together. One archive alone keeps `Création depuis une archive de pack` | `Import en masse`, `lot`, `batch`, `file d'attente` |
| Batch — analysis in flight | `Analyse des archives… {n} / {total}` | The archives are analyzed one after the other; `Abandonner` drops the batch | a spinner without a count |
| Batch — what the one acceptance will do | `{n} histoires seront créées.` + `{m} archives ne peuvent pas être importées.` (singular: `1 histoire sera créée.`, `1 archive ne peut pas être importée.`); nothing creatable: `Aucune de ces archives ne peut devenir une histoire.` | The line above the list of the reviewed batch | `valides` / `invalides`, `erreurs` |
| Batch — accept (action) | `Créer les {n} histoires` (`Créer l'histoire` for one) | The UNIQUE acceptance of the whole batch; `Abandonner` is the only other gesture | one button per archive, `Tout importer`, `Valider` |
| Batch — row chips | the verdict of the analysis (`Propre` / `Partiellement exploitable` / `Inexploitable`), `illisible` (a file that could not be read at all), then `en attente`, `en cours… {p} %`, `créée`, `échec` once the creation runs | Where one archive of the batch stands; never color-only | `OK`, `KO`, `erreur` |
| Batch — creation in flight | `Import en cours… {done} / {total}` | One bar for the batch; one archive's failure never aborts it | one bar per archive only |
| Batch — stop (action) | `Arrêter après cette histoire`, then `Arrêt après cette histoire…` once asked | Lets the creation in flight finish and leaves the next archives untouched — a creation is never interrupted | `Annuler` (nothing is undone), `Stop`, `Interrompre` |
| Batch — outcome | `{n} histoires créées dans ta bibliothèque`, followed by `, {m} en échec` and `, {k} archives non traitées` when they apply | The settled batch, on its chip and in the polite live region; a failed row keeps the refusal Rust worded | `terminé`, `succès partiel` |
| Batch — more archives picked than a batch holds (Rust-carried refusal) | `Création impossible: Rustory importe au plus 100 archives de pack à la fois.` + `Choisis moins d'archives puis recommence.` | The picker's refusal: nothing is analyzed; rendered by the archive surface's `Création impossible` alert, whose `Réessayer` reopens the picker | a silent truncation to the first 100 |
| Structured-folder creation surface (title) | `Création depuis un dossier` | In-context surface presenting the recognition report of an analyzed structured folder | `import`, `wizard`, `assistant` |
| Structured-folder report — what-will-be-created header | `Ce qui sera créé` | Report group naming exactly what an accepted folder will create: the (normalized) title, the node count, the retained media and the discarded ones by basename | `résumé`, `aperçu`, `preview` |
| Structured-folder report — created title line | `Titre : {titre}` | The normalized title the created story will carry | showing the raw pre-normalization value |
| Structured-folder report — node count line | `{n} nœud` / `{n} nœuds` | The number of nodes the created story will carry | `steps`, `écrans` |
| Structured-folder report — retained media line | `Médias retenus : {basenames}` | The referenced media files that WILL be wired into the story (comma-separated basenames; the line is absent when none) | `assets`, absolute paths |
| Structured-folder report — discarded media line | `Médias écartés : {basenames}` | The referenced media files that will NOT be wired (absent or unusable — the empty slots stay repairable in the editor); absent when none | `rejetés`, `erreurs`, absolute paths |
| Accept the structured-folder creation (action) | `Créer l'histoire` | Unique CTA committing the analyzed folder into a canonical story — the report already says what will be discarded (no second CTA); pairs with `Abandonner` | `Importer` (reserved for `.rustory`), `Valider`, dual-CTA variants |
| External content source (RSS) | `source externe` / `flux RSS` | A content source outside Rustory the user follows (an RSS 2.0 feed) usable as a story-creation entry point; the type is activated by the official distribution, the address is provided at creation time and never stored | `feed`, `abonnement`, `podcast` as the generic term |
| Start a story from an external source (dialog third entry) | `Démarrer depuis une source externe (RSS)` | RSS entry on the import step, separate from the title form | a bar CTA, `Importer un flux`, `Suivre un flux` |
| External source creation surface (title) | `Création depuis une source externe` | In-context surface hosting the feed address input, the fetch preview and the item selection | `import RSS`, `wizard`, `assistant` |
| RSS feed address (field) | `Adresse du flux RSS` | The feed address the user provides for one fetch; `http(s)` only, never persisted (the provenance keeps the host only) | `URL` alone, `lien`, `adresse web` |
| Fetch the RSS feed (action, networked, explicit) | `Récupérer le flux` | The ONLY networked action of the flow, on explicit click — the feed is fetched and analyzed, nothing is created. NO collision: `Récupérer / mettre à jour` stays the official-catalog action (different surface, different object) | `Télécharger`, `Rafraîchir`, `Sync`, reusing `Récupérer / mettre à jour` |
| Accept the RSS feed ingestion (action) | `Créer l'histoire` | Unique CTA committing the TICKED feed episodes (every one by default — the podcast is the story) into ONE canonical local draft with one node per episode; the same verb as the web-page flow; pairs with `Abandonner`. Distinct from `Créer l'histoire` (folder flow) — the RSS result is emphatically a DRAFT to reread | `Créer l'histoire` (folder flow), `Importer`, `Valider` |
| Content-rights posture line (external sources) | `Utilise uniquement des contenus dont tu as les droits : tes contenus personnels ou des contenus libres.` | The visible, never-blocking distribution-policy posture rendered on the external-source surface | legalese, blocking consent gates |
| Default title of an RSS ingestion (fallback) | `Histoire de {hôte}` | Title given to the created draft when the feed names no usable channel title (the podcast's own name is the story title otherwise) — `{hôte}` is the feed's host (e.g. `Histoire de exemple.fr`); renamable immediately in the editor | carrying the full address, inventing a content title, an episode title as the story title |
| Additional content source (governed) | `source de contenu` | An additional story-creation source (an RSS feed today) whose availability is decided by the official distribution's content-source registry — see [ui-states.md#Content Source Activation Contract](./ui-states.md) | `feed` as the generic term, `provider`, `intégration` |
| Content source is activated (state) | `activée par la distribution officielle` | Activation state of a content-source kind the current distribution enables | `disponible`, `supportée` used loosely |
| Content source is not activated (state) | `non activée dans la distribution actuelle` | Activation state of a KNOWN kind the current distribution does not enable (not implemented / not validated by the support policy) | `désactivée` (implies a user toggle), `non supportée` used loosely |
| Content source is blocked by policy (state) | `bloquée par la politique de distribution` | Activation state of a kind the distribution deliberately blocks (protected-content-oriented flows are never activated by default); NO line of the current matrix carries it — copy frozen ahead | `bannie`, `interdite`, transport wording |
| Content-source kind labels (closed set) | `Flux RSS` / `Flux Atom` / `Flux JSON Feed` | The frozen user-facing labels of the closed source kinds, carried by the policy DTO (Rust-authoritative) | raw wire tags (`rss`, `atom`, `jsonFeed`) in UI |
| Activation mention (external-source surface) | `Source activée par la distribution officielle.` | The frozen mention visible on the external-source creation surface from its opening; COEXISTS with the content-rights posture line — the mention speaks of the SOURCE KIND the distribution activates, the posture of the CONTENT the user feeds in | merging it with the posture line, dropping either line |
| Activation marker (entry level, Rust-carried) | `Activée par la distribution officielle` | The frozen entry-level marker of an enabled content-source line — CARRIED BY THE POLICY DTO (`activationMarker`, present IFF `enabled`, the exact complement of `reason`) and rendered VERBATIM by every consuming surface (creation dialog AND support-profile screen); the remaining TS literal is a guard VALIDATION value only. Same copy family as the surface mention, DISTINCT frozen literal (no final period) | reusing the surface mention verbatim at entry level, re-typing the marker in a frontend surface |
| Content-source entry disabled — not activated (reason) | `Source indisponible: non activée dans la distribution officielle` | Frozen short reason on a disabled dialog entry whose kind is not activated; carried by the policy DTO, rendered verbatim | recomposing the copy in the frontend |
| Content-source entry disabled — blocked (reason) | `Source indisponible: bloquée par la politique de distribution` | Frozen short reason on a disabled dialog entry whose kind is blocked by the distribution policy; carried by the policy DTO | recomposing the copy in the frontend |
| External sources unavailable — fail-closed (reason) | `Sources externes indisponibles pour l'instant.` | Frozen fail-closed reason when the policy read failed or is absent: every external-source entry renders disabled; the only content-source copy rendered WITHOUT a successful policy read (the surface-level activation mention stays a frontend-frozen literal, while the entry-level marker is Rust-carried by the policy DTO — both only accompany a successfully read `enabled` line) | leaving entries active on a failed read |
| Policy refusal (message) | `Cette source de contenu n'est pas activée dans la distribution officielle.` | The frozen `CONTENT_SOURCE_UNAVAILABLE` message (defence in depth; names the KIND family only, PII-free — never a URL) | `panne`, `erreur réseau`, any transport wording |
| Policy refusal (next gesture) | `Utilise une source activée ou consulte le profil de support de ta version.` | The frozen gesture of the policy refusal — never a retry (a retry cannot change a distribution policy) | `Réessaie`, offering a retry button |
| Story editing screen | `Éditeur d'histoire` | Dedicated screen, separate from the library, where the user resumes and edits a local story | `workspace`, `projet`, `canvas`, `editor` |
| Editor zone — global structure | `Structure de l'histoire` | Editor zone showing the story's overall layout (ordered node list, start node, option links) and the current node, clearly identified; projected from the core, with explicit per-node actions on a full-scope story (native or `.rustory` import) | `arbre`, `outline`, `tree`, `plan`, `canvas` |
| Editor zone — current node | `Nœud courant` | Editor zone hosting the editor for the node currently in focus (its text, metadata and media) | `current node`, `panneau`, `étape courante` |
| Story node | `nœud` | A single step of an interactive story (a narrative moment and its choices) | `node`, `step`, `écran` |
| Node narrative text (field) | `Texte du nœud` | The narrative text of the current node | `contenu`, `body`, `script` |
| Node metadata label (field) | `Libellé du nœud` | The short human-readable name of the current node | `nom technique`, `id`, `tag` |
| Node media — image | `Image` | The image associated with the current node | `visuel`, `asset`, `media image` |
| Node media — audio | `Audio` | The audio associated with the current node | `son` used loosely, `track`, `media audio` |
| Story presentation on the device (editor zone) | `Présentation sur la Lunii` | Editor zone choosing how the device plays the story — beside the structure, never part of it | `layout`, `mode de lecture`, `export` |
| Presentation layout — sequence | `À la suite` | Episodes chained in order (the default) | `séquentiel`, `playlist`, `linéaire` |
| Presentation layout — menu | `Au choix` | A spoken question then the episodes on the wheel, like an official pack; the end of an episode returns to the wheel on that episode (hint: `L'enfant choisit l'épisode sur la molette ; à la fin, la Lunii revient au menu sur cet épisode.`) | `menu`, `sélection`, `carousel` |
| Menu layout — chain the next episode (per-story option) | `Passer automatiquement à l'épisode suivant` | Checkbox under `Au choix`: at the end of an episode the device plays the next one instead of returning to the wheel (hint: `À la fin d'un épisode, la Lunii enchaîne le suivant au lieu de revenir au menu. Le bouton maison ramène toujours au menu.`) | `autoplay`, `lecture continue`, `enchaînement` as a label |
| Presentation of a story with choices (editor zone note) | `Cette histoire propose des choix : la Lunii la joue en suivant ses options. Le nœud de départ sert de couverture ; quand un nœud propose plusieurs options, l'enfant choisit sur la molette, et avec une seule la suite s'enchaîne.` | Shown in `Présentation sur la Lunii` INSTEAD of the two layouts when any node offers an option: the options are the navigation, there is nothing to pick. Followed by what the send asks for and what it does not: `Pour l'envoyer, chaque option a besoin d'une destination. Un nœud sans audio reste silencieux sur la Lunii.` (`silencieux`, a plain fact — never `bloqué`, never a warning tone: the send goes through) | `histoire interactive`, `arborescence`, `branches`, offering `À la suite` / `Au choix` on such a story |
| Spoken announcements (menu clips) | `annonces` / `Générer les annonces` | The spoken series title, question and episode titles a voice reads for the menu; generated once, stored as story audio | `TTS`, `prompts`, `synthèse` |
| Record an announcement with the microphone (action) | `Enregistrer` / `Réenregistrer` → `Arrêter` → `Utiliser` / `Refaire` / `Annuler` | The user's own voice for one announcement, replacing the synthetic clip of that row; chipped `ta voix` | `micro`, `capture`, `record`, `dictée` |
| Announcement voice (setting) | `Voix des annonces` | The voice announcements are generated with: a system voice, or the embedded neural voice. The settings card shows the current voice immediately; the welcome presentation keeps its existing first-use choices | `moteur`, `TTS engine` |
| Announcement voice — other choices | `Changer de voix` | Reveals the other voice choices and their existing controls in the settings card; opening the disclosure does not select or download a voice | automatic voice changes |
| Settings — welcome help action | `Revoir l'accueil` | A short help entry returning to the existing welcome screen; the welcome voice-selection flow is preserved | repeating the full welcome flow in settings |
| Embedded neural voice | `Voix neuronale embarquée` / `Télécharger la voix neuronale` | The downloadable French voice, identical on every computer, used offline once installed | `modèle`, `Piper`, `IA` |
| Add a node media (action) | `Ajouter` | Associate an image or audio file with the current node | `Importer` (reserved for `.rustory`), `Charger`, `Upload` |
| Replace a node media (action) | `Remplacer` | Swap the associated image or audio for another file | `Changer`, `Mettre à jour`, `Re-upload` |
| Remove a node media (action) | `Retirer` | Drop the associated image or audio from the current node | `Supprimer`, `Effacer`, `Delete` |
| Preview a node media (action) | `Aperçu` | Show the associated image, or play the associated audio, for review | `voir`, `lire`, `play`, `preview` |
| Node media is absent (optional, expected) | `Aucune image` / `Aucun audio` | Named empty state for an unset, optional media slot — not an error | `vide`, `null`, `pas de média` |
| Node media needs attention (repairable) | `Média à corriger` | The media is associated but its source is no longer accessible; the rest of the node stays editable | `warning`, `cassé`, `erreur média` |
| Node media is blocked (real block) | `Média bloqué` | The chosen file is an unsupported format, unreadable, or too large; it is not saved until corrected | `erreur`, `fatal`, `rejeté` |
| Supported node media formats | `Formats acceptés : images PNG, JPEG ; sons MP3, WAV, OGG` | The closed set of source media formats the editor accepts | listing extensions as the gate, `codecs`, `mime` |
| Node option (choice) | `option` | A choice a node offers to the listener; each option may point at a destination node | `choice`, `branch`, `transition`, `lien` used alone |
| Option destination | `destination` | The node an option points at | `target`, `cible technique`, `pointeur` |
| Start node | `Nœud de départ` | The node where the story begins; marked `Départ` in the structure zone | `racine`, `entry point`, `node 1` |
| Start node mark (structure entry) | `Départ` | Textual mark on the start node in the structure list | color-only or icon-only start marks |
| Add a node (action) | `Ajouter un nœud` | Append a new empty node to the story's structure | `Créer un nœud`, `Nouveau`, `+` alone |
| Move a node up / down (actions) | `Monter` / `Descendre` | Swap a node with its neighbor in the displayed order | `Déplacer` used loosely, drag-and-drop wording |
| Delete a node (action, first gesture) | `Supprimer le nœud` | Start removing a node; always followed by an explicit confirmation | `Effacer`, `Retirer` (reserved for options/media) |
| Confirm a node deletion (second gesture) | `Confirmer la suppression` | Explicit second gesture that actually removes the node | `OK`, `Oui`, single-gesture deletes |
| Add an option (action) | `Ajouter une option` | Add a new choice to the current node, with its label typed at creation | `Nouvelle option`, `+` alone |
| Link an option (action) | `Lier` | Point an option at an existing node, chosen in a flat selector | `connecter`, `pointer`, `attacher` |
| Create and link a new node (action) | `Créer et lier un nouveau nœud` | Create an empty node and link the option to it, in one atomic action | `lier vers nouveau`, two-step wordings |
| Unlink an option (action) | `Délier` | Remove an option's destination; the option becomes `non liée` | `déconnecter`, `détacher` |
| Remove an option (action) | `Retirer l'option` | Drop the option from its node | `Supprimer` (reserved for nodes), `Effacer` |
| Option has no destination yet (state) | `non liée` | Normal authoring state: the option exists but points nowhere yet | `vide`, `incomplète`, `en attente` |
| Option destination is present (state) | `liée` | The option points at an existing node, named next to the state | `ok`, `valide`, `connectée` |
| Option destination must be repaired (state) | `destination à corriger` | The option points at a node that no longer exists; repairable in place | `lien cassé`, `broken`, `invalide`, `erreur` |
| Device-pack content zone (editor, named state) | `Contenu porté par le pack de l'appareil` | Named state of the current-node zone for a device-pack story: the content lives in the binary pack copied from the device; no field, media or option control is rendered (absent, not disabled) | `lecture seule`, `read-only`, `verrouillée`, `Histoire importée (lecture seule)` |
| Device-pack structure zone (editor, named state) | `Structure portée par le pack de l'appareil` | Named state of the structure zone for a device-pack story — shown INSTEAD of the node navigator (the local placeholder graph would be a lying projection of the pack) | `Structure illisible` (reserved for a corrupt canonical), `lecture seule` |
| Editor review chip (imported story, review pending) | `à revoir` / `partiel` | The Story Card import-state labels reused as a STATIC chip in the editor shell banner while the `.rustory` import review is pending; nothing is rendered once settled | new ad-hoc labels, alert announcements |
| Import review settled (durable `resolved` state) | — (no label rendered) | A `resolved` story renders NO chip and NO report anywhere — the marker's disappearance IS the feedback; the provenance marker `Importée` stays | `résolue`, `corrigée`, any success announcement |

## Preferred State Labels

The UI should favor these labels when they are user-visible:

| Meaning | Preferred Label |
| --- | --- |
| User can keep editing locally | `brouillon local` |
| Autosave in flight | `Enregistrement…` |
| Autosave just succeeded | `Enregistré` |
| Autosave failed and user must retry | `Enregistrement en échec` |
| Export in flight | `Exportation en cours…` |
| Export just succeeded | `Exporté` |
| Export failed and user must choose another path | `Exportation échouée` |
| Archive export in flight (before / after the first progress tick) | `Exportation en cours…` / `Exportation en cours… N %` |
| Archive export just succeeded | `Archive exportée` |
| Archive export failed (same title as the `.rustory` export; the retry follows the refusal) | `Exportation échouée` |
| Archive export — retry when the destination is the problem / for any other failure (none when the story itself is refused) | `Choisir un autre emplacement` / `Réessayer` |
| Recovery draft available for the current story | `Brouillon récupéré` |
| Restoring the recovered draft | `Restauration en cours…` |
| Discarding the recovered draft | `Conserver l'état enregistré` |
| Recovery itself failed (read/write/lock) | `Récupération indisponible` |
| Recovery banner — what the user had typed before the interruption | `Tu avais tapé` |
| Recovery banner — last value committed to disk | `Dernier état enregistré` |
| Validation/preflight is running | `en vérification` |
| Action is prevented by a real blocking issue | `bloquée` |
| A fixable blocking issue was detected (repairable before send) | `à corriger` |
| Validation says the story may be sent | `présumée transférable` |
| Preparation is running | `en préparation` |
| Start the preparation (action) | `Préparer` |
| Preparation is in flight | `Préparation en cours…` |
| Preparation finished and artifacts are fresh | `Préparée` |
| Write/send is running | `en transfert` |
| Write done, the verification re-read is running (TRANSIENT, not a resting terminal) | `écriture effectuée — vérification à venir` |
| Verification confirmed the result — present, indexed and byte-faithful. The sober success terminal, never shown before the verification proves it | `transférée et vérifiée` |
| Failure can be retried safely (device left untouched) | `échec récupérable` |
| Write started then interrupted; the device may hold a partial copy and a relaunch restores a safe state | `transfert incomplet` |
| Verification re-read the device and confirmed only an incoherent/incomplete result — neither a success nor necessarily a failure. Distinct from `transfert incomplet` (a write interruption), `échec récupérable` (device untouched) and `Contenu incomplet` (a device pack with a missing payload) | `état partiel` |
| Inspect the in-flight transfer detail (secondary, non-destructive) | `Consulter le détail` |
| Relaunch a failed / incomplete transfer from the preserved local draft — a full fresh cycle (preflight → prepare → transfer → verify), never a hidden partial resume (action). Avoid `retry`, `recommencer`, `reprendre` (`reprendre` is reserved for editing) | `Relancer` |
| Abandon a failed / incomplete transfer (local draft intact) | `Abandonner` |
| Relaunch is gated — no writable device is connected | `Rebranche la Lunii pour relancer.` |
| Verified summary — first send (Lunii VERBATIM; non-Lunii reads `« <Titre> » est maintenant sur l'appareil.`) | `« <Titre> » est maintenant sur la Lunii.` |
| Verified summary — update, the write replaced a divergent on-device pack (Lunii; non-Lunii reads `« <Titre> » a été mise à jour sur l'appareil.`). `mise à jour` lives ONLY inside this sentence — never a CTA / chip / state | `« <Titre> » a été mise à jour sur la Lunii.` |
| Verified summary — already up to date, the on-device pack was byte-identical (Lunii; non-Lunii reads `« <Titre> » était déjà à jour sur l'appareil.`) | `« <Titre> » était déjà à jour sur la Lunii.` |
| Unprovable on-device pack state — the write refuses protectively, zero byte modified (message) | `Envoi interrompu : la copie présente sur l'appareil est dans un état que Rustory ne reconnaît pas, rien n'a été modifié.` |
| Unprovable on-device pack state (next gesture) | `Vérifie l'appareil, débranche-le puis rebranche-le, puis relance l'envoi.` |
| No device is connected | `Aucun appareil connecté` |
| Supported device detected (at least one activated capability) | `Appareil prêt — {famille} {cohort}` |
| Supported device recognized with ZERO activated capability (static durable state, never an alert) | `Appareil reconnu — {famille}` |
| Second supported family name (uppercase, invariant) | `FLAM` |
| Recognized-without-capability explanation (TEXT-ONLY support-profile pointer — no navigation, no network; rendered in that idle state only) | `Appareil reconnu, aucune opération activée dans cette version. Consulte le profil de support pour comprendre ce qui est permis.` |
| Non-activated capability line (per-operation rendering) | `— {libellé de l'opération}` |
| Transfer capability line label for a non-Lunii family (Lunii keeps `Transfert vers la Lunii`) | `Transfert vers l'appareil` |
| Detected device but profile not allow-listed | `Profil non supporté` |
| Multiple supported devices detected at once | `Profil ambigu — plusieurs candidats détectés` |
| Device scan transport itself failed | `Détection indisponible` |
| Reading the device-side library | `Lecture de la bibliothèque de l'appareil…` |
| Connected device holds no readable story | `Aucune histoire sur l'appareil` |
| Reading the device-side library failed | `Bibliothèque de l'appareil indisponible` |
| Device story selected for inspection before copy | `Histoire sélectionnée` |
| Pre-send comparison is in flight | `Comparaison en cours…` |
| Selected local story is absent from the device | `Nouvelle sur l'appareil` |
| Selected local story already on the device | `Déjà présente sur l'appareil` |
| A send would replace the on-device copy only if it differs | `Déjà présente sur l'appareil — un envoi ne la remplacerait que si elle est différente.` |
| Selected local story is on the device as it is now | `À jour sur l'appareil` |
| A send would change nothing | `Déjà à jour sur l'appareil — un envoi n'y changerait rien.` |
| The way to send it all the same | `Pour la renvoyer quand même, supprime-la d'abord de l'appareil.` |
| A send would add the story to the device | `Cette histoire serait ajoutée à l'appareil.` |
| No comparison — no local story selected | `Sélectionne une histoire locale pour comparer avant l'envoi.` |
| No comparison — more than one story selected | `Sélectionne une seule histoire locale pour la comparer avec l'appareil.` |
| No comparison — no readable device connected (Lunii panel or no family known; a non-Lunii panel reads `Branche un appareil lisible pour comparer l'histoire sélectionnée avant l'envoi.`) | `Branche une Lunii lisible pour comparer l'histoire sélectionnée avant l'envoi.` |
| No validation yet — select + plug (Lunii panel VERBATIM; a non-Lunii panel reads `Sélectionne une histoire locale et branche un appareil lisible pour vérifier la compatibilité avant l'envoi.`) | `Sélectionne une histoire locale et branche une Lunii lisible pour vérifier la compatibilité avant l'envoi.` |
| Device-compatibility blocker group heading (Lunii panel keeps `Compatibilité Lunii` VERBATIM) | `Compatibilité appareil` (non-Lunii panel) |
| Device changed during validation — next gesture (Lunii panel VERBATIM; non-Lunii reads `Vérifie que l'appareil est toujours branché puis réessaie la validation.`) | `Vérifie que la Lunii est toujours branchée puis réessaie la validation.` |
| Device changed during comparison — next gesture (Lunii panel VERBATIM; non-Lunii reads `Vérifie que l'appareil est toujours branché puis réessaie la comparaison.`) | `Vérifie que la Lunii est toujours branchée puis réessaie la comparaison.` |
| Validation timeout — next gesture (Lunii panel VERBATIM; non-Lunii reads `Réessaie la validation. Si le problème persiste, débranche l'appareil puis rebranche-le.`) | `Réessaie la validation. Si le problème persiste, débranche la Lunii puis rebranche-la.` |
| Comparison timeout — next gesture (Lunii panel VERBATIM; non-Lunii reads `Réessaie la comparaison. Si le problème persiste, débranche l'appareil puis rebranche-le.`) | `Réessaie la comparaison. Si le problème persiste, débranche la Lunii puis rebranche-la.` |
| Device changed while comparing (recoverable) | `L'appareil a changé pendant la comparaison.` |
| Copy not allowed for this profile | `Copie indisponible: profil non supporté` |
| Copy refused — local copy already exists | `Copie indisponible: déjà dans ta bibliothèque` |
| Copy refused — pack payload missing on device | `Copie indisponible: contenu incomplet sur l'appareil` |
| Device copy in flight | `Copie en cours…` |
| Device copy just succeeded | `Histoire copiée dans ta bibliothèque` |
| Send CTA label on a non-Lunii family panel (Lunii keeps `Envoyer vers la Lunii`) | `Envoyer vers l'appareil` |
| Default title of a FLAM device copy (Lunii keeps `Histoire de ma Lunii (XXXXXXXX)`) | `Histoire de mon FLAM (XXXXXXXX)` |
| Empty device library hint (family-neutral) | `L'appareil connecté ne contient aucune histoire lisible.` |
| Device copy failed and user can retry | `Copie impossible` |
| Device story with a local copy | `Dans ta bibliothèque` |
| Library story on the connected device (stamp) | `Sur la Lunii` / `Sur l'appareil` |
| Device story whose payload folder is present | `Contenu présent` |
| Device story not covered by any local index | `Histoire non reconnue` |
| Recognized title from the official commercial catalog | `Titre officiel` |
| Recognized title inferred from the local library / community | `Titre non-officiel` |
| Title the user typed for a device story | `Titre saisi` |
| Name an unrecognized device story | `Nommer cette histoire` |
| Edit a name the user typed earlier | `Renommer cette histoire` |
| Official-catalog cache management section in `Aide et réglages` | `Catalogue officiel` |
| Fetch / refresh the official catalog (explicit, networked) | `Récupérer / mettre à jour` |
| Import the official catalog from a local file (offline) | `Importer depuis un fichier` |
| Official-catalog action failed (chip header; the actionable text is the alert's `message` + `userAction`) | `Catalogue indisponible` |
| Import a local artifact (action) | `Importer une histoire` |
| Local artifact analysis in flight | `Analyse de l'artefact…` |
| Artifact recognized — clean | `Propre` |
| Artifact partially usable | `Partiellement exploitable` |
| Artifact unusable | `Inexploitable` |
| Accept the recognized import (action) | `Importer ce qui est reconnu` |
| Abandon an analyzed import (no mutation) | `Abandonner` |
| Import commit in flight | `Import en cours…` |
| Import just succeeded | `Histoire importée dans ta bibliothèque` |
| Import failed (transport) and user can retry | `Import impossible` |
| Imported story origin marker (Story Card) | `Importée` |
| Open the durable on-demand import report (Story Card) | `Voir le rapport d'import` |
| OS open — several files handed in one gesture (calm limit, Rust-carried) | `Rustory ouvre plusieurs fichiers ensemble seulement si ce sont tous des archives de pack. Rouvre les autres fichiers un par un.` |
| OS open — more pack archives than a batch holds (calm limit, Rust-carried) | `Rustory ouvre au plus 100 archives de pack à la fois. Ouvre-les en plusieurs fois.` |
| OS open — a library flow is already in flight (calm limit, frontend-frozen) | `Une opération est déjà en cours dans la bibliothèque. Termine-la, puis rouvre le fichier.` |
| Drop — several elements handed in one gesture (calm limit, Rust-carried) | `Rustory traite plusieurs éléments déposés ensemble seulement si ce sont tous des archives de pack. Dépose les autres éléments un par un.` |
| Drop — more pack archives than a batch holds (calm limit, Rust-carried) | `Rustory traite au plus 100 archives de pack à la fois. Dépose-les en plusieurs fois.` |
| Drop — a library flow is already in flight (calm limit, frontend-frozen) | `Une opération est déjà en cours dans la bibliothèque. Termine-la, puis dépose à nouveau ton fichier ou ton dossier.` |
| Batch-of-archives creation surface (title) | `Création depuis plusieurs archives de pack` |
| Batch analysis in flight | `Analyse des archives… {n} / {total}` |
| Accept the batch (action) | `Créer les {n} histoires` |
| Batch creation in flight | `Import en cours… {done} / {total}` |
| Stop the batch after the story in flight (action) | `Arrêter après cette histoire` |
| Batch outcome | `{n} histoires créées dans ta bibliothèque` |
| Drop hover overlay (decorative, `aria-hidden`) | `Dépose ton fichier ou ton dossier pour l'analyser` |
| Start a story from a structured folder (dialog secondary entry) | `Ou démarre depuis un dossier préparé hors de Rustory` |
| Pick the structured folder (action) | `Choisir un dossier…` |
| Pick the pack archive (action) | `Choisir une archive de pack (.zip, .7z, .pk)…` |
| Structured-folder creation surface (title) | `Création depuis un dossier` |
| Structured-folder analysis in flight | `Analyse du dossier…` |
| Accept the structured-folder creation (action) | `Créer l'histoire` |
| Abandon an analyzed structured folder (no mutation) | `Abandonner` |
| Structured-folder creation commit in flight | `Création en cours…` |
| Structured-folder creation just succeeded | `Histoire créée dans ta bibliothèque` |
| Structured-folder creation failed (transport; the actionable text is the alert's `message` + `userAction`) | `Création impossible` |
| Structured-folder refused — the folder's NAME cannot be carried as provenance (cause) | `Création impossible: le nom du dossier choisi ne peut pas être utilisé par Rustory.` |
| Structured-folder refused — the folder's NAME cannot be carried as provenance (next gesture) | `Renomme le dossier (nom plus court, sans caractère spécial) puis relance l'analyse.` |
| Start a story from an external source (dialog third entry) | `Démarrer depuis une source externe (RSS)` |
| External source creation surface (title) | `Création depuis une source externe` |
| RSS feed address (field label) | `Adresse du flux RSS` |
| Fetch the RSS feed (action, networked, explicit) | `Récupérer le flux` |
| RSS fetch in flight | `Récupération du flux…` |
| Accept the RSS feed ingestion (action) | `Créer l'histoire` |
| RSS episode tick list (accessible name) | `Épisodes du flux` |
| RSS episode without a title (checkbox name) | `Épisode {N}` |
| RSS selection count | `{N} épisodes sélectionnés sur {M}` (`1 épisode sélectionné sur {M}` below two) |
| RSS tick every / no episode (actions) | `Tout sélectionner` / `Tout désélectionner` |
| RSS creation commit in flight, with the streamed percent | `Création en cours… {N} %` |
| Abandon an analyzed feed (no mutation) | `Abandonner` |
| RSS creation commit in flight | `Création en cours…` |
| RSS creation just succeeded | `Histoire créée dans ta bibliothèque` |
| RSS transport failure (message; retryable) | `Récupération du flux impossible: la source est injoignable.` |
| RSS transport failure (next gesture) | `Vérifie l'adresse du flux et ta connexion, puis réessaie.` |
| RSS address refused — not a supported feed address (message) | `Récupération du flux impossible: l'adresse du flux n'est pas valide.` |
| RSS address refused (next gesture) | `Saisis une adresse http(s) complète puis réessaie.` |
| RSS verdict — unreadable content | `Ce contenu n'est pas un flux RSS lisible.` |
| RSS verdict — unsupported feed format (Atom, anything non-RSS-2.0) | `Ce flux n'est pas au format RSS supporté.` |
| RSS verdict — no exploitable item | `Ce flux ne contient aucun épisode exploitable.` |
| RSS verdict — source changed between preview and accept | `La source a changé depuis la récupération.` |
| RSS verdict next gesture (all four verdicts) | `Relance la récupération du flux.` |
| RSS episode media markers (per-item, what the accept downloads) | `Média audio` / `Sans média audio` / `Image` |
| RSS selection refused — malformed round-trip (message) | `Création impossible: la sélection d'épisodes n'est pas valide.` |
| RSS selection refused (next gesture) | `Relance la récupération du flux, puis recommence la sélection.` |
| Content-rights posture line (external sources) | `Utilise uniquement des contenus dont tu as les droits : tes contenus personnels ou des contenus libres.` |
| Default title of an RSS ingestion (fallback) | `Histoire de {hôte}` |
| Content-source activation mention (external-source surface) | `Source activée par la distribution officielle.` |
| Content-source activation marker (entry level — Rust-carried by the policy DTO, rendered verbatim by the creation dialog and the support-profile screen) | `Activée par la distribution officielle` |
| Content-source kind labels (policy-driven, closed set) | `Flux RSS` / `Flux Atom` / `Flux JSON Feed` |
| Content-source entry disabled — not activated in this distribution | `Source indisponible: non activée dans la distribution officielle` |
| Content-source entry disabled — blocked by the distribution policy | `Source indisponible: bloquée par la politique de distribution` |
| External-source entries disabled — policy read failed (fail-closed) | `Sources externes indisponibles pour l'instant.` |
| Policy refusal — requested source kind not activated (message; calm `unavailable` state, no retry) | `Cette source de contenu n'est pas activée dans la distribution officielle.` |
| Policy refusal (next gesture) | `Utilise une source activée ou consulte le profil de support de ta version.` |
| Support profile — capability or artifact available (calm chip, `success` tone) | `Disponible` |
| Support profile — capability or artifact not available in this distribution (calm chip, `neutral` tone — the fourth vocabulary, never an error) | `Non disponible dans cette version` |
| Support profile — Lunii V3 import/write limit (Rust-carried reason) | `Rétro-ingénierie du format en cours` |
| Support profile — FLAM Gen1 restore | `Restauration sur le FLAM d’origine` |
| Support profile — structured-archive capabilities (Rust-carried, available line) | `Création d'une histoire et export` |
| Support profile — devices/artifacts sections could not be read (calm `role="status"`, no retry) | `Le profil de support n'a pas pu être lu.` |
| Support profile — sources section could not be read (calm `role="status"`, no retry) | `Les sources de contenu n'ont pas pu être lues.` |
| File association — fact-group header within the support profile | `Association de fichiers` |
| File association — channel registered at install (calm `success` chip) | `Enregistrée à l'installation` |
| File association — channel registered by the system (calm `success` chip, macOS) | `Enregistrée par le système` |
| File association — channel not registered by default (calm `neutral` chip, AppImage; a NEW literal of the durable-limit regime) | `Non enregistrée d'office` |
| File association — AppImage limit reason (Rust-carried, next gesture) | `Tu peux ajouter l'association avec un outil d'intégration AppImage ou une entrée d'application manuelle.` |
| File association — current install is an AppImage (Linux probe, `role="status"`) | `Ton installation actuelle est une AppImage : l'association n'est pas enregistrée d'office.` |
| File association — current install is a system package (Linux probe, `role="status"`) | `Ton installation actuelle provient d'un paquet système : l'association est enregistrée.` |
| File association — current install is an unpackaged local build (Linux probe, `role="status"`) | `Cette version de Rustory n'a pas été installée par un paquet officiel : elle n'enregistre pas d'association d'office.` |
| Story editing screen (separate from the library) | `Éditeur d'histoire` |
| Editor zone showing the global structure | `Structure de l'histoire` |
| Editor zone hosting the current node | `Nœud courant` |
| Structure could not be read (degraded; near-impossible) | `Structure illisible.` |
| Node narrative text field (label) | `Texte du nœud` |
| Node narrative text is empty (placeholder, valid starting state) | `Écris le texte de ce nœud…` |
| Node metadata label field (label) | `Libellé du nœud` |
| Node image slot (label) | `Image` |
| Node audio slot (label) | `Audio` |
| Optional node image is unset (named empty state, not an error) | `Aucune image` |
| Optional node audio is unset (named empty state, not an error) | `Aucun audio` |
| A node media is present and ready (chip, with a humanized size) | `Média ajouté · {taille}` |
| A node media needs attention (repairable; rest of the node still saves) | `Média à corriger` |
| A node media is blocked (unsupported / unreadable / oversize; not saved) | `Média bloqué` |
| Device-pack story — current-node zone named state | `Contenu porté par le pack de l'appareil` |
| Device-pack story — current-node zone explanation | `Le texte, les médias et les options de cette histoire vivent dans le pack copié depuis l'appareil. Tu peux modifier le titre depuis l'éditeur.` |
| Device-pack story — structure zone named state | `Structure portée par le pack de l'appareil` |
| Content write refused on a device-pack story (message) | `Le contenu de cette histoire est porté par le pack copié depuis l'appareil et ne peut pas être modifié ici.` |
| Content write refused on a device-pack story (next gesture) | `Tu peux modifier le titre depuis l'éditeur ; le contenu du pack reste celui de l'appareil.` |
| Imported story with a pending review (editor banner chip) | `à revoir` / `partiel` (the Story Card labels, static) |
| Import review settled (`resolved`) | no label rendered — the chip disappears; `Importée` stays |
| Start node mark in the structure list | `Départ` |
| Append a new empty node to the structure (action) | `Ajouter un nœud` |
| Swap a node with its neighbor (actions) | `Monter` / `Descendre` |
| Start removing a node (action, first gesture) | `Supprimer le nœud` |
| Actually remove the node (action, second gesture) | `Confirmer la suppression` |
| Add a choice to the current node (action) | `Ajouter une option` |
| Point an option at an existing node (action) | `Lier` |
| Create an empty node and link the option to it (action, atomic) | `Créer et lier un nouveau nœud` |
| Remove an option's destination (action) | `Délier` |
| Drop an option from its node (action) | `Retirer l'option` |
| Option without a destination (normal authoring state) | `non liée` |
| Option pointing at an existing node | `liée` |
| Option pointing at a node that no longer exists (repairable) | `destination à corriger` |

Do not alternate freely between synonyms such as `sync`, `envoi`, `upload`, or `job`.
When a different wording is necessary in context, it must still map back to one of the preferred labels above.

### Structured-folder recognition copy (per-pair, frozen)

One canonical FR message per `(aspect, catégorie)` pair of the structured-folder
matrix (see [device-support-profile.md#Structured folder v1 format contract](./device-support-profile.md)).
The UI branches on the discriminants, never on this text; the folder flow owns
the wording of EVERY `Envelope`, `FormatVersion`, `Title` and `Structure` pair
of its matrix (they speak of a manifest and a creation — the `.rustory` copy
keeps speaking of an artifact and an import), except the shared
`Title × reconnu` line whose copy is identical; the `Media × reconnu` and
`Media × information manquante` pairs speak of the FOLDER (the structured
archive words its own — see below), while the `Media × ambiguïté` copy is
shared with the structured archive; the `MediaSize` and `MediaCount` pairs
name the folder's OWN bounds, spelled from the constants the analysis applies.
Every `blocage réel` copy names the corrective gesture (fix, lighten or trim the
folder/manifest, re-run the analysis). Quality labels are reused verbatim
(`Propre` / `Partiellement exploitable` / `Inexploitable`), as are the report
headers and the per-category chips (`reconnu` / `ambiguïté` /
`information manquante` / `blocage réel`).

| Aspect | Catégorie | Message figé |
| --- | --- | --- |
| Envelope | reconnu | `Le manifest histoire.json est présent et lisible.` |
| Envelope | blocage réel | `Le dossier ne contient pas de manifest histoire.json lisible. Corrige le dossier puis relance l'analyse.` |
| FormatVersion | reconnu | `La version de format du manifest est prise en charge.` |
| FormatVersion | blocage réel | `La version de format de ce manifest n'est pas prise en charge par cette version de Rustory. Corrige le manifest puis relance l'analyse.` |
| Title | reconnu | `Le titre de l'histoire est valide.` |
| Title | ambiguïté | `Le titre a été normalisé à la création (espaces ou caractères ajustés).` |
| Title | blocage réel | `Le titre du manifest est manquant ou n'est pas valide. Corrige le manifest puis relance l'analyse.` |
| Structure | reconnu | `La structure de l'histoire est reconnue.` |
| Structure | ambiguïté | `La structure contient un champ inattendu ou un lien d'option vers un nœud inconnu ; l'histoire sera créée telle quelle et tu pourras corriger dans l'éditeur.` |
| Structure | blocage réel | `La structure du manifest est incomplète ou incohérente. Corrige le manifest puis relance l'analyse.` |
| Media | reconnu | `Tous les fichiers audio et image référencés par le dossier sont présents et reconnus.` |
| Media | ambiguïté | `Certains fichiers audio ou image référencés ne sont pas utilisables (format non reconnu ou nom invalide). L'histoire sera créée sans eux ; tu pourras les ajouter dans l'éditeur.` |
| Media | information manquante | `Certains fichiers audio ou image référencés par le dossier sont introuvables. L'histoire sera créée sans eux ; tu pourras les ajouter dans l'éditeur.` |
| MediaSize | reconnu | `Aucun fichier audio ou image référencé ne dépasse la taille autorisée.` |
| MediaSize | ambiguïté | `Certains fichiers audio ou image référencés dépassent la taille autorisée (34 Mo par fichier). L'histoire sera créée sans eux ; tu pourras ajouter des fichiers plus légers dans l'éditeur.` |
| MediaSize | blocage réel | `Les fichiers audio et image référencés dépassent ensemble la taille autorisée (268 Mo). Allège le dossier (moins de médias ou des fichiers plus légers) puis relance l'analyse.` |
| MediaCount | blocage réel | `Les fichiers audio et image référencés dépassent le nombre autorisé (64 fichiers différents). Réduis le nombre de médias référencés par le manifest puis relance l'analyse ; tu pourras ajouter les autres dans l'éditeur.` |

The size is never one cause among others: a media left out for its size is
named on the `MediaSize` line, with the bound (`par fichier` for one media,
`ensemble` for the aggregate bound) — the `Media × ambiguïté` copy speaks of
format and name only. Its next gesture is its own: the editor's attach has the
folder's bound, so `tu pourras ajouter des fichiers plus légers dans
l'éditeur` (never `tu pourras les ajouter` — the file itself would be refused
there too).

Nor is the number of media a structure reason: a manifest that references
more DISTINCT files than the folder's reference bound blocks on the
`MediaCount` line, which names that number (`64 fichiers différents` — a file
used by several nodes counts once), never on `Structure × blocage réel`, whose
`Corrige le manifest` would send the user looking for an error that is not
there. `MediaCount` has ONE row: it only ever blocks (within the bound the
count has no line, and beyond it no media is read, so the `Media` and
`MediaSize` lines are absent). Its copy closes on what the user can still do:
the editor has no such bound, so `tu pourras ajouter les autres dans
l'éditeur` once the story is created with fewer media.

**Copy of the reports written before `MediaSize` existed** (kept VERBATIM, for
those summaries only — see
[device-support-profile.md#Size has its own line](./device-support-profile.md)):
`Certains fichiers audio ou image référencés ne sont pas utilisables (format
non reconnu, fichier trop volumineux ou nom invalide). L'histoire sera créée
sans eux ; tu pourras les ajouter dans l'éditeur.` Nobody recorded which of
the three causes applied, so the report of such a story keeps saying what it
said. It is also the defensive `Media × ambiguïté` copy of the flows that
judge no size.

### Structured-archive recognition copy (per-pair, frozen)

One canonical FR message per `(aspect, catégorie)` pair of the
structured-archive matrix (see
[device-support-profile.md#Structured archive v1 format contract](./device-support-profile.md)).
The archive flow owns the wording of its `Envelope`, `Title` and `Structure`
pairs (they speak of a PACK: an archive carries one either as a `story.json`
descriptor or as the files of a device pack in the clear, and a copy naming
only the descriptor would lie about the second), of the `Media` pairs that speak
of presence (an archive is not a folder: the PACK references files that are,
or are not, IN THE ARCHIVE) and of the `MediaSize` and `MediaCount` pairs that
name ITS bounds; it analyzes no `FormatVersion`. Only the `Media × ambiguïté`
copy is the folder table's, verbatim. These copies render in the review, on
the card returned at creation and in the durable card report alike (the
`MediaCount` one in the review only: it blocks, and a blocked verdict is never
stored) — and none of them speaks of a folder or of a manifest, whatever pair
a report carries.

| Aspect | Catégorie | Message figé |
| --- | --- | --- |
| Envelope | reconnu | `Le pack de l'archive est présent et lisible.` |
| Envelope | blocage réel | `L'archive ne contient pas de pack lisible : ni descripteur story.json, ni fichiers de pack en clair. Corrige l'archive puis relance l'analyse.` |
| Envelope | blocage réel — the archive holds a device pack ciphered under a key Rustory does not hold | `L'archive contient un pack chiffré, tel qu'un appareil le stocke. Rustory ne déchiffre pas ce type de pack : choisis une archive de pack en clair.` |
| Title | reconnu | `Le titre de l'histoire est valide.` |
| Title | ambiguïté | `Le titre a été complété ou normalisé à la création (titre absent du pack ou espaces ajustés).` |
| Title | blocage réel | `Le titre du pack est manquant ou n'est pas valide. Corrige l'archive puis relance l'analyse.` |
| Structure | reconnu | `La structure du pack est reconnue et convertie en histoire.` |
| Structure | ambiguïté | `La structure du pack contient des références incomplètes ; l'histoire sera créée telle quelle et tu pourras corriger dans l'éditeur.` |
| Structure | blocage réel | `La structure du pack est incomplète ou incohérente. Corrige l'archive puis relance l'analyse.` |
| Media | reconnu | `Tous les fichiers audio et image référencés par le pack sont présents dans l'archive et reconnus.` |
| Media | ambiguïté | `Certains fichiers audio ou image référencés ne sont pas utilisables (format non reconnu ou nom invalide). L'histoire sera créée sans eux ; tu pourras les ajouter dans l'éditeur.` |
| Media | information manquante | `Certains fichiers audio ou image référencés par le pack sont introuvables dans l'archive. L'histoire sera créée sans eux ; tu pourras les ajouter dans l'éditeur.` |
| MediaSize | reconnu | `Aucun fichier audio ou image référencé ne dépasse la taille autorisée.` |
| MediaSize | ambiguïté | `Certains fichiers audio ou image référencés dépassent la taille autorisée (134 Mo par fichier). L'histoire sera créée sans eux ; pour les garder, remplace-les dans l'archive par des fichiers plus légers puis relance l'analyse.` |
| MediaSize | blocage réel | `Les fichiers audio et image référencés dépassent ensemble la taille autorisée (34,4 Go). Allège l'archive (moins de médias ou des fichiers plus légers) puis relance l'analyse.` |
| MediaCount | blocage réel | `Les fichiers audio et image référencés dépassent le nombre autorisé (8192 fichiers différents). Réduis le nombre de médias de l'archive (par exemple en répartissant le pack sur plusieurs archives) puis relance l'analyse.` |

The second `Envelope × blocage réel` line is the ONE copy of this table that
is not chosen by its pair alone: the finding carries it (see
[device-support-profile.md#Other containers and layouts, read as the documented archive](./device-support-profile.md)).
It says what the archive IS (a pack as a device stores it, ciphered under a
key Rustory does not hold — a pack ciphered under the key every Lunii V1/V2
shares is deciphered under that key and read, so it never meets this line),
what Rustory does not do with it and the gesture left (pick a pack in the
clear) — never `Corrige l'archive`, which would ask for an edit nobody can
make. It blocks, so it only ever renders in the review: a blocked verdict is
never stored.

The `Media × reconnu` and `Media × information manquante` copies name what
REFERENCES the files (the pack) and where they are, or are not (the archive)
— the review-time words of the send refusal for the same fact (`Envoi
impossible: un média du pack est introuvable dans l'archive.`). The folder
table says `référencés par le dossier` for these pairs; no line of an archive
report does.

KNOWN ROUGH EDGE: the `Media × information manquante` and `Media × ambiguïté`
copies still end on the editor's gesture (`tu pourras les ajouter dans
l'éditeur`), as the folder's do. An archive story is sent from the archive it
retained: a media added in the editor does not reach the device, and a send
refuses on a media the archive lacks. Giving these two lines the archive's
own gesture, as `MediaSize × ambiguïté` has, is a separate change.

The archive's `MediaSize × ambiguïté` gesture is NOT the folder's: an archive
story is sent from the archive it retained, so the media is replaced IN the
archive (`remplace-les dans l'archive … puis relance l'analyse`) — adding a
lighter file in the editor would not reach the device. It is the review-time
twin of the send and export refusals (`… un média du pack dépasse la taille
autorisée (134 Mo).` / `Dans l'archive d'origine, remplace ce média par un
fichier plus léger …`): same words for the bound, same gesture.

The same holds for `MediaCount × blocage réel`: the first sentence is the
folder's with the archive's own number, the gesture is the archive's own —
on the pack (`en répartissant le pack sur plusieurs archives`), never `dans
l'éditeur`. The number is written in digits as the constant spells it
(`8192`).

The `MediaSize` and `MediaCount` pairs that no flow emits, and the two aspects
re-rendered through a flow that has no bound to name (`.rustory`, RSS), keep
figure-less defensive copies: a pair stays renderable without a bound that is
not its own.

No new card provenance label (the existing `Importée` marker is honest — the
content comes from outside Rustory) and no label for a settled review
(`resolved` renders nothing — the marker's disappearance IS the feedback).

### RSS ingestion copy (per-pair, frozen)

One canonical FR message per `(aspect, catégorie)` pair the RSS ingestion
flow emits (see [ui-states.md#External Source Creation Contract (RSS)](./ui-states.md)).
The UI branches on the discriminants, never on this text. The RSS flow owns
the wording of every pair it emits — the copy speaks of a feed, an episode
and an ingestion (the `.rustory` copy keeps speaking of an artifact, the
folder one of a manifest). The BLOCKING pairs ARE the feed verdicts; each
carries the corrective gesture (`Relance la récupération du flux.`). The
`(source, ambiguïté)` pair is the NOMINAL provenance finding, emitted for
EVERY ingestion — it structurally guarantees the `needs_review` floor (an
RSS story is never `recognized`). The `media` pair names the non-downloaded
enclosure. Quality labels, report headers and per-category chips are reused
verbatim.

| Aspect | Catégorie | Message figé |
| --- | --- | --- |
| Envelope | reconnu | `Le flux RSS est lisible.` |
| Envelope | blocage réel | `Ce contenu n'est pas un flux RSS lisible. Relance la récupération du flux.` |
| FormatVersion | reconnu | `Le flux est au format RSS 2.0 supporté.` |
| FormatVersion | blocage réel | `Ce flux n'est pas au format RSS supporté. Relance la récupération du flux.` |
| Source | ambiguïté | `Contenu ingéré depuis une source externe (RSS). Relis le texte et complète l'histoire avant de l'utiliser.` |
| Title | reconnu | `Le titre de l'épisode est valide.` |
| Title | ambiguïté | `Le titre de l'épisode était absent ou a été ajusté à l'ingestion. Vérifie le titre de l'histoire dans l'éditeur.` |
| Structure | reconnu | `Le texte de l'épisode est reconnu.` |
| Structure | ambiguïté | `Le texte de l'épisode était absent ou a été ajusté à l'ingestion (balises HTML retirées, blancs ou longueur réduits). Relis le texte dans l'éditeur.` |
| Structure | blocage réel | `Ce flux ne contient aucun épisode exploitable. Relance la récupération du flux.` |
| Media | information manquante | `Le média distant référencé par la source n'a pas été récupéré. Ajoute le média manuellement dans l'éditeur.` |

The `La source a changé depuis la récupération.` verdict is the ACCEPT-time
recoverable refusal — a tagged outcome discriminant, never a persisted
finding pair (nothing was created). The `source` aspect exists for every
flow's defensive rendering, but only the RSS flow ever emits it.

### Library navigation and visual presentation

- Story creation always begins with `Étape 1 sur 2` and `Que veux-tu faire ?`:
  `Écrire une histoire` / `Partir d'une page blanche`, `Importer` / `Fichier,
  dossier ou lien`, and `Depuis une page web` / `Coller l'adresse d'une page`.
  This screen contains no title or address input. `Annuler` closes it.
- `Étape 2 sur 2` asks only for the chosen input: `Comment s'appelle ton histoire ?`
  and `Titre`, `Comment veux-tu importer ?` and the implemented import sources,
  or `Depuis une page web` and `Adresse de la page web`. `Retour` returns to the
  three choices. `Tu pourras le changer plus tard.` describes the story title.
- `Récupérer la page` starts the real web preview only after an address is entered;
  choosing the web card itself does not make a network request. Source policy
  and operation guards remain authoritative. Unsupported source kinds without
  an implemented handler are omitted; supported choices retain their refusal reasons.

- `Ma bibliothèque` names the local-library screen at `/library`.
- `Mes brouillons` opens `/drafts`: the editable stories created here, excluding
  file imports and device copies. It does not mean "never sent" and does not
  refer to the recovery journal. `Continuer à écrire` opens their editor.
- `Bienvenue sur Rustory` names the first-use screen at `/welcome`, available
  again from settings. `Qui présente les histoires ?` introduces real installed
  announcement voices. `Continuer sans Lunii` keeps the local library usable.
- `Récupérer mes histoires` copies eligible device stories into the local library;
  nothing is deleted on the device. This action is unavailable when the detected
  profile does not authorize copying. `Pas maintenant` dismisses the suggestion.
- `Par quoi veux-tu commencer ?` introduces the empty library's catalogue,
  import and writing choices. The catalogue contains titles and covers, not
  downloadable audio stories. `Voir le catalogue` opens `/settings`, where
  the catalogue is managed.
- `Sur l'appareil` opens the separate device-inventory screen at `/device`.
  These navigation entries change routes, not scroll positions or local filters.
  Neither entry claims a transfer took place.
- Selection actions belong to the current screen: local editing and sending in
  `Ma bibliothèque`, device inspection and copying in `Sur l'appareil`.
  Switching screens preserves their independent selections.
- `Aucun appareil connecté` describes an absent device on `/device`, not an empty
  inventory. `Aucune histoire sur l'appareil` requires a successful inventory read.
- `Aide et réglages` opens `/settings`: a compact header, `Voix des annonces`
  and `Catalogue officiel` cards in two columns (one on narrow screens), a short
  `Revoir l'accueil` help entry, and the `Emplacement de la bibliothèque`,
  `Version et mises à jour` and `Compatibilité et informations` disclosures.
  The location and compatibility sections start folded; an
  available update or a `running`, `readyToRestart` or `failed` apply state opens
  the update disclosure without starting an action. The current voice and running version stay easy
  to find; the other voice choices are behind `Changer de voix`.
- Selection opens a floating bottom action bar, never a right panel. Its counter
  reads `1 sélectionnée` / `N sélectionnées`; `Effacer la sélection` clears only
  the current collection's selection.
- `Ajouter à la Lunii` is the compact send action in that bar; the copy is
  flat across families on purpose — a device that receives packs, whatever
  its family, reads the SAME wording (the device keeps naming itself in its
  chip and its stamps). It calls the same transfer as the detailed
  `Envoyer vers la Lunii` action, with identical capability and story gates.
- With several stories selected in front of a device that receives packs, the
  action reads `Ajouter {n} histoires à la Lunii` (`Ajouter 1 histoire à la
  Lunii` when one of the selection can be sent) — like `Copier {n} histoires`
  on the device side, the count is of
  the stories the gesture really sends. Under the bar, when it applies:
  `{j} déjà à jour sur la Lunii, elles ne seront pas renvoyées` (singular: `1
  déjà à jour sur la Lunii, elle ne sera pas renvoyée`), `{k} déjà sur la
  Lunii, elles ne seront remplacées que si elles sont différentes` (singular:
  `1 déjà sur la Lunii, elle ne sera remplacée que si elle est différente`)
  and `{m} ne peuvent pas être envoyées` (singular: `1 ne peut
  pas être envoyée`), joined by ` · `. ONE selected story already on the
  device, and not known to be up to date, reads under the bar `Déjà sur la
  Lunii : elle ne sera remplacée que si elle est différente` — `remplacée`
  is never promised without its condition. None sendable: `Envoi indisponible:
  aucune des histoires sélectionnées ne peut être envoyée`.
- A story the device already holds as it is, is not sent again. The reason
  reads `Envoi inutile: déjà à jour sur la Lunii` (a batch: `Envoi inutile:
  les histoires sélectionnées sont déjà à jour sur la Lunii`) — `inutile`,
  never `indisponible`: the device could take it, there is nothing to send. A
  send Rust settled without a write reads `déjà à jour sur la Lunii` and
  `Rien à renvoyer : l'appareil a déjà cette histoire telle qu'elle est.`;
  in a batch its row reads `déjà à jour` and the outcome adds `, {j} déjà à
  jour`. `à jour` is said of a story the device holds AS IT IS NOW — a
  send to this device the library remembers, or the device's own files
  found to be the ones a send would write — never of a story that merely is
  on the device (`Déjà présente`).
- A running send names what it does: `Préparation de l'envoi…` while the
  pack is read and converted, `Comparaison avec la Lunii…` (`… avec
  l'appareil…` for another family) while the device is read back and
  compared — nothing is written in either — and `Envoi en cours…` only once
  the device is written to. In a batch the story in progress reads `<Titre> :
  préparation N %`, `<Titre> : comparaison N %`, then `<Titre> : envoi N %`.
  `Envoi en cours` is never said of a story that ends `déjà à jour`.
  `Comparaison` is the reading back of the device; `Vérification de
  l'appareil…` stays the preflight of the other transfer.
- The batch's own copies: `Envoi en cours… {done} / {total}` (the notice and
  the bar), `Arrêter après cette histoire` then `Arrêt après cette histoire…`
  (never `Annuler`: nothing is undone, and the send in flight finishes), the
  outcome `{n} envoyées sur la Lunii` followed by `, {j} déjà à jour`,
  `, {m} en échec` and `, {k} non envoyées` when they apply — or, when
  nothing had to be sent, `{j} déjà à jour sur la Lunii` first (never a
  `0 envoyée` that reads like a failure) — the row chips `envoyée` / `échec` /
  `non envoyée`, and the stop reason `L'appareil n'est plus celui sur lequel
  l'envoi a commencé. Rebranche la Lunii puis relance l'envoi des histoires
  restantes.` A refused story keeps the words Rust gave its refusal.
- `Détails` opens `Détails de la sélection` explicitly; `Détails de l'appareil`
  opens the same dialog from the live device summary. Closing it preserves
  selection and running operations. Catalogue maintenance belongs to settings,
  with no catalogue action in this dialog.
- `Voir le transfert` opens the operation's details independently of the current
  selection; a running or completed operation never disappears on deselection.
  A send opens `Détails du transfert` itself, with the gesture that starts it;
  `Voir le transfert` reopens them.
- On the device screen the selection bar's delete action reads `Supprimer de
  l'appareil` for one story and `Supprimer {n} histoires de l'appareil` for
  several; the confirmation takes the same words with a question mark, and
  lists the stories. The outcome reads `{n} histoires supprimées de
  l'appareil` (singular: `1 histoire supprimée de l'appareil`; none: `Aucune
  histoire supprimée de l'appareil`), then `, {k} déjà absentes` and `, {m} non
  supprimées` when they apply; the stories still there follow `Reste sur
  l'appareil :` / `Restent sur l'appareil :`. The last story of a device is
  kept with `Suppression impossible: c'est la dernière histoire de
  l'appareil.` and `Ajoute une autre histoire à l'appareil avant de supprimer
  celle-ci.` — always `de l'appareil`, whatever the family.
- A dialog's cross is named for what it closes: `Fermer les détails` on
  `Détails de la sélection`, `Détails du transfert` and `Détails de la copie`,
  `Fermer la fenêtre` on any other dialog. The name is the cross's tooltip and
  accessible name, never a text button inside the dialog. A bare `Fermer` stays
  the word of the notices and reports a dialog shows, which it dismisses
  without closing the dialog. A send that went well is the exception in
  `Détails du transfert`: it carries no `Fermer` — closing the window reads
  it.
- `Reprendre` opens the existing story editor. It does not imply an unsaved draft.
- `Affichage en cartes` / `Affichage en liste` change presentation only.
- `Catalogue officiel` names the catalogue maintenance panel in `Aide et réglages`,
  not a store or a collection of downloadable commercial stories.
- `Des histoires à emporter.`, `À lire, à écouter, à imaginer` and
  `La première page de tes aventures` are decorative editorial copy, not states.

## Copy Rules

- Prefer `Créer une histoire` over `Nouveau projet`.
- Prefer `Envoyer vers la Lunii` over `Synchroniser`, unless the product is explicitly comparing and reconciling states. On a non-Lunii family panel the CTA reads `Envoyer vers l'appareil` — never the Lunii wording.
- A residual `Rebranche la Lunii…` next-gesture copy reachable from a non-Lunii panel becomes device-generic (`Rebranche l'appareil…`); the transfer-relaunch copy `Rebranche la Lunii pour relancer.` stays VERBATIM — a preserved transfer only ever targets a write-authorized Lunii cohort, so its device IS a Lunii.
- **Neutralize-vs-bifurcate criterion** for a family-named copy reachable from more than one family: when the concerned device's family is KNOWN at the emission site (a matched profile, a family prop), the copy BIFURCATES — Lunii keeps its historical wording VERBATIM, any other family reads the device-generic variant. When the family is UNKNOWABLE at the site (only a hashed identifier of a now-absent device travels — e.g. `device_changed`), the copy is NEUTRALIZED to the device-generic wording for every family. A neutralization is never justified by convenience alone.
- Prefer `Copier dans ma bibliothèque` (from a device) over `Importer`; reserve `Importer` / `Exporter` for local file artifacts (`.rustory`, archives). The device pair is `Envoyer vers la Lunii` (library → device) / `Copier dans ma bibliothèque` (device → library).
- `mise à jour` (device update, FR23) appears ONLY inside the `verified` summary sentence (`« <Titre> » a été mise à jour sur la Lunii.`) — never as a CTA, chip or state label. NO collision: `Récupérer / mettre à jour` stays the official-catalog action, `Remplacer` stays the node-media action. Updating an on-device story keeps `Envoyer vers la Lunii` as its single action — no confirmation modal, no `Mettre à jour` CTA, no consent flag (explicit FR23 decision: the pre-send comparison informs, the unprovable state refuses, the terminal summary names what happened).
- `Récupérer le flux` (external-source creation) and `Récupérer / mettre à jour` (official catalog) do NOT collide: distinct surfaces (`Création depuis une source externe` vs `Catalogue officiel`), distinct objects (a user-provided feed vs the commercial catalog cache). Neither wording may replace the other.
- The activation mention (`Source activée par la distribution officielle.`) and the content-rights posture line (`Utilise uniquement des contenus dont tu as les droits : tes contenus personnels ou des contenus libres.`) do NOT collide: the mention speaks of the SOURCE KIND the distribution activates, the posture of the CONTENT the user feeds in — BOTH render on the external-source surface, as distinct lines. Likewise `indisponible` (a policy refusal, surface state `unavailable`) never replaces `échoué` (a transport failure, state `failed`) nor the RSS content verdicts (typed DTO wording, VERBATIM) — three sealed regimes, three vocabularies.
- **`Non disponible dans cette version` is the FOURTH vocabulary** (support-profile screen): a durable DISTRIBUTION limit, calm by contract (`neutral` chip, `role="status"`, its own frozen reason). It never replaces and is never replaced by: `indisponible` (runtime policy refusal — `Source indisponible: …`, `Envoi indisponible: …`), `échoué` (transport failure), the typed content verdicts, or the detection panel's `raison de non-support` (a CONNECTED device refused at runtime). Four regimes, four vocabularies — each with its own words, tone and tests; a matrix line never borrows a runtime refusal copy.
- **The two OS-open copies are CALM LIMITS, not a fifth error regime** (`OS Open Contract`): the multi-file copies (`Rustory ouvre plusieurs fichiers ensemble seulement si… …` and the one that names the batch bound, `Rustory ouvre au plus 100 archives de pack… …` — Rust-carried by the DTO) and the busy copy (`Une opération est déjà en cours…` — a frontend-frozen literal, typed exactly once) render `role="status"`, never `échoué` (transport), never `indisponible` (policy), never a content verdict. NO collision by construction: an invalid/unsupported file opened through the OS reuses the import findings (`finding_message`) VERBATIM; an unreadable file reuses the transport regime (`Import impossible` + `Réessayer`); no existing import copy is re-typed anywhere in the channel.
- **The drop-channel copies follow the exact same regime discipline** (`Drop Intent Contract`): the multi-element copies (`Rustory traite plusieurs éléments déposés ensemble seulement si… …` and the one that names the batch bound, `Rustory traite au plus 100 archives de pack… …` — Rust-carried by the DTO), the busy copy (`Une opération est déjà en cours dans la bibliothèque. Termine-la, puis dépose à nouveau ton fichier ou ton dossier.` — a frontend-frozen literal, typed exactly once) and the hover-overlay copy (`Dépose ton fichier ou ton dossier pour l'analyser` — frontend-frozen, `aria-hidden`) are calm limits/affordances — never `échoué`, never `indisponible`, never a content verdict. **IDENTITY ≠ COPY**: the OS-open copies are NOT reused (reopening a file ≠ dropping one — sister literals, each channel its own words). Content verdicts stay the existing findings VERBATIM (`finding_message`, the folder copies); an unreadable element stays the transport regime (`Réessayer` replays the pending intent).
- **Pack archives dropped on the device's screen are asked ONE question, in plain words** (`Drop Intent Contract`, "Pack archives dropped on the device's screen"). The dialog is `Ajouter à la Lunii` — flat across families on purpose, whatever the receiving device's family; it says what will happen (`« <Titre> » sera envoyée sur la Lunii.`, `{n} histoires seront envoyées sur la Lunii.`, ` {m} archives ne peuvent pas être envoyées.`), asks `La mettre aussi dans ta bibliothèque ?` / `Les mettre aussi dans ta bibliothèque ?`, and says what "no" means before it is answered: `Sans copie dans la bibliothèque, elle n'occupe pas de place sur ton ordinateur une fois l'envoi terminé. Garde alors ton fichier : c'est lui qui permettra de la renvoyer.` The answers are sentences, never a bare `Oui` / `Non`: `Oui, aussi dans la bibliothèque` · `Non, seulement sur la Lunii`. The cross reads `Fermer sans rien envoyer`. `mettre dans la bibliothèque` is the user's word for it; `importer`, `conserver une copie locale`, `fichiers temporaires` are never shown. Around it: the screen's hint `Dépose une archive d'histoire dans cette fenêtre pour l'ajouter à la Lunii.`, the overlay's `Dépose tes archives d'histoires pour les ajouter à la Lunii`, the calm limit `Une opération est déjà en cours sur l'appareil. Attends qu'elle se termine, puis dépose à nouveau tes fichiers.`, the batch line `<Titre> : ajout à la bibliothèque N %`, and the sentences that close the outcome, which COUNT what entered the library instead of repeating the answer — `Rien n'a été ajouté à ta bibliothèque.`, `1 histoire a été ajoutée à ta bibliothèque.`, `{n} histoires ont été ajoutées à ta bibliothèque.`, then ` Relance depuis la bibliothèque l'envoi qui a échoué.` (` … les envois qui ont échoué.`) when a story of the library did not reach the device.
- **The file-association copies follow the durable-distribution-limit REGIME with NEW literals** (`File Association Contract`): calm `success`/`neutral` chips, `role="status"` for the current-install notice, never `error`/`warning`, never `role="alert"` — a channel that does not register by default is durable distribution information, not a runtime failure. IDENTITY ≠ COPY: `Non enregistrée d'office`, the channel details, the AppImage reason and the three install notices are their OWN frozen literals — they never recycle `Non disponible dans cette version` (capability/artifact lines), `indisponible` (runtime policy refusal), `échoué` (transport), nor any os-open/drop copy.
- **The update-availability copies are a CALM-INFORMATION regime with NEW literals** (`Update Availability Contract`): four Rust-carried headline/notice couples (one per sealed wire state), `role="status"` on both surfaces, `info` chip on the available state ONLY, never `error`/`warning`, never `role="alert"`, never a toast or a modal. IDENTITY ≠ COPY: none of these literals recycles the runtime-error vocabulary (`échoué`, `erreur`), the durable-distribution-limit vocabulary (`Non disponible dans cette version`, `Non enregistrée d'office`), `indisponible` (policy refusal), the current-install notices, nor any os-open/drop copy. `checkUnavailable` says the CHECK could not be done — it never says the app or a source failed; `checkNotRun` speaks of this copy's channel — it never judges the copy.
- **The update-apply copies are the CALM-GESTURE regime with NEW literals — and a SCOPED lift of the CTA interdictions** (`Update Apply Contract`): the `Mettre à jour` / `Télécharger` / `Installer` interdictions carried by the availability surfaces are lifted FOR THIS SINGLE contract's gesture zone — and remain in force everywhere else, including on both availability surfaces (whose own forbidden columns above stay verbatim). Non-collision rules, NAMED: (a) no literal of the availability contract is recycled — in particular `Récupère la nouvelle version depuis la page officielle des versions : …` stays the EXCLUSIVE property of the `updateAvailable` notice; the gesture copies say `La page officielle des versions reste disponible : …`; (b) the transfer summary's `mise à jour` (replacing an on-device pack) never collides: the gesture copies name `Rustory` or `la mise à jour de Rustory` explicitly, never a bare `mise à jour` where the transfer sense could resonate; (c) the failure notices state the intact installation (`Rustory reste sur sa version actuelle.` / `Ta version actuelle de Rustory reste en place et utilisable.`) — never the runtime-error vocabulary, never `indisponible`, never a durable-limit literal. The manual-plan copies are durable-distribution-limit INFORMATION (calm `role="status"`, no button); the failure copies are stage-scoped cause/impact/next-gesture couples; both are their OWN frozen literals.
- Prefer `Reprendre` over `Restaurer la session` when the user continues a local story.
- Prefer `Bloquée` with a short cause over a generic `Erreur`.
- Prefer sober confirmations such as `Transférée et vérifiée` over celebratory success copy.

## Terms to Avoid in User-Facing UI

These terms may exist in code or technical documentation, but should not be primary UI language:

- `workspace`
- `pipeline`
- `build`
- `job`
- `payload`
- `mount`
- `write` / `staging` when `écriture` / `Envoyer vers la Lunii` is meant
- `artifact` when `artefact local supporté` is more precise
- `state machine`

## Technical Mapping Rule

- Code and IPC contracts may use stable internal identifiers such as `jobId`, `transferring`, `write_story`, `verified`, `retryable`, `incomplete`, `completeness`, `progress`, `stage`, or `reached_device_mutation`.
- User-facing UI must map those identifiers to the preferred French labels defined here and in [ui-states.md](./ui-states.md).
- Logs may keep technical codes, but any surfaced message must still respect this glossary.

## Change Control

Before introducing a new user-visible term:

1. Check whether an existing canonical term already covers it.
2. If not, add the term here and the corresponding state behavior in `ui-states.md` if applicable.
3. Update UX, architecture, and affected stories so the same wording is reused everywhere.
