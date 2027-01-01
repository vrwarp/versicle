# Module breakdown proposal — `src/app` and `src/hooks`

Status: PROPOSAL (nothing here is implemented). Drafted from a read-only
measurement pass; line numbers are as of the drafting commit and will
drift — re-measure before each step. Every step below is a behaviour-
preserving move/extract and must pass the full gate in `TESTING.md`.

## 1. Measurements

Non-test source lines (`wc -l`, `*.ts`/`*.tsx` excluding `*.test.*`):
`src/app` + `src/hooks` = 16,835 source lines, 16,046 test lines.

| Directory | Source | Tests | Note |
|---|---:|---:|---|
| `src/app/boot/` | 2,684 | 1,614 | 31 files, flat; mixes four responsibilities (§3.6) |
| `src/app/settings/` | 1,940 | 1,583 | one panel over 400 lines |
| `src/app/tts/` | 1,851 | 2,377 | one 561-line class |
| `src/hooks/` | 1,697 | 2,288 | one 596-line hook; four per-bug-style test files |
| `src/app/sync/` | 1,555 | 2,777 | `diagnostics/` already a sub-tree; no file over 400 |
| `src/app/reader/` | 1,441 | 897 | one 1,086-line hook |
| `src/app/docs/` | 961 | 181 | one file |
| `src/app/search/` | 932 | 961 | one file |
| `src/app/google/` | 898 | 887 | fine as is |
| `src/app/update/` | 703 | 1,067 | fine as is |
| `src/app/` root | ~850 | — | `migrations.ts` 479 + two `migrations.*.ts` siblings |

Files over ~400 lines (the targets of this plan):

| File | Lines | Exports | Importers (non-test) |
|---|---:|---|---|
| `src/app/reader/useReaderController.ts` | 1,086 | `externalLinkHref`, `ReaderController`, `ReaderControllerDeps`, `useReaderController` | `src/components/reader/ReaderShell.tsx` only |
| `src/app/docs/registryDocs.ts` | 961 | 6 registries, 5 renderers, `parseLocalGateTable`, row types | `src/app/docs/docs.test.ts` only (plus the `docs:generate` script path) |
| `src/app/search/useGlobalSearch.ts` | 932 | `useGlobalSearch` + 4 types | `src/components/search/GlobalSemanticSearchView.tsx` only |
| `src/hooks/useEpubReader.ts` | 596 | `useEpubReader`, `EpubReaderOptions`, `EpubReaderResult` | `src/app/reader/useReaderController.ts` only |
| `src/app/tts/TtsController.ts` | 561 | `TtsController`, `getTtsController` | `DeleteBookDialog.tsx`, `boot/deviceRegistration.ts`, `tts/useAudioCommands.ts`, `src/test-api.ts`, `src/test/harness/ttsSim/appRig.ts` |
| `src/app/settings/panels/DataPanel.tsx` | 484 | default `DataPanel` | settings registry |
| `src/app/migrations.ts` | 479 | `CRDT_MIGRATIONS`, `runCrdtMigrations*`, `MigrationError`, `MIGRATION_ORIGIN` | `src/App.tsx` + 5 test files in `src/store/__tests__` and `src/domains/sync/core` |

Near the line (watch, do not split yet): `tts/replicationSpec.ts` 389,
`sync/diagnostics/integrity.ts` 386, `boot/backgroundTasks.ts` 380,
`boot/embeddingBackfill.ts` 362, `tts/createWorkerEngineClient.ts` 359.

The narrow importer lists are the key fact: five of the seven big files
have exactly one production consumer, so every split below can keep the
public entry point (file path and export names) stable and be invisible to
callers.

## 2. Ground rules for every step

- **Public path stays.** The original file stays as the entry point and
  keeps its export names; extracted pieces become siblings (or a
  sub-directory) imported relatively. No importer edits, no alias churn
  (program rule 6: within-subtree imports stay relative).
- **Tests follow source (program rule 1).** When a symbol moves to
  `Foo.ts`, the `describe` blocks that exercise it move to a co-located
  `Foo.test.ts` in the SAME commit. Never create per-bug files; when a
  split makes an existing per-bug-style file's home obvious, absorb it as
  a `describe('regression: …')` block (test-absorption ledger).
- **Coverage baseline.** Moving tests changes per-file coverage, so run
  `npm run coverage` on every step (gate 11); totals must not drop.
