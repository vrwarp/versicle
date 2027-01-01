# Module breakdown proposal — `src/domains`

Status: PROPOSAL (nothing here is implemented). Drafted 2027-01-01 from the
tree at branch `claude/practical-tesla-5oim93`. Line numbers are from that
snapshot and will drift; re-measure before starting each step.

How this was measured: `wc -l` per file, a grep of top-level
declarations and single-line method signatures, and a grep of
`from '...<module>'` importers under `src/`. Method bodies were NOT read
end to end, so where a split depends on what a long method does
internally, the step says "read first" and the proposed cut is a
hypothesis, not a finding. Methods with multi-line signatures do not
appear in the signature grep, so the method lists below are incomplete
for `EmbeddingIndexer`, `GeminiClient`, `FirestoreBackend` and
`GeminiEmbeddingClient`.

## 1. Measurements

Non-test source vs co-located test lines per directory:

| Directory | Source | Tests | Largest source file |
|---|---:|---:|---|
| `reader/engine` (incl. `offscreen/`) | 4361 | 7673 | `EpubJsEngine.ts` 936 |
| `chinese/engine` | 3172 | 1479 | `polyphonic.ts` 1972 |
| `search` | 2667 | 2969 | `EmbeddingIndexer.ts` 695 |
| `library/import` | 2546 | 4973 | `ImportOrchestrator.ts` 788 |
| `google/genai` (incl. `embedding/`, `features/`) | 2545 | 1898 | `GeminiClient.ts` 610 |
| `sync/core` | 1745 | 4958 | `SyncOrchestrator.ts` 842 |
| `sync/backend` | 1706 | 1836 | `FirestoreBackend.ts` 671 |

Source files over ~400 lines (all of `src/domains`), with non-test /
test importer counts:

| File | Lines | Importers (src / test) |
|---|---:|---|
| `chinese/engine/polyphonic.ts` | 1972 | 1 / 1 |
| `reader/engine/EpubJsEngine.ts` | 936 | 1 / 4 |
| `sync/core/SyncOrchestrator.ts` | 842 | 3 / 2 |
| `library/import/ImportOrchestrator.ts` | 788 | 2 / 2 |
| `search/EmbeddingIndexer.ts` | 695 | 1 / 1 |
| `sync/backend/FirestoreBackend.ts` | 671 | 2 / 5 |
| `reader/engine/epubTheming.ts` | 666 | 4 / 3 |
| `library/import/extract.ts` | 649 | 3 / 3 |
| `google/genai/GeminiClient.ts` | 610 | 1 / 2 |
| `reader/session/ReadingSessionRecorder.ts` | 589 | not measured |
| `reader/engine/offscreen/offscreen-renderer.ts` | 587 | 1 / 3 |
| `search/SearchSession.ts` | 480 | 4 / 2 |
| `google/genai/embedding/GeminiEmbeddingClient.ts` | 447 | 1 / 1 |
| `google/drive/DriveMetadataService.ts` | 440 | not measured |
| `chinese/engine/ChineseContentProcessor.ts` | 425 | not measured |
| `google/drive/DriveClient.ts` | 411 | not measured |

The low importer counts are the main enabler: almost every large file has
one to four production importers, so a split that keeps the original path
as the public entry point touches very few call sites.

Test files over 900 lines (they constrain how source can be split, see §3):
`EpubJsEngine.test.ts` 1842, `SyncOrchestrator.lifecycle.test.ts` 1766,
`ImportOrchestrator.units.test.ts` 1524, `SearchSession.test.ts` 958,
`EmbeddingIndexer.test.ts` 942.

## 2. Constraints that shape every step

- **Boundary rule.** `.dependency-cruiser.cjs` `domains-no-store` (line
  110, severity error, baseline 0) forbids `src/domains` importing
  `store|hooks|components|layouts|app` except `store/yjs-provider.ts`.
  Every split below stays inside one domain directory, so it cannot add a
  violation; the risk is only `no-circular` / `no-circular-runtime`
  (lines 21, 33) when a class and its extracted helpers import each other.
  Rule: extracted modules never import the file they came out of; shared
  types go to a leaf `types.ts`/existing `contract.ts`.
