# Third-Party Notices

<!-- GENERATED FILE — do not edit by hand. Regenerate with `npm run licenses:generate`
     (scripts/generate-third-party-notices.mjs). Inputs: third-party/inventory.json +
     the production npm dependency tree. -->

Versicle is licensed under **GPL-3.0-or-later** (see `LICENSE`). This is the
license *floor* for the combined work, not a stylistic choice:
`@jofr/capacitor-media-session` (GPL-3.0-or-later) and the espeak-ng code/data
embedded in the shipped Piper WASM blobs (GPL-3.0) make any permissive
relicensing a violation. `ua-parser-js` v2 (AGPL-3.0-or-later) additionally
carries network-source obligations. Details: `third-party/inventory.json`.

Versicle redistributes the third-party components below. Full license texts
for npm packages ship inside each package (`node_modules/<name>/LICENSE`) and
are not duplicated here.

## Vendored, forked & non-npm artifacts

From `third-party/inventory.json` (authoritative for provenance and modifications):

### espeak-ng (code + voice data embedded in piper_phonemize.wasm/.data)

- **Version:** UNKNOWN — needs investigation (exact espeak-ng commit not recorded by upstream piper-wasm build)
- **License:** GPL-3.0-or-later
- **Source:** https://github.com/espeak-ng/espeak-ng
- **Path:** third-party/piper/piper_phonemize.wasm, third-party/piper/piper_phonemize.data (git-tracked; copied to dist/piper/ at build by the vite piper-vendor plugin)
- **Provenance:** Compiled into piper_phonemize.wasm and packed into piper_phonemize.data (Emscripten FS image of espeak-ng-data) by the upstream DavidCks/piper-wasm build, which states it followed the wide-video/piper-wasm recipe; the exact espeak-ng and piper-phonemize commits are recorded nowhere. GPLv3 §6 corresponding source is therefore currently unidentifiable — long-term fix is rebuilding the WASM from pinned commits in CI (gap report D3). Vendored into git at Phase 5a-PR3 (verbatim blobs from piper-wasm@0.1.4; SHA-256 hashes in third-party/piper/PROVENANCE.md).
- **Notes:** piper-wasm's blanket 'MIT' package.json claim does not cover these blobs — the binary links GPL-3 espeak-ng, so the artifact is GPL-governed.

### piper-phonemize (compiled into piper_phonemize.wasm)

- **Version:** UNKNOWN — needs investigation (exact commit not recorded by upstream piper-wasm build)
- **License:** MIT
- **Source:** https://github.com/rhasspy/piper-phonemize
- **Path:** third-party/piper/piper_phonemize.wasm (git-tracked; ships in dist/piper/)
- **Provenance:** Compiled to WASM by the upstream DavidCks/piper-wasm build; exact source commit unrecorded (same build chain as the espeak-ng entry). Vendored into git at Phase 5a-PR3.

### piper-wasm build artifacts (piper_phonemize.js loader + piper_worker.js)

- **Version:** 0.1.4 (piper-wasm npm package, vendored — the npm dependency was removed at Phase 5a-PR3)
- **License:** MIT (wrapper/loader code; embedded espeak-ng payload is GPL-3.0 — see espeak-ng entry)
- **Source:** https://github.com/DavidCks/piper-wasm
- **Path:** third-party/piper/piper_phonemize.js, third-party/piper/piper_worker.js (git-tracked; ship in dist/piper/)
- **Provenance:** Vendored into git at Phase 5a-PR3 from piper-wasm@0.1.4 build/ output (upstream hashes in third-party/piper/PROVENANCE.md). piper_worker.js is COMMITTED PATCHED SOURCE: the 6 string patches formerly applied at install time by the deleted scripts/patch_piper_worker.js are baked in, plus a Versicle-authored request-id envelope (patch 7) for PiperRuntime's stale-reply protocol.
- **Modifications:** piper_worker.js: config injection, phoneme-ID clamping, error handling (the former install-time patch set), and the request-id envelope — full patch list in third-party/piper/PROVENANCE.md. CI smoke: src/lib/tts/providers/piperVendoredAssets.test.ts asserts the patch anchors are present.

### Versicle Sans Narrow (modified PT Sans Narrow Web: pinyin tone glyphs, renamed off OFL RFNs)

