# Library Domain: Import & Management

The library domain is Versicle's book-lifecycle engine. It takes an EPUB (or ZIP of EPUBs) supplied by the user and produces a fully indexed library entry — parsed metadata, a compressed cover thumbnail with two color palettes, per-chapter TTS sentence/CFI batches, table screenshots, a synthetic fallback TOC, and the IndexedDB + Yjs records that the library UI renders. It also manages the ongoing lifecycle: offloading the binary to free space (keeping metadata), restoring it on demand, replacing/reprocessing a book in place, and running a background re-ingestion wave to upgrade legacy extraction-version stamps.

This document covers the architecture and implementation of `src/domains/library`, the composition root in `src/app/library`, the UI projection store `useLibraryStore`, and the related components in `src/components/library`. For the storage layer those writes land in, see [Storage gateway](20-storage-gateway.md). For the Yjs-synced inventory that this domain reads and writes, see [State management & CRDT](13-state-management-crdt.md). For TTS content-pipeline details, see [TTS content pipeline](34-tts-content-pipeline.md).

---

## Design Intent

### Why a Dedicated Domain

Before Phase 7 of the overhaul, book ingestion was implemented three times in `src/lib/ingestion.ts` (`extractBookData`, `extractBookMetadata`, `reprocessBook`), orchestrated from an 841-line store action (`useLibraryStore.addBook`) that mixed duplicate detection, ghost matching, extraction, persistence, reading-list reconciliation, and five distinct race guards in one closure. A batch import path bypassed the duplicate and ghost logic entirely, silently dropped failures, and never wrote reading-list entries (debt items D1–D3 in [plan/overhaul/analysis/ingestion-library.md](../../plan/overhaul/analysis/ingestion-library.md)).

The library domain (Phase 7 §A–§E) replaces all of that with three collaborating services:

- **`ImportOrchestrator`** — the single entry point for every import, restore, reprocess, and re-ingest job; queues jobs in FIFO with a normal/idle priority split.
- **`LibraryService`** — owns delete, offload, restore routing, and the hydration lifecycle; proves five named invariants against concurrent access.
- **`KeyedMutex`** — per-book serialization that makes the historical races (delete-vs-restore, concurrent reprocess runs) structurally impossible.

### The Ghost Book Model

A "ghost book" is a Yjs inventory entry with no local static metadata — the binary was never downloaded on this device, or was offloaded. Ghost books render with a placeholder cover but retain full reading-progress sync and metadata visibility across devices. The import pipeline detects ghosts during import (title + author exact-trim match against inventory entries that have no `staticIds` membership) and "adopts" them, linking the new binary to the existing UUID instead of creating a duplicate.

### Content Identity: Two Generations

Pre-Phase 7 restore used a legacy fingerprint embedding the filename, making restore of a renamed file spuriously fail (debt D7). The domain now maintains two identity tokens simultaneously:

| Token | How computed | When used |
|---|---|---|
| `contentHash` | SHA-256 (hex) over the full file bytes via `crypto.subtle` | Preferred restore acceptance (P7+ manifests) |
| `legacyFingerprint` (`fileHash`) | `${filename}-${title}-${author}-djb2(head4KB)-djb2(tail4KB)` | Still written; restore falls back to content-tail suffix match on pre-P7 manifests |

A successful legacy-tail accept triggers a lazy `contentHash` manifest upgrade so subsequent restores use the stronger check.

---

## Architecture Overview

```mermaid
graph TD
    UI["Library UI\n(LibraryView, FileUploader,\ndialogs)"]
    Controller["useImportController\nsrc/app/library/useImportController.ts"]
    Orchestrator["ImportOrchestrator\nsrc/domains/library/import/ImportOrchestrator.ts"]
    Service["LibraryService\nsrc/domains/library/LibraryService.ts"]
    Mutex["KeyedMutex\nsrc/domains/library/mutex.ts"]
    Extract["extractBook()\nsrc/domains/library/import/extract.ts"]
    Persist["createLibraryPersistence()\nsrc/domains/library/import/persist.ts"]
    Reingest["runReingestWave()\nsrc/domains/library/reingest.ts"]
    Ports["Injected Ports\nsrc/domains/library/ports.ts"]
    IDB["IndexedDB\nbookContent repo"]
    Yjs["Yjs / useBookStore\nuseReadingListStore"]
    Proj["useLibraryStore\n(projection only)"]

    UI --> Controller
    Controller --> Orchestrator
    Controller --> Service
    Orchestrator --> Mutex
    Service --> Mutex
    Orchestrator --> Extract
    Orchestrator --> Persist
    Service --> Persist
    Service --> Ports
    Orchestrator --> Ports
    Persist --> IDB
    Ports --> Yjs
    Ports --> Proj
    Reingest --> Orchestrator
```

The domain boundary is enforced by a depcruise rule: nothing inside `src/domains/library` may import from `src/store` or `src/app`. Instead, every store dependency is injected at construction time through the port interfaces defined in [ports.ts](../../src/domains/library/ports.ts). The composition root at [createLibrary.ts](../../src/app/library/createLibrary.ts) wires them.

---

## Class Structure

```mermaid
classDiagram
    class KeyedMutex {
        -tails Map~string, Promise~
        +run(key, fn) Promise~T~
        +isHeld(key) boolean
    }

    class ImportOrchestrator {
        -extract extractBook
        -expandZip extractEpubsFromZip
        -normalQueue QueueJob[]
        -idleQueue QueueJob[]
        -pumping boolean
        +importFile(file, policy) Promise~ImportJobResult~
        +importFiles(files, policy) Promise~BatchImportSummary~
        +restore(bookId, file) Promise~void~
        +reprocess(bookId, priority, opts) Promise~void~
        +pendingCount() object
        -runImport(file, policy) Promise~ImportJobResult~
        -replaceExisting(bookId, file) Promise~ImportJobResult~
        -registerNew(extraction, filename) Promise~void~
        -registerWithExistingId(bookId, extraction, flavor, filename) Promise~void~
        -findGhost(probe) UserInventoryItem
        -verifyRestoreAcceptance(bookId, manifest, file) Promise~void~
        -expandToEpubs(files, summary) Promise~File[]~
    }

    class LibraryService {
        -hydrating boolean
        -unsubscribeInventory function
        -knownBookIds Set~string~
        +start() function
        +hydrate(forceBookIds?) Promise~void~
        +updateBook(bookId, updates) void
        +remove(bookId) Promise~void~
        +offload(bookId) Promise~void~
        +restore(bookId, file) Promise~void~
    }

    class LibraryPersistence {
        <<interface>>
        +ingest(extraction, opts) Promise~void~
        +deleteBook(bookId) Promise~void~
        +offloadBook(bookId) Promise~void~
        +restoreResource(bookId, file) Promise~void~
        +getManifest(bookId) Promise~StaticManifestRow~
        +writeContentHash(bookId, hash) Promise~void~
        +getBookMetadata(bookId) Promise~BookMetadata~
        +getBookMetadataBulk?(bookIds) Promise~array~
        +getOffloadedStatus(bookIds?) Promise~Map~
        +getAvailableResourceIds?() Promise~Set~
        +getBookIdByFilename(filename) string
        +reprocess(bookId, opts) Promise~ReprocessResult~
    }

    class InventoryPort {
        <<interface>>
        +all() Record
        +get(bookId) UserInventoryItem
        +upsert(item) void
        +update(bookId, updates) void
        +remove(bookId) void
        +subscribe(listener) function
    }

    class LibraryProjectionPort {
        <<interface>>
        +staticIds() ReadonlySet
        +setStatic(bookId, meta) void
        +removeStatic(bookId) void
        +offloaded() ReadonlySet
        +addOffloaded(bookId) void
        +removeOffloaded(bookId) void
        +setHydrating(bool) void
        +setHasHydrated(bool) void
        +setError(msg) void
        +importStarted() void
        +importProgress(n, msg) void
        +importFinished() void
        +setBatchSummary(summary) void
    }

    ImportOrchestrator --> KeyedMutex : "serializes per bookId"
    ImportOrchestrator --> LibraryPersistence : "ingest / reprocess"
    ImportOrchestrator --> InventoryPort : "upsert / get"
    ImportOrchestrator --> LibraryProjectionPort : "progress / static"
    LibraryService --> KeyedMutex : "serializes per bookId"
    LibraryService --> LibraryPersistence : "delete / offload"
    LibraryService --> InventoryPort : "remove / subscribe"
    LibraryService --> LibraryProjectionPort : "hydrate writes"
    LibraryService --> ImportOrchestrator : "restore routing"
```