- **Boundaries.** All targets stay inside `src/app` / `src/hooks`, so no
  `.dependency-cruiser.cjs` rule changes are needed. Extracted pure logic
  must NOT be pushed down into `src/domains` or `src/lib` as part of these
  steps: `domains-no-store` (`.dependency-cruiser.cjs:110`) and
  `lib-not-to-store` (`:79`) forbid the store imports most of this code
  has. A push-down is a separate, later decision per extracted file, once
  it is store-free. `no-circular` (`:21`) is the one rule a careless split
  can trip — extracted files must not import back from the entry file
  (shared types go in a `types.ts` leaf).
- **knip.** A newly exported helper used only by its test is a knip
  finding (gate 7). Export only what the entry file or a test imports.
- **One logical change per commit/PR**, pure moves separated from any
  behaviour change. No behaviour change is proposed anywhere in this doc.

## 3. Per-module proposals

### 3.1 `src/app/reader/useReaderController.ts` (1,086 lines) — highest value

One hook (`:189`–`:1086`) that wires nine concerns. Observed seams:

| Lines | Concern | Target file (all in `src/app/reader/`) |
|---|---|---|
| `:66` `externalLinkHref` | pure DOM helper | `externalLinks.ts` |
| `:87` `breakAudioFollowOnManualNav`, `:100` `followAudioOnceAt` | module-level audio-follow state machine over `useReaderUIStore`/`useTTSPlaybackStore` | `audioFollow.ts` |
| `:117`–`:133` `embeddingQuantizer`, `EMBEDDING_RETRY_DELAY_MS`, `createPinyinPositionsFeed` | embedding/pinyin feeds | `pinyinPositionsFeed.ts` |
| `:244`–`:325` `bookMetadata` / `readerMetadata` memos | metadata projection | `useReaderBookMetadata.ts` |
| `:326`–`:370` `initialLocation`, `coldOpenGuard`, `getInitialLocation` | resume location (already leans on `coldOpenResumeGuard.ts`) | `useInitialLocation.ts` |
| `:398`–`:552` `readerOptions` memo (150 lines of `useEpubReader` callbacks) | engine option assembly | `useReaderEngineOptions.ts` |
| `:569`–`:694` search session refs, `navigateToSearchResult` | in-book search wiring (next to `searchNavigation.ts`) | `useReaderSearchSession.ts` |
| `:695`–`:734` `chineseReadingRef` effect | Chinese-reading registration | `useChineseReading.ts` |
| `:735`–`:899` eleven lifecycle effects (panic save, TTS error surfacing, selection ownership, reset) | lifecycle | `useReaderLifecycle.ts` (split further only if it stays over ~250) |
| `:900`–`:1047` `handlePlayFromSelection`, `commands` memo | `ReaderCommands` assembly | `useReaderCommands.ts` |

End state: `useReaderController.ts` is ~200 lines of composition — call
the sub-hooks in order, return the `ReaderController` object (`:1069`).
`ReaderController` / `ReaderControllerDeps` (`:154`, `:181`) move to
`types.ts` so sub-hooks can type against them without a cycle.

Seam discipline: sub-hooks receive values and refs as parameters; they do
not reach for each other. The refs that cross concerns (`engineRef` `:553`,
`depsRef` `:382`, `recorderRef` `:380`, `clearCfiDeepLinkRef` `:388`) stay
owned by the composition root and are passed down.

Tests: `useReaderController.test.ts` stays as the integration suite.
Unit-level blocks for `externalLinkHref` and the audio-follow helpers move
to `externalLinks.test.ts` / `audioFollow.test.ts` with their source.

Risks: (1) **effect order** — React runs effects in declaration order and
several of the eleven effects depend on refs written by earlier ones;
sub-hooks must be called in the original order and each extraction
verified with the reader Playwright journeys. (2) **hook identity /
memo deps** — moving a `useCallback` behind a sub-hook boundary can change
dependency arrays; copy them verbatim, do not "tidy". (3) module-level
state in `audioFollow.ts` (`:101` store subscription) must stay a single
module instance.

### 3.2 `src/app/search/useGlobalSearch.ts` (932 lines)