- **Version:** 2.003W (embedded name table)
- **License:** OFL-1.1
- **Source:** https://company.paratype.com/pt-sans-pt-serif (ParaType; also distributed via Google Fonts)
- **Path:** public/fonts/VersicleSansNarrow-Regular.ttf, public/fonts/VersicleSansNarrow-Bold.ttf
- **Provenance:** ParaType PT Sans Narrow Web 2.003W; pinyin tone glyphs (ǎ ǐ ǒ ǔ ǚ) were programmatically injected into the TTF binaries using Python fonttools (script lost, pre-repo — the injected binaries are the canonical source artifacts: sha256 35a9cce169015258e452d8c55402865efc64bedb4c816ad8a721e01556d29955 Regular / 5e6e50f5ec2138a31ad97dfad8881d69ccc386fcbb3308c0a1f5377de743b543 Bold, retrievable from git history at the Phase 8 rename commit). The shipped files are derived from those binaries by the COMMITTED scripts/build-pinyin-font.py (fontTools): name-table-only rewrite, glyf/cmap byte-equality asserted, pinned by src/test/pinyin-font.test.ts. scripts/add-pinyin-glyphs.py (fontTools) then added the composite glyphs ǹ ế ề, built from glyphs already in the font.
- **Modifications:** Glyph injection as above, then Phase 8 §I OFL-RFN rename (closes gap report D2): family/full/PostScript names and filenames renamed to Versicle Sans Narrow, the ParaType trademark record deleted, the description rewritten RFN-free. RETAINED per OFL-1.1: the ParaType copyright (nameID 0, with a modification note appended) and the full OFL license text incl. its Reserved Font Name declaration (nameID 13) — required notices; the RFN strings inside those records are provenance text, not naming use. No persisted user-preference migration: no shipped UI ever wrote the legacy family; the reader theming applies a read-time normalization (normalizeFontFamily in src/domains/reader/engine/epubTheming.ts).
- **Notes:** OFL-1.1 compliant as a Modified Version: renamed off the Reserved Font Names, license text and copyright ride inside the TTF name table, so license text accompanies copies.

### CC-CEDICT (compiled Chinese-English dictionary)

- **Version:** vendored MDBG snapshot scripts/cedict-source.zip, pinned + sha256-verified by scripts/cedict.lock.json (exact release date/entry count shipped in the public/dict/cedict.meta.json sidecar — release 2026-06-16 at vendoring time)
- **License:** CC-BY-SA-4.0
- **Source:** https://www.mdbg.net/chinese/dictionary?page=cc-cedict
- **Path:** scripts/cedict-source.zip (vendored source, committed) → public/dict/cedict.json + cedict.meta.json (generated offline, git-ignored since Phase 6 PR-12; built in CI and dev bootstrap via `npm run compile-dict`; ships in dist/dict/)
- **Provenance:** The source export is VENDORED in-repo (scripts/cedict-source.zip), pinned + sha256-verified by scripts/cedict.lock.json; the original CC-BY-SA license/copyright header rides inside the .zip so the license accompanies the redistributed copy. Compiled OFFLINE at build time by scripts/compile-dict.cjs (no mdbg.net dependency — MDBG rotates its 'latest' export ~daily, so pinning that moving URL was fragile); the '#' header (license declaration + release metadata) is parsed and RETAINED as the cedict.meta.json sidecar. Upgrades are a deliberate, reviewed step (compile-dict.cjs --update-lock, automated monthly via .github/workflows/update-dict.yml). The silent mock-dictionary fallback was deleted (failure is fatal; --mock writes only the test fixture src/test/fixtures/dict/cedict.mock.json).
- **Modifications:** Format conversion to JSON lookup table; license/provenance header retained as sidecar (gap report D5 closed at Phase 6 PR-12). Source export vendored in-repo for reproducible, offline builds.
- **Notes:** Attribution + ShareAlike statement present in README.md and two in-app credits surfaces; cedict.meta.json carries sourceUrl/license/releaseDate/entry counts/sha256s for the credits surfaces (P8 reads it).

### trad2simp single-character table (derived from OpenCC dictionary data via opencc-js)