- **Aliases.** Within-subtree imports stay relative (AGENTS.md rule 6).
  No new alias is needed; cross-root importers keep `@domains/...` and
  must keep resolving, so each step keeps the old path exporting the same
  names (the file stays as the entry point; no new barrel files — knip
  runs at zero findings and flags unused re-exports).
- **Contract registry / generated docs.** `architecture.md` and
  `src/domains/README.md` are rendered from registries by
  `src/app/docs/registryDocs.ts` and drift-gated by
  `src/app/docs/docs.test.ts`. Not verified here: whether the registry
  names individual files (e.g. `sync/core/ports.ts`, `genai/contract.ts`).
  Each step must run `npm run docs:generate` and commit any diff; steps
  that move a registry-named file must update the registry in the same PR.
- **Tests move with source (program rule 1).** When symbols move from
  `Foo.ts` to `fooPart.ts`, their tests move into a co-located
  `fooPart.test.ts` in the same PR, as plain `describe` blocks (and
  `describe('regression: …')` blocks travel with the code they pin). No
  per-bug files are created. Coverage totals must stay ≥
  `coverage-baseline.json`, so tests move, never get dropped.
- **`vi.mock` is lint-banned** in engine/provider/data directories, so
  extracted pure modules must be testable by direct import, which is the
  point of the seams below.
- **Ratchets.** `lint-debt-allowlist.json` keys may be per-file (not
  verified). A file split can move counted lint debt to a new path; the
  PR must keep totals equal or lower and update the allowlist paths, not
  the counts upward.

## 3. Proposals per module

### 3.1 `chinese/engine/polyphonic.ts` (1972) — data vs rules

Shape: `PolyphonicEntry` (line 60), the literal table
`POLYPHONIC_ENTRIES` (lines 73–~1760, about 85% of the file),
`buildLookup`/`getLookup` (1763, 1789), context rules `hasDisposal`
(1848) and `particleReading` (1861), and the one entry point
`applyPolyphonicOverrides` (1929).

Target:

- `chinese/engine/polyphonic/entries.ts` — `PolyphonicEntry`,
  `POLYPHONIC_ENTRIES` (pure data, no imports).
- `chinese/engine/polyphonic/lookup.ts` — `buildLookup`, `getLookup`,
  `WordOverrides`.
- `chinese/engine/polyphonic/particleRules.ts` — `charSet`, `wordSet`,
  the sets at 1794–1847, `hasDisposal`, `particleReading`.
- `chinese/engine/polyphonic.ts` stays as entry: `applyPolyphonicOverrides`
  plus re-export of what the 1 importer and 1 test use.

Seam: all pure, no IO. Tests: `polyphonic.test.ts` (413) stays for the
entry point; table-integrity assertions (duplicates, reading counts) move
to `entries.test.ts`, particle cases to `particleRules.test.ts`.
Risk: low; only hazard is bundle placement if the table is lazily
chunked today (check `npm run check:worker-chunk` — read how
`polyphonic` is imported before moving). Optional follow-up, separately
justified: split the table by initial/frequency band only if a reviewer
finds the single 1700-line data file hard to edit; otherwise leave it.
Size: S (mechanical, ~2000 lines moved, <50 changed).

### 3.2 `reader/engine/EpubJsEngine.ts` (936)

Shape: module helpers (52–169: `flattenToc`, `chineseLanguageTag`,
`findAnchor`, `decodeFragment`, `installBodyWritingMode`,
`installSidewaysMoveTo`), book lifecycle (`createEpubJsBook` 170,
`destroyEpubJsBook` 185), then the class (215) with distinguishable
clusters: navigation/location (305–332, 792–851), ranges/rects/views
(342–391, 756–791), TOC and nav labels (392–452, 565–643), anchors and
section resolution (453–564), section text loading (644–700), selection
(710–745), event wiring (852+).

Target (class stays the `ReaderEngine` implementation; clusters become
collaborators taking the `Book`/`Rendition` they need):

- `reader/engine/epubjs/book.ts` — `createEpubJsBook`, `destroyEpubJsBook`.
- `reader/engine/epubjs/verticalWritingPatches.ts` —
  `installBodyWritingMode`, `installSidewaysMoveTo`, `WritingModePrototype`.
