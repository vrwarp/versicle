# Module breakdown proposal — `src/components`

Status: PROPOSAL (not started). Nothing here is scheduled before the current
deadline. Source was read, not changed. Line numbers are from the tree at the
time of writing and will drift; re-measure (`wc -l`, `grep -n`) before each PR.

## 1. Measurements

`src/components` is ~23.5k lines including tests. Non-test source per
directory (files directly in the directory; `reader/` subdirectories add
`shell/`, `panels/`, `pills/`):

| Directory | Non-test lines | Test files | Notes |
|---|---|---|---|
| `reader/` (top level) | 4983 | 1 (+19 in `reader/tests/`) | 24 source files, flat, four concerns mixed |
| `settings/` | 4301 | 14 | two 1000-line tabs |
| `library/` | 3606 | 22 | one 1000-line view; 3 per-topic `LibraryView_*` suites |
| root (`components/*.tsx`) | 1705 | 12 | app-shell singletons + two reading-list dialogs |
| `drive/` | 1583 | 4 | |
| `ui/` | 1471 | 12 | design system; boundary already at error |
| `notes/` | 850 | 2 | |
| `search/` | 792 | 1 | a single file |
| `chinese/` | 427 | 2 | |
| `sync/` | 397 | 3 | |
| `devices/` | 298 | 3 | |

Files over ~400 lines (non-test):

| Lines | File | Shape |
|---|---|---|
| 1074 | `reader/LexiconManager.tsx` | helpers + `RuleForm` (:120) + row (:226) + ~780-line component (:290→end) |
| 1072 | `settings/GenAISettingsTab.tsx` | formatters (:68–:109) + `NumberField` (:118) + ~870-line component (:204→end) |
| 1010 | `settings/SyncSettingsTab.tsx` | one ~935-line component (:74→end), five JSX regions |
| 1008 | `library/LibraryView.tsx` | one ~890-line component (:116→end), ~20 `useState`/`useRef` |
| 792 | `search/GlobalSemanticSearchView.tsx` | five components already separated *inside* one file |
| 534 | `drive/DriveLibraryView.tsx` | one component (:69→end) |
| 511 | `reader/panels/SearchPanel.tsx` | wrapper (:115) + result list (:52) + stateful body |
| 457 | `reader/ReaderControlBar.tsx` | borderline |
| 449 | `settings/TTSSettingsTab.tsx` | borderline; has 3 test files |
| 431 | `ReadingListDialog.tsx` | borderline; root-level |
| 419 | `reader/ContentAnalysisLegend.tsx` | borderline |

External import surface (who imports `@components/*` from outside the
directory, excluding `ui/`): `@components/settings` (8 importers, via the
`settings/index.ts` barrel), `ErrorBoundary` (2), and one importer each for
`library/LibraryView`, `reader/ReaderControlBar`, `reader/LexiconManager`,
`reader/TTSAbbreviationSettings`, `settings/DataManagementTab`,
`devices/DeviceManager`, `sync/SyncToastPropagator`, `ReadingListDialog`,
`TtsAnnouncements`, `ThemeSynchronizer`, `BackNavigationManager`.

Consequence: the public surface is tiny. Every split below can keep the
existing file path as the entry point (same exported name, same path), so no
importer outside the directory changes and no alias work is needed.

## 2. Ground rules for every step

- **Entry path is preserved.** `Foo.tsx` keeps exporting `Foo`; extracted
  parts go into a sibling subdirectory named after the feature. No barrel is
  added unless the directory already has one (`settings/index.ts`,
  `reader/panels/index.ts`).
- **Three seams, named by suffix.**
  - pure logic → `*.ts` (no React import), unit-tested without rendering;
  - state → `use*.ts` hook returning a plain object;
  - presentation → `*.tsx` taking props only (no store hooks), `React.memo`
    where the parent re-renders per keystroke.
- **Imports.** Within the subtree stay relative (program rule 6); anything
  crossing a `src/` root uses the alias. Extracted pure helpers stay under
  `src/components/**` — moving them to `src/lib` is only allowed if they
  import nothing from `components/`, `store/`, or `hooks/`
  (`lib-not-to-components`, `.dependency-cruiser.cjs:89`). Nothing extracted
  may be put in `components/ui` if it reads a store or a domain
  (`.dependency-cruiser.cjs:133–146`, already at error with zero exceptions).