---

## The Composition Root

[src/app/library/createLibrary.ts](../../src/app/library/createLibrary.ts) is the one place where the domain classes are instantiated and wired to the real stores. It is lazily constructed (module-level singleton `instance`) and accessed via `getLibrary()`.

```typescript
// Simplified from createLibrary.ts
export function getLibrary(): LibraryComposition {
  if (instance) return instance;

  const mutex = new KeyedMutex();
  const inventory = buildInventoryPort();   // wraps useBookStore
  const readingList = buildReadingListPort(); // wraps useReadingListStore
  const projection = buildProjectionPort(); // wraps useLibraryStore
  const persistence = createLibraryPersistence({
    getBookMetadata: (id) => bookRepository.getBookMetadata(id),
    getBookMetadataBulk: (ids) => bookRepository.getBookMetadataBulk(ids),
    getBookIdByFilename: (name) => bookRepository.getBookIdByFilename(name),
  });

  const orchestrator = new ImportOrchestrator({
    mutex, inventory, readingList, projection, persistence,
    extractionOptions: () => ({
      sanitizationEnabled: useTTSSettingsStore.getState().sanitizationEnabled,
    }),
  });

  const service = new LibraryService({
    mutex, inventory, projection, persistence, orchestrator,
    purgeBookArtifact,  // app-layer cloud HEAD-doc cleanup on remove
  });
  instance = { mutex, orchestrator, service };
  return instance;
}
```

