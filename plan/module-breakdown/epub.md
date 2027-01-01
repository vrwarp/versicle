# Module breakdown proposal — `src/lib/epub`, `src/lib/ingestion`, `src/lib/ingestion.ts`

Status: PROPOSAL (nothing here is implemented). Measured on branch
`claude/practical-tesla-5oim93`; line numbers drift, symbol names are the
stable reference. Every step is a pure move (no behaviour change) unless it
says otherwise.

## 1. Measurements

14.2k lines total, tests included. Source files over ~400 lines:

| File | Lines | Test | What is mixed in it |
|---|---|---|---|
| `epub/structure/coverResolver.ts` | 1205 | 937 | filename heuristics, XHTML/SVG page reading, CSS background scanning, entity/name matching, the `CoverSearch` IO class, size-based choice |
| `ingestion/sentence-extraction.ts` | 928 | 929 | citation/footnote-marker detection, exponent speech, DOM visibility filters, the extraction walker, sync/async drivers |
| `epub/structure/packageMetadata.ts` | 885 | 658 | OPF `<metadata>` parsing, personal-name parsing (Latin + Chinese), author selection, title cleaning |
| `epub/structure/headings.ts` | 742 | 853 | ordinal grammar, front/back-matter naming, typographic heading detection |
| `epub/structure/copyrightPage.ts` | 725 | 665 | CIP block parsing, Chinese imprint parsing, copyright-notice reading, title-page reading, the async `resolveTitleAndAuthor` / `resolveLanguage` resolvers |
| `epub/remoteEpub.ts` | 488 | 467 | generic ZIP range reader + EPUB preview/identity built on it |
| `epub/structure/tocLabels.ts` | 478 | 638 | label quality predicates, label repair, TOC-source choice |

Under the threshold and left alone: `textBlocks.ts` (378), `storedToc.ts`
(271), `tocResolver.ts` (224), `packageModel.ts` (223), `bookStructure.ts`
(152) and the small leaf files (`paths`, `markup`, `navParser`,
`packageIndex`, `imageProbe`, `textEncoding`, `titleRequests`,
`readingOrder`).

External importers (files outside the two directories, by specifier):
`@lib/ingestion/sentence-extraction` 13, `@lib/ingestion/extraction-version`
6, `@lib/epub/remoteEpub` 5, `structure/headings` 4, `structure/tocLabels` 3,
`structure/paths` 3, `@lib/ingestion` 2, then 1–2 each for `tocResolver`,
`textEncoding`, `textBlocks`, `readingOrder`, `packageModel`, `markup`,
`bookStructure`, `titleRequests`, `packageIndex`, `navParser`. Nobody outside
imports `coverResolver`, `packageMetadata` or `copyrightPage` directly —
the three largest epub files are reached only through `bookStructure.ts:9`
and `remoteEpub.ts:28`, so splitting them touches no consumer.

Importing directories: `domains/library/import` (7 files),
`domains/reader/engine/offscreen` (4), `app/boot` (4),
`domains/reader/engine` (3), `domains/library` (3), plus `test/harness`,
`kernel/cfi`, `hooks`, `components/library`.

Internal dependency order (leaf first), from the import lines:
`paths`, `markup` → `packageModel`, `packageIndex`, `navParser`,
`textBlocks` → `tocResolver`, `headings`, `packageMetadata` → `tocLabels`,
`coverResolver`, `copyrightPage` → `bookStructure` → `remoteEpub`.
`sentence-extraction.ts:9-10` reaches across into `epub/structure/markup`
and `epub/structure/paths`.

## 2. Boundary facts that constrain the plan

- `.dependency-cruiser.cjs` has only two `src/lib` rules —
  `lib-not-to-store` (line 79) and `lib-not-to-components` (line 89). No rule
  names `src/lib/epub` or `src/lib/ingestion`, so moving files *within*
  those directories changes no rule and no baseline count.
- `src/lib/ingestion.ts:6-11` is a façade that re-exports from
  `@domains/library/import/metadata` and `.../validate` — a `lib → domains`
  upward edge that no rule forbids today. It has 2 importers. See step 8.
- `@lib/` alias covers everything here; in-subtree imports stay relative
  (program rule 6). Two existing files break the within-subtree convention
  the other way and should be normalised when touched:
  `copyrightPage.ts:25` (`../../language-utils`, fine — same root) and
  `copyrightPage.ts:28` (`@lib/entity-resolution` from inside `src/lib`,
  harmless but inconsistent).