- **Tests move with source (program rule 1).** When `Foo.tsx` is split, the
  assertions about the extracted part move into `Part.test.tsx` co-located
  with `Part.tsx`, in the same PR. No new per-bug files. Existing per-topic
  suites are *absorbed* as `describe(...)` blocks into the owning suite in
  the PR that touches them (listed per step below) and recorded in the
  test-absorption ledger.
- **Gates per PR:** the full list in `TESTING.md`. The ones these PRs most
  plausibly trip: `knip` (an extracted export nobody imports),
  `depcruise:check`, `lintdebt:check` (moving a file moves its allowlisted
  counts — the allowlist key must follow the file, the count must not rise),
  `coverage` (moving tests), and the entry-bundle budget (`LibraryView` is
  on the entry path; see §3.1).
- **No behaviour change in a split PR.** DOM structure, `data-testid`s,
  ARIA labels and class names are byte-identical; Playwright journeys are
  the check.

## 3. Per-file proposals

### 3.1 `library/LibraryView.tsx` (1008)

What is in it today:

- lazy sub-views: notes / semantic search / drive (:77, :83, :92);
- modal orchestration: `activeModal`, `duplicateQueue`, `bookToRestore`,
  `reprocessingBookId`, `isImportSourceOpen`, `isContentMissingOpen`,
  `isRestoring`, `restoreMismatchFile` (:155–:193), two
  `useNavigationGuard`s (:165, :169);
- router-state handling (:247–:312) and open/resume handlers (:313, :337);
- import: `importPickedFiles` (:342), drag/drop (:409–:433);
- filter + sort (`filteredAndSortedBooks`, :450–~:530);
- paging + scroll memory + IntersectionObserver sentinel (:536–:585);
- memoised grid/list item VDOM (:597, :617);
- ~370 lines of JSX (:638→end).

Target layout (`library/` keeps `LibraryView.tsx` as the entry):

| New file | Kind | Takes |
|---|---|---|
| `library/view/useLibraryFilterSort.ts` | hook over pure fn | :450–~:530; the comparator body becomes a pure `sortBooks(books, mode)` next to the existing `libraryOrder.ts` / `librarySearch.ts` |
| `library/view/useLibraryPaging.ts` | hook | pager state, scroll remember/restore, sentinel observer (:536–:585); wraps existing `libraryPaging.ts` |
| `library/view/useLibraryImport.ts` | hook | `importPickedFiles`, drag handlers, `dragActive`, `duplicateQueue` (:342–:433) |
| `library/view/useLibraryDialogs.ts` | hook | all modal state + the two navigation guards + restore flow (:155–:232) |
| `library/view/useLibraryRouteState.ts` | hook | `handledLocationStateRef` effect (:247–:312) |
| `library/view/LibraryDialogs.tsx` | presentational | the dialog block at the tail of the JSX |
| `library/view/LibraryBookCollection.tsx` | presentational, memo | grid/list rendering (:597–:637) + sentinel |
| `library/view/LibraryHeader.tsx` | presentational | title row, search bar, filter chips, sort/view toggles |

`LibraryView.tsx` ends at roughly 200 lines: call five hooks, render
header + collection + dialogs + lazy context views.

Tests: `LibraryView_Search.test.tsx`, `LibraryView_Performance.test.tsx`,
`LibraryView_Accessibility.test.tsx` are per-topic files of the kind rule 1
discourages. Filter/sort assertions move to
`useLibraryFilterSort.test.ts` (no render needed); the rest become
`describe('search' | 'performance' | 'accessibility')` blocks inside
`LibraryView.test.tsx`. `DeleteBookDialogUI.test.tsx` is named after a file
that does not exist (`DeleteBookDialog.tsx` does) — rename to
`DeleteBookDialog.test.tsx` in the same sweep.

Risks:

- **Render performance.** The comment at :597 documents that item VDOM is
  memoised so a keystroke does not allocate O(N). The extracted
  `LibraryBookCollection` must be `React.memo` and receive only
  `visibleBooks`, `viewMode` and *stable* callbacks — every handler passed
  down is currently `useCallback`; the hooks must preserve identity
  (`booksRef` pattern at :218). `LibraryView_Performance` assertions are the
  guard; run them before and after.
- **Scroll restoration** uses `useLayoutEffect` ordering (:553, :556);
  keep both effects in one hook in the same order.
- **Entry bundle.** `LibraryView` has an external importer and is likely in
  the entry chunk. More modules should not change bytes materially, but
  `check:worker-chunk` must be run; do not raise `bundle-baseline.json`.
- **E2E.** `verification/test_journey_library.spec.ts` and anything using
  drag/drop or the import dialog.

### 3.2 `settings/SyncSettingsTab.tsx` (1010)

A single component with props declared at :23 and five JSX regions marked
by comments: device identity (:415), workspace management + list
(:590, :616), maintenance/purge (:709), Drive connection + scan
(:768, :829), preview-cache occupancy (:878), folder picker modal (:994).
Roughly the first 340 lines of the component body are state and handlers
for all of them interleaved.

Target layout:

| New file | Kind | Takes |
|---|---|---|
| `settings/sync/FirebaseConfigSection.tsx` | presentational + local form state | config paste/validation; `REQUIRED_CONFIG_FIELDS` (:59) moves to `firebaseConfigSnippet.ts`, which already exists |
| `settings/sync/DeviceIdentitySection.tsx` | presentational | :415 region |
| `settings/sync/WorkspaceSection.tsx` | stateful | :590–:708; owns join-code input (`CODE_INPUT_PROPS`, :67) |
| `settings/sync/SyncMaintenanceSection.tsx` | stateful | :709 purge region |
| `settings/sync/DriveSection.tsx` | stateful | :768–:993 incl. scan action, cache occupancy, folder-picker modal |
| `settings/sync/useDrivePreviewCache.ts` | hook | cache occupancy + purge (currently covered by `SyncSettingsTab.driveCache.test.tsx`) |

`SyncSettingsTab.tsx` stays as the composition (~150 lines) and keeps its
`SyncSettingsTabProps`. `settings/index.ts` is unchanged.

Tests: `SyncSettingsTab.driveCache.test.tsx` becomes
`sync/DriveSection.test.tsx` (its assertions are about exactly that
section); the rest of `SyncSettingsTab.test.tsx` is partitioned per section
with a thin composition test left behind.

Risks: props are threaded from the settings dialog owner — check whether
each section needs the prop or can read the store directly; do not convert
props to store reads in the split PR (behaviour change). Shared local state
between workspace and Drive regions, if any, stays in the parent.

### 3.3 `settings/GenAISettingsTab.tsx` (1072)

- `QuotaMeters` (:37, exported), ETA/limit formatters and parsing
  (`formatEta` :68, `formatEtaWithPool` :77, `formatLimit` :104,
  `parseWholeNumber` :109), constants (:95–:102) → `settings/genai/quotaFormat.ts`
  (pure; gets its own `quotaFormat.test.ts`; sits next to existing
  `ratePoolLabels.ts`, which should move into `settings/genai/` with it).
- `NumberField` (:118) → `settings/genai/NumberField.tsx`. It is a generic
  controlled numeric input; candidate for `components/ui` *only if* it has
  no store/domain import (verify before moving — the `ui` boundary is at
  error).
- The component (:204→end) splits by card:
  `genai/ProviderKeySection.tsx`, `genai/ModelSelectionSection.tsx`,
  `genai/QuotaMetersSection.tsx`, `genai/RateLimitSection.tsx`,
  `genai/GenAILogSection.tsx` (owns `MAX_RENDERED_LOGS`, :95, and the
  `GenAILog` type, :56). Exact section boundaries must be read off the JSX
  at implementation time; the names above follow the types and constants in
  the file header.

Tests: `GenAISettingsTab.test.tsx` partitioned the same way. Formatter
cases move out of render tests into `quotaFormat.test.ts` (cheaper, and
raises branch coverage of the pure code).