- `reader/engine/epubjs/toc.ts` — `flattenToc`, `normalizeToc` body,
  `navItemByFile`, `navLabelsBySpineIndex`, `getNavLabel` logic (pure
  over `NavigationItem[]` + package index).
- `reader/engine/epubjs/anchors.ts` — `findAnchor`, `decodeFragment`,
  `anchorAt`/`anchorPoint`/`resolveTarget` logic.
- `reader/engine/epubjs/sectionText.ts` — `loadSectionText`,
  `loadTextSource`, `dropTextSource` (owns its cache).
- `reader/engine/epubjs/engineLocation.ts` — `toEngineLocation`,
  `isAtEnd`, `registryIsPartial` (pure given `Location` + lengths).
- `EpubJsEngine.ts` keeps constructor, `destroy`, delegation, `emit`,
  `wireRenditionEvents`; target ≤ ~350 lines.

Seams: `toc`, `anchors` (given a `Document`), `engineLocation` are pure;
`book`, `verticalWritingPatches`, `sectionText` touch epub.js internals
(`epubjsInternals.ts`). Tests: `EpubJsEngine.test.ts` (1842) is the
constraint — read it first to see whether it drives everything through
the class. Blocks that only exercise TOC/anchor/location logic move to
`epubjs/toc.test.ts` etc.; class-level lifecycle/event tests stay. Do
this one cluster per PR so each test move is reviewable. Risk: medium —
the class holds shared mutable state (caches, rendition handle); extract
pure functions first and leave state in the class until a cluster's
state is clearly private to it (`sectionText` is the likely first
stateful one). `FakeReaderEngine.ts` (316) must keep conforming to
`ReaderEngine.ts`; no interface change is proposed.
Size: 4 PRs, S/M each.

### 3.3 `reader/engine/epubTheming.ts` (666)

Three responsibilities already visible in the test file names
(`epubThemingPure.test.ts` 304, `epubThemingApply.test.ts` 844):

- `reader/engine/theming/cssUnits.ts` — `REFERENCE_ROOT_PX` (48),
  `normalizeAbsoluteToRem` (120), `normalizeFontFamily` (270).
- `reader/engine/theming/themeSpec.ts` — `ReaderThemeSpec` (275),
  `computeFontScale` (316), `buildForcedStylesCss` (350). Pure.
- `reader/engine/theming/applyTheme.ts` — `registerBaseThemes` (241),
  `emptyThemeSheets`, `removeStaleThemeSheets`, `applyReaderTheme` (426).
  Rendition IO.
- `reader/engine/theming/contentNormalize.ts` — `isCjkSection` (509),
  `normalizeContentCss` (539), `applyNeutralPresentation` (620),
  `BOTTOM_SPACER_PX`, `injectContentExtras` (633). DOM IO.
- `epubTheming.ts` remains as the entry re-exporting the names its 4
  importers use, or the 4 importers are repointed and the file deleted
  (preferred once knip confirms nothing else needs it).

Tests: rename-with-move, since the two test files already match the
pure/apply cut: `epubThemingPure.test.ts` → `theming/themeSpec.test.ts`
(+ `cssUnits.test.ts`), `epubThemingApply.test.ts` →
`theming/applyTheme.test.ts` + `contentNormalize.test.ts`. Risk: low.
Size: M (one PR).

### 3.4 `reader/engine/offscreen/offscreen-renderer.ts` (587)

Exports: `withinChapterTimeLimit` (34), `isHeavyMediaAsset` (99),
`tableMarkupOf` (105), `assetReferenceMatcher` (143),
`ProcessedChapter`/`OffscreenExtractionResult` (278, 290),
`extractContentOffscreen` (300, ~290 lines in one function).