- `kernel/cfi` imports from here (2 files). `kernel-imports-nothing`
  (line 62) is at error, so those must be type-only or test files; confirm
  before moving the symbols they use, and keep those specifiers stable.
- No `vi.mock` ban applies to these directories (`eslint.config.js:571-644`
  covers `lib/tts/engine` and `lib/tts/providers` only). The suites here use
  real DOM fixtures; keep it that way.

## 3. Ground rules for every step

1. **Keep the old path as a barrel** for any file with external importers
   (`headings.ts`, `tocLabels.ts`, `remoteEpub.ts`, `sentence-extraction.ts`)
   so a step is a pure internal move; delete the barrel in a follow-up that
   only rewrites specifiers. `knip` (gate 7) will flag a barrel export nobody
   uses — prune rather than ignore.
2. **Tests move with their source (program rule 1).** When `Foo.ts` splits
   into `a.ts` + `b.ts`, the `describe` blocks of `Foo.test.ts` are *moved
   verbatim* into `a.test.ts` / `b.test.ts`, including every
   `describe('regression: …')` block, which goes to the file that now owns
   the code under test. No assertion is dropped or rewritten in a move PR.
   Tests that exercise the orchestrating entry point stay with the entry
   point. Test count before/after must match (`npx vitest run <dir>
   --reporter=json`); `coverage-baseline.json` must not drop.
3. **Seam first.** Each split separates pure string/DOM logic (no `await`,
   no port) from the part that reads through a port (`CoverSourcePort`,
   `BookTextSource`, `RangeReader`). The pure halves get the bulk of the
   tests.
4. One file split per PR. Gate per PR: the full list in `TESTING.md`; the
   ones that can actually fail here are lint (alias rule), `tsc -b`, the
   directory's vitest suites, `depcruise:check` (`no-circular`), `knip`,
   `check:worker-chunk` (extraction runs in a worker — a barrel must not
   pull a DOM-only module into the worker chunk), `coverage`.

## 4. Per-file proposals

### 4.1 `structure/coverResolver.ts` (1205) → `structure/cover/`

| New file | ~Lines | Symbols (current line) | Seam |
|---|---|---|---|
| `cover/types.ts` | 60 | `CoverCandidate` (45), `CoverSourcePort` (59), `CoverPick` (1059), `CoverChoice` (1073), `ImageProbe` (1057), the `Evidence`/`CoverReason` unions | types |
| `cover/names.ts` | 230 | `extensionType` (83), `imageType` (92), `isDocument` (96), `words` (102) and the word lists, `nameTokens` (196), `readName` (215), `saysCover`/`isCoverName`/`isOtherName`/`isTitleName` (256–261), `stem` (264), `readEntry` (271) | pure strings |
| `cover/pageReading.ts` | 260 | `largestOfSrcset` (304), `imageSource` (315), `resolveImage` (338), `isPicturePage` (347), `readPage` (351), `svgProperty`/`shareOfWidth`/`readSvg` (408–436), `unescapeCss`/`backgroundUrl`/`backgroundUrls` (459–491) | pure over a parsed `Document` |
| `cover/nameScan.ts` | 130 | `decodeEntities` (525), `decodeNames` (547), `foldDecoded`/`foldNames`, `WantedNames` (557), `namesIn` (601) | pure text scan |
| `cover/CoverSearch.ts` | 400 | class `CoverSearch` (654–1055) | IO via `CoverSourcePort` |
| `cover/chooseCover.ts` | 150 | `isPlausibleCoverSize` (1079), `isTypicalCoverSize`, `isThumbnail`, `isWide`, `sizeFit` (1101), `isSaidToBeCover`, `outdoes` (1126), `dataUriToBlob` (1133), `chooseCover` | pure ranking + one probe call |

`coverResolver.ts` stays as a ~10-line barrel (importers:
`bookStructure.ts:9`, `remoteEpub.ts:28`) and is deleted in the same PR if
those two are repointed. `CoverSearch` is still 400 lines after the move; a
second, optional PR can lift the strategy methods (`declared` 674,
`referenced` 689, `openingCover` 702, `conventional` 713, `coverPages` 748,
`likelyNames` 759, `behindText` 779, `unused` 798) into functions over a
shared `SearchState`, but only if a reason beyond size appears — they share
the private `claim`/`addImage`/`page` cache and splitting them is not free.

