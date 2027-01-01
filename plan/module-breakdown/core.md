# Module breakdown proposal — core (`src/data`, `src/store`, `src/kernel`, `src/lib` top level)

Status: PROPOSAL ONLY — nothing here is implemented. Drafted from a read-only
measurement pass; line numbers are as of the drafting commit and will drift.
Every step below is a pure move/split: no behaviour change, no persisted-format
change, no ratchet movement in the bad direction.

## 1. Measurements (non-test source lines, `wc -l`)

| Root | Total | Files over ~400 lines |
|---|---|---|
| `src/data` | 6424 | `repos/bookContent.ts` 1005, `schema.ts` 647, `repos/embeddings.ts` 588, `repos/audioCache.ts` 477, `rows/cache.ts` 469 |
| `src/store` | 5501 | `useReadingStateStore.ts` 688, `useGenAIStore.ts` 645, `libraryViewStore.ts` 600 (`registry.ts` 386 is just under) |
| `src/kernel` | 3687 | `quota/QuotaGovernor.ts` 483 (`cfi/merge.ts` 379, `locale/messages.ts` 363 just under) |
| `src/lib/*.ts` (loose) | ~4300 source | `BackupService.ts` 788, `search-engine.ts` 584, `cover-palette.ts` 510 |

Importer fan-in of the loose `src/lib` files (who would be touched by a move):

| File | Importers (non-test) |
|---|---|
| `lib/logger.ts` | ~170 files across every root, including `src/data` (14) and `src/store` (3) |
| `lib/utils.ts` (`cn`, `isRtlLanguage`, `formatToastBookTitle`, `textWithoutRuby`) | ~55, of which 19 in `components/ui` |
| `lib/export.ts` | app/settings 3, app/sync 1, components 6, `lib/BackupService.ts`, `lib/export-notes.ts`, `lib/exportGzipped.ts` |
| `lib/search-engine.ts` | `domains/search` 4, app 3, components/reader 1, `workers/search.worker.ts` |
| `lib/csv.ts` | app/settings 2, components 5 |
| `lib/BackupService.ts` | app/settings 2, components/settings 2 |
| `lib/MaintenanceService.ts` | app/boot 1, app/settings 2 |

Boundary rules that constrain every move (`.dependency-cruiser.cjs`):
`kernel-imports-nothing` (kernel may import only kernel/types), `lib-not-to-store`
(warn, baselined), `lib-not-to-components` (error), `data-no-upward` (error;
data may not import store/hooks/components/layouts/app/`lib/sync`),
`domains-no-store` (error, one carve-out for `store/yjs-provider.ts`),
`ui-imports-kernel-only`, `worker-no-state-typegraph`. Docs are generated from
`src/app/docs/registryDocs.ts` — it describes `lib` as "legacy-geography
keepers … app services (Backup, Maintenance, ingestion, sanitizer)"
(`registryDocs.ts:60`) and pins contract homes by path (`:178-211`), so any
move of a pinned path needs a registry edit plus `npm run docs:generate`.

## 2. `src/data`

### 2.1 `repos/bookContent.ts` (1005 lines) — split by responsibility

One class currently owns five concerns. Methods and where they go:

| New file (`src/data/repos/bookContent/`) | Moves | From |
|---|---|---|
| `types.ts` | `ManifestBundle`, `BookIndexEntry`, `BookIngestData`, `TableLocation` | `:54-110` |
| `read.ts` | `getBookIndexBulk`, `getManifestBundle`, `getCoverBlob`, `getManifest`, `listManifests`, `getBookFile`, `getSections`, `getBookStructure`, `getOffloadedStatus`, `getAvailableResourceIds` | `:135-387` |
| `derived.ts` | `getLocations`, `listLocations`, `listTableLocations`, `getTableImages`, `getTTSPreparation`, `saveLocations`, `saveTTSPreparation`, `replaceDerivedContent`, `updateToc` | `:388-540`, `:638-704`, `:777-801` |
| `lifecycle.ts` | `ingest`, `deleteBook`, `offloadBook`, `restoreResource` | `:541-637`, `:705-776` |
| `bulk.ts` | `putManifests`, `putLocations`, `scanOrphans` (backup-restore / maintenance entry points) | `:802-1005` |
| `index.ts` | composes the functions back into the exported repo object; re-exports types | — |