| Lines | Concern | Target file (`src/app/search/`) |
|---|---|---|
| `:26`–`:62` public types | types | `types.ts` (re-exported from the entry) |
| `:88`–`:139` `QueryEmbeddingClientPort`, `GlobalSearchDeps`, `DEFAULT_DEPS` | dependency port + default wiring | `globalSearchDeps.ts` |
| `:151` `forEachWithConcurrency` | generic pool | `concurrency.ts` |
| `:168`–`:215` `badgeFor`, `journalBadge`, `storedRowsBadge` | indexing-status badges | `indexingBadges.ts` |
| `:216` `classifySearchError` | error taxonomy | `classifySearchError.ts` |
| `:242` `withHighlights`, `:792` `rankBook`, `:878` `materializeHits` | ranking pipeline (no React) | `ranking.ts` |
| `:337`–`:434` `refreshBadge` + badge effects | React badge tracking | `useIndexingBadges.ts` |
| `:435`–`:717` `executeSearch` (280-line callback) | orchestration | `executeSearch.ts` as a plain async function taking `{ deps, handle, runToken, setState }`; the hook keeps a thin `useCallback` wrapper |

End state: entry hook ~250 lines. `ranking.ts`, `indexingBadges.ts`,
`classifySearchError.ts`, `concurrency.ts` are React-free and directly
unit-testable — today they are only reachable through `renderHook`, which
is why the test file is 961 lines.

Tests: split `useGlobalSearch.test.ts` along the same lines; the blocks
that only assert ranking/badge/error classification move to the new
co-located suites and can drop the hook harness. The hook-level suite
keeps the run-token / cancellation / history scenarios.

Risks: module singletons `queryCache` (`:63`) and `quantizer` (`:64`) must
remain one instance each (put them in `globalSearchDeps.ts`, not in two
files). `executeSearch` closes over seven refs (`:284`–`:300`); pass them
as one explicit context object rather than individually, and keep the
stale-run check (`runTokenRef` `:296`) at every `await` exactly as now.

### 3.3 `src/hooks/useEpubReader.ts` (596 lines) + `src/hooks` hygiene

The hook is dominated by one 280-line effect (`:204`–`:482`) that opens
the book, builds the rendition, installs sanitization/sandbox hooks and
wires selection; then theming (`:483`–`:518`) and view-mode (`:521`–`:594`)
effects.

Proposal: create `src/hooks/epubReader/` and keep `src/hooks/useEpubReader.ts`
as the entry (its only production importer is
`src/app/reader/useReaderController.ts`):

- `epubReader/types.ts` — `EpubReaderOptions` (`:60`), `EpubReaderResult` (`:113`).
- `epubReader/openBook.ts` — the imperative open/render sequence from the
  big effect as an async function returning a disposer.
- `epubReader/sanitization.ts` — content hooks + sandbox observer (`sandboxObserverRef` `:174`).
- `epubReader/selection.ts` — selection wiring.
- `epubReader/useReaderTheming.ts` — effect at `:483` and `applyStylesRef` (`:164`).
- `epubReader/useViewMode.ts` — effects at `:521`/`:525`.
- `epubReader/useResizeObserver.ts` — `prevSize` / `resizeRaf` (`:162`–`:163`).

Test consolidation (program rule 1 — do this in the same PRs): the hook
currently has NO `useEpubReader.test.tsx`; its coverage lives in four
suffix-named files — `useEpubReader_Sanitization.test.tsx`,
`_Security.test.tsx`, `_Selection.test.tsx`, `_Theming.test.tsx` (378
lines). Each maps 1:1 onto an extracted file above, so each becomes that
file's co-located suite (`epubReader/sanitization.test.ts` absorbing both
`_Sanitization` and `_Security`, etc.), recorded in the test-absorption
ledger. This removes the naming anomaly instead of moving it.

Other `src/hooks` observations (no split needed; all under 180 lines):

- The directory mixes three kinds of hook: generic UI primitives
  (`useDebounce`, `useOnlineStatus`, `useReducedMotion`, `useSidebarState`,
  `useNavigationGuard`), reader-specific (`useEpubReader`,
  `useReaderNavigation`, `useCfiCoordinates`, `useAudioFollowDetach`,
  `useSmartTOC`, `useSectionDuration`, `useGroupedAnnotations`) and
  sync/TTS bridges (`useFirestoreSync`, `useSyncToasts`,
  `useRemoteProgress`, `useTTS`). Proposed end state: `src/hooks/reader/`,
  `src/hooks/sync/`, generic ones stay at the root. This is an
  importer-touching rename (`@hooks/useX` → `@hooks/reader/useX`), so it
  is last in the sequence and done with `scripts/codemod-aliases.mjs`
  conventions; `src/hooks/README.md` is hand-written and must be updated
  in the same PR.