Duplicate to fold while here: `decodeEntities` exists at
`coverResolver.ts:525` and `packageMetadata.ts:139`. Compare them; if
equivalent, one copy moves to `structure/markup.ts`. If they differ, leave
both and say why in a comment (behaviour change → its own PR with tests).

Tests: `coverResolver.test.ts` (937) splits along the same lines; blocks
that build a fake `CoverSourcePort` go to `CoverSearch.test.ts`, size-rule
blocks to `chooseCover.test.ts`. Expect most of it to be port-driven and
stay in `CoverSearch.test.ts`; do not invent new unit tests in the move PR.

Risk: medium. The private helpers are closed over module-level constants
(word lists, `LEAD_IN_TEXT`, `DOCUMENT_EXTENSION` at :81); each constant
must land with its single consumer or in `names.ts`, not be duplicated.

### 4.2 `structure/packageMetadata.ts` (885) → `structure/metadata/`

| New file | ~Lines | Symbols |
|---|---|---|
| `metadata/parse.ts` | 130 | `PackageMetadata` (39), `PackageCredit`, `attribute` (51), `textOf` (59), `parsePackageMetadata` (62) — the only part touching the OPF DOM |
| `metadata/personNames.ts` | 380 | `decodeEntities` (139), `plainText` (155), `trimEnd` (165), `foldedWords` (178), role tables + `kindOfRole`/`kindOfChineseRole`/`strongestKind` (203–224), `isOrganizationName` (239), `isFullName` (279), `readingOrder` (293), `fromSortForm` (309), `readNames` (351), `withoutFullStop` (369), `readPeople` (383), `readChinesePeople` (412), `undoubleName` (462), `isSamePerson` (488), `dedupePeople` (504), `joinNames` (519), `listedNames` (530) |
| `metadata/principalAuthor.ts` | 120 | `companyKey`, `isPublisherOf` (544), `peopleOfSortList` (556), `peopleOf` (567), `PrincipalAuthor` (591), `principalAuthor` (612) |
| `metadata/displayTitle.ts` | 200 | `unbalancedAt` (651), `isTruncatedTitle` (664), `cleanChineseTitle` (686), `cleanTitle` (697), `mainTitle` (721), `isSeriesName` (735), `DisplayTitle` (744) and the function that builds it |

`packageMetadata.ts` remains as a barrel; its only importer outside the
file is `copyrightPage.ts:29-44` (a 15-name import), which is the evidence
that `personNames` is a shared vocabulary and deserves its own module.

Naming hazard: `packageMetadata.readingOrder` (293, a *name* ordering
helper) collides in meaning with `structure/readingOrder.ts` (spine order).
Rename the function to `nameInReadingOrder` in the move PR's follow-up, not
in the move itself.

Note `copyrightPage.ts:231` defines its own `readChinesePeople` next to the
one at `packageMetadata.ts:412` — different signatures; after 4.2/4.3 both
live near each other and the overlap should be reviewed (possible real
duplication, possible bug source).

Risk: low. All pure; no importer outside the directory.

### 4.3 `structure/copyrightPage.ts` (725) → `structure/identity/`

The file name no longer describes the contents: it exports
`resolveTitleAndAuthor` (614) and `resolveLanguage` (699).

| New file | ~Lines | Symbols |
|---|---|---|
| `identity/pageLines.ts` | 60 | `pageLines` (58), `mayBeCopyrightPage` (88), `stripMarkup` (656), `openingText` (675) |
| `identity/cip.ts` | 160 | `recase` (98), `peopleIn` (109), `asWritten` (120), `invertMainEntry` (131), `parseNamesLine` (148), `parseTitleStatement` (164), `parseCipBlock` (182) |
| `identity/chineseImprint.ts` | 100 | `isChineseImprint` (206), `imprintField` (213), `readChinesePeople` (231), `parseChineseCip` (260), `readChineseImprint` (274) |
| `identity/copyrightNotice.ts` | 100 | `coversOtherWork` (301), `firstSentence`, `noticeHolders` (313), `rightsHolders` (336), `normalizeTitle`, `readCopyrightLines` (353) |
| `identity/titlePage.ts` | 110 | `parseCoverAlt` (388), `chineseByline` (432), `parseTitlePage` (441) |
| `identity/resolveIdentity.ts` | 170 | `BookIdentity` (47), `BookTextSource` (487), `readFrontMatter` (514), `hasSurname` (569), `isPlaceholderTitle` (585), `isMisattributed` (603), `resolveTitleAndAuthor` (614) |
| `identity/resolveLanguage.ts` | 50 | `resolveLanguage` (699) |