Keep the public import path stable: `repos/bookContent.ts` becomes
`repos/bookContent/index.ts`, so `@data/repos/bookContent` still resolves and
zero importers change. Implementation shape: free functions taking the db
handle, assembled into the same singleton — the class has no instance state
worth preserving (verify before starting; if it holds caches, keep them in
`index.ts`).

Tests: the co-located `bookContent.test.ts` moves to
`repos/bookContent/bookContent.test.ts` in the SAME PR and stays one suite
(rule 1 — no per-file test fan-out is required; split it only along the new
file seams, never per bug).

Risk: `ingest` / `deleteBook` are multi-store transactions. The split must not
change transaction scope or store lists — review by diffing the `transaction([...])`
store arrays before/after.

### 2.2 `schema.ts` (647 lines) — separate the shape from the history

| New file | Moves | From |
|---|---|---|
| `schema.ts` (stays) | `DB_NAME`, `DB_VERSION`, `EpubLibraryDB`, `IdbMigration` | `:73-274` |
| `migrations/legacyRecovery.ts` | `LEGACY_RECOVERY_SIZE_CAP_BYTES`, `serializeLegacyRow`, recovery helpers | `:275-362` |
| `migrations/steps.ts` | `deleteDeprecatedStores`, `migrateToV26` … `migrateToV32`, `MIGRATIONS` | `:363-539` |
| `migrations/upgrade.ts` | `ensureBaselineStores`, `upgradeSchema` | `:540-647` |

`schema.ts` re-exports `MIGRATIONS` and `upgradeSchema` so `connection.ts` and
`migrations.test.ts` keep compiling. HIGHEST-RISK file in this plan: it is the
user-data format. Rules for the PR: byte-identical function bodies (move-only
diff, check with `git diff --color-moved=zebra`), no edits to released steps
(AGENTS.md "IndexedDB schema changes"), `migrations.test.ts` captured-fixture
upgrades must pass unchanged, and AGENTS.md's generated sentence naming
`src/data/schema.ts` as the registry home must still be true (it is — the
constant and the registry re-export stay there).

### 2.3 `repos/embeddings.ts` (588) and `repos/audioCache.ts` (477) — extract the eviction policy

Both repos embed a byte-budget LRU eviction engine next to CRUD
(`EMBEDDING_CACHE_BUDGET_BYTES` `embeddings.ts:87`, `rowBytes` `:124`, everything
after `delete` `:331-586`; `AUDIO_CACHE_BUDGET_BYTES` `audioCache.ts:75`,
`EVICTION_PUT_INTERVAL` `:87`, `backfillSizesOnce` `:240`, `runEviction` `:385`).

- `repos/embeddings.ts` keeps CRUD + job subscription (`:171-331`);
  `repos/embeddingsEviction.ts` takes sizing + eviction.
- `repos/audioCache.ts` keeps segment CRUD (`:133-239`);
  `repos/audioCacheEviction.ts` takes backfill + eviction.
- Do NOT unify the two engines in the same PR. A shared
  `repos/byteBudgetEviction.ts` is a follow-up only if the two policies prove
  identical after extraction; persisted size-bookkeeping rows must keep their
  keys and shapes.

### 2.4 `rows/cache.ts` (469) — one file per cache family