- **Version:** generated from opencc-js@1.0.5 (regenerate via `npm run generate-trad2simp` on opencc-js upgrades)
- **License:** Apache-2.0
- **Source:** https://github.com/nk2028/opencc-js (dictionary data from https://github.com/BYVoid/OpenCC)
- **Path:** src/domains/chinese/vocabulary/trad2simp.json (+ trad2simp.meta.json sidecar; bundles into dist/)
- **Provenance:** Generated by scripts/generate-trad2simp.mjs from the opencc-js cn<->tw converters (pass 1: inverse of the display mapping; pass 2: direct tw->cn). Committed and reviewed like source because it feeds the deterministic CRDT v7 vocabulary canonicalization (Phase 6 PR-13); sidecar src/domains/chinese/vocabulary/trad2simp.meta.json records counts + rationale.
- **Modifications:** Single-character extraction from the OpenCC phrase dictionaries; multi-character conversions excluded.
- **Notes:** opencc-js itself is already a production npm dependency covered by the license gate; this entry records the DERIVED committed artifact.

### y-cinder (fork of PodRaven/y-fire)

- **Version:** 3.0.2606100319, git dependency pinned to e1e946408928119837c3a68b474da2def6bf0a69
- **License:** MIT
- **Source:** https://github.com/vrwarp/y-cinder (upstream: https://github.com/podraven/y-fire)
- **Path:** node_modules/y-cinder (git dependency; ships built dist/ produced by its prepare hook)
- **Provenance:** Personal fork consumed as a git dependency (git+https://github.com/vrwarp/y-cinder.git#e1e9464), upstreamed from the formerly-vendored copy: the fork surgery (saved/sync events, the compaction inline-content fix) plus the correctness/performance overhaul now live in the fork repo, which builds its dist on install via a `prepare` hook. Retains the upstream MIT LICENSE ('Pod Raven 2024') verbatim plus the fork-of readme header; full lineage and the fork modification log live in the fork repo's PROVENANCE.md.
- **Modifications:** None in-repo — the fork now lives entirely upstream. The app consumes the published dist; behavior is pinned by the relocated contract suite in test/vendor-contracts/y-cinder/ and the fork's own CI.
- **Notes:** MIT fork; covered by the license allowlist as a normal production dependency. The in-tree LICENSE record is retained upstream in the fork repo.

### y-idb (fork of yjs/y-indexeddb)

- **Version:** 9.1.0, git dependency pinned to 60379ae5e4af7efd8305969db4cb9db8dcc89efb
- **License:** MIT
- **Source:** https://github.com/vrwarp/y-idb (upstream: https://github.com/yjs/y-indexeddb)
- **Path:** node_modules/y-idb (git dependency; ES source via the import condition, declarations built on install)
- **Provenance:** Personal fork consumed as a git dependency (git+https://github.com/vrwarp/y-idb.git#60379ae), upstreamed from the formerly-vendored copy: the snapshot/durability fork surgery lives in the fork repo, which builds its dist (incl. the tsc-emitted declarations) on install via a `prepare` hook. The app resolves the ES source via the package's `import` condition. Retains the upstream MIT LICENSE (Kevin Jahns / RWTH Aachen) verbatim; full lineage and the fork modification log live in the fork repo's PROVENANCE.md.
- **Modifications:** None in-repo — the fork now lives entirely upstream. Behavior is pinned by the relocated contract suite in test/vendor-contracts/y-idb/ and the fork's own CI.
- **Notes:** MIT fork; covered by the license allowlist as a normal production dependency. The in-tree LICENSE record is retained upstream in the fork repo.

### zustand-middleware-yjs (fork of joebobmiles/zustand-middleware-yjs)

- **Version:** 1.3.1, git dependency pinned to 6a0cff9d9c5f890f6f0fa8f0aec389febe4e6779
- **License:** MIT
- **Source:** https://github.com/vrwarp/zustand-middleware-yjs (upstream: https://github.com/joebobmiles/zustand-middleware-yjs)
- **Path:** node_modules/zustand-middleware-yjs (git dependency; ships built dist/ produced by its prepare hook)
- **Provenance:** Personal fork consumed as a git dependency (git+https://github.com/vrwarp/zustand-middleware-yjs.git#6a0cff9), upstreamed from the formerly-vendored copy: the CRDT fork surgery lives in the fork repo, which builds its dist on install via a `prepare` hook. Retains the upstream MIT LICENSE (Joseph R Miles) verbatim; full lineage and the fork modification log live in the fork repo's PROVENANCE.md.
- **Modifications:** None in-repo — the fork now lives entirely upstream. The app consumes the published dist; behavior is pinned by the relocated contract suite in test/vendor-contracts/zustand/ and the fork's own CI.
- **Notes:** MIT fork; the published package.json keeps private:true but the git dependency is still consumed normally. Covered by the license record; the in-tree LICENSE is retained upstream in the fork repo.

### @jofr/capacitor-media-session (fork: Media3 migration + device fixes)

- **Version:** 4.1.0, pinned to vrwarp/capacitor-media-session@0fc0f9f7c304b57346f4b999ed06a18c20b75d40 (branch main)
- **License:** GPL-3.0-or-later
- **Source:** https://github.com/vrwarp/capacitor-media-session (upstream: https://github.com/jofr/capacitor-media-session)
- **Path:** node_modules/@jofr/capacitor-media-session (git dependency; not tracked in-repo)
- **Provenance:** Consumed as a git dependency pinned to vrwarp/capacitor-media-session@0fc0f9f (main); npm builds dist/ on install via the upstream `prepare` hook. Upstream jofr is the legacy androidx.media plugin; the vrwarp fork migrates Android to AndroidX Media3 (media3-session/common 1.4.1) via a WebViewProxyPlayer (SimpleBasePlayer). Retains the upstream GPL-3.0-or-later LICENSE verbatim. Previously vendored in-repo (packages/capacitor-media-session); the device fixes were upstreamed (PRs #4, #5) and the vendored copy removed. 4.1.0 (PR #6) adds Android custom actions, read-back getters, action/artworkload listeners, and async off-thread artwork on top of the same Media3 base.
- **Modifications:** None in-repo — the Media3 migration and the device fixes (addSession-on-onCreate, START_NOT_STICKY + onTaskRemoved idle-stop, 512px/JPEG-q85 artwork) plus the 4.1.0 additions (custom actions, getters, listeners, async artwork) now live entirely upstream in vrwarp/capacitor-media-session and are consumed via the pinned git dependency.
- **Notes:** GPL-3.0-or-later fork; this is the package cited in inventory.json#licenseFloor as a GPL-3 floor source. Covered by the license allowlist as a normal production dependency.

### @capgo/capacitor-social-login local patch (login_hint passthrough)

- **Version:** patch against 7.20.0
- **License:** MPL-2.0
- **Source:** https://github.com/Cap-go/capacitor-social-login
- **Path:** patches/@capgo+capacitor-social-login+7.20.0.patch
- **Provenance:** Hand-written patch-package diff modifying dist/esm/google-provider.js of the MPL-2.0 upstream; applied by postinstall. The patch file in this public repo is the MPL §3.2 source-availability mechanism for the modification. No upstream PR reference recorded (gap report D6 — should be upstreamed).
- **Modifications:** Adds login_hint plumbing to the Google OAuth provider (ESM dist only; CJS and .d.ts untouched).

### Alice's Adventures in Wonderland (demo EPUB, Project Gutenberg #11)

- **Version:** Project Gutenberg eBook #11 (edition/release date unrecorded)
- **License:** Public domain (Project Gutenberg License governs use of the embedded PG trademark text)
- **Source:** https://www.gutenberg.org/ebooks/11
- **Path:** public/alice.epub, public/books/alice.epub (byte-identical duplicates, both ship in dist/), src/test/fixtures/alice.epub, verification/alice.epub
- **Provenance:** Downloaded from Project Gutenberg; exact download date/edition unrecorded.

### Project Gutenberg test-fixture EPUBs (frankenstein, jane-eyre, pride-and-prejudice, room-with-a-view)

- **Version:** UNKNOWN — needs investigation (PG eBook numbers/editions unrecorded)
- **License:** Public domain (Project Gutenberg License governs use of the embedded PG trademark text)
- **Source:** https://www.gutenberg.org/
- **Path:** verification/frankenstein.epub, verification/jane-eyre.epub, verification/pride-and-prejudice.epub, verification/room-with-a-view.epub
- **Provenance:** Committed as Playwright E2E fixtures; exact Project Gutenberg editions and download dates unrecorded. Not distributed in any build output (verification/ is test-only).

### Google Drive product logo

- **Version:** 2020q4 brand asset (per filename)
- **License:** Proprietary — Google trademark/brand asset (not open-source licensed; used nominatively to identify the Google Drive integration)
- **Source:** https://about.google/brand-resource-center/ (exact download origin unrecorded)
- **Path:** public/logo_drive_2020q4_color_2x_web_64dp.png (used by src/components/settings/SyncSettingsTab.tsx; ships in dist/)
- **Provenance:** Google brand asset; exact origin and brand-guideline review unrecorded (gap report D9).

### Background-audio media assets (silence.ogg, 10s_8k_sub_bass_vbr_off.webm)

- **Version:** UNKNOWN
- **License:** UNKNOWN — needs investigation (likely first-party-generated trivial audio, but unrecorded)
- **Source:** UNKNOWN — needs investigation (src/assets/README.md does not document them)
- **Path:** src/assets/silence.ogg, src/assets/10s_8k_sub_bass_vbr_off.webm (bundled into dist/)
- **Provenance:** UNKNOWN — needs investigation. Fix per gap report D9: record origin or regenerate with a documented ffmpeg command.

### Bible book-name lexicon data (bible-lexicon.ts)

- **Version:** UNKNOWN
- **License:** UNKNOWN — needs investigation (content is factual abbreviation data, so copyright risk is minimal, but the citation is dead)
- **Source:** UNKNOWN — needs investigation (src/data/bible-lexicon.ts:73 cites a 'lexicon-bible.csv' that does not exist in the repo)
- **Path:** src/data/bible-lexicon.ts (2,899 lines of data; bundled into dist/)
- **Provenance:** UNKNOWN — needs investigation. Fix per gap report D9: commit the CSV or rewrite the comment as hand-assembled.

### Piper voice models (runtime-fetched, per-user)

- **Version:** rhasspy/piper-voices @ v1.0.0 (HuggingFace resolve tag)
- **License:** Heterogeneous per-voice dataset licenses (several upstream MODEL_CARDs are non-commercial or attribution-bearing); NOT redistributed by Versicle — fetched directly by the user's browser on demand
- **Source:** https://huggingface.co/rhasspy/piper-voices
- **Path:** (runtime fetch only; cached in user's browser storage)
- **Provenance:** Fetched at runtime from https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/ (src/lib/tts/providers/PiperProvider.ts). User-initiated download, not Versicle redistribution; the voice picker surfaces no per-voice license info (gap report D10 product gap).

### onnxruntime-web (vendored local runtime for Piper synthesis)

- **Version:** 1.17.1
- **License:** MIT
- **Source:** https://github.com/microsoft/onnxruntime
- **Path:** third-party/piper/onnxruntime/ (git-tracked; ships in dist/piper/onnxruntime/)
- **Provenance:** Vendored into git at Phase 5a-PR3: ort.min.js + ort-wasm{,-simd,-threaded,-simd-threaded}.wasm extracted verbatim from the npm registry tarball onnxruntime-web-1.17.1.tgz (SHA-256 d48e46a437bc11d6b3a30e587fbae8aaa5061b567230e9aeecb5bc5059fcbd02; recorded in third-party/piper/PROVENANCE.md). Replaces the former cdnjs runtime fetch (deleted with piper-utils.ts) so Piper synthesis performs zero third-party egress.

## Bundled npm packages (production dependency tree)

57 packages, grouped by license. The private
vendored forks `zustand-middleware-yjs` and `y-idb` (both MIT) are
excluded from the scan and recorded in the inventory section above.

### (MIT OR GPL-3.0-or-later) (1)

- `jszip@3.10.1` — Copyright (c) 2009-2016 Stuart Knightley, David Duponchel, Franz Buchinger, António Afonso — <https://github.com/Stuk/jszip>

### (MPL-2.0 OR Apache-2.0) (1)

- `dompurify@3.4.8` — Copyright Dr.-Ing. Mario Heiderich, Cure53 — <https://github.com/cure53/DOMPurify>

### AGPL-3.0-or-later (1)

- `ua-parser-js@2.0.8` — Copyright (C) 2007 Free Software Foundation, Inc.. <https://fsf.org/> — <https://github.com/faisalman/ua-parser-js>

### Apache-2.0 (3)

- `class-variance-authority@0.7.1` — Copyright Joe Bell — <https://github.com/joe-bell/cva>
- `comlink@4.4.2` — Copyright Surma — <https://github.com/GoogleChromeLabs/comlink>
- `firebase@11.10.0` — Copyright Firebase — <https://github.com/firebase/firebase-js-sdk>

### BSD-2-Clause (1)

- `epubjs@0.3.93` — Copyright (c) 2013, FuturePress — <https://github.com/futurepress/epub.js>

### GPL-3.0-or-later (1)

- `@jofr/capacitor-media-session@4.2.0` — Copyright Jonas — <https://github.com/jofr/capacitor-media-session>

### ISC (2)

- `idb@8.0.3` — Copyright Jake Archibald — <https://github.com/jakearchibald/idb>
- `lucide-react@0.562.0` — Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2023 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2025.* — <https://github.com/lucide-icons/lucide>

### MIT (46)

- `@capacitor-community/safe-area@7.0.0` — Copyright (c) 2022 Daniel Suchý — <https://github.com/capacitor-community/safe-area>
- `@capacitor-community/text-to-speech@6.1.0` — Copyright (c) 2021 Robin Genz — <https://github.com/capacitor-community/text-to-speech>
- `@capacitor/android@7.4.4` — Copyright (c) 2017-present Drifty Co. — <https://github.com/ionic-team/capacitor>
- `@capacitor/app@7.1.1` — Copyright 2020-present Ionic. https://ionic.io — <https://github.com/ionic-team/capacitor-plugins>
- `@capacitor/core@7.4.4` — Copyright (c) 2017-present Drifty Co. — <https://github.com/ionic-team/capacitor>
- `@capacitor/filesystem@7.1.6` — Copyright (c) 2025 Ionic — <https://github.com/ionic-team/capacitor-filesystem>
- `@capacitor/share@7.0.3` — Copyright 2020-present Ionic. https://ionic.io — <https://github.com/ionic-team/capacitor-plugins>
- `@capawesome-team/capacitor-android-battery-optimization@7.0.0` — Copyright (c) 2022 Robin Genz — <https://github.com/capawesome-team/capacitor-plugins>
- `@capawesome/capacitor-live-update@7.5.2` — Copyright (c) 2022 Robin Genz — <https://github.com/capawesome-team/capacitor-plugins>
- `@radix-ui/react-checkbox@1.3.3` — Copyright (c) 2022 WorkOS — <https://github.com/radix-ui/primitives>
- `@radix-ui/react-dialog@1.1.15` — Copyright (c) 2022 WorkOS — <https://github.com/radix-ui/primitives>
- `@radix-ui/react-dropdown-menu@2.1.16` — Copyright (c) 2022 WorkOS — <https://github.com/radix-ui/primitives>
- `@radix-ui/react-label@2.1.8` — Copyright (c) 2022 WorkOS — <https://github.com/radix-ui/primitives>
- `@radix-ui/react-popover@1.1.15` — Copyright (c) 2022 WorkOS — <https://github.com/radix-ui/primitives>
- `@radix-ui/react-primitive@2.1.4` — Copyright (c) 2022 WorkOS — <https://github.com/radix-ui/primitives>
- `@radix-ui/react-scroll-area@1.2.10` — Copyright (c) 2022 WorkOS — <https://github.com/radix-ui/primitives>
- `@radix-ui/react-select@2.2.6` — Copyright (c) 2022 WorkOS — <https://github.com/radix-ui/primitives>
- `@radix-ui/react-slider@1.3.6` — Copyright (c) 2022 WorkOS — <https://github.com/radix-ui/primitives>
- `@radix-ui/react-slot@1.2.3` — Copyright (c) 2022 WorkOS — <https://github.com/radix-ui/primitives>
- `@radix-ui/react-slot@1.2.4` — Copyright (c) 2022 WorkOS — <https://github.com/radix-ui/primitives>
- `@radix-ui/react-switch@1.2.6` — Copyright (c) 2022 WorkOS — <https://github.com/radix-ui/primitives>
- `@radix-ui/react-tabs@1.1.13` — Copyright (c) 2022 WorkOS — <https://github.com/radix-ui/primitives>
- `@radix-ui/react-visually-hidden@1.2.3` — Copyright (c) 2022 WorkOS — <https://github.com/radix-ui/primitives>
- `@tailwindcss/postcss@4.1.18` — Copyright (c) Tailwind Labs, Inc. — <https://github.com/tailwindlabs/tailwindcss>
- `@ternlight/mini@0.1.0` — Copyright (c) 2026 Wenshu Tang — <https://github.com/soycaporal/ternlight>
- `@zumer/snapdom@2.0.1` — Copyright (c) 2025 ZumerLab — <https://github.com/zumerlab/snapdom>
- `browser-image-compression@2.0.2` — Copyright (c) 2019 Donald Chan — <https://github.com/Donaldcwl/browser-image-compression>
- `clsx@2.1.1` — Copyright (c) Luke Edwards <luke.edwards05@gmail.com> (lukeed.com) — <https://github.com/lukeed/clsx>
- `file-saver@2.0.5` — Copyright © 2016 [Eli Grey][1]. — <https://github.com/eligrey/FileSaver.js>
- `lib0@0.2.117` — Copyright (c) 2019 Kevin Jahns <kevin.jahns@protonmail.com>. — <https://github.com/dmonad/lib0>
- `opencc-js@1.0.5` — Copyright (c) 2020-2021 The nk2028 Project — <https://github.com/nk2028/opencc-js>
- `papaparse@5.5.3` — Copyright (c) 2015 Matthew Holt — <https://github.com/mholt/PapaParse>
- `pinyin-pro@3.28.1` — Copyright (c) 2022-present zh-lx — <https://github.com/zh-lx/pinyin-pro>
- `react-dom@19.2.3` — Copyright (c) Meta Platforms, Inc. and affiliates. — <https://github.com/facebook/react>
- `react-lazy-load-image-component@1.6.3` — Copyright (c) 2018 Albert Juhé Lluveras — <https://github.com/Aljullu/react-lazy-load-image-component>
- `react-router-dom@7.17.0` — Copyright (c) React Training LLC 2015-2019. Copyright (c) Remix Software Inc. 2020-2021. Copyright (c) Shopify Inc. 2022-2023 — <https://github.com/remix-run/react-router>
- `react@19.2.3` — Copyright (c) Meta Platforms, Inc. and affiliates. — <https://github.com/facebook/react>
- `tailwind-merge@3.4.0` — Copyright (c) 2021 Dany Castillo — <https://github.com/dcastil/tailwind-merge>
- `uuid@13.0.2` — Copyright (c) 2010-2020 Robert Kieffer and other contributors — <https://github.com/uuidjs/uuid>
- `vite-plugin-pwa@1.2.0` — Copyright (c) 2020-PRESENT Anthony Fu <https://github.com/antfu> — <https://github.com/vite-pwa/vite-plugin-pwa>
- `y-cinder@3.0.2606100319` — Copyright (c) 2024 Pod Raven — <https://github.com/vrwarp/y-cinder>
- `y-idb@9.1.0` — Copyright (c) 2014.   - Kevin Jahns <kevin.jahns@rwth-aachen.de>..   - Chair of Computer Science 5 (Databases & Information Systems), RWTH Aachen University, Germany — <https://github.com/vrwarp/y-idb>
- `y-protocols@1.0.7` — Copyright (c) 2019 Kevin Jahns <kevin.jahns@protonmail.com>. — <https://github.com/yjs/y-protocols>
- `yjs@13.6.29` — Copyright (c) 2023.   - Kevin Jahns <kevin.jahns@protonmail.com>..   - Chair of Computer Science 5 (Databases & Information Systems), RWTH Aachen University, Germany — <https://github.com/yjs/yjs>
- `zod@4.3.5` — Copyright (c) 2025 Colin McDonnell — <https://github.com/colinhacks/zod>
- `zustand@5.0.9` — Copyright (c) 2019 Paul Henschel — <https://github.com/pmndrs/zustand>

### MPL-2.0 (1)

- `@capgo/capacitor-social-login@7.20.0` — Copyright Martin Donadieu — <https://github.com/Cap-go/capacitor-social-login>
