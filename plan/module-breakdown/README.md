# Module breakdown proposals

**Status: DRAFT. Nothing here has been executed.** These are plans for
splitting Versicle's largest modules into smaller ones with clear owners,
written so that each step can be picked up later as its own PR. Line counts
and cut points date from when each proposal was drafted; re-measure before
starting a step. Every proposal ends with questions or unverified points to
settle first.

Every step must respect the program rules in
[`plan/overhaul/README.md`](../overhaul/README.md) §4: tests move with their
source, ratchets never regress, and persisted formats do not change.

| Proposal | Covers | Largest offenders |
|---|---|---|
| [`tts.md`](tts.md) | `src/lib/tts` | `PlaybackController.ts` (1,834), `engineParityScenarios.ts` (1,010), `noteTail.ts` (934) |
| [`epub.md`](epub.md) | `src/lib/epub`, `src/lib/ingestion` | `coverResolver.ts` (1,205), `sentence-extraction.ts` (928), `packageMetadata.ts` (885) |
| [`components.md`](components.md) | `src/components` | `LexiconManager.tsx` (1,074), `GenAISettingsTab.tsx` (1,072), `SyncSettingsTab.tsx` (1,010), `LibraryView.tsx` (1,008) |
| [`app.md`](app.md) | `src/app`, `src/hooks` | `useReaderController.ts` (1,086), `registryDocs.ts` (961), `useGlobalSearch.ts` (932) |
| [`domains.md`](domains.md) | `src/domains` | `polyphonic.ts` (1,972), `EpubJsEngine.ts` (936), `SyncOrchestrator.ts` (842) |
| [`core.md`](core.md) | `src/data`, `src/store`, `src/kernel`, `src/lib` top level | `bookContent.ts` (1,005), `BackupService.ts` (788), `useReadingStateStore.ts` (688) |

## Recommended first ten steps

Low-risk, high-value moves first; the entangled transport and storage code
follows once the pattern is proven. Step numbers refer to the sequence table
in each proposal.

1. **domains 1**, `polyphonic` data/rules split: the biggest file, pure, one importer.
2. **tts 1**, `noteTail` split: pure, two importers, strong tests.
3. **app 1**, React-free helpers out of `useGlobalSearch`: makes ranking logic unit-testable.
4. **core 1**, `libraryViewStore` join logic out: nothing persisted, no importer edits.
5. **epub 1**, delete `lib/ingestion.ts`: tiny, removes an upward import edge.
6. **app 2**, split `registryDocs.ts`: a zero-diff `docs:generate` proves it.
7. **epub 2**, extract `zip/zipReader.ts`: a clean seam with no heuristics.
8. **domains 2**, `epubTheming` into `theming/`: its tests are already split along the seam.
9. **core 2**, split `repos/bookContent.ts`: high value, but transaction scopes need care.
10. **tts 5**, extract `QueuePersistence` from `PlaybackController`: the first cut into the largest engine file.

Leave directory reshuffles and mechanical mass renames for a quiet tree: they
conflict with everything in flight.