Split into `rows/cache/{render,audio,ttsPrep,search,embeddings,drivePreview,bookIndex}.ts`
with `rows/cache.ts` → `rows/cache/index.ts` barrel. Groupings:
render metrics + locations (`:24-43`), audio blob + session state (`:44-103`),
tts preparation + table images (`:104-159`), search text (`:160-190`),
embeddings + embed jobs + query embeddings (`:191-351`), drive preview
(`:352-402`), book index + `toBookIndexRow` (`:403-456`). The
`_rowTypeDriftGuard` (`:457`) stays in the barrel so it still sees every row
type. Watch the `/*#__PURE__*/` IIFE wrappers — they exist for tree-shaking
and `npm run check:worker-chunk`; keep them verbatim and re-run that check.

### 2.5 Not worth splitting
`repos/drivePreviews.ts` (352), `wipe.ts` (311), `repos/playbackCache.ts` (311):
single responsibility each; leave.

## 3. `src/store`

### 3.1 `useReadingStateStore.ts` (688)

| New file (`src/store/readingState/`) | Moves | From |
|---|---|---|
| `progress.ts` | `sameCfiRanges`, `isValidProgress`, `getMostRecentProgress` (pure) | `:51`, `:242-272` |
| `readingListSync.ts` | `syncReadingListEntry` | `:81-241` |
| `store.ts` | `PROGRESS_STORE_DEF`, `useReadingStateStore` | `:273-610` |
| `selectors.ts` | `useBookProgress`, `useBookPercentage`, `useCurrentDevicePercentage` | `:611-688` |

`src/store/useReadingStateStore.ts` stays as a thin re-export so the store
registry (`registry.ts`) and the ~dozens of `@store/useReadingStateStore`
importers do not churn. PERSISTED-FORMAT RISK: `PROGRESS_STORE_DEF` is a
`SyncedStoreDef<'progress'>` — its Yjs map name and key layout are the synced
wire format. Move it verbatim; the store README is generated from
`registry.ts`, so run `npm run docs:generate` and expect no diff.

### 3.2 `useGenAIStore.ts` (645)

- `genai/types.ts`: `ReferenceDetectionStrategy` and the state/action
  interfaces (`:1-205`).
- `genai/quotaDefaults.ts`: `DEFAULT_QUOTA_LIMITS` (`:206-366`) — a 160-line
  data table. It is pure data shaped as kernel `QuotaLimits`; leave it in
  store (kernel must not learn model names).
- `genai/persistence.ts`: `sameLimits`, `sameSlice`, `createGenAIStorage`
  (`:367-401`).
- `useGenAIStore.ts` keeps `create<GenAIState>()` (`:402-645`) and re-exports.

Risk: `createGenAIStorage` defines the persisted slice and its storage key —
unchanged key, unchanged `partialize`, unchanged version.

### 3.3 `libraryViewStore.ts` (600)

- `libraryView/joinKeys.ts`: `joinKeysOf`, `matchKeyOf`, `workKeyOf`,
  `readingListIndex`, `findReadingListEntry`, `resolveProgress` (`:59-194`) —
  pure, independently testable.
- `libraryView/recompute.ts`: `caches`, `recomputeLibraryView`,
  `flushLibraryView`, `scheduleLibraryView`, `ensureLibraryViewStarted`,
  `getLibraryViewBooks`, `subscribeToLibraryView` (`:195-426`).
- `libraryViewStore.ts`: `LibraryBook`, `BookChrome`, the hooks (`:427-600`).

Nothing is persisted here (derived view). Risk is performance only: the
`WeakMap` join-key cache (`:90`) and the microtask coalescing (`:367-384`) must
remain module singletons — one module each, not duplicated by a barrel.

### 3.4 Directory shape
`src/store` is flat (21 stores + `registry.ts`, `yjs-provider.ts`,
`compassMachine.ts`). Do NOT reorganise the flat layout wholesale: the
`domains-no-store` carve-out is a literal path regex
(`^src/store/yjs-provider\.ts$`) and the README is generated from
`registry.ts`. Only the three subdirectories above are proposed, each behind a
re-export at the old path.

## 4. `src/kernel`