Target: `offscreen/assetFilters.ts` (`isHeavyMediaAsset`,
`assetReferenceMatcher`, the unexported helpers at 143–277 — read
first), `offscreen/tableMarkup.ts` (`tableMarkupOf`),
`offscreen/timeLimit.ts` (`withinChapterTimeLimit`); the renderer keeps
`extractContentOffscreen` and the result types. Then, as a separate
riskier step, break the 290-line function into per-chapter stages (read
first; no cut proposed blind). Tests: `offscreen-renderer.test.ts` (877)
blocks for the pure helpers move to the new co-located files. Note
`library/import/extract.ts` imports `ProcessedChapter` (used at
`extract.ts:407,419`), so the types must stay exported from the same
path or move to `chapterShape.ts`, which already exists. Risk: low for
helpers, medium for the function split. Size: S + M.

### 3.5 `library/import/ImportOrchestrator.ts` (788) and `extract.ts` (649)

`ImportOrchestrator` clusters: queue/pump (173–199), public jobs
(`importFile` 200, `importFiles` 224, `restore` 305), pipeline
(`runImport` 388, `replaceExisting` 491, `registerNew` 564), duplicate
detection (`findExistingBookIdByFilename` 597, `isSameBook` 616,
`findGhost` 638), source expansion (`expandToSources` 708), mappers
(763–788).

Target:

- `library/import/jobQueue.ts` — the two-lane queue and `pump`,
  `pendingCount` (generic over a job thunk; no domain imports).
- `library/import/duplicateDetection.ts` — `isSameBook`, `findGhost`,
  `findExistingBookIdByFilename` as pure functions over an inventory
  snapshot passed in (today they read via `this.deps`). Check overlap
  with the existing `identity.ts` first; merge there if it is the same
  concern.
- `library/import/sources.ts` — `expandToSources`, `ImportSource`
  (archive expansion; uses `zip.ts`).
- `library/import/importErrors.ts` — `plainReason`, `toAppError`;
  `toBookMetadata` joins `metadata.ts`.
- `ImportOrchestrator.ts` keeps types, deps, public methods, and the
  three pipeline methods; target ~400 lines.

`extract.ts`: `extractPreamble` (223–387, with `withTextsReadOnce` 202)
→ `extractPreamble.ts`; `ChapterMapping`, `toCacheTtsPrep`,
`mapChapters` (388–482, pure) → `mapChapters.ts`; `extract.ts` keeps the
extraction types (62–132) and `extractBook` (483+).

Tests: `ImportOrchestrator.units.test.ts` (1524) — by its name it
already targets units; its duplicate-detection and queue blocks move to
`duplicateDetection.test.ts` / `jobQueue.test.ts`.
`extract.branches.test.ts` (702) and `extract.test.ts` (293) split along
preamble/mapChapters/extractBook. Risk: medium for duplicate detection
(it decides whether an import replaces a user's book — behaviour must be
byte-identical; move, do not rewrite); low for the rest.
Size: 3 PRs for the orchestrator (S, M, S), 1 M PR for `extract.ts`.

### 3.6 `sync/core/SyncOrchestrator.ts` (842)

Clusters: tie parking helpers (54–75), auth routing
(`handleAuthStateChange` 165, `routeUnassignedClient` 247), connect
sequence (`connect` 294 → `attachProvider` 510, about 240 lines),
workspace façade (576–632, thin delegations), status/listeners
(633–658), diagnostics and repair (`getDiagnostics` 659,
`probeRemoteDiagnostics` 686–775, `repairUploadMissing` 776), getters.

Target, lowest risk first:

- `sync/core/diagnostics.ts` — `probeRemoteDiagnostics` body and
  `getDiagnostics` assembly as functions over explicit inputs (~120
  lines, read-only paths).
- `sync/core/tieParking.ts` — `parkTie`, `isChoiceOwed`, `parkedTie`
  (pure string codec).
- `sync/core/connectSequence.ts` — `ConnectSequence`, `runConnect`,
  `connectWorkspace`, `performCleanSync`, `attachProvider`, `endConnect`
  as a collaborator object constructed with the orchestrator's deps.
  This is the high-value, high-risk cut.
- The workspace façade stays: it is thin and is the public API its 3
  importers use.