Risk: the log list re-renders on every log append; keep it a memoised leaf
so meter ticks do not re-render 50 log rows (and vice versa).

### 3.4 `reader/LexiconManager.tsx` (1074)

- `describeBibleLexiconState` (:62), `isValidRegex` (:78), `AutoBibleState`
  (:23) → `reader/lexicon/lexiconRules.ts` (pure) + test.
- `RuleForm` (:120) → `reader/lexicon/RuleForm.tsx`; the row component
  (props at :226) → `reader/lexicon/RuleRow.tsx`; `FIELD_CLASS` /
  `ICON_BUTTON_CLASS` (:104, :106) → `reader/lexicon/styles.ts`.
- From the main component (:290→end): `reader/lexicon/useLexiconRules.ts`
  (load/save/reorder/import/export state), `reader/lexicon/LexiconTestArea.tsx`
  (:969 region), `reader/lexicon/BibleLexiconSection.tsx`.
- `reader/LexiconManager.tsx` remains as the dialog shell (one external
  importer keeps its path).

Tests: `reader/tests/LexiconManager.test.tsx` → split into
`reader/lexicon/*.test.tsx` and co-located (see §4 on `reader/tests/`).

Risk: rule drafts are edited in place with per-keystroke validation; keep
draft state inside `RuleForm`/the hook, not lifted, to avoid re-rendering
every row per keystroke.

### 3.5 `search/GlobalSemanticSearchView.tsx` (792)

Cheapest win: the file already contains five separate components. Move
them verbatim:

| New file | From |
|---|---|
| `search/SearchHistorySection.tsx` | :35–~:179 |
| `search/IndexingStatusGrid.tsx` | :180–~:273 |
| `search/SearchMatchCard.tsx` | :274–~:423 (`renderExcerptWithHighlights`, :310, → pure `search/excerptHighlights.ts`) |
| `search/SearchResultsList.tsx` | :424–~:551 (already `React.memo`) |
| `search/SearchErrorPanel.tsx` | :552–:580 |

`GlobalSemanticSearchView.tsx` keeps :581→end (~210 lines). It is loaded
via `React.lazy` from `LibraryView.tsx:83`, so the split stays inside the
lazy chunk. One test file today; add `excerptHighlights.test.ts` and move
card/list assertions alongside.

### 3.6 `drive/DriveLibraryView.tsx` (534)

Extract `drive/useDriveImport.ts` (`handleImport` :205, `importingId`,
`duplicateFile` :86–:88), `drive/useDriveIndexRefresh.ts` (`handleRefresh`
:271) and `drive/DriveIndexStatus.tsx` (:406 region). Lower priority: the
file is one coherent screen and lazily loaded (`LibraryView.tsx:92`).

### 3.7 `reader/panels/SearchPanel.tsx` (511)

`SearchResultList` (:52) → `reader/panels/SearchResultList.tsx`;
`LastSearch` cache (:29) → `reader/panels/lastSearch.ts`. Small PR.

### 3.8 Borderline files (leave unless touched)

`reader/ReaderControlBar.tsx` (457), `settings/TTSSettingsTab.tsx` (449),
`ReadingListDialog.tsx` (431), `reader/ContentAnalysisLegend.tsx` (419).
No split proposed on size alone. Two hygiene items ride along when they are
next edited: `TTSSettingsTab_Accessibility.test.tsx` and
`TTSSettingsTab_Delete.test.tsx` fold into `TTSSettingsTab.test.tsx` as
`describe` blocks; `ReadingListDialog.empty.test.tsx` folds into
`ReadingListDialog.test.tsx`.

## 4. Directories that mix responsibilities

### 4.1 `reader/` top level (24 files, 4983 lines)

`shell/`, `panels/`, `pills/` already exist; the remaining flat files fall
into four groups:

| Proposed directory | Files |
|---|---|
| `reader/audio/` | `ReaderTTSController.tsx`, `UnifiedAudioPanel.tsx`, `TTSQueue.tsx`, `TTSQueueItem.tsx`, `TTSAbbreviationSettings.tsx` |
| `reader/lexicon/` | `LexiconManager.tsx` parts (§3.4) |
| `reader/annotations/` | `AnnotationList.tsx`, `AnnotationMarkerOverlay.tsx`, `ReaderHighlightsStyles.tsx`, `HistoryHighlighter.tsx`, `useHistoryHighlights.ts`, `ReadingHistoryPanel.tsx` |
| `reader/analysis/` | `ContentAnalysisLegend.tsx`, `ContentAnalysisReport.tsx` |
| stay at top level | `ReaderShell.tsx`, `ReaderControlBar.tsx`, `VisualSettings.tsx`, `SyncStatusPanel.tsx`, `DeviceIcon.tsx`, `PinyinOverlay.tsx`, `useTraditionalDisplay.ts`, `bookTextOf.ts` |

Three files have external importers at their current path
(`reader/ReaderControlBar`, `reader/LexiconManager`,
`reader/TTSAbbreviationSettings`): the first two do not move; for the
third, update its single importer in the same PR (no re-export shim — knip
would flag it).

**`reader/tests/`** holds 19 suites away from their sources, while
`shell/`, `panels/`, `pills/` co-locate. Program rule 1 defines the owning
suite as the one co-located with the source. Proposal: each directory move
above carries its suites with it (`git mv` source + test in one commit), so
`reader/tests/` shrinks to the cross-cutting ones
(`ReaderShell.*.test.tsx`, `ReaderOverlays.characterization.test.tsx`,
`ReadingHistoryIntegration.test.tsx`), which then move next to
`ReaderShell.tsx` and `reader/tests/README.md` is retired. Read
`reader/tests/README.md` first — if it records a deliberate reason for the
separate directory, that reason has to be answered in the PR.

`PinyinOverlay.tsx` + `useTraditionalDisplay.ts` arguably belong with
`components/chinese/`; decide when that directory is next touched, not as
part of this work.

### 4.2 `components/` root (1705 lines)

Two kinds of thing live here: app-shell singletons mounted once
(`BackNavigationManager`, `ThemeSynchronizer`, `ToastHost`,
`TtsAnnouncements`, `SWUpdatePrompt`, `ErrorBoundary`, `SafeModeView`,
`ObsoleteLockView`) and a feature (`ReadingListDialog`,
`EditReadingListEntryDialog`, `SmartLinkDialog`).

Proposal: move the three dialogs to `components/reading-list/` (one
external importer of `ReadingListDialog` to update). Leave the singletons
at the root — a `shell/` directory would churn five external importers for
no structural gain.

### 4.3 `settings/`

After §3.2 and §3.3 the directory has `sync/` and `genai/` subdirectories.
`CheckpointDiffView`, `JsonDiffViewer`, `DataRecoveryView`,
`RecoverySettingsTab` form a natural `settings/recovery/` group; do that
only together with a functional change there. `settings/index.ts` remains
the only externally imported path (except `settings/DataManagementTab`,
imported directly once — route it through the barrel or leave it; either is
fine, but pick one).

## 5. Dependency-boundary implications

- No new depcruise rule is required for any step. All moves stay inside
  `src/components`, and the only intra-`components` rule is the `ui`
  design-system boundary.
- Optional follow-up (own PR, lands at **warn** with a committed baseline
  per program rule 2): a rule that presentational leaves
  (`components/**/view/*.tsx`, `**/sync/*Section.tsx` …) may not import
  `@store/*`. Only worth doing if the seam convention sticks; a
  path-pattern rule needs a stable naming convention first.
- Path aliases: unchanged. `@components/` already covers every new
  subdirectory in `tsconfig.app.json`, `vite.config.ts`,
  `vitest.config.ts`, `tsconfig.e2e.json`.
- Generated docs: `architecture.md`'s module map is rendered from the
  registries. If the registry enumerates `components/` subdirectories,
  adding `reader/audio` etc. requires `npm run docs:generate` in the same
  PR (a plain `npm test` fails on drift, so it cannot be missed).
  Hand-written READMEs (`components/README.md`, `reader/README.md`,
  `library/README.md`) are updated by hand in the PR that changes layout.