Kernel is already well-factored by subdirectory (`cfi/`, `locale/`, `net/`,
`quota/`, `diagnostics/`). Only one file crosses the threshold.

### 4.1 `quota/QuotaGovernor.ts` (483)
- `quota/types.ts`: `Lane`, `QuotaLimits`, `QuotaLimitsProvider`,
  `NowProvider`, `DailyUsage`, `QuotaStore`, `LaneUsage` (`:66-155`).
- `quota/store.ts`: `setQuotaStore` and the module-level store handle
  (`:156-185`).
- `QuotaGovernor.ts`: `effectiveTpm` + the class (`:186-483`).

Low value on its own (~120 lines moved); do it only when the file is next
touched. `DailyUsage` is persisted through `data/repos/quotaCounter.ts` — a
type move, no shape change.

### 4.2 Optional, lower priority
- `locale/messages.ts` (363): a message catalogue; splitting by feature area
  only pays off if it keeps growing. Defer.
- `cfi/merge.ts` (379) / `cfi/group.ts` (297): cohesive algorithms. Leave.

### 4.3 What should move INTO kernel
`lib/logger.ts` (124 lines, ~170 importers, imported by `src/data` and
`src/store`) is the most-imported module in the tree and is a leaf utility
living in the "legacy geography" root. Proposed home:
`src/kernel/diagnostics/logger.ts`, next to `ringRecorder.ts`. Preconditions:
confirm it imports nothing outside kernel/types (`kernel-imports-nothing`),
and check `ui-imports-kernel-only` — the move likely REMOVES baselined
violations for `components/ui` and is a ratchet win. Mechanically large
(~170 import rewrites, `node scripts/codemod-aliases.mjs`-style), so it is its
own PR, done when the tree is quiet.

## 5. `src/lib` top level — the grab bag

Proposed homes. "Domain" targets assume the existing `src/domains/<name>/`
layout; a file may only move into a domain if it does not import `@store/*`
(`domains-no-store` is at error) — check each before moving.

| File(s) | Lines | Proposed home | Notes |
|---|---|---|---|
| `logger.ts` | 124 | `src/kernel/diagnostics/logger.ts` | §4.3 |
| `utils.ts` | 54 | split: `cn` → `src/components/ui/cn.ts` (19 of its importers are `components/ui`); `isRtlLanguage` → `src/kernel/locale/`; `formatToastBookTitle` → `src/domains/library/`; `textWithoutRuby` → `src/domains/reader/` | four unrelated functions in one file (`utils.ts:10,21,32,46`) |
| `language-utils.ts` | 62 | `src/kernel/locale/` | if dependency-free |
| `search-engine.ts` + `.test.ts` + `.fuzz.test.ts` | 584 | `src/domains/search/engine/` | already imported by 4 `domains/search` files and `workers/search.worker.ts`; split below |
| `BackupService.ts` + 2 tests | 788 | `src/domains/backup/` (new) | split below |
| `export.ts`, `exportGzipped.ts`, `export-notes.ts`, `gzip.ts`, `csv.ts` (+ tests) | ~530 | `src/domains/backup/export/` for file delivery (`exportFile`, `isExportCancelled`, `NATIVE_WRITE_CHUNK_BYTES`, gzip); `csv.ts` → `src/domains/library/readingListCsv.ts`; `export-notes.ts` → the annotations/notes domain | `csv.ts` exports only reading-list functions (`csv.ts:92,163`) — the name hides that |
| `MaintenanceService.ts` + test | 197 | `src/domains/library/maintenance/` or `src/app/maintenance/` | callers are all `app/boot` + `app/settings`; pick `app/` if it needs stores |
| `cover-palette.ts` + test | 510 | `src/domains/library/cover/` | split below |
| `entity-resolution.ts` + test | 298 | the domain of its single consumer (check importers first) | |
| `sanitizer.ts` + test | 248 | `src/domains/reader/` or `src/kernel/` if pure DOM-string logic | security-sensitive; move-only |
| `serviceWorkerUtils.ts`, `chunkReload.ts`, `persistStorage.ts` (+ tests) | ~340 | `src/app/update/` / `src/app/boot/` | app-shell concerns, imported only from `app/` |
| `device-id.ts` + test | 75 | `src/domains/sync/` | |
| `cancellable-task-runner.ts`, `comlinkAppError.ts`, `json-diff.ts` (+ tests) | ~330 | `src/kernel/async/`, `src/kernel/errors/`, `src/kernel/` respectively if dependency-free; else stay | |
| `ingestion.test.ts`, `ingestion_images.test.ts`, `lookbehind.test.ts` | — | tests with no same-named source at `lib/` top level — they must be absorbed into the owning suite of whatever they exercise (rule 1 test-absorption ledger), not moved as orphans | |