Tests: five `SyncOrchestrator.*.test.ts` files (4958 lines incl. the
rest of the directory) drive the class. Keep them on the class for the
connect extraction (they are the safety net; moving them at the same
time removes it), and only add `tieParking.test.ts` /
`diagnostics.test.ts` for the pure parts, moving the matching blocks.
Risk: high for `connectSequence` — ordering, cancellation and
sequence-staleness checks are the kind of logic where a "pure move"
silently changes `this` capture or await ordering. Do it last, alone,
with `SyncOrchestrator.lifecycle.test.ts` and `.characterization.test.ts`
unchanged in that PR. Also relevant: the `domains-no-store` carve-out
comment says the `yjs-provider.ts` exception should be deleted after a
"staged-swap"; check whether that is still pending before reshaping deps.
Size: S, S, L.

### 3.7 `sync/backend/FirestoreBackend.ts` (671)

Clusters: path builders (126–144), workspace CRUD and liveness
(145–265), purge (`purgeSubcollection` 266, `purgeStoragePrefix` 290,
`purgeWorkspace` 307–422), artifact methods (423–526, multi-line
signatures not captured — read first), `connect` (527–606),
`describeProvider` (607).

Target: `sync/backend/firestore/paths.ts` (pure),
`firestore/purge.ts` (functions taking `Firestore`/`StorageReference`),
`firestore/artifacts.ts`, `firestore/connect.ts` (+ `describeProvider`);
`FirestoreBackend.ts` keeps the class implementing `SyncBackend` by
delegation. The existing tests are already split the same way
(`FirestoreBackend.crud.test.ts` 740, `.purge.test.ts` 460), so
`.purge.test.ts` becomes `firestore/purge.test.ts` if it can call the
functions directly, otherwise it stays on the class. Risk: medium —
purge is destructive remote IO; the emulator-gated rules suite in
TESTING.md should be run for that PR. `MockBackend.ts` (306) and
`MockFireProvider.ts` (332) are test doubles living beside production
code; proposing to move them is out of scope here (check how
`src/test/harness/` and the production "mock backend" selection use
them first). Size: S (paths), M (purge), M (artifacts + connect).

### 3.8 `search/EmbeddingIndexer.ts` (695) and `SearchSession.ts` (480)

`search/` is a flat directory of 15 source files mixing three concerns:
lexical search session + worker protocol (`SearchSession`, `protocol`,
`workerFactory`, `scriptVariants`, `offsetRange`), embedding indexing
(`EmbeddingIndexer`, `chunker`, `sectionHash`, `artifactBlob`,
`embeddingPort`), and ranking/fusion (`semanticRank`, `rrf`,
`sentenceScores`, `queryEmbeddingCache`).

Step A (file split, no directory move): from `EmbeddingIndexer.ts`
extract `search/embeddingRows.ts` (`toArrayBuffer` 90,
`materializeRowSection` 118, `indexByHref` 133, `upsertByHref` 142),
`search/embeddingRateLimit.ts` (`rateLimitWaitMs` 225,
`isDailyExhaustion` 233) and `search/spineOrder.ts` (`spineOrdinalFrom`
658, `orderOutward` 683). All pure. The class (276–657) contains at
least one very long method (`embedSections` 472–~657); splitting that is
a separate read-first step. Matching blocks of
`EmbeddingIndexer.test.ts` (942) move to the new files.

Step B (directory regrouping into `search/lexical`, `search/embedding`,
`search/ranking`): cosmetic relative to its cost — it rewrites every
relative import, every `@domains/search/...` importer, and possibly
worker entry paths checked by `npm run check:worker-chunk`. Recommend
deferring until after Step A and doing it with
`scripts/codemod-aliases.mjs`-style tooling, or not at all.

`SearchSession.ts` at 480 is borderline; only extract
`memoizingTextSource` (165) and the two tail helpers (460, 473) if a
later change needs them. No step proposed.
Size: A = M; B = L, low value.

### 3.9 `google/genai/GeminiClient.ts` (610) and `embedding/GeminiEmbeddingClient.ts` (447)

Both files carry the same small helpers: `estTokens`
(`GeminiClient.ts:140`, `GeminiEmbeddingClient.ts:83`, different
signatures) and `generateLogId` (`GeminiClient.ts:97`,
`GeminiEmbeddingClient.ts:151`). `GeminiClient` has one ~275-line method
between `coolDownUnavailable` (316) and `generateText` (592) holding the
rotation/retry/cooldown loop.