Seam: only `readFrontMatter`, `resolveTitleAndAuthor` and `resolveLanguage`
are async and touch `BookTextSource`; everything else is `string[] → claims`.
The shared private types (`Cataloged`, `CopyrightClaims`, `TitlePageClaims`,
`FrontMatter`) go to `identity/types.ts`.

Tests: `copyrightPage.test.ts` (665) is likely written against
`resolveTitleAndAuthor` with fixture pages; those blocks stay in
`resolveIdentity.test.ts`. Do not rewrite them into unit tests of the now-
exported parsers in the move PR.

Risk: medium — the parsers are currently private; exporting them for the
split widens the surface. Keep them exported only within `identity/` (no
barrel re-export) so knip keeps the surface honest.

### 4.4 `structure/headings.ts` (742) → three files, barrel kept

| New file | ~Lines | Symbols |
|---|---|---|
| `ordinals.ts` | 220 | `Ordinal` (99), `parseOrdinal` (108), `ordinalKind`, `cjkNumber` (160), `numeralOf`, `ordinalNumber`, `sameOrdinal` (201), `notation`, `mayCountSame` (218), `isGroupOrdinal` (225), `isAllCaps`, `presentOrdinal`, `joinOrdinal` (242), `splitTitle` (253), `numberTitle` (265) |
| `matterNames.ts` | 120 | `closeUp` (311), `isSectionWord` (322), `fitsPage`, `typedMatter` (348), `classedMatter` (357), `printedMatter` (365) |
| `headings.ts` | 400 | `HeadingContext`, `ChapterHeading`, `MAX_HEADING_LENGTH`, block predicates (`weight` 408 … `isBoldTitle` 483), `titleKey` (430), `shortenTitle` (491), `openingWords` (502), `isOpeningWords` (521), `findHeading` (530) and its helpers (565–616) |

`headings.ts` re-exports the ordinal API so its 4 external importers and
`tocLabels.ts:13-23` are untouched. `ordinals.ts` has no dependency on
`TextBlock`, which makes it importable from `titleRequests.ts` and the
reader without dragging in block collection.

Risk: low. `headings.test.ts` (853) splits cleanly by `describe` if its
blocks are per-function; check before sizing.

### 4.5 `structure/tocLabels.ts` (478) → two files

- `tocLabelQuality.ts` (~110): `isPlaceholderLabel` (40), `isLowQualityLabel`
  (46), `flatten`, `glossaryLetters`, `oncePerTree`, `emptyEntries` (82),
  `junkEntries` (89), `junkLabelRate` (99).
- `tocSource.ts` (~110): `tocDepth` (373), `TocSourceCandidate` (381),
  `TocChoice` (387), `chooseTocSource` (429) — the only part needing
  `scoreToc` from `tocResolver`.
- `tocLabels.ts` keeps `repairTocLabels` (245) and its helpers (116–216),
  ~260 lines, and re-exports the rest for its 3 external importers.

Lowest priority of the epub splits: it is barely over the threshold.
Worth doing only because `repairTocLabels` is a single ~130-line function
(245–372) that would benefit from being the sole occupant of its file.

### 4.6 `epub/remoteEpub.ts` (488) → `epub/zip/` + `remoteEpub.ts`

- `epub/zip/zipReader.ts` (~280): `RangeReader` (31), `ZipEntry` (88),
  `ZipDirectory` (106), `blobRangeReader` (113), `dv`, `inflate` (125),
  `parseEocd` (156), `unicodeNameIn` (188), `parseCentralDirectory` (198),
  `readZipDirectory` (243), `readZipEntry` (273), `reusingTail` (307),
  `UnextractableEpubError` + `UnextractableReason` (52–62) if they are
  thrown by the ZIP layer (check throw sites; otherwise they stay).
- `remoteEpub.ts` (~200): `RemoteEpubPreview` (39), `remembered` (322),
  `openRemoteEpub` (349), `openPackage` (375), `budgeted` (387),
  `readRemoteEpubPreview` (402), `EpubIdentity` (463), `readEpubIdentity`
  (475). Re-exports the ZIP names for its 5 external importers.

Seam: `zipReader` knows nothing about EPUB and depends on nothing in
`structure/` — it is the one piece here that is genuinely reusable
(`domains/google/drive` already imports from this area). The
`DecompressionStream` use in `inflate` is the platform dependency; keep it
in one function. `remoteEpub.test.ts` (467): ZIP-fixture blocks move to
`zipReader.test.ts`, preview/identity blocks stay.