### 5.1 `BackupService.ts` (788) → `src/domains/backup/`
- `manifest.ts`: `BackupManifestV2`, `BackupStaticManifestV3`,
  `BackupManifestV3`, `BackupManifest` (`:34-98`) plus the validation helpers
  in `:99-156`.
- `create.ts` / `restore.ts`: the two halves of the `BackupService` class
  (`:157-786`), cut at the export/import method boundary.
- `index.ts`: `backupService` singleton (`:787`).

PERSISTED/INTERCHANGE FORMAT: the V2 and V3 manifests are files on users'
disks. The manifest types move verbatim and
`BackupService.roundtrip.test.ts` is the gate. The 1023-line
`BackupService.test.ts` moves with the source and may be split into
`create.test.ts` / `restore.test.ts` only along that same seam.
Boundary check first: if `BackupService` reads stores directly it cannot enter
`src/domains` (`domains-no-store`); in that case the store reads become
injected parameters supplied by the `app/settings` callers — that is a
behaviour-preserving refactor but a separate, earlier PR.

### 5.2 `search-engine.ts` (584) → `src/domains/search/engine/`
- `excerpt.ts`: `getExcerpt`, `getExcerptMatchStart`, `isSplitPair`,
  `excerptWindow` (`:18-59`).
- `pattern.ts`: `escapeLiteral`, width/lookalike folding, `UNSPACED`,
  `INVISIBLE`, pinyin/`READING` tables (`:60-173`) — the query→RegExp compiler.
- `SearchEngine.ts`: the class (`:174-584`).

It runs inside `workers/search.worker.ts`: re-run `npm run check:worker-chunk`
and respect `worker-no-state-typegraph`. The fuzz suite moves alongside.

### 5.3 `cover-palette.ts` (510) → `src/domains/library/cover/`
- `colorMath.ts`: `unpackColorToRGB`, `rgbToXyz`, `xyzToLab`, `rgbToLab`,
  `deltaE`, `getChroma`, `rgbToL` (`:205-301`, `:450`) — pure, and a candidate
  for `src/kernel/color/` if `components/ui` needs it.
- `extract.ts`: `extractCoverPalette`, `extractPerceptualColors`
  (`:26-204`, `:302-449`).
- `textColor.ts`: `getOptimizedTextColor`, `isPaletteBright` (`:474-510`).

The packed-int palette is stored on manifest rows — `packColor` (`:26`) and
`unpackColorToRGB` are a persisted encoding; move verbatim.

### 5.4 After the moves
When the top level is empty of loose files, update `registryDocs.ts:60`
(the `lib` module-map description) and regenerate docs. Consider tightening
`lib-not-to-store` from warn to error once its baseline count reaches zero —
never before.

## 6. Cross-cutting mechanics (apply to every step)

1. Move source and its co-located tests in the same commit (`git mv`, so
   history follows). Fuzz/roundtrip/perf suffixed suites move with their source.
2. Leave a re-export at the old path only where fan-in is large (stores,
   `bookContent`, `rows/cache`); delete it in a follow-up once `npm run knip`
   would otherwise flag it — knip is a zero-findings gate, so a shim with no
   importers fails the build.
