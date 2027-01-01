# Type Definitions

This directory is the L0 types layer: global TypeScript type definitions and
interfaces used throughout the application.

**Layering rule (enforced by the `types-imports-nothing` dependency-cruiser
rule, baseline 0):** modules in `src/types/` import nothing internal except
other `src/types/` modules, and that import graph stays acyclic.

## Files

The former god type hub `db.ts` was dissolved by domain in the Phase 1a type
split (plan/overhaul/README.md §Roadmap P1):

*   **`book.ts`**: Static (immutable, file-derived) book rows —
    `StaticBookManifest`, `StaticResource`, `StaticStructure`,
    `NavigationItem`, `PerceptualPalette` — plus the legacy v17 rows
    (`Book`, `BookSource`, `BookState`, the `BookMetadata` composite),
    `SectionMetadata`, and section-level AI analysis (`ContentAnalysis`,
    `TableAdaptation`).
*   **`user-data.ts`**: Mutable user-authored rows (synced via Yjs) —
    `UserInventoryItem`, `UserProgress`, `UserAnnotation`, `UserOverrides`,
    `UserJourneyStep`, `UserAiInference` — plus `Annotation`, `LexiconRule`,
    reading history/sessions, and `ReadingListEntry`.
*   **`tts.ts`**: Canonical home of `TTSQueueItem` and `Timepoint`
    (`Timepoint` is re-exported by `lib/tts/providers/types.ts` for its
    existing consumers), plus the
    persisted `TTSState`/`TTSPosition`/`TTSContent` rows.
*   **`cache.ts`**: Transient, disposable cache rows — `CacheRenderMetrics`,
    `CacheAudioBlob`, `CacheSessionState`, `CacheTtsPreparation`,
    `CitationMarker`, `TableImage`, `BookLocations`.
*   **`flight-recorder.ts`**: TTS diagnostics — `FlightEvent`,
    `FlightEventSource`, `FlightSnapshot`.
*   **`sync.ts`**: Sync wire/recovery shapes — `SyncManifest`,
    `SyncCheckpoint`, `SyncLogEntry`.
*   `db.ts` (the Phase 1a re-export shim over the six modules above) met
    its named deletion deadline in Phase 9 and is GONE — import from the
    owning domain module (`scripts/codemod-types-db.mjs` was the migration).
*   **`content-analysis.ts`**: Content-analysis status/result primitives
    (`AnalysisStatus`, `ContentTypeResult`).
*   **`errors.ts`**: The application error taxonomy.
*   **`device.ts`**, **`search.ts`**, **`workspace.ts`**: Device identity,
    search, and sync-workspace types.
*   **`tts-content.ts`**: TTS content-preparation consumption types
    (`SentenceNode`, …) shared between the ingestion-side sentence extractor
    (`src/lib/ingestion/sentence-extraction.ts`) and the TTS engine, so the
    engine never type-imports the extractor.
*   **`epubjs-epubcfi.d.ts`**: Maps the default export of the
    `epubjs/src/epubcfi` submodule to the barrel's `EpubCFI` type (the CFI
    class is imported from the submodule so DOM-heavy Book/Rendition code
    stays out of the TTS engine worker).
*   **`opencc-js.d.ts`**: Minimal ambient types for `opencc-js` (the package
    ships none) — only the converter factory Versicle uses.
*   **`vendor.d.ts`**: The one place vendor-prefixed / nonstandard platform
    globals are typed (e.g. `window.webkitAudioContext`). Append-only; each
    entry names its consumer.
*   **`assets.d.ts`**: Module declarations for imported asset files
    (`*.ogg`).