Risk: low-medium; the error class identity matters to `instanceof` checks
in importers — keep a single definition, re-exported, never duplicated.

### 4.7 `ingestion/sentence-extraction.ts` (928) → four files, barrel kept

| New file | ~Lines | Symbols |
|---|---|---|
| `ingestion/citationMarkers.ts` | 380 | the pattern tables and `pointerPattern` (106), `isLeadingInBlock` (161), `citationCandidateText` (185), `createTargetLookup` (210), `textBefore` (232), `namesPlace` (250), `isGluedToSentence` (261), `isNoteHref` (269), `opensHeading` (274), `linksToSameLabel` (285), `labelAtTarget` (290), `firstTextAt` (303), `isAnswered` (313), `isRaised` (321), `isNoteReference` (336), `detectCitationMarkerElement` (414) |
| `ingestion/exponents.ts` | 70 | `followsDigitOrUnit` (347), `exponentOf` (367), `spokenExponent` (382) |
| `ingestion/domFilters.ts` | 60 | `normalizeSentence` (590), `isHidden` (608), `isPrintedPageNumber` (622), `isOwnLine` (632) |
| `ingestion/sentence-extraction.ts` | 350 | `ExtractionOptions` (524), `ExtractionYieldControl` (644), `createExtractionRun` (663–895), `extractSentencesFromNode` (896), `extractSentencesFromNodeAsync` (916), type re-exports (18–20) |

The path `@lib/ingestion/sentence-extraction` has 13 external importers
and stays put with the same exports. `createExtractionRun` is a ~230-line
closure; breaking *it* up is a behaviour-risk refactor and is explicitly
out of scope for the move PR — propose separately once the helpers are out
and the walker is readable on its own.

Constraints specific to this file:
- **`TTS_EXTRACTION_VERSION`** (`extraction-version.ts`, 6 importers). A
  pure move must not change extraction output and must NOT bump the
  version; a bump triggers reprocessing of every stored book. Prove
  equivalence by running the existing 929-line suite unchanged against the
  barrel before moving any test.
- **Worker chunk.** Extraction is reachable from a worker; after the split
  run `npm run check:worker-chunk`. `isRaised` (321) takes a `Document`
  and probably reads computed style — keep such DOM-environment code in
  `citationMarkers.ts`, not in a shared constants file that the version
  module or a worker entry imports.
- **Duplicate predicates.** `isNoteReference` exists at
  `sentence-extraction.ts:336` and `textBlocks.ts:126`; page-number
  detection at `sentence-extraction.ts:622` (`isPrintedPageNumber`) and
  `textBlocks.ts:112` (`isPageNumber`). They have different signatures and
  may legitimately differ. Record the comparison; unify only in a separate
  behaviour PR with tests on both sides (and a version bump if extraction
  output changes).
- `extractSentences.test.ts` (45 lines) tests this module under a
  different name — fold it into `sentence-extraction.test.ts` as a
  `describe` block (program rule 1 absorption) in the same PR.
- Cross-subtree imports at :6-11 use `../tts`, `../epub` relative chains;
  legal (same root) and left alone.

### 4.8 `src/lib/ingestion.ts` (12 lines) — delete

It is a façade re-exporting `sanitizeString`, `getSanitizedBookMetadata`
and `validateZipSignature` from `@domains/library/import/*`: a `lib →
domains` edge, and a file that shadows the `ingestion/` directory of the
same name (`@lib/ingestion` vs `@lib/ingestion/...`). Repoint its 2
importers to the `@domains/library/import/...` specifiers and delete it —
provided those importers are allowed to import `domains` (check
`ui-imports-kernel-only`, `.dependency-cruiser.cjs:130`, and
`domains-no-store`; if an importer is a component, the façade is
laundering a banned edge and the fix is to route through the domain's
public entry instead). Follow-up worth proposing to whoever owns
`.dependency-cruiser.cjs`: a `lib-not-to-domains` rule, landed at warn
with a committed baseline per program rule 2.

### 4.9 Directory shape after all steps