3. Cross-root imports use aliases (rule 6); no new alias is needed — every
   target root (`@kernel`, `@domains`, `@app`, `@components`, `@data`,
   `@store`) already exists in `tsconfig.app.json`, `vite.config.ts`,
   `vitest.config.ts`, `tsconfig.e2e.json`.
4. After any move: `npm run depcruise:check` (counts ≤ baseline; lower the
   baseline when a move removes violations), `npm run knip`,
   `npm run docs:generate`, `npm run coverage` (moving tests is the trigger),
   `npm run check:worker-chunk` for anything reachable from a worker.
5. `vi.mock` is lint-banned in engine/provider/data directories — a test that
   moves INTO such a directory must already use `src/test/harness/` doubles.

## 7. Sequence — independent PR-sized steps, ordered by value / risk

| # | Step | Value | Risk | Size |
|---|---|---|---|---|
| 1 | `libraryViewStore.ts` → `libraryView/{joinKeys,recompute}` (§3.3) | high (hot, bug-prone join logic becomes unit-testable) | low (nothing persisted) | S, ~600 lines moved, 0 importer edits |
| 2 | `repos/bookContent.ts` → `repos/bookContent/` (§2.1) | high (largest file in the core) | medium (transaction scopes) | M, ~1000 lines moved, 0 importer edits |
| 3 | `search-engine.ts` → `domains/search/engine/` (§5.2) | high (already a domains dependency pointing the wrong way) | low-medium (worker chunk) | M, ~1400 lines incl. tests, ~10 importer edits |
| 4 | `utils.ts` split + `csv.ts` rename (§5) | medium (removes the two most misleading names) | low | S, ~60 importer edits, codemod |
| 5 | `rows/cache.ts` → `rows/cache/` (§2.4) | medium | low (types/schemas only; keep PURE wrappers) | S |
| 6 | `embeddings` / `audioCache` eviction extraction (§2.3) | medium | medium (eviction correctness) | M, two commits |
| 7 | `useGenAIStore.ts` split (§3.2) | medium | low-medium (persist key) | S |
| 8 | `useReadingStateStore.ts` split (§3.1) | medium | medium (synced format) | M |
| 9 | `cover-palette.ts` → `domains/library/cover/` (§5.3) | medium | low | S |
| 10 | Backup/export family → `domains/backup/` (§5.1), preceded by the store-injection PR if needed | high | high (interchange format) | L, 2–3 PRs |
| 11 | App-shell files (`serviceWorkerUtils`, `chunkReload`, `persistStorage`, `MaintenanceService`) → `src/app/…` | low-medium | low | S |
| 12 | `logger.ts` → `kernel/diagnostics/` (§4.3) | medium (boundary clean-up, likely ratchet win) | low per line, high conflict surface | L mechanically (~170 files), do on a quiet tree |
| 13 | `schema.ts` → `migrations/` (§2.2) | low-medium (readability only) | highest (user data) | S, move-only, reviewed with `--color-moved` |
| 14 | `QuotaGovernor.ts` types split (§4.1); remaining small `lib` leaves to kernel | low | low | S each |
| 15 | Registry description update + consider flipping `lib-not-to-store` to error | closes the loop | low | XS |

Steps 1–9 are mutually independent and can run in parallel; 10 depends on 4
(export/csv homes); 15 depends on all `lib` moves.

## 8. Open questions to resolve before starting

- Does `BackupService` / `MaintenanceService` import `@store/*`? Decides
  `domains/` versus `app/` as the home (§5.1).
- Is `BookContentRepo` stateful (caches, in-flight maps)? Decides functions
  versus a class split across mixins (§2.1).
- Is `logger.ts` free of non-kernel imports? Gate for §4.3.
- Which suites own the assertions in the orphan `lib/ingestion*.test.ts` and
  `lookbehind.test.ts` files?