- Five hooks have no co-located test (`useDebounce`, `useNavigationGuard`,
  `useOnlineStatus`, `useReducedMotion`, `useSidebarState`) — out of scope
  here; noted for the test backlog.

### 3.4 `src/app/tts/TtsController.ts` (561 lines)

A single class (`:78`–`:555`) plus `getTtsController()` singleton (`:556`)
with five importers, including `src/test-api.ts` and the ttsSim `appRig`
— the widest blast radius in this plan, so the class and its public
method set must not change shape.

Proposal — extract collaborators, keep the facade:

- `voiceSelection.ts` — `isDeviceProvider` (`:55`), `pickStandInVoice`
  (`:71`) and the stand-in/fallback voice policy currently inlined in the
  class. Pure functions over `TTSVoice[]`.
- `voiceDownloads.ts` — `ENDED_DOWNLOAD_STATUSES` (`:63`) and the
  download-status tracking methods.
- `TtsController.ts` keeps lifecycle, engine-handle ownership and command
  delegation, calling the two modules.

Expected result ~350 + 120 + 90. Do NOT split the class itself into
several classes: the ttsSim harness constructs it as one unit.

Tests: `TtsController.test.ts` (1,027 lines) keeps controller scenarios;
pure voice-selection/download-status blocks move to
`voiceSelection.test.ts` / `voiceDownloads.test.ts`. `vi.mock` is
lint-banned in engine/provider directories — use `src/test/harness/`
doubles and ttsSim scenarios, as the existing suite does.

Watch list in the same directory: `replicationSpec.ts` (389) is a
declarative spec and reads fine as one table; `createWorkerEngineClient.ts`
(359) sits on the worker boundary — leave both, and re-check
`npm run check:worker-chunk` if either is ever touched.

### 3.5 `src/app/docs/registryDocs.ts` (961 lines)

Registries (data) and renderers (templates) for five generated documents
in one file. It is the source of `architecture.md`, `AGENTS.md` and four
READMEs, drift-gated by `docs.test.ts`, so the acceptance test for every
step is strict: **`npm run docs:generate` produces a zero-byte diff.**

Target layout under `src/app/docs/`:

| New file | Moves |
|---|---|
| `markdown.ts` | `generatedBanner` (`:35`), `mdTable` (`:45`), `formatKib` (`:416`) |
| `registries/modules.ts` | `SRC_MODULES` (`:55`), `DOMAIN_MODULES` (`:73`), `KERNEL_MODULES` (`:83`), `ENTRY_FILES` (`:92`), `ROOT_DIRS` (`:100`), `DATA_MODULES` (`:864`), `DATA_REPOS` (`:879`), `srcModuleOrderForTest` (`:136`) |
| `registries/contracts.ts` | `ContractRow`, `CONTRACTS` (`:147`–`:249`) |
| `registries/boundaryRules.ts` | `BoundaryRuleRow`, `BOUNDARY_RULES` (`:250`–`:345`) |
| `render/architecture.ts` | `renderModuleTree` (`:108`), `BOOT_PHASE_NOTES` (`:346`), `renderFormatChain` (`:361`), `RatchetSnapshot` (`:399`), `renderArchitectureMd` (`:419`–`:631`) |
| `render/agents.ts` | `GateRow`, `parseLocalGateTable` (`:643`), `JULES_README_RULE` (`:662`), `renderAgentsMd` (`:666`–`:822`) |
| `render/readmes.ts` | `renderKernelReadme` (`:823`), `renderDataReadme` (`:894`), `renderDomainsReadme` (`:933`) and the store README renderer |
| `registryDocs.ts` | barrel re-exporting the above, so `docs.test.ts` and the generate script keep their import |

Follow-up (not part of the split): the generated docs tell agents to
"edit `src/app/docs/registryDocs.ts`" (AGENTS.md program rule 7). Once the
split lands, update that sentence in `render/agents.ts` to point at
`src/app/docs/registries/` — that is a deliberate one-line content change
to generated output and belongs in its own commit with regenerated docs.

Risks: low (no runtime consumer — the file is not in the app bundle
graph beyond the test/script), but check `knip` for the barrel and
`check:worker-chunk`/bundle checks stay untouched.

### 3.6 `src/app/boot/` (2,684 lines, 31 flat files)

No single file exceeds 400 lines, but the directory mixes four
responsibilities. Proposed sub-directories (files move unchanged, with
their co-located tests):