- `lint-debt-allowlist.json` is keyed by file: a `git mv` must move the
  key, and a split must distribute the existing count across the new files
  without increasing the total.

## 6. Sequence of PR-sized steps

Ordered by value ÷ risk. Each is independent unless a dependency is named.
Sizes are moved/touched lines, not net new.

| # | Step | Size | Risk | Why here |
|---|---|---|---|---|
| 1 | §3.5 split `GlobalSemanticSearchView` into its five existing components | ~600 moved | very low | pure file moves inside a lazy chunk; establishes the pattern |
| 2 | §3.3a extract `settings/genai/quotaFormat.ts` + `NumberField` + tests | ~200 | very low | pure code gains direct tests |
| 3 | §3.4a extract `reader/lexicon/{lexiconRules,RuleForm,RuleRow}` | ~300 | low | already separate functions in the file |
| 4 | §3.1a `useLibraryFilterSort` + pure `sortBooks`; absorb `LibraryView_Search` | ~250 | low | pure logic out of the hottest component |
| 5 | §3.2 split `SyncSettingsTab` into `settings/sync/*` sections | ~900 | medium | largest single readability win; comment-delimited regions |
| 6 | §3.1b `useLibraryPaging` + `LibraryBookCollection` | ~250 | medium-high | render-perf and scroll-restore sensitive; needs E2E + perf suite |
| 7 | §3.1c `useLibraryImport`, `useLibraryDialogs`, `useLibraryRouteState`, `LibraryDialogs`, `LibraryHeader`; absorb `_Accessibility`/`_Performance` | ~500 | medium | depends on 4 and 6 |
| 8 | §3.3b split `GenAISettingsTab` component by card | ~850 | medium | depends on 2 |
| 9 | §3.4b `useLexiconRules`, test area, Bible section | ~700 | medium | depends on 3 |
| 10 | §4.1 `reader/audio/`, `reader/annotations/`, `reader/analysis/` moves with their suites | ~2500 moved, 0 logic | low, but conflict-prone | pure `git mv`; do when the reader tree is quiet |
| 11 | §4.1 retire `reader/tests/` (remaining suites co-located) | ~19 files moved | low | depends on 10 |
| 12 | §3.7 `SearchPanel` + §3.6 `DriveLibraryView` extractions | ~300 | low | small leftovers |
| 13 | §4.2 `components/reading-list/`; §3.8 test-file absorptions | ~900 moved | low | hygiene |
| 14 | optional: presentational-leaf depcruise rule at warn | config only | low | only if the convention held through 1–9 |

Steps 10–11 are mechanical and touch many paths: schedule them for a
window with no parallel work in `src/components/reader`, and do them as
`git mv`-only commits (no edits in the same commit) so history follows.

## 7. Verification checklist for each PR

1. `git diff --stat` shows moves + import-line changes only; no JSX diff in
   a split PR beyond the extraction boundary.
2. The full gate in `TESTING.md` (lint, `tsc -b`, `npm test`, build,
   `depcruise:check`, `lintdebt:check`, `knip`, `check:worker-chunk`,
   `coverage`).
3. Playwright journeys for the touched surface via `./run_verification.sh`
   (library journeys for §3.1; settings/sync journeys for §3.2/§3.3; reader
   and TTS journeys for §3.4/§4.1), with screenshots compared to the
   previous run.
4. For §3.1 steps: React Profiler check that typing in the library search
   box does not re-render `LibraryBookCollection` rows before the debounce
   fires.

## 8. Open questions to resolve before starting

- Why `reader/tests/` exists as a separate directory
  (`reader/tests/README.md`) — is it deliberate?
- Does the docs registry enumerate `components/` subdirectories (affects
  whether steps 5, 8, 10 need `docs:generate`)?
- The exact JSX section boundaries inside `GenAISettingsTab` (§3.3) were
  inferred from the file's types and constants, not read line by line.
- The task brief sized `reader/` at ~8k lines; the measured non-test total
  for the top level is ~5k (more with `shell/`, `panels/`, `pills/` and
  tests). There is no `ReaderView.tsx`; the reader entry is
  `ReaderShell.tsx` (262 lines), already decomposed into `reader/shell/`.