The `extractionOptions` lambda captures TTS settings **per job** rather than at construction time, severing the `useTTSSettingsStore.getState()` reach-ins that previously lived inside `lib/ingestion.ts` (coupling #2 in the analysis).

### The `purgeBookArtifact` Adapter

The composition root is also where the `purgeBookArtifact` port (consumed by `LibraryService.remove`) is implemented, because it holds the store/backend/manifest edges that the store-free `LibraryService` cannot reach:

```typescript
// Simplified from createLibrary.ts
async function purgeBookArtifact(bookId: string): Promise<void> {
  const handle = peekSyncOrchestrator()?.getConnectedArtifactBackend() ?? null;
  if (!handle) return;                              // no cloud backend → no-op

  const manifest = await bookContent.getManifest(bookId);
  const contentHash = manifest?.contentHash;
  if (!contentHash) return;                         // older book / no artifact → no-op

  const s = useGenAIStore.getState();
  const key = await contentKey({
    contentHash, model: s.embeddingModel, dims: s.embeddingDims,
    quant: CURRENT_QUANT, extractionVersion: TTS_EXTRACTION_VERSION,
  });
  try {
    await handle.backend.deleteArtifactHead(handle.workspaceId, `embedCache/${key}`);
  } catch (err) {
    logger.warn(`Cloud HEAD-doc delete failed for ${bookId}; sweeper will reclaim it:`, err);
  }
}
```

The adapter does four things `LibraryService` deliberately cannot: (a) read the connected backend via `peekSyncOrchestrator().getConnectedArtifactBackend()` (returns `null` unless connected + signed-in + a workspace is selected); (b) read the book's manifest for its `contentHash` — done **before** `LibraryService` deletes the book, while the row still exists; (c) derive the cache key from the **live** embedding stamp (`{model, dims}` + the `CURRENT_QUANT` literal + `TTS_EXTRACTION_VERSION`), the same stamp the read/publish adapters use, so the key matches what the publisher wrote; (d) delete the HEAD record at `embedCache/{key}` **only**, leaving the shared blob for the cloud sweeper.

The `shareAiCaches` opt-in is irrelevant here — dropping your **own** pointer for a book you deleted is always safe, regardless of whether you ever shared caches. A null backend or a missing `contentHash` is a clean no-op; a backend error is logged and swallowed (`LibraryService` degrades the same way on its side). `deleteArtifactHead` is one of the five additive C3 `SyncBackend` artifact methods (`headArtifact` / `putArtifact` / `getArtifact` for probe/write/read, plus `deleteArtifactHead` / `sweepArtifacts` for GC) — see [Domain: sync](36-domain-sync.md).

> **Caveat (CI-PENDING):** the cloud round-trip this adapter performs is verified against `MockBackend` only. The Firestore+Storage emulator suite (and the `storage.rules` security suite) auto-skips without local emulators, so the cloud delete path is code-complete and unit-verified but **not yet proven end-to-end against real Firebase.**

The controller hook [src/app/library/useImportController.ts](../../src/app/library/useImportController.ts) provides the stable surface that all components call. It re-maps the orchestrator's `'duplicate'` result into a `DuplicateBookError` throw to preserve the pre-P7 signal that `ReplaceBookDialog` flows are built around.

---

## The KeyedMutex

[src/domains/library/mutex.ts](../../src/domains/library/mutex.ts) implements a per-book FIFO serialization queue. One instance is shared by both `ImportOrchestrator` and `LibraryService`, so every mutation of a given book ID — import, register, delete, offload, restore, reprocess — runs inside `mutex.run(bookId, fn)`.

```typescript
async run<T>(key: string, fn: () => Promise<T> | T): Promise<T> {
  const prev = this.tails.get(key) ?? Promise.resolve();
  const task = prev.then(fn, fn);         // fn regardless of prev outcome
  const tail = task.then(() => undefined, () => undefined);  // no unhandled rejections
  this.tails.set(key, tail);
  void tail.then(() => {
    if (this.tails.get(key) === tail) this.tails.delete(key); // GC
  });
  return task;
}
```

Key properties:
- **FIFO ordering**: task B for key K always runs after task A if A was enqueued first.
- **Failure isolation**: a predecessor's rejection does NOT block successors — `prev.then(fn, fn)` passes `fn` as both the fulfilment and rejection callback, so it always runs.
- **No unhandled rejection leakage**: the tail promise is always settled to `undefined`, keeping the stored tail non-rejected even when `fn` throws.
- **Automatic GC**: the tail self-deletes when it is still the current tail at settlement time, preventing unbounded growth on keys that are never touched again.

```mermaid
sequenceDiagram
    participant A as "Task A (import)"
    participant B as "Task B (remove)"
    participant M as "KeyedMutex"

    A->>M: "run('book-1', importFn)"
    Note over M: "tails['book-1'] = taskA_tail"
    B->>M: "run('book-1', removeFn)"
    Note over M: "taskB = taskA_tail.then(removeFn, removeFn)"
    M-->>A: "importFn executes (prev resolved)"
    Note over A: "import completes"
    M-->>B: "removeFn executes (queued behind A)"
    Note over B: "remove completes"
    Note over M: "tails['book-1'] deleted (GC)"
```

This makes the five historical races from `useLibraryStore` (documented in `LibraryService.invariants.test.ts`) structurally impossible rather than patched with copy-pasted zombie checks.

---

## Import Pipeline

### Entry Points

All import entry points converge on `useImportController` (the `libraryController` singleton):

| Entry point | File | Method |
|---|---|---|
| LibraryView file input / drag-drop | `src/components/library/LibraryView.tsx` | `controller.importFile` / `controller.importFiles` |
| FileUploader (multi-file + ZIP) | `src/components/library/FileUploader.tsx` | `controller.importFiles` |
| Replace dialog confirmation | `src/components/library/ReplaceBookDialog.tsx` | `controller.replaceFile` |
| ContentMissing restore | `src/components/library/ContentMissingDialog.tsx` | `controller.restoreBook` |
| ReprocessingInterstitial | `src/components/library/ReprocessingInterstitial.tsx` | `controller.reprocessBook` |
| Google Drive import | `src/domains/google` drive sync | orchestrator directly |

None of these entry points may hold onto the `orchestrator` or `service` directly — they all go through `useImportController`, which provides the `DuplicateBookError` translation layer.

### The FIFO Job Queue

`ImportOrchestrator` maintains two internal queues:

```typescript
private normalQueue: QueueJob[] = [];
private idleQueue: QueueJob[] = [];
private pumping = false;
```

`pump()` drains `normalQueue` first, then `idleQueue` — idle jobs (the §E re-ingest wave) only run while no user-initiated job is waiting. Each call to `enqueue()` appends to the appropriate queue and triggers a single `pump()`. The pump flag prevents concurrent drain cycles; the drain is sequential (no parallelism between jobs).

```mermaid
flowchart TD
    EnqueueNormal["enqueue(kind, fn, 'normal')"]
    EnqueueIdle["enqueue(kind, fn, 'idle')"]
    NQ["normalQueue"]
    IQ["idleQueue"]
    Pump["pump() — if not pumping"]
    Drain{"next job?"}
    RunNormal["normalQueue.shift()"]
    RunIdle["idleQueue.shift()"]
    Done["pumping = false"]

    EnqueueNormal --> NQ --> Pump
    EnqueueIdle --> IQ --> Pump
    Pump --> Drain
    Drain -->|"normal first"| RunNormal --> Drain
    Drain -->|"idle if no normal"| RunIdle --> Drain
    Drain -->|"empty"| Done
```

### Single-File Import Flow

The `runImport(file, policy)` private method implements the six-stage pipeline:

```mermaid
flowchart TD
    Start["runImport(file, policy)"]
    DupCheck["1. Duplicate check\nfindExistingBookIdByFilename()"]
    AskPolicy{"onDuplicate?"}
    AskReturn["return 'duplicate'"]
    SkipReturn["return 'skipped'"]
    Replace["replaceExisting(existingId, file)"]
    GhostProbe["2. Ghost probe\nextract(file, depth:'metadata')"]
    FindGhost["findGhost(probe)\ntitle+author exact-trim match\nvs inventory with no static"]
    GhostAdopt["3. Ghost adopt\nextract(file, depth:'full', preamble:probe)\nregisterWithExistingId(..., 'ghost')"]
    FullExtract["4. Full extract\nextract(file, depth:'full', preamble:probe?)"]
    Persist["5. Persist\npersistence.ingest(extraction, mode:'add')"]
    Register["6. Register\nmutex.run(bookId, registerNew)"]
    ReturnImported["return 'imported'"]

    Start --> DupCheck
    DupCheck -->|"found"| AskPolicy
    AskPolicy -->|"ask"| AskReturn
    AskPolicy -->|"skip"| SkipReturn
    AskPolicy -->|"replace"| Replace --> ReturnImported
    DupCheck -->|"not found"| GhostProbe
    GhostProbe --> FindGhost
    FindGhost -->|"ghost found"| GhostAdopt --> ReturnImported
    FindGhost -->|"no match"| FullExtract
    FullExtract --> Persist --> Register --> ReturnImported
```

**Duplicate detection** runs synchronously against the in-memory Yjs inventory (`inventory.all()`) by `sourceFilename`, then falls back to `persistence.getBookIdByFilename(filename)` (the IDB index) to catch books whose inventory entry hasn't synced yet.

**Container repair** runs next, before anything reads or hashes the file: `repairEpubContainer` rewrites a zip that holds an EPUB but does not open as one (see [Container repair](#container-repair)). Everything after this point sees only the conforming file.

**Ghost probe** performs a `depth: 'metadata'` extraction (opens epubjs once, finds the cover, computes both palettes and hashes, resolves the TOC, title and author) and matches against inventory items that have no entry in `projection.staticIds()`. Matches are ranked by certainty:

1. the title and author this build derives;
2. the package's own first title and author, because that is what earlier builds stored, here or on another device;
3. the same title with the same first author, however the name is written (`primaryAuthorKey` in [entity-resolution.ts](../../src/lib/entity-resolution.ts)).

Titles that identify no book (`Untitled`, `Unknown`, `Title`, or none) never match, and file names that name different volumes ("Book 1", "Book 2") keep identically labelled volumes apart. A ghost match triggers `registerWithExistingId` with `flavor: 'ghost'`, which persists under the existing UUID and backfills the reading-list `bookId` FK if absent.

**The preamble reuse optimization**: when a probe was already performed, the full `extract()` call receives it as `preamble`. The extractor skips the ZIP-signature check, epubjs open, cover fetch, compression, palette extraction, and hash computation entirely — the second epubjs open goes straight to the offscreen chapter loop. This eliminates the double-extraction cost that affected every non-ghost import in the pre-P7 codebase (debt D2).

### Batch Import

`importFiles(files, policy)` wraps a single `enqueue('import', ...)` call. Inside that job:

1. `expandToSources(files, summary)` lists the EPUB entries of each `.zip` with `listZipEpubEntries`, which inflates an entry only when its turn comes, and passes `.epub` files through directly. Unsupported types, unreadable archives and archives without an EPUB land in `summary.failed`. A folder pick (its files carry a `webkitRelativePath`) also contains covers and metadata nobody chose: those are passed over, and only a folder without any book is reported.
2. A `seen` set deduplicates same-filename entries within the batch.
3. Each EPUB is processed via `runImport(epub, { onDuplicate: 'skip', adoptGhosts: true })` — duplicate files skip rather than surface the Replace dialog (which would block a batch).
4. The batch has one progress bar: each file moves it through its own `1/n` share under the status `Importing i of n: name`, whatever stage the file is at.
5. The accumulated `BatchImportSummary` (`{ imported, skipped, failed }`) is written to the projection via `projection.setBatchSummary(summary)`. It is the only report of a failed file; the error banner (`projection.setError`) belongs to single imports, and starting one clears the summary.

This is a direct fix for debt D1: the old batch path bypassed duplicate detection, never wrote reading-list entries, and silently swallowed failures.

---

## Container Repair

[src/domains/library/import/epubContainer.ts](../../src/domains/library/import/epubContainer.ts) — `repairEpubContainer(file)`

epub.js, the reader and the service worker all expect the package document where the EPUB container format puts it. Some files hold a sound book that is packed differently. The import boundary rewrites such a file once, and the stored binary and its hashes are those of the rewritten copy:

| What is wrong | What the rewrite does |
|---|---|
| The unpacked folder was zipped from outside, so everything sits one level down | Moves every entry up |
| `META-INF/container.xml` is missing, or names the package in another case or with backslashes | Writes a container file that names the package found in the archive |
| The package's path really contains `%20` or a bare `%` | Escapes the `%` in the container file, because epub.js decodes the path |
| The package or container file has a bare `&`, which no XML parser accepts | Escapes it (`escapeStrayAmpersands`), if that is all that keeps the file from parsing |

Compressed data is copied untouched. The rewrite is deterministic, so the user's original file is still recognised when a book is restored: `restore()` repairs what it is given, compares both the repaired and the original file with the recorded hash, and stores the one that matches. A file epub.js can already open is returned as the same `File` object, whatever else is odd about it.

Encrypted archives and archives that need ZIP64 are not repaired.

---

## The Extraction Pipeline

[src/domains/library/import/extract.ts](../../src/domains/library/import/extract.ts) is the single extraction pipeline, replacing three copies that previously lived in `src/lib/ingestion.ts`.

### `extractPreamble(file, options)`

Opens epubjs once to produce the shared metadata/cover/palette/TOC result:

1. Lazy-imports `epubjs` (keeps it out of the entry chunk).
2. Waits with `whenBookReady` ([epubArchive.ts](../../src/domains/library/import/epubArchive.ts)), then reads the package's structure — OPF, navigation document and NCX — through the zip epub.js already holds (`readBookStructure`).
3. Finds the cover (see [Finding the cover](#finding-the-cover)), then optionally compresses it with `browser-image-compression` (maxSizeMB 0.1, maxWidthOrHeight 600, webp) for `cover: 'thumbnail'` mode; import uses thumbnail, reprocess uses `cover: 'raw'`.
4. Extracts two palettes from the thumbnail (or raw cover): `coverPalette` (5×16-bit packed K-means) and `perceptualPalette` (CIELAB 50×50 grid). Palette failure is non-fatal — the field is omitted.
5. Chooses the better of the navigation document and the NCX (`resolveStructureToc`), and falls back to epub.js's own parse when neither yields entries.
6. Derives the display title, author and language (see [Title, author and language](#title-author-and-language)). The raw OPF strings are kept beside them, because the legacy fingerprint hashes those.
7. Destroys the epubjs instance (`disposeBook`).

#### Opening a book

`book.ready` of epub.js never rejects: a missing package is reported only through an event, and a navigation document that the package names but the archive lacks leaves it waiting forever. `whenBookReady(book)` is therefore how import, offscreen extraction and the reader (`useEpubReader`) all open a book. It must be called before anything else is awaited. If the navigation document is missing or damaged it lets epub.js go on with the NCX, or with an empty table of contents; if the package cannot be opened, or takes over 60 seconds, it throws `INGEST_INVALID_FILE`, which the reader shows as an error instead of loading forever.

Some books list a chapter file twice in their reading order, which the standard forbids. Everything stored about a chapter is keyed by its file, so the second entry made saving the book fail. Two entries whose manifest item is missing, and which name no file, did the same. Once a book is open, `whenBookReady` therefore marks every entry but one per file (`oncePerFile` in [readingOrder.ts](../../src/lib/epub/structure/readingOrder.ts)) as outside the main flow: page turns and the location registry pass over it, and the file is looked up at the entry that stays. The marked entries keep their place, because positions (CFIs) count them. Extraction (`collectSpineItems`) leaves them out as well.

#### Title, author and language

[copyrightPage.ts](../../src/lib/epub/structure/copyrightPage.ts) and [packageMetadata.ts](../../src/lib/epub/structure/packageMetadata.ts) turn what the package declares into what the library shows. The same code serves the Drive preview, so a book looks the same before and after its download.

- **Names.** Only certain readings are rewritten: `Doe, Jane` becomes `Jane Doe`, `Smith, Jr., John` becomes `John Smith Jr.`, and role text at the start or end of a name (`Edited by …`, `, eds.`) is removed. `Doe, Two Words` is turned round only when a page of the book shows the name that way. Commas alone never separate people, so a job title, a place or a degree stays with the name. Everything else is shown as declared.
- **Several authors** are joined when each has an author role. Behind an author, a creator without a role is left out, as it may be the translator, a genre or a program. Translators, editors and the like are left out when there is an author.
- **A missing author.** When the package names nobody, a placeholder or only the publisher, the book's own front matter is read, in this order of trust: the library catalog block; the cover's alt text (`Title by Author`, with nothing but the title before the `by`) or a byline on the title page; the catalog's statement as it is written; the copyright holder; `dc:rights`; the editors; the copyright notice as it is written. A byline gives way to a copyright holder whom the title page shows as well. A declared publisher gives way only to a catalog author, a byline or named editors.
- **A declared author** with an author role is never replaced. One without a role is replaced only when `dc:rights` names someone else, the catalog block and the title page both name that person, and nothing that was read mentions the declared surname.
- **A title** that is a placeholder or a file name is replaced from the same pages. One that is cut off, or is only the name of the series, is completed from the NCX's `docTitle`. A subtitle the package declares separately is left out.
- **Language.** The text decides only when the declared code is missing or clearly wrong. A text counts as Japanese when kana exceed 20 % of its letters and Japanese script exceeds half, so an English textbook of Japanese stays English.

Books stored by earlier builds are upgraded once per device by [metadataBackfill.ts](../../src/app/boot/metadataBackfill.ts), which replaces only values that are placeholders or equal what the file declares. Language is not backfilled.

#### Finding the cover

`resolveStructureCover` ([bookStructure.ts](../../src/lib/epub/structure/bookStructure.ts)) asks a `CoverSearch` ([coverResolver.ts](../../src/lib/epub/structure/coverResolver.ts)) for candidates stage by stage and stops at the first image that holds up. The weaker the evidence, the more the image itself must look like a front cover, because a wrong picture is worse than the generated placeholder.

| Stage | Where it looks |
|---|---|
| `declared()` | The two OPF markers. A well-formed book stops here without opening a document |
| `referenced()` | The pages or images that `<guide>` and the landmarks call the cover |
| `openingCover()` | The first page that shows anything, if its markup or its name says it is the cover |
| `conventional()` | Other cover pages up front; a file named exactly like a cover, or by the book's own ISBN; the picture that opens the book |
| `coverPages()` | Cover pages with a doubtful name, or further back |
| `likelyNames()` | Files with a cover word as part of their name |
| `behindText()` | A page with nothing but a picture behind a short notice |
| `unused()` | An image that no document, SVG or stylesheet mentions, if it is the only one shaped like a cover |

| What speaks for the image | What it must be |
|---|---|
| The package names the file itself | At least 48 px per side, any shape |
| A page or a file name says "cover" | At least 150×200 px, width to height 0.4–1.1; a wider picture (up to 2.6), such as an opened-out jacket, is provisional |
| It stands alone on the first page | At least 150×200 px, 0.4–1.1 |
| Anything weaker | At least 200×300 px, 0.5–0.9 |

- **Replacing a declared cover.** A declared cover under 60,000 pixels is provisional. It gives way only to an image from `referenced()` or `openingCover()` that is also marked as the cover and has the same proportions. A title page the guide calls the cover, and the first volume of a boxed set, never replace it.
- **Replacing a wide cover.** A wide picture that a page or a file name calls the cover gives way to one of normal shape that stands alone on the first page (`conventional()`), or whose file has a cover's name (`conventional()`) or part of one (`likelyNames()`). Pages further back are not consulted, since they may show the cover of another edition. Wide art on a title page the guide calls the cover is refused.
- **Names.** Words such as `back`, `title`, `logo` or `map`, and a number next to a cover word (`cover_4`, `4e_couverture`, `cover_c4`), say that a picture is not the front. The Spanish `cubierta` and `portada` count alike; whichever comes first in the book is taken.
- **Order on a page.** Pictures called the cover come first, then the others as they stand, then plain title art and logos, and SVGs after rasters.
- **SVG.** A browser does not load the files an SVG links when it is shown as an image. A linked picture is therefore offered in place of its wrapper. If the SVG paints something itself, the picture must fill at least half of its width; otherwise it is a seal or a sticker, and the SVG is the cover.
- **Backgrounds.** A CSS background counts on a page without text. One that repeats, or that a shared stylesheet gives to the whole page, is a texture.
- **Where an image is used** is decided by searching for its file name in every document, SVG and stylesheet. If one of these files cannot be read, only a single file with a clear cover name can still be found by name.

The Drive preview runs the same search over range requests with a budget of six documents and three images, so in a longer book it cannot tell where images are used, and an import may find a cover that the preview does not show. [coverBackfill.ts](../../src/app/boot/coverBackfill.ts) repeats the search once per device for local books stored without a cover; it never replaces a stored cover.

### `validateZipSignature(file)`

[src/domains/library/import/validate.ts](../../src/domains/library/import/validate.ts) reads the first 4 bytes and checks for the ZIP local-file-header magic (`50 4B 03 04`). EPUBs are ZIP archives; this check rejects plaintext files masquerading as EPUBs before epubjs opens them.

### `extractBook(file, opts)` — The Main Entry Point

Overloaded: `depth: 'metadata'` returns `BookMetadataExtraction`, `depth: 'full'` returns `FullBookExtraction`.

**Metadata depth** (the ghost probe):
1. Validates ZIP signature.
2. Calls `extractPreamble(file, { cover: 'thumbnail' })`.
3. Computes `legacyFingerprint` via `computeLegacyFingerprint` (using the **unsanitized** raw title/author — pre-P7 manifests were written this way).
4. Computes `contentHash` via `computeContentHash` (SHA-256 over full file bytes).
5. Sanitizes title/author/description via `getSanitizedBookMetadata` (DOMPurify-backed, max lengths 500/255/2000 characters).
6. Returns `BookMetadataExtraction` with `depth: 'metadata'`.

**Full depth** (re-uses preamble if supplied):
1. Builds `optionsWithLocale` from the extraction options + detected language.
2. Lazy-imports `extractContentOffscreen` from the offscreen renderer.
3. Calls `extractContentOffscreen(file, options, onProgress, signal)` — renders every spine item in a hidden epubjs iframe and extracts sentences/CFIs, chapter titles, dominant font metrics, and table screenshots.
4. Generates `bookId = uuidv4()`.
5. Calls `mapChapters(bookId, chapters)` to map the rendered chapters to all output shapes.
6. Assembles and returns `FullBookExtraction`.

### `mapChapters(bookId, chapters)`

[src/domains/library/import/extract.ts](../../src/domains/library/import/extract.ts) — formerly duplicated verbatim between `extractBookData` and `reprocessBook`. Now a shared pure function:

```typescript
export function mapChapters(bookId: string, chapters: ProcessedChapter[]): ChapterMapping {
  // For each chapter:
  //  - synthetic TOC entry, one per file, labelled with the title read from the page
  //  - what the page calls itself (chapterTitles: Map<href, ChapterHeading>)
  //  - SectionMetadata (characterCount, playOrder, title, id)
  //  - CacheTtsPreparation (sentences + CFIs)
  //  - TableImage batches
  //  - SearchTextSection (plain text corpus)
  // Returns totalChars as well (written to manifest)
}
```

The `id` for each section, TTS prep batch, and table image follows the convention `${bookId}-${chapter.href}`. When `retargetExtraction` rewrites a UUID later (ghost adopt, replace, synced restore), it replaces the old bookId prefix in all these IDs.

### The stored table of contents

`buildStoredToc(publisherToc, mapping, bookTitle)` ([storedToc.ts](../../src/lib/epub/structure/storedToc.ts)) decides, after every chapter has been rendered, which table of contents a book is stored with. Import and reprocess share it.

- **A publisher's TOC keeps its entries.** Only a junk label (`Chapter 7`, a bare number, a file name) takes the heading printed on its page, so that `Chapter 7` becomes `Chapter 7: The Long Road`. A label that says nothing at all, such as a file name, is replaced even by a plain `Chapter One`. No rows are added or removed.
- **One heading, one entry.** When several entries point into the same file, only the one that the heading belongs to takes it. A part that opens the file of its first chapter leaves the heading, and any label another source has for that file, to the chapter unless they carry the part's own number. Where both have the very same address, neither takes the other's label.
- **A book without a TOC** gets one built from its pages. Blank pages, plates and files that merely continue a chapter are left out, and chapters nest under their part, book or volume.
- **Headings** are read by `findHeading` ([headings.ts](../../src/lib/epub/structure/headings.ts)) from tags, type size and chapter-title classes. The line under a number is its name only as an `h1`–`h3`, in clearly larger type, or with such a class. Section numbers (`1.1 Overview`), stock headings (`Learning Objectives`), dialogue, sentences and ornaments are refused; the entry then keeps its plain number.
- **Running heads**, meaning the book title or a heading repeated through the files the TOC opens, are never used as labels. The single letters of an A–Z list are not junk labels.
- **A page without a heading** is named by its opening words in quotation marks.

### `FullBookExtraction` Shape

```typescript
interface FullBookExtraction {
  depth: 'full';
  bookId: string;            // uuid
  title: string;             // sanitized
  author: string;            // sanitized
  description: string;
  language: string;          // normalized ISO 639-1
  coverBlob?: Blob;          // webp thumbnail
  coverPalette?: number[];   // 5×16-bit K-means
  perceptualPalette?: PerceptualPalette; // CIELAB
  contentHash: string;       // SHA-256 hex
  legacyFingerprint: string; // legacy fileHash
  toc: NavigationItem[];     // the stored TOC (see above)
  manifest: StaticBookManifest;
  resource: StaticResource;  // { bookId, epubBlob }
  structure: { bookId, toc, spineItems };
  sections: SectionMetadata[];
  inventory: UserInventoryItem;  // THE ONE inventory producer (D4 fix)
  progress: UserProgress;
  overrides: UserOverrides;
  readingListEntry: ReadingListEntry;
  ttsContentBatches: CacheTtsPreparation[];
  tableBatches: TableImage[];
  searchText: BookSearchText;
}
```

The `inventory` field is the single authoritative producer for the `UserInventoryItem` that gets upserted into the Yjs store. This fixes debt D4: the pre-P7 code hand-built inventory items in three places in `useLibraryStore.ts`, none of which copied `perceptualPalette` or `language`, losing those fields for ghost books on other devices.

---

## Content Identity

[src/domains/library/import/identity.ts](../../src/domains/library/import/identity.ts)

### `computeContentHash(file)`

```typescript
export async function computeContentHash(file: Blob): Promise<string> {
  const buffer = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
```

Reads the entire file, computes SHA-256 via `crypto.subtle`, hex-encodes. Filename-independent. Used for restore acceptance on P7+ manifests and stored as `manifest.contentHash`.

### `computeLegacyFingerprint(file, metadata)`

Computes `${filename}-${title}-${author}-${cheapHash(head4KB)}-${cheapHash(tail4KB)}` where `cheapHash` is djb2. The title and author here must be the **unsanitized** raw values (as read from the OPF), since pre-P7 manifests were written that way.

### `matchesLegacyFingerprint(storedFileHash, file)`

For pre-P7 restore acceptance. Instead of recomputing the full fingerprint (which would need the old filename and unsanitized metadata), it compares only the content-dependent **suffix** — the two djb2 hex tokens — to the stored fingerprint's suffix. This allows a renamed file to restore successfully against a pre-P7 manifest.

```typescript
export async function matchesLegacyFingerprint(storedFileHash: string, file: Blob): Promise<boolean> {
  if (!storedFileHash) return false;
  const tail = await legacyContentTail(file);
  return storedFileHash.endsWith(`-${tail}`);
}
```

A successful legacy match triggers `persistence.writeContentHash(bookId, ...)` to lazily upgrade the manifest.

---

## Persistence Seam

[src/domains/library/import/persist.ts](../../src/domains/library/import/persist.ts) implements the `LibraryPersistence` port by delegating to the `bookContent` repository (IDB) and `searchTextRepo`.

### `createLibraryPersistence(merged)`

The factory takes a `MergedReadDeps` (injected by the composition root from `BookRepository`) and returns the full `LibraryPersistence` implementation:

```typescript
async ingest(extraction, opts) {
  await bookContent.ingest(
    { bookId, manifest, resource, structure, ttsContentBatches, tableBatches },
    opts.mode,  // 'add' or 'overwrite'
  );
  // Search corpus — non-fatal failure
  try {
    await searchTextRepo.put({ bookId, extractionVersion, sections });
  } catch (e) {
    logger.warn('searchText write failed (corpus will rebuild lazily):', e);
  }
},
```

The search corpus write is intentionally non-fatal: if it fails the row is rebuildable on first search. The binary write (`bookContent.ingest`) is transactional and goes through the data layer which handles the WebKit IndexedDB constraints (Blob-to-ArrayBuffer before the transaction; reads hoisted out of readwrite transactions — inherited from the Phase 3 D5.3 work).

### `retargetExtraction(extraction, bookId)`

When adopting a ghost, replacing an existing book, or restoring a synced-book download, the extractor produces a fresh UUID but the book must be stored under the existing one. `retargetExtraction` does a consistent ID rewrite across every field:

- `extraction.bookId`
- `manifest.bookId`
- `resource.bookId`
- `structure.bookId` and each `spineItems[i].id` (prefix replace)
- Each `sections[i].bookId` and `sections[i].id`
- Each `ttsContentBatches[i].bookId` and `ttsContentBatches[i].id`
- Each `tableBatches[i].bookId` and `tableBatches[i].id`
- `inventory.bookId`, `progress.bookId`, `overrides.bookId`

This absorbs the former `BookImportService.importBookWithId` id-rewrite (ledger row 10).

---

## ZIP Expansion

[src/domains/library/import/zip.ts](../../src/domains/library/import/zip.ts) uses JSZip to expand a ZIP archive into a list of `File` objects for EPUBs found within:

- Uses `FileReader.onprogress` to emit byte-level progress when a callback is provided.
- Iterates `validEntries` (non-directory `.epub` entries) in chunks of 5, calling `zipEntry.async('blob')` per entry and yielding to the main thread between chunks (`setTimeout(resolve, 0)`).
- Nested paths are flattened to basenames; downstream duplicate detection catches any basename collisions.
- Abort signal checks between chunks via `CancellationError`.

---

## Metadata Sanitization

[src/domains/library/import/metadata.ts](../../src/domains/library/import/metadata.ts) provides `getSanitizedBookMetadata`, moved verbatim from `src/lib/ingestion.ts` (previously from `src/db/validators.ts`). It applies DOMPurify-backed sanitization to raw OPF metadata:

| Field | Max length | Sanitization |
|---|---|---|
| `title` | 500 characters | DOMPurify strip + trim |
| `author` | 255 characters | DOMPurify strip + trim |
| `description` | 2000 characters | DOMPurify strip + trim |

`getSanitizedBookMetadata` returns a `SanitizationResult | null`, logging any modifications. The sanitize-at-ingest boundary is respected: sanitization happens on the raw metadata before the `shared` object is assembled in `extractBook`, so the stored and synced values are always sanitized.

---

## The LibraryService and Its Invariants

[src/domains/library/LibraryService.ts](../../src/domains/library/LibraryService.ts) owns the non-import book lifecycle: `start` (inventory subscription), `hydrate`, `updateBook`, `remove`, `offload`, and `restore` routing. Its deps include one optional injected port beyond the four ledgered for Phase 7 — `purgeBookArtifact?(bookId)`, the app-layer cloud-cleanup hook described under [`remove`](#removebookid) below.

### `start()` — Delta Subscription (D16 Fix)

```typescript
start(): () => void {
  this.knownBookIds = new Set(Object.keys(this.deps.inventory.all()));
  const unsubscribe = this.deps.inventory.subscribe((books) => {
    const ids = Object.keys(books);
    const hasNew = ids.some((id) => !this.knownBookIds.has(id));
    this.knownBookIds = new Set(ids);
    if (hasNew) {
      void this.hydrate().catch((e) => logger.error('Delta hydration failed:', e));
    }
  });
  // ...
}
```

This replaces the `prevBookCountRef` heuristic that previously lived in `LibraryView.tsx` (debt D16). The service subscribes to inventory changes at boot and triggers hydration whenever a new book ID appears — independent of which route is mounted.

### `hydrate(forceBookIds?)`

Reads static metadata from IDB for every inventoried book and merges it into the projection:

1. **Snapshot offloaded set** before any async work (captures the pre-read state for the concurrent-restore detection in step 5).
2. **Bulk fetch**: prefers `persistence.getBookMetadataBulk(bookIds)` if available (one IDB transaction for all keys); falls back to `Promise.all(bookIds.map(id => getBookMetadata(id)))`.
3. **Per-key merge (I-1)**: for each manifest, skip if `staticIds.has(manifest.id)` and the ID is not in `forceBookIds`. This preserves writes that arrived concurrently (e.g. an import that completed during the DB read).
4. **Never-resurrect check (I-2)**: skip if `!inventory.get(manifest.id)` — a book concurrently removed from the Yjs store is not re-added to the projection.
5. **Offloaded status**: prefers `persistence.getAvailableResourceIds()` (a Set of IDs with a local binary); falls back to `persistence.getOffloadedStatus(bookIds)`. Applies per-key (I-5): a concurrently cleared offloaded flag (restore was concurrently completed) is detected by comparing `offloadedBefore.has(id) && !current.has(id)` — if so, the stale "offloaded" result from the DB is not re-applied.

### The Five Invariants

The invariant suite is in [src/domains/library/LibraryService.invariants.test.ts](../../src/domains/library/LibraryService.invariants.test.ts), which was written at the Phase 7 entry gate against a `LibraryWorkflows` adapter interface, then swapped to exercise the real `LibraryService`/`ImportOrchestrator` at the PR-L4 cutover with assertions unchanged.

| Invariant | What it prevents | Where enforced |
|---|---|---|
| **I-1** hydrate is a per-key merge | Overwriting concurrent additions during a slow DB read | `staticIds.has(id) && !force.has(id)` skip in `hydrate` |
| **I-2** hydration never resurrects | Re-adding a concurrently-removed book to the projection | `!inventory.get(manifest.id)` guard at write time |
| **I-3** restore re-validates existence | Resurrecting a zombie book if remove and restore race | `!inventory.get(bookId)` early return inside the mutex in `registerWithExistingId` |
| **I-4** failure paths restore captured prior state | Clearing the offloaded flag when a redundant offload fails | `wasAlreadyOffloaded` snapshot before optimistic write; conditional revert |
| **I-5** offloaded set updated per-key | Overwriting a concurrent restore with a stale DB snapshot | `offloadedBefore.has(id) && !current.has(id)` skip in `hydrate` |

The invariants were previously enforced by five ad-hoc regression tests (`useLibraryStore.race.test.ts`, `removeRace`, `restoreRace`, `offloadRevert`, `offloadedRace`). Those files were deleted at the PR-L4 cutover (plan/overhaul/prep/phase7-absorption-ledger.md rows 5–9); the invariant suite replaces them.

The suite also includes a **property-style test** that enumerates all sequentially-reachable terminal states for `hydrate ∥ remove` and `hydrate ∥ offload` with 16 seeded random latency profiles, verifying that every concurrent interleaving terminates in a state reachable by some sequential ordering.

### `remove(bookId)`

```typescript
async remove(bookId: string): Promise<void> {
  await this.deps.mutex.run(bookId, async () => {
    inventory.remove(bookId);         // Yjs
    projection.removeStatic(bookId);
    projection.removeOffloaded(bookId);
    // Drop THIS device's shared-embeddings HEAD doc — BEFORE deleteBook
    // destroys the manifest the adapter reads contentHash from.
    if (this.deps.purgeBookArtifact) {
      try {
        await this.deps.purgeBookArtifact(bookId);
      } catch (err) {
        logger.warn('Best-effort cloud-artifact purge failed; deleting locally anyway:', err);
      }
    }
    await persistence.deleteBook(bookId);  // IDB
  });
  // On failure: setError + re-hydrate
}
```

Runs under the book's mutex, so an in-flight restore or import for the same ID is guaranteed to complete before the delete starts. On failure it re-hydrates to restore the projection to a consistent state.

#### The Cloud-Artifact Purge Port

The optional `purgeBookArtifact(bookId)` dependency drops this device's pointer into the shared AI-cache (the Artifact Lane — see [Domain: search](38-domain-search.md) for the embedding cache, and [Domain: sync](36-domain-sync.md) for the C3 backend surface). A book's expensive embedding blob is content-addressed and mirrored into the user's own BYO Cloud Storage, with a small Firestore HEAD doc (`embedCache/{key}`) per device pointing at it, so a book embedded once on one device is downloaded by the user's other devices instead of re-spending Gemini quota. When a book is removed locally, this device's HEAD doc is the only cloud record it owns for that book.

The call has three load-bearing properties, all enforced inside `remove`:

- **Ordering**: it MUST run **before** `persistence.deleteBook`. The adapter resolves `bookId → contentHash` by reading the `static_manifests` row, and `deleteBook` destroys that row in the same transaction — so once the local delete runs, the key material the cloud delete needs is gone.
- **Best-effort degrade**: a rejection is caught and logged (`logger.warn`) but **never** aborts the local delete. An orphaned HEAD doc is reclaimed later by the cloud TTL/quota sweeper; refusing to delete the book locally because a cloud round-trip failed would be the wrong trade.
- **HEAD-only delete**: the adapter deletes the HEAD doc **only**. It deliberately leaves the content-addressed blob in Cloud Storage, because a sibling device may still reference it — the same blob is shared across the device mesh. The blob is reclaimed by the sweeper once no device references it.

`purgeBookArtifact` is `undefined` when no cloud backend is wired; the guard makes the whole block a clean no-op in that case. Keeping it an injected port preserves the domain boundary: `LibraryService` carries no store, backend, or `contentHash`-key knowledge. The adapter that holds those edges lives in the composition root (see [The Composition Root](#the-composition-root)).

### `offload(bookId)` — Optimistic with I-4 Revert

```typescript
async offload(bookId: string): Promise<void> {
  await this.deps.mutex.run(bookId, async () => {
    const wasAlreadyOffloaded = projection.offloaded().has(bookId);
    projection.addOffloaded(bookId);  // optimistic
    try {
      await persistence.offloadBook(bookId);
    } catch (err) {
      projection.setError('Failed to offload book.');
      if (!wasAlreadyOffloaded) projection.removeOffloaded(bookId);  // I-4 revert
    }
  });
}
```

The `wasAlreadyOffloaded` snapshot is taken before the optimistic write. If the persistence call fails and the book was **not** already offloaded, the flag is reverted. If it was already offloaded (redundant call), the flag stays — the captured prior state was "offloaded", not "not offloaded".

### `restore(bookId, file)`

Delegates directly to `orchestrator.restore(bookId, file)`, which runs as a job in the `ImportOrchestrator` queue. This serialization via the queue (and the mutex inside the register step) is what implements I-3.

---

## Restore Flow

`ImportOrchestrator.restore(bookId, file)` branches on whether a local manifest exists:

```mermaid
sequenceDiagram
    participant UI as "ContentMissingDialog"
    participant Ctrl as "libraryController"
    participant Orch as "ImportOrchestrator"
    participant Persist as "LibraryPersistence"
    participant Mutex as "KeyedMutex"
    participant Inv as "InventoryPort"
    participant Proj as "LibraryProjectionPort"

    UI->>Ctrl: "restoreBook(bookId, file)"
    Ctrl->>Orch: "restore(bookId, file)"
    Note over Orch: "enqueue('restore', ...)"
    Orch->>Persist: "getManifest(bookId)"
    alt "manifest exists (local book)"
        Orch->>Orch: "verifyRestoreAcceptance()"
        Note over Orch: "contentHash match OR legacy tail match"
        Orch->>Persist: "restoreResource(bookId, file)"
        Orch->>Mutex: "run(bookId, registerStep)"
        Mutex->>Inv: "get(bookId) — I-3 zombie guard"
        Mutex->>Proj: "removeOffloaded(bookId)"
        Mutex->>Persist: "getBookMetadata(bookId)"
        Mutex->>Proj: "setStatic(bookId, fresh)"
    else "no manifest (synced book, first download)"
        Orch->>Orch: "extract(file, depth:'full')"
        Orch->>Orch: "registerWithExistingId(bookId, ..., 'restore')"
    end
    Orch-->>UI: "done"
```

**Restore acceptance** (`verifyRestoreAcceptance`):
1. If `manifest.contentHash` exists: compute SHA-256 of the supplied file and compare — exact match required.
2. Else (pre-P7 manifest, `manifest.fileHash` only): call `matchesLegacyFingerprint` (content tail suffix comparison). On success, lazily write `contentHash` back to the manifest.

**No-manifest path** (synced book never downloaded): runs a full `extract(file, depth: 'full')` and calls `registerWithExistingId(bookId, extraction, 'restore', file.name)`. The ghost/restore flavor of `registerWithExistingId` updates the reading-list entry's `bookId` FK if absent but does not overwrite `title`/`author`/`status`/`tags`/`rating` — those belong to the user's Yjs inventory.

---

## Book Lifecycle State Machine

```mermaid
stateDiagram-v2
    [*] --> Ghost : "Yjs sync from another device\n(no local binary)"
    [*] --> OnDevice : "importFile() succeeds"
    Ghost --> OnDevice : "restore() or importFile()\nadopts ghost UUID"
    OnDevice --> Offloaded : "offload() — deletes resource row"
    Offloaded --> OnDevice : "restore() — verifies and writes binary"
    OnDevice --> Reprocessing : "book.version < CURRENT_BOOK_VERSION"
    Reprocessing --> OnDevice : "reprocess() succeeds"
    Reprocessing --> OnDevice : "reprocess() fails — old rows retained"
    OnDevice --> [*] : "remove() — deletes IDB + Yjs inventory"
    Offloaded --> [*] : "remove() — deletes IDB metadata + Yjs inventory"
    Ghost --> [*] : "remove() — deletes Yjs inventory only"
```

A "ghost" book has a Yjs inventory entry (`useBookStore`) but no row in `staticMetadata` (checked via `projection.staticIds()`). The `ContentMissingDialog` is shown when the user tries to open a ghost or offloaded book. The offloaded state is tracked in `useLibraryStore.offloadedBookIds` (a `Set<string>`), which is authoritative for the current session and re-hydrated from IDB on startup and on inventory changes.

Each of the three `remove()` transitions also runs the [`purgeBookArtifact`](#the-cloud-artifact-purge-port) hook (when a cloud backend is wired) to drop this device's shared-embeddings HEAD doc before the local delete — the content-addressed blob is left for the cloud sweeper. `offload()` does **not** touch the cloud mirror: offload keeps the book in inventory (only the binary leaves), so its embeddings stay valid and may still serve a sibling device.

---

## The Re-Ingest Wave

[src/domains/library/reingest.ts](../../src/domains/library/reingest.ts) implements a background wave that upgrades legacy TTS extraction-version stamps.

### The Problem

Pre-P7 TTS sentence extraction used NFKD-normalized text before sentence segmentation. CFI offsets are computed against the rendered DOM text. For books with decomposable characters (é → e + combining accent, ﬁ → f + i ligature), NFKD normalization could cause CFI drift — TTS playback jumps to slightly wrong positions.

Three generations of rows exist:
- **v1 (implicit)**: NFKD-normalized segmentation; CFIs may have drifted for books with decomposable characters.
- **v2**: raw-text segmentation (correct offsets); baked ingest-time refinement.
- **v3 ("raw at rest")**: raw-text storage; playback re-refines tolerantly. v2 rows keep working under v3 playback.

### Detection and Dispatch

```typescript
export async function runReingestWave(deps: ReingestWaveDeps): Promise<ReingestWaveReport> {
  const versions = await deps.listVersions(); // bookId → min stamped version
  for (const [bookId, version] of versions) {
    if (version >= TTS_EXTRACTION_VERSION) continue;
    if (version <= 1) {
      // Fast path: is this v1 book NFKD-invariant?
      const rows = await deps.listRows(bookId);
      if (rowsAreNfkdInvariant(rows)) {
        await deps.restamp(bookId, 2);
        report.restamped.push(bookId);
        continue; // no re-extraction needed
      }
      drifted.push(bookId); // needs full re-extract
    } else {
      convergence.push(bookId); // v2 → v3 upgrade
    }
  }
  // Process drifted before convergence (user-visible fix first)
  for (const bookId of [...drifted, ...convergence]) {
    if (!(await deps.hasLocalBinary(bookId))) { report.skipped.push(bookId); continue; }
    await deps.reingest(bookId); // idle-priority job in the orchestrator
  }
}
```

### The NFKD Restamp Fast Path

`rowsAreNfkdInvariant(rows)` checks whether every sentence in every stored row satisfies `s.text === s.text.normalize('NFKD')`. If so, the v1 rows are byte-identical to what v2 extraction would produce (no decomposable characters were present, so no offset drift was possible). The function stamps them to v2 in-place with no re-extraction — purely a row scan, no EPUB open.

### The R4 Alignment Self-Check

To prevent a faulty re-extraction from replacing good rows with broken ones, `derivedContentSane` is called before persisting:

```typescript
export function derivedContentSane(
  oldRows: CacheTtsPreparationRow[],
  next: ChapterMapping,
): boolean {
  const oldSentences = oldRows.reduce((acc, r) => acc + r.sentences.length, 0);
  const newSentences = next.ttsContentBatches.reduce((acc, r) => acc + r.sentences.length, 0);
  if (oldSentences === 0) return true;
  if (newSentences === 0) return false;
  return newSentences >= oldSentences * 0.5; // collapse threshold
}
```

A re-extraction that produces fewer than 50% of the old sentence count is rejected: the old rows are retained and the book is marked `failed` in the wave report. The threshold is generous (raw-at-rest v3 may legitimately segment differently than refined v1/v2), but it rejects catastrophic loss.

### Resumability

The per-book extraction version stamp IS the durable resume marker. A killed wave (app close, crash, shutdown) continues where it stopped on the next boot: books that reached the current `TTS_EXTRACTION_VERSION` are skipped, books still below it are retried.

Offloaded and ghost books are skipped (`hasLocalBinary(bookId)` returns false); they heal automatically when the binary is restored or imported.

---

## The Projection Store

[src/store/useLibraryStore.ts](../../src/store/useLibraryStore.ts) is the UI projection for the library domain — purely transient, local state that components render. It was reduced from an 841-line workflow store to a focused projection layer in Phase 7 §D.

```typescript
interface LibraryState {
  staticMetadata: Record<string, BookMetadata>;  // title/author/cover — from IDB
  offloadedBookIds: Set<string>;                 // per-key add/remove only (I-5)
  isHydrating: boolean;
  hasHydrated: boolean;
  isLoading: boolean;
  isImporting: boolean;
  importProgress: number;          // 0–100, per active job
  importStatus: string;
  uploadProgress: number;          // ZIP expansion progress
  uploadStatus: string;
  batchImportSummary: BatchImportSummary | null;
  error: string | null;
  // ... projection primitive actions
}
```

The I-5 discipline is **structural**: the store exposes `markOffloaded(id)` and `unmarkOffloaded(id)` per-key actions but no `setOffloadedBookIds(Set)` wholesale setter. A port implementation cannot express wholesale replacement.

Components read from this store but never call its actions directly — all mutations flow through `libraryController` → domain services → projection port.

---

## UI Components

### LibraryView

[src/components/library/LibraryView.tsx](../../src/components/library/LibraryView.tsx) renders the library grid/list and coordinates dialogs. It holds no import logic of its own after Phase 7 — it calls `useImportController()` and routes user actions to the controller:

```typescript
const controller = useImportController();
// ...
// Drop handler:
await controller.importFiles(droppedFiles);
// Delete:
await controller.removeBook(book.id);
// Offload:
await controller.offloadBook(book.id);
// Restore:
await controller.restoreBook(book.id, file);
```

Books are rendered via `useAllBooks()` (from `@store/libraryViewStore`) which performs the 5-store merge (inventory + static metadata + offload set + progress + reading-list).

### ReprocessingInterstitial

[src/components/library/ReprocessingInterstitial.tsx](../../src/components/library/ReprocessingInterstitial.tsx) shows a blocking overlay when a book's schema version is below `CURRENT_BOOK_VERSION`. It calls `libraryController.reprocessBook(bookId)`, which routes through the `ImportOrchestrator` queue under the book's mutex — making concurrent reprocess runs (debt D6) impossible by construction, without needing any additional in-flight guard in the component.

### ContentMissingDialog

[src/components/library/ContentMissingDialog.tsx](../../src/components/library/ContentMissingDialog.tsx) handles both local file restore (hidden `<input type="file">`) and Google Drive restore. The Drive path calls `getDriveLibrarySync().importFile(driveFileId, name, { overwrite: true }, { interactive: true })` directly via the Google domain, which routes into the orchestrator. The local path calls `onRestore(file)` — a prop supplied by `LibraryView` that calls `controller.restoreBook(bookId, file)`.

The dialog probes the Drive file index on open (`findFile(book.title, book.filename)`) to show a "Restore from Cloud" button when a matching file exists, including offline Drive-disconnected reconnect handling.

### OffloadBookDialog and DeleteBookDialog

Both follow the same pattern: receive the book as a prop, call the relevant controller method, show a spinner, and close on success. They rely on the controller's error projection (`useLibraryStore.error`) and toast store for failure feedback.

---

## Ports Reference

[src/domains/library/ports.ts](../../src/domains/library/ports.ts) defines the core injected-port surface (the last row below is the one optional port that lives on `LibraryServiceDeps` in `LibraryService.ts` rather than in `ports.ts`):

| Port | Interface | Backed by |
|---|---|---|
| `InventoryPort` | `all / get / upsert / upsertMany / update / remove / subscribe` | `useBookStore` (Yjs) |
| `ReadingListPort` | `get / upsert / update` | `useReadingListStore` (Yjs) |
| `LibraryProjectionPort` | per-key static/offloaded writes, progress, error | `useLibraryStore` |
| `LibraryPersistence` | ingest / delete / offload / restore / manifest / hash / metadata / reprocess | `bookContent` repo + `searchTextRepo` |
| `ExtractionOptionsProvider` | `() => ExtractionOptions` | `() => useTTSSettingsStore.getState()` |
| `purgeBookArtifact` (optional, on `LibraryServiceDeps`) | `(bookId) => Promise<void>` — best-effort cloud HEAD-doc drop on remove | `peekSyncOrchestrator` + `bookContent.getManifest` + `useGenAIStore` (the composition-root adapter) |

The `LibraryPersistence` interface deliberately omits `getBookIdByFilename` from the bulk-read group because it is synchronous (IDB index kept in memory by the repository), while the rest are async. The optional methods (`getBookMetadataBulk`, `getAvailableResourceIds`) allow the persistence implementation to provide more efficient paths when available, with the service falling back gracefully if absent.

`BatchImportSummary` is also defined here for symmetry, even though it is an output type rather than a port:

```typescript
export interface BatchImportSummary {
  imported: number;
  skipped: string[];         // filenames
  failed: { filename: string; reason: string }[];
}
```

---

## Domain Boundary and Coupling Rules

The domain must never import from `src/store`, `src/app`, or `src/components`. The only direction permitted is:

```
src/components → src/app → src/domains → src/data / src/lib (pure)
```

The composition root (`createLibrary.ts`) is the one seam where store references are converted into port implementations. This is enforced by a depcruise rule (`domains-no-store`) that exits non-zero at CI time.

The `ExtractionOptionsProvider` lambda (captured per job in `extractionOptions: () => (...)`) is how TTS settings reach the extraction pipeline without the pipeline importing `useTTSSettingsStore`. The options are snapshotted at the moment each job starts executing, not at enqueue time.

---

## Testing Coverage

| File | What it covers |
|---|---|
| [LibraryService.invariants.test.ts](../../src/domains/library/LibraryService.invariants.test.ts) | I-1..I-5 property and regression proofs; property test with 16 seeds; `remove()` cloud-artifact purge (contentHash resolved BEFORE `deleteBook`, rejection swallowed, no-port no-op) |
| [importFlows.characterization.test.ts](../../src/domains/library/importFlows.characterization.test.ts) | Full import pipeline characterization: single, batch, ghost, replace, restore, ZIP; reading-list entry creation |
| [reingest.test.ts](../../src/domains/library/reingest.test.ts) | NFKD restamp fast path; R4 self-check; idle skipping; no-binary skip |
| [mutex.test.ts](../../src/domains/library/mutex.test.ts) | FIFO order; cross-key concurrency; failure isolation; GC |
| [import/extract.test.ts](../../src/domains/library/import/extract.test.ts) | Identity functions; ZIP signature validation |
| [import/identity.test.ts](../../src/domains/library/import/identity.test.ts) | Legacy fingerprint tail matching; SHA-256 hash stability |
| [import/persist.test.ts](../../src/domains/library/import/persist.test.ts) | ID rewrite consistency in `retargetExtraction` |

Test infrastructure uses `makeTestLibrary`, `makeLibraryPersistenceDouble`, `makeFullExtraction`, `makeBookMetadata`, and `makeInventoryItem` from `@test/harness`, allowing tests to exercise the real `LibraryService` and `ImportOrchestrator` with an in-memory persistence double.

---

## Cross-Cutting Concerns

### StorageFullError

The orchestrator catches `StorageFullError` specially in `runImport`:

```typescript
const message =
  error instanceof StorageFullError
    ? 'Device storage full. Please delete some books.'
    : 'Failed to import book.';
```

`StorageFullError` is thrown by `bookContent.ingest` when the IDB quota is exceeded on the persistence write.

### CancellationError

`extractBook` accepts an `AbortSignal` and calls `throwIfAborted(signal)` between chapters during the offscreen render loop. `extractEpubsFromZip` also checks the signal between entry chunks. Cancellation surfaces as `CancellationError` (from `@lib/cancellable-task-runner`). The orchestrator does not currently wire `AbortSignal` through to jobs, but the seam is in place for future cancellation support.

### WebKit IDB Discipline

All Blob-to-ArrayBuffer conversions for binary data happen before any IDB readwrite transaction opens. Reads are never issued inside a readwrite transaction. This discipline was established in Phase 3 D5.3 and is maintained by the data layer (`bookContent.ingest`, `bookContent.replaceDerivedContent`) — the library domain adds no transaction logic of its own.

### Search Corpus

Every `ingest` and `reprocess` call writes a `BookSearchText` row to `searchTextRepo`:

```typescript
{ bookId, extractionVersion: TTS_EXTRACTION_VERSION, sections: SearchTextSection[] }
```

Each `SearchTextSection` is `{ href, title, text }` where `text` is the chapter's full plain-text content. This is the persisted corpus for full-text search. Failures are non-fatal (the row rebuilds on first search). See [Domain: search](38-domain-search.md) for how the corpus is queried.

---

## Key Invariants Summary

1. **One pipeline**: `extractBook` is the only extraction path. Reprocess, restore, ghost-adopt, and re-ingest all invoke the same `extractPreamble` + `mapChapters` combination.
2. **One entry point**: `ImportOrchestrator` is the only entity that writes new book content to IDB. Components call the controller; the controller calls the orchestrator.
3. **One inventory producer**: `extraction.inventory` (built inside `extractBook`) is the authoritative source for new `UserInventoryItem` objects. Registration stages consume it; they do not re-derive it.
4. **Per-key serialization**: every mutation on a given book ID runs inside `mutex.run(bookId, fn)`, shared between the orchestrator and the service.
5. **Never resurrect**: `registerWithExistingId` and `hydrate` both re-validate `inventory.get(bookId)` inside the mutex before writing to the projection.
6. **Per-key offloaded deltas**: `LibraryProjectionPort` has no wholesale setter; the `I-5` discipline is structural.
7. **Captured prior state on failure**: offload reverts to the snapshot taken before the optimistic write, not an assumed "not offloaded" default.