Target:

- `google/genai/logId.ts` — single `generateLogId` (confirm the two are
  identical first; if they differ, keep both and say why in a comment).
- `google/genai/requestLogging.ts` — `serializeWithoutImages` (157),
  `pickUsage` (222), `GeminiUsage`; sits next to existing `logging.ts`
  (merge if same concern).
- `google/genai/modelRotation.ts` — `GENAI_ROTATION_MODELS` (84),
  `UNAVAILABLE_COOLDOWN_MS`, `OVERLOADED_RETRY_DELAY_MS`,
  `rotationStepMessage` (211), `modelsToTry`, `coolDownUnavailable`, and
  the loop as a function `runWithRotation(models, attempt, governor,
  clock)`. Read-first; this is the valuable cut because rotation policy
  becomes testable without a fake SDK.
- `GeminiEmbeddingClient`: leave at 447 apart from the `logId` reuse.

Tests: `GeminiClient.test.ts` (768) rotation/cooldown blocks move to
`modelRotation.test.ts`. `features/features.fuzz.test.ts` (573) is
unaffected. Risk: medium (quota/cooldown behaviour costs users real API
quota if wrong). `contract.ts` may be registry-named (C-contract
inventory) — do not move it. Size: S, S, M.

## 4. Sequence (independent PR-sized steps, value/risk ordered)

| # | Step | Size | Risk | Why here |
|---:|---|---|---|---|
| 1 | `polyphonic` data/rules split (§3.1) | S | low | biggest file, pure, 1 importer |
| 2 | `epubTheming` → `theming/` (§3.3) | M | low | tests already split along the seam |
| 3 | `EmbeddingIndexer` pure helpers (§3.8 A) | M | low | pure, 1 importer |
| 4 | `offscreen-renderer` helpers (§3.4) | S | low | pure |
| 5 | `extract.ts` preamble/mapChapters (§3.5) | M | low | clear function boundaries |
| 6 | `SyncOrchestrator` tieParking + diagnostics (§3.6) | S+S | low | read-only paths |
| 7 | `GeminiClient` logId/requestLogging (§3.9) | S | low | removes duplication |
| 8 | `FirestoreBackend` paths, then purge (§3.7) | S+M | medium | run emulator suite |
| 9 | `ImportOrchestrator` queue, sources, errors (§3.5) | S+S | low | |
| 10 | `EpubJsEngine` toc → anchors → location → sectionText (§3.2) | 4×S/M | medium | one cluster per PR |
| 11 | `ImportOrchestrator` duplicate detection (§3.5) | M | medium | user-data decision logic |
| 12 | `GeminiClient` `modelRotation` (§3.9) | M | medium | read-first |
| 13 | `FirestoreBackend` artifacts + connect (§3.7) | M | medium | |
| 14 | `SyncOrchestrator` `connectSequence` (§3.6) | L | high | last, alone, tests untouched |
| — | `search/` directory regrouping (§3.8 B) | L | low value | defer or drop |

Steps 1–9 have no ordering dependency on each other. Per-step gate is
the full AGENTS.md list; the ones most likely to trip on a pure move are
`npm run knip` (leftover re-exports), `npm run depcruise:check`
(cycles), `npm run lintdebt:check` (per-path allowlist),
`npm run check:worker-chunk` (chunk placement for chinese/search), and
the docs drift gate.

## 5. Open questions to resolve before starting

1. Does the docs registry or `lint-debt-allowlist.json` key on any of
   the file paths above? (Determines whether a move is a one-file or a
   three-file PR.)
2. Is `polyphonic.ts` deliberately one module for chunking reasons?
3. Does `EpubJsEngine.test.ts` reach private state (casts), which would
   break when state moves into collaborators?
4. Files over 400 lines not analysed here: `reader/session/
   ReadingSessionRecorder.ts` (589), `google/drive/DriveMetadataService.ts`
   (440), `google/drive/DriveClient.ts` (411),
   `chinese/engine/ChineseContentProcessor.ts` (425). They were outside
   the directories named in the brief and need the same measurement.