| Sub-directory | Files |
|---|---|
| `boot/sequence/` (the boot state machine and its gates) | `useBootSequence.ts`, `registerBootTasks.ts`, `whenHydrated.ts`, `useServiceWorkerGate.ts`, `openDatabase.ts`, `yjsPersistence.ts`, `syncInit.ts`, `crdtMigrations.ts`, `migrationInterceptor.ts`, `globalErrorHandlers.ts` |
| `boot/backfills/` (idle background data repair) | `embeddingBackfill.ts`, `metadataBackfill.ts`, `coverBackfill.ts`, `backfillProgress.ts`, `idlePause.ts`, `libraryRefresh.ts` |
| `boot/artifacts/` | `artifactPublisher.ts`, `artifactSweeper.ts` |
| `boot/device/` | `deviceRegistration.ts`, `deviceCopyGuard.ts`, `standaloneChrome.ts`, `socialLogin.ts` |
| `boot/tasks/` | split of `backgroundTasks.ts`, below |

`backgroundTasks.ts` (380) is six unrelated `BootTask`s in one file:

- `tasks/deviceHeartbeat.ts` — `startDeviceHeartbeat` / `stopDeviceHeartbeat` / `isDeviceHeartbeatRunning` / `deviceHeartbeatTask` (`:33`–`:70`)
- `tasks/cacheEviction.ts` — `audioCacheEvictionTask` (`:71`), `ProtectedBookIdsDeps` + `computeProtectedBookIds` (`:93`–`:161`), `embeddingCacheEvictionTask` (`:162`)
- `tasks/driveScan.ts` — `driveAutoScanTask` (`:205`), `scanDriveIfNeeded` (`:222`), `shouldTrickleNow` (`:256`), `driveTrickleTask` (`:281`)
- `tasks/reingestWave.ts` — `REINGEST_DEFER_KEY`, `isReingestDeferred`, `reingestWaveTask` (`:328`–end)
- `backgroundTasks.ts` stays as a re-export barrel for its importers
  (`registerBootTasks.ts`, `src/app/sync/wireSyncEvents.ts`, and
  `src/domains/sync/core/SyncOrchestrator.quarantine.test.ts`), then is
  deleted once those three import the specific task files.

`backgroundTasks.test.ts` splits into four co-located suites the same way.

Also relocate the root-level CRDT migration cluster —
`src/app/migrations.ts` (479), `migrations.finishDates.ts`,
`migrations.linkReadingList.ts` — into `src/app/crdtMigrations/`:

- `crdtMigrations/runner.ts` — `MIGRATION_ORIGIN` (`:50`), `CrdtMigration`
  (`:52`), `MigrationError` (`:64`), `runCrdtMigrationsOnDoc` (`:391`),
  `runCrdtMigrations` (`:471`), `__resetCrdtMigrationsForTests` (`:477`)
- `crdtMigrations/steps/*.ts` — one file per step:
  `pruneInvalidReadingSessions` (`:138`), `backfillFontProfiles` (`:172`),
  `migrateV5toV6` (`:204`), `canonicalizeVocabularyKeys` (`:234`),
  `clearHusksAndRetireDualWrite` (`:303`), plus the two existing siblings
- `crdtMigrations/registry.ts` — `CRDT_MIGRATIONS` (`:351`), append-only
- `src/app/migrations.ts` stays as a barrel (six importers outside the
  directory, five of them tests in `src/store/__tests__/crdt-contract` and
  `src/domains/sync/core`).

This is a user-data-format area (master plan §4 rule 4): the step
functions must move byte-for-byte, released steps are never edited, and
the crdt-contract suites are the acceptance test. Treat as medium risk
despite being a pure move.

### 3.7 `src/app/settings/panels/DataPanel.tsx` (484 lines)

One component (`:67`–end) holding export, restore, CSV import and
destructive-reset flows with their state. Proposal:

- `data/describeRestoreFailure.ts` (`:53`) and the small constants
  (`:34`–`:46`) — pure.
- `data/useBackupExport.ts`, `data/useBackupRestore.ts`,
  `data/useCsvImport.ts` — one hook per flow, each owning its own
  busy/error state.
- `data/ExportSection.tsx`, `data/RestoreSection.tsx`,
  `data/CsvImportSection.tsx`, `data/DangerZoneSection.tsx` — presentational.
- `DataPanel.tsx` — ~80 lines composing the sections; default export and
  path unchanged so `settings/registry.ts` is untouched.

