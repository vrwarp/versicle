# Module breakdown proposal — `src/lib/tts`

Status: PROPOSAL (nothing here is implemented). Drafted from a read-only
survey of the tree on branch `claude/practical-tesla-5oim93`. Line numbers
are from that snapshot and will drift; re-measure before each step.

## 1. Measurements

`find src/lib/tts -name '*.ts' | grep -v .test. | xargs wc -l` → 17,296
source lines (tests are a further ~17.8k).

| Area | Source lines | Test lines |
| --- | --- | --- |
| top level (`src/lib/tts/*.ts`) | 7,958 | 10,346 |
| `engine/` | 5,434 | 3,517 |
| `providers/` | 3,693 | 3,936 |
| `processors/` | `Sanitizer.ts` 138 + `RegexPatterns.ts` | — |

Files at or over ~400 lines:

| File | Lines | Shape | Importers (outside own test) |
| --- | --- | --- | --- |
| `engine/PlaybackController.ts` | 1,834 | one class (`:67`), ~65 methods | `engine/WorkerTtsEngine.ts`, `test/harness/ttsSim/rig.ts`, `engine/engineParity.inprocess.test.ts` |
| `engine/engineParityScenarios.ts` | 1,010 | test-support: one `describeEngineParity` (`:227`) | the two `engineParity.*.test.ts` |
| `noteTail.ts` | 934 | ~45 module-private helpers/regexes, 4 exports | `ReferenceSectionDetector.ts`, `test/replay/genaiLogReplay.ts` |
| `providers/PiperRuntime.ts` | 614 | `fetchWithBackoff` (`:113`), `stitchWavs` (`:135`), class (`:208`) | `PiperProvider.ts`, `FakePiperRuntime.ts`, `ttsSim/piper.test.ts` |
| `TextSegmenter.ts` | 609 | constants + one class (`:131`) | 6 prod files incl. `store/useTTSSettingsStore.ts`, `components/reader/TTSAbbreviationSettings.tsx`, `lib/ingestion/sentence-extraction.ts` |
| `ReferenceSectionDetector.ts` | 554 | class (`:145`) + 3 exported pure fns | `SectionAnalysisDriver.ts`, `detectionTelemetry.ts`, `test/replay/genaiLogReplay.ts` |
| `QueueModel.ts` | 502 | one class (`:33`) | `engine/` only (PlaybackController, AnalysisApplier, DragnetGesture, MediaMetadataPublisher) |
| `providers/BaseCloudProvider.ts` | 467 | governor global (`:33-47`) + abstract class (`:65`) | 5 cloud providers, `PiperProvider.ts`, `app/google/wireGoogle.ts` |
| `MediaSessionManager.ts` | 454 | one class (`:69`); `setMetadata` spans `:192-421` | `PlatformIntegration.ts`, `engine/WorkerTtsEngine.ts` |
| `providers/WebSpeechProvider.ts` | 417 | 3 helpers + class (`:68`) | (registry) |

Largest test suites, which must travel with their source (program rule 1):
`engine/PlaybackController.test.ts` 1,747; `TextSegmenter.test.ts` 1,203
(+ `.fuzz`/`.perf`); `noteTail.test.ts` 749; `ReferenceSectionDetector.test.ts`
652; `QueueModel.test.ts` 649; `MediaSessionManager.test.ts` 475.

Boundary tooling that constrains the moves:

- `.dependency-cruiser.cjs` has no rule whose path pattern names
  `lib/tts` subdirectories specifically (only `worker-no-state-typegraph`,
  `:150`, mentions the tts worker). Intra-`lib/tts` moves therefore do not
  change depcruise counts by themselves, but the worker typegraph rule
  still applies to anything the worker bundle reaches.
- `eslint.config.js:588` and `:622` key the `vi.mock` bans on the globs
  `src/lib/tts/engine/**` and `src/lib/tts/providers/**`. Any file moved
  INTO those dirs becomes subject to the ban; any file moved OUT escapes
  it. New sibling directories need the ban extended in the same PR
  (the comment at `:583` warns about exactly this silent lapse).
- All paths stay under `@lib/tts/...`; no alias changes are needed.
  Within-subtree imports stay relative (rule 6).
- `check:worker-chunk` guards what lands in the worker bundle — every
  engine/ split must keep module-level side effects out of new files.

## 2. Directory-level problem: the top level mixes four responsibilities

The 7.9k-line top level holds four unrelated concerns side by side:

1. **Text analysis (pure)** — `TextSegmenter`, `TextScanningTrie`,
   `noteTail`, `scriptureDetector`, `TableAdaptationProcessor`,
   `processors/`, `CsvUtils`.
2. **Lexicon** — `LexiconApplier`, `LexiconEngine`, `LexiconService`,
   `systemLexicon`.
3. **Section analysis pipeline (IO: db + GenAI)** —
   `ReferenceSectionDetector`, `SectionAnalysisDriver`,
   `SectionQueueBuilder`, `detectionTelemetry`.
4. **Platform/audio glue (DOM, Capacitor)** — `MediaSessionManager`,
   `PlatformIntegration`, `AudioElementPlayer`, `WebAudioKeepalive`,
   `TTSProviderManager`, `TTSFlightRecorder`, `TaskSequencer`.

Proposed target layout (names are proposals; pick once, in step 0):

```
src/lib/tts/
  text/        TextSegmenter*, TextScanningTrie, scriptureDetector,
               TableAdaptationProcessor, CsvUtils, processors/*
  notes/       noteTail split (see §3.2)
  lexicon/     LexiconApplier, LexiconEngine, LexiconService, systemLexicon
  analysis/    ReferenceSectionDetector split, SectionAnalysisDriver,
               SectionQueueBuilder, detectionTelemetry
  platform/    MediaSessionManager split, PlatformIntegration,
               AudioElementPlayer, WebAudioKeepalive
  queue/       QueueModel split (or keep under engine/, see §3.5)
  engine/      (existing) PlaybackController split
  providers/   (existing) + providers/piper/, providers/cloud/
```

The directory reshuffle is the LOWEST-value, HIGHEST-churn part: ~45
external import sites and every in-flight branch conflict. It is sequenced
last (§5) and is optional; the per-file splits below do not depend on it.

## 3. Per-file proposals

### 3.1 `engine/PlaybackController.ts` (1,834) — highest value

One class implementing `TtsEngine` with distinct method clusters:

| Cluster | Methods (line) | Target |
| --- | --- | --- |
| Sequencing | `assertSequencedMutation` `:410`, `enqueue` `:436`, `enqueueMove` `:1165` | stays (it is the class's spine) |
| Session restore / book binding | `setBookId` `:448`, `restoreQueue` `:559`, `loadSessionWhileWanted` `:653` | `engine/SessionRestorer.ts` |
| Provider lifecycle | `setProviderById` `:685`, `setProvider` `:705`, `recoverWithLocalProvider` `:725`, `restoreConfiguredProvider` `:742`, voices `:768-781` | `engine/ProviderSwitcher.ts` |
| Section navigation | `loadSection` `:789`, `loadSectionBySectionId` `:803`, `skipTo*Section` `:838/:843`, `advanceToNextChapter` `:1783`, `retreatToPreviousChapter` `:1802`, `resegmentInternal` `:1752` | `engine/SectionNavigator.ts` |
| Transport | `play` `:949`, `playInternal` `:992` (~150 lines), `resumeInternal` `:1144`, `pause` `:1177`, `stop`/`stopInternal` `:1200/:1213`, `next`/`prev`, `handlePlaybackEnded` `:1396` | stays in controller; extract `playInternal`'s pure decision steps as functions |
| Seek | `seekTo` `:1275`, `isSeekStillValid` `:1299`, `seekIndexTo` `:1311`, `applySettledSeek` `:1331`, `seek` `:1347`, `isAlreadySpoken` `:1373` | `engine/SeekCoordinator.ts` |
| Snapshot / status | `setStatus` `:1444`, `publishSnapshot` `:1490`, `snapshot` `:1532`, `subscribe` `:1547`, `notify*` `:1563/:1567` | `engine/SnapshotPublisher.ts` |
| Persistence | `persistQueueNow` `:1583` (through ~`:1750`), `savePlaybackState` `:1818` | `engine/QueuePersistence.ts` |
| Preview / bookmark / diagnostics | `preview` `:897`, `captureBookmark` `:941`, `exportDiagnostics` `:1574` | stay, or a small `engine/Preview.ts` |

Seam: the directory already has the pattern to copy — `AnalysisApplier`,
`DragnetGesture`, `MediaMetadataPublisher` are collaborators that take
the `EngineContext` ports plus `QueueModel`. Each extraction follows
that shape: a class/function taking an explicit narrow deps object, no
back-reference to the controller. Pure decisions (is the seek still
valid, which index does a settled seek land on, what does the snapshot
look like for state X) become exported functions testable without a rig.

Tests: `PlaybackController.test.ts` (1,747) stays the owning suite for
behaviour through the public `TtsEngine` surface. Each extracted
collaborator gets its own co-located `Foo.test.ts`; describe blocks that
test only the extracted unit MOVE into it in the same PR (rule 1 — move,
never duplicate, never a per-bug file). The parity suites
(`engineParityScenarios.ts`) are the safety net and must stay untouched
and green across every step. `vi.mock` is banned here — use
`FakeEngineContext`/`FakePlaybackBackend`.

Risks: (a) ordering — everything is serialized through `enqueue`; an
extracted collaborator must never await outside the sequencer or call
`assertSequencedMutation`-guarded QueueModel mutators off-sequence;
(b) the worker path (`WorkerTtsEngine`, `WorkerEngineContext`)
constructs the controller — constructor signature must not change;
(c) this file is the hottest bug-fix target, so each step must be small
and land quickly to limit merge conflict.

### 3.2 `noteTail.ts` (934) — pure, safest large split

Entirely pure text heuristics; public surface is `NoteTail` (`:53`),
`LINKED_RUN_MIN_POSITION` (`:280`), `findNoteTail` (`:858`),
`findNumberedTail` (`:887`), `hasNoteTraces` (`:922`).

```
notes/ (or keep flat as noteTail/*.ts)
  patterns.ts     label/heading/citation regex tables :82-215
                  (NUMBERED_BOOK, TEXT_LABEL_RE, NOTES_HEADING_RE,
                  BIBLIOGRAPHY_HEADING_RE, SOURCE_RE, CJK_*, YEAR, DATE_RE…)
  classify.ts     predicates over one group's text: plainLabel, textLabel,
                  headingText, isNotesHeading, isBibliographyHeading,
                  mayCite, namesSource, printsSource, cites :88-230;
                  mayOpenPart, readsAsHeading, readsAsListed :514-614
  pairing.ts      normalizeLabel, locateIds, fragmentOf, readLabels,
                  pairReferences, pairInTurn :283-445
  cut.ts          countUpTo, lastBetween, entryAt, bestCut, entryGaps,
                  ownContainer, sharedDepth, closesSection,
                  afterInterruptions, neighbour :446-610 + thresholds :240-273
  noteTail.ts     tailFromPairs :620 (~240 lines — split into named
                  phases), findNoteTail, findNumberedTail, hasNoteTraces;
                  re-exports the public surface so importers are unchanged
```

Tests: `noteTail.test.ts` (749) stays as the owning suite for
`findNoteTail`; only add `classify.test.ts`/`pairing.test.ts` when new
direct tests are written. `citation-skipping.integration.test.ts` and
the GenAI log replay (`test/replay/genaiLogReplay.ts`) are the
behavioural pin. Risk: low; regexes with the `g` flag (`ID_ASSERTION_RE`
`:287`) carry `lastIndex` state — keep each next to its only user.

### 3.3 `TextSegmenter.ts` (609)

- `text/segmenterDefaults.ts` — `DEFAULT_ALWAYS_MERGE` `:22`,
  `DEFAULT_SENTENCE_STARTERS` `:29`. These are what
  `store/useTTSSettingsStore.ts` and `TTSAbbreviationSettings.tsx`
  actually need; today they import the whole segmenter to get two arrays.
- `text/segmenterPatterns.ts` — exported `RE_*` constants `:49-88` and
  private ones `:90-125`.
- `text/hanSegmentation.ts` — `splitLongHan` `:264`,
  `beforeOpeningMarks` `:249`, `MAX_HAN_SENTENCE`, CJK marks.
- `text/fallbackSegment.ts` — `fallbackSegment` `:377-533` (~155 lines,
  the no-`Intl.Segmenter` path) as a pure function.
- `TextSegmenter.ts` — class with `segment` `:167`, `mergeText` `:318`,
  `mergeByLength` `:534`; re-exports the constants for compatibility.

Tests: `TextSegmenter.test.ts`, `.fuzz.test.ts`, `.perf.test.ts` and
`Normalization.test.ts` stay put and keep importing the class. The perf
test is the risk: static-method extraction must not add per-call
allocation in the hot merge loop — run the perf file before/after.

### 3.4 `ReferenceSectionDetector.ts` (554)

- `analysis/referenceTail.ts` (pure) — `REFERENCE_ENUMERATOR_RE` `:41`,
  `findLeadingMarkerRun` `:422`, `computeMarkerDropoffIndex` `:488`,
  `isSamePlace` `:513`, `collectReferenceTailIndices` `:531`,
  `computeDeterministicShadow` `:453`, `shadowCfi` `:465`.
- `analysis/detectionTypes.ts` — `DetectorPorts` `:53`,
  `LeadingMarkerRun`, `DetectionObservation` `:85`, `DetectionTelemetry`,
  `DetectionInput`. Lets `detectionTelemetry.ts` depend on types only
  (it currently imports the detector module).
- `ReferenceSectionDetector.ts` keeps the class; `detectInternal`
  (`:217-405`, ~190 lines) is split into named private steps
  (recorded answer → deterministic → GenAI → record) with the retry /
  loading-timeout policy (`:142-143`) as a small pure function.

Tests stay in `ReferenceSectionDetector.test.ts`; pure-function blocks
move to `referenceTail.test.ts` in the same PR.

### 3.5 `QueueModel.ts` (502)

Cohesive but with three separable pure kernels:

- `queue/visibility.ts` — `getNextVisibleIndex` `:353`,
  `getPrevVisibleIndex` `:365`, `getSkipDiagnostics` `:290` as functions
  over `(items, index)`.
- `queue/timing.ts` — `calculatePrefixSums` `:263`,
  `calculateCharsPerSecond` `:450`, `seekToTime` index math `:393`,
  `getCurrentPosition` `:463`, `getTotalDuration` `:478`.
- `queue/tableAdaptations.ts` — body of `applyTableAdaptations`
  `:166-262` (~95 lines) as a pure `(queue, adaptations) → queue`.

`QueueModel` keeps identity (`seal`/`newQueueId`/`replaceQueue`
`:63-79`), the mutation guard (`:54-62`) and listeners. Only imported
from `engine/`, so it could simply move to `engine/queue/` — but that
puts `QueueModel.test.ts` under the engine `vi.mock` ban; check the
suite is mock-free first. Lowest urgency of the six.

### 3.6 `MediaSessionManager.ts` (454)

`setMetadata` (`:192-421`, ~230 lines) is the whole problem: it mixes
artwork resolution, the Capacitor/native branch and the web
`navigator.mediaSession` branch.

- `platform/mediaArtwork.ts` — artwork sizing/fallback/blob-URL logic
  (pure where possible; URL creation behind a tiny port).
- `platform/mediaSessionWeb.ts` / `platform/mediaSessionNative.ts` —
  the two backends behind one `MediaSessionBackend` interface
  (`setMetadata`, `setPlaybackState`, `setPositionState`, action
  handlers `:94-191`).
- `MediaSessionManager.ts` — picks the backend, dedupes metadata.

Tests: `MediaSessionManager.test.ts` (475) stays; backend files get
their own suites only for newly isolated behaviour. Risk: platform
behaviour is only truly verified on device/E2E (lock-screen controls) —
run the relevant Playwright journey and the Android docker build.

### 3.7 `providers/`

- `PiperRuntime.ts` (614) → `providers/piper/`: `wav.ts` (`stitchWavs`
  `:135`, pure), `fetchWithBackoff.ts` (`:113`), `PiperModelCache.ts`
  (`openCache`…`getModelPair` `:250-362`, Cache Storage IO),
  `PiperWorkerHost.ts` (`ensureWorker`…`terminateWorker` `:363-520`,
  worker lifecycle + idle/silence timers), `PiperRuntime.ts` as the
  façade keeping `generate`/`dispose`. Move `PiperProvider.ts`,
  `FakePiperRuntime.ts` and their tests alongside.
- `BaseCloudProvider.ts` (467) → `providers/cloud/`: `quotaGovernor.ts`
  (`ttsGovernor`, `setTtsQuotaGovernor`, `estTtsTokens` `:33-59` — the
  exported mutable `let` at `:33` is a module-global seam imported by
  `app/google/wireGoogle.ts`; isolate it, keep the setter API),
  `synthesisLease.ts` (`:311-346`, abort/lease bookkeeping),
  `BaseCloudProvider.ts` (playback + `fetchAudio`). Concrete cloud
  providers move with it.
- `WebSpeechProvider.ts` (417) — just over threshold; extract only the
  pure helpers (`scriptLanguage` `:21`, `slowestReadingMs` `:42`) if a
  second consumer appears. Otherwise leave.
- `providers/registry.ts` and `describeProviderContract.ts` must be
  updated in the same PR as any provider move; the provider `vi.mock`
  ESLint glob (`eslint.config.js:622`) already covers subdirectories
  via `**`.

### 3.8 `engine/engineParityScenarios.ts` (1,010)

Test support, not production. Split by scenario family into
`engine/parity/{harness.ts,transport.scenarios.ts,seek.scenarios.ts,
section.scenarios.ts,…}` with `describeEngineParity` composing them.
Do this BEFORE 3.1 only if it is cheap; it must not change which
scenarios run (compare the vitest test-name list before/after).
`knip` must still see the files as used.

## 4. Cross-cutting risks

- **Hot files.** PlaybackController, noteTail, TextSegmenter are active
  bug-fix targets. Pure code-motion PRs must be rebased immediately
  before merge and contain zero behaviour change (`git diff --color-moved`
  reviewable).
- **Ratchets.** Splitting files can move per-file entries in
  `lint-debt-allowlist.json` and `coverage-baseline.json`; update the
  keys in the same PR, totals must not regress. Run `npm run
  depcruise:check`, `lintdebt:check`, `knip`, `check:worker-chunk`.
- **Generated docs.** If `architecture.md`'s module map lists any moved
  path, run `npm run docs:generate` (never hand-edit).
- **Worker bundle.** New engine files must be side-effect free at module
  scope; `worker-no-state-typegraph` must not gain edges.
- **Re-export shims.** Keep the old module path re-exporting for one PR
  at most, then migrate importers and delete the shim (knip will flag a
  forgotten one).

## 5. Sequence (independent PR-sized steps, by value/risk)

| # | Step | Size | Risk | Why here |
| --- | --- | --- | --- | --- |
| 1 | `noteTail` → patterns/classify/pairing/cut (§3.2) | M (~900 lines moved, 0 logic) | low | pure, 2 importers, strong pins |
| 2 | `TextSegmenter` defaults + patterns out; store/component import defaults only (§3.3) | S | low | removes a UI→segmenter edge |
| 3 | `ReferenceSectionDetector` pure fns + types out (§3.4) | S | low | unlocks types-only telemetry import |
| 4 | `PiperRuntime` → `wav`/`fetchWithBackoff`/model cache (§3.7), no dir move yet | S–M | low | pure + IO seam, fake exists |
| 5 | `PlaybackController`: extract `QueuePersistence` (§3.1) | M | medium | biggest single block (~190 lines), least entangled with transport |
| 6 | `PlaybackController`: extract `SnapshotPublisher` | S–M | medium | pure snapshot shaping becomes unit-testable |
| 7 | `PlaybackController`: extract `SeekCoordinator` | M | medium-high | seek validity races; parity suite is the pin |
| 8 | `PlaybackController`: extract `ProviderSwitcher` + `SessionRestorer` | M | medium-high | recovery paths |
| 9 | `PlaybackController`: extract `SectionNavigator`; decompose `playInternal` | M–L | high | core transport; do last, alone |
| 10 | `MediaSessionManager` backends + artwork (§3.6) | M | medium (device-only verification) | needs E2E + Android run |
| 11 | `QueueModel` pure kernels (§3.5) | S–M | low | modest payoff |
| 12 | `BaseCloudProvider` governor/lease out (§3.7) | S | low-medium | isolates module-global |
| 13 | `TextSegmenter` Han + fallback extraction | M | medium (perf) | gate on perf test |
| 14 | `engineParityScenarios` split by family (§3.8) | M | low | test-only hygiene |
| 15 | Directory reshuffle (§2), one subtree per PR via codemod | L (mechanical) | low logic / high conflict | optional; only when the tree is quiet |

Target after steps 1–13: no production file in `src/lib/tts` over ~500
lines except the `PlaybackController` transport core (expected ~600–700).

## 6. Not verified in this survey

- Exact internal boundaries inside `tailFromPairs`, `playInternal`,
  `detectInternal`, `setMetadata` and `persistQueueNow` were sized from
  method start lines, not read line-by-line; the first task of each
  step is to confirm the cut points.
- Whether `lint-debt-allowlist.json` / `coverage-baseline.json` key on
  these file paths was not checked.
- No gate command was run for this document (docs-only change).