```
src/lib/epub/
  remoteEpub.ts            zip/zipReader.ts
  structure/
    bookStructure.ts  packageModel.ts  packageIndex.ts  navParser.ts
    paths.ts  markup.ts  textEncoding.ts  imageProbe.ts  readingOrder.ts
    textBlocks.ts  headings.ts  ordinals.ts  matterNames.ts
    tocResolver.ts  tocLabels.ts  tocLabelQuality.ts  tocSource.ts
    storedToc.ts  titleRequests.ts
    cover/      types names pageReading nameScan CoverSearch chooseCover
    metadata/   parse personNames principalAuthor displayTitle
    identity/   types pageLines cip chineseImprint copyrightNotice
                titlePage resolveIdentity resolveLanguage
src/lib/ingestion/
  sentence-extraction.ts  citationMarkers.ts  exponents.ts  domFilters.ts
  extraction-version.ts
```

A further regrouping of the flat `structure/` files into `package/`,
`toc/`, `text/` was considered and rejected for now: 17 external specifiers
would change for no reduction in file size.

## 5. Sequence (independent PRs, ordered by value ÷ risk)

| # | Step | Size (moved lines, src+test) | Risk | Why here |
|---|---|---|---|---|
| 1 | 4.8 delete `lib/ingestion.ts`, repoint 2 importers | ~20 | low | removes an upward edge and a confusing name; tiny |
| 2 | 4.6 extract `zip/zipReader.ts` | ~280 + ~250 | low | clean, reusable seam; no heuristics involved |
| 3 | 4.4 `ordinals.ts` + `matterNames.ts` out of `headings.ts` | ~340 + ~400 | low | pure, barrel keeps 4 importers stable |
| 4 | 4.2 `metadata/` | ~885 + ~658 | low | no external importer; unblocks 5 |
| 5 | 4.3 `identity/` | ~725 + ~665 | medium | depends on 4 for `personNames` imports |
| 6 | 4.1 `cover/` | ~1205 + ~937 | medium | largest win, largest diff; do when the tree is quiet |
| 7 | 4.7 `sentence-extraction` helpers | ~580 + ~500 | medium | 13 importers + extraction-version + worker chunk |
| 8 | 4.5 `tocLabels` | ~220 + ~250 | low | marginal; skip if appetite is gone |
| 9 | Barrel removal: rewrite specifiers, delete barrels | ~40 files, 1 line each | low | mechanical; `knip` proves completeness |
| 10 | Behaviour follow-ups, one PR each: unify `decodeEntities`; review the two `readChinesePeople`; review `isNoteReference` / page-number predicates; rename `readingOrder` (name helper); decompose `createExtractionRun`; consider `lib-not-to-domains` rule | varies | medium–high | only after moves land, each with its own regression tests |

Steps 1–3 and 8 are independent of everything. 4 → 5 is the only hard
ordering. 6 and 7 are independent of each other and of 4/5.

## 6. Risks (cross-cutting)

- **Merge conflicts with concurrent bug-fix work.** These files are
  heuristic-dense and change often; a 1200-line move conflicts with any
  in-flight fix. Land each move from a fresh base, in one sitting, and
  announce the file as frozen for the duration.
- **`git blame` loss.** Use `git mv` for the largest resulting piece of
  each split so history follows it; list the moved symbols in the commit
  body.
- **Circular imports** (`no-circular` is at error). The proposed layout is
  acyclic by construction (types → pure → IO), but barrels create cycles
  easily: a new file must import its siblings directly, never through the
  barrel it is re-exported from.
- **Module-level caches.** `oncePerTree` (`tocLabels.ts:72`),
  `oncePerEntry` (193), `oncePerElement` (`textBlocks.ts:234`) and
  `remembered` (`remoteEpub.ts:322`) hold `WeakMap`-style state; moving the
  wrapper and its wrapped function to different files is fine, duplicating
  the wrapper is not.
- **Coverage ratchet.** Moving tests must not lower totals; exporting
  previously private helpers does not change coverage, but a barrel with
  unreferenced re-exports can add uncovered lines — keep barrels
  `export … from` only.
- **Silent behaviour change in extraction** — see 4.7; never bump or forget
  `TTS_EXTRACTION_VERSION` by accident.

## 7. Open questions to settle before starting

1. Are the two `kernel/cfi` importers test files or type-only? (Determines
   whether `structure/paths` / `sentence-extraction` specifiers are frozen.)
2. Does `coverResolver.test.ts` test through `CoverSearch` or through
   `bookStructure`? (Determines how much of it can move out.)
3. Are the `decodeEntities` copies equivalent? Are the two
   `readChinesePeople` intentionally different?
4. Who are the 2 importers of `@lib/ingestion`, and may they import
   `@domains/library/import` directly?