User-visible area: run the settings Playwright journey and check
screenshots. `focusOnMount` (`:43`) is an accessibility affordance — keep
it attached to the same element.

Rest of `settings/`: `GenAIPanel.tsx` (227), `useQuotaMeters.ts` (218),
`SettingsShell.tsx` (211) are fine. `sync/` needs nothing: its largest
file `diagnostics/integrity.ts` (386) is cohesive and already in a
sub-tree.

## 4. Sequence — independent PR-sized steps, ordered by value/risk

Each step is independent unless a dependency is stated. "Size" is the
rough diff (moved lines count).

| # | Step | Value | Risk | Size |
|---|---|---|---|---|
| 1 | `useGlobalSearch`: extract React-free `ranking.ts`, `indexingBadges.ts`, `classifySearchError.ts`, `concurrency.ts`, `types.ts` + move their tests | high (unlocks plain unit tests) | low | ~350 src / ~300 test |
| 2 | `registryDocs.ts`: split into `registries/` + `render/` + barrel; gate = zero-diff `docs:generate` | high (most-edited agent instruction source) | low | ~950 moved |
| 3 | `backgroundTasks.ts` → `boot/tasks/*` with barrel; split its test | medium | low | ~380 src / test split |
| 4 | `useReaderController`: extract module-level helpers (`externalLinks.ts`, `audioFollow.ts`, `pinyinPositionsFeed.ts`, `types.ts`) | medium | low | ~150 |
| 5 | `TtsController`: extract `voiceSelection.ts` + `voiceDownloads.ts` with tests | medium | low–medium | ~200 src / ~250 test |
| 6 | `DataPanel.tsx`: hooks + sections | medium | medium (UI; E2E) | ~480 |
| 7 | `useReaderController`: `useReaderCommands.ts` + `useReaderSearchSession.ts` (after 4) | high | medium | ~300 |
| 8 | `useReaderController`: `useReaderEngineOptions.ts`, `useReaderBookMetadata.ts`, `useInitialLocation.ts` (after 7) | high | medium | ~300 |
| 9 | `useReaderController`: `useReaderLifecycle.ts`, `useChineseReading.ts` — the effect-order step (after 8) | high | **high** | ~250 |
| 10 | `useGlobalSearch`: `executeSearch.ts` + `useIndexingBadges.ts` + `globalSearchDeps.ts` (after 1) | medium | medium | ~450 |
| 11 | `useEpubReader` → `epubReader/*`, absorbing the four `useEpubReader_*.test.tsx` files into co-located suites | high (removes rule-1 anomaly) | medium–high (iframe/sandbox behaviour; run WebKit journeys) | ~600 src / ~900 test |
| 12 | CRDT migrations → `src/app/crdtMigrations/` with barrel | medium | medium (data format; byte-for-byte moves) | ~650 |
| 13 | `boot/` sub-directories (pure `git mv` + import fix-ups) | low–medium | low | ~30 files, 0 logic |
| 14 | `src/hooks/reader/`, `src/hooks/sync/` grouping + README update | low | low (wide importer churn) | many one-line import edits |
| 15 | Remove the transitional barrels (`backgroundTasks.ts`, `migrations.ts`) by pointing importers at the specific files | low | low | small |

Recommended first wave (all low risk, no ordering constraints, can run in
parallel without touching the same files): 1, 2, 3, 4.

## 5. Cross-cutting risks and checks

- **Parallel agents.** Steps 7–9 and 10–11 rewrite files that bug-fix
  agents touch constantly; land each as one short-lived PR and rebase
  late. Steps 13–14 are pure renames and conflict with everything — do
  them in a quiet window.
- **Ratchets.** No step may raise a count in
  `.dependency-cruiser-baseline.json`, `lint-debt-allowlist.json` or lower
  `coverage-baseline.json`. If a split surfaces a lint-debt entry keyed by
  file path, the entry moves with the code; the count must not grow.
- **Entry bundle.** `bundle-baseline.json` is a fixed budget. Splits of
  lazily loaded code (reader, search, settings panels) must not pull new
  modules into the entry chunk via a barrel — check `npm run build` +
  `npm run check:worker-chunk` on steps 5, 12 and 13 in particular
  (`TtsController` and boot are on the entry path).
- **Test seams.** `src/test-api.ts` imports `getTtsController`; the
  facade path must not move (step 5).
- **Not proposed.** Moving any of this into `src/domains`, changing
  behaviour, or collapsing module singletons. Those are separate
  decisions after the files are small enough to reason about.
