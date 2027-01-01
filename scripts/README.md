# Utility scripts

Build, verification, and maintenance scripts. Each script's header comment
is its full documentation; this is the index. (A `generate_pwa_icons.py`
documented here historically does not exist.)

| Script | Run via | Purpose |
|---|---|---|
| `check-worker-chunk.mjs` | `npm run check:worker-chunk` (`-- --skip-build` to reuse `dist/`) | Builds the app and asserts the TTS worker chunk's import closure contains no zustand/yjs/`src/store/` code (C12 worker-purity contract). |
| `depcruise-baseline.mjs` | `npm run depcruise:baseline` / `npm run depcruise:check` | Freezes/checks dependency-cruiser violation counts against `.dependency-cruiser-baseline.json` (Phase 0 ratchet — counts only go down). |
| `generate-third-party-notices.mjs` | `npm run licenses:generate` | Regenerates `THIRD-PARTY-NOTICES.md` from `third-party/inventory.json` + the production npm tree. Commit the result. |
| `license-gate.mjs` | `npm run licenses:check` | CI gate: production deps must be GPL-3.0-compatible per `third-party/license-allowlist.json`; inventory entries must be complete. |
| `perf-large-library.mjs` | manual (`VITE_E2E=true npm run build` first; `--help` for the knobs) | Large-library boot reproduction: seeds a synthetic aged library (3,000 books with covers, reading history, checkpoints — a ~40 MB light backup) into the real app in Chromium and times boot to the first book card under CPU throttling. Measurement, not a gate — see `TESTING.md` §Performance. |
| `build-ota-bundle.mjs` | CI (`deploy.yml`, after `npm run build`); manual with `--allow-dirty` | Packages `dist/` as the Android app's over-the-air update: writes `dist/ota/versicle-<sha>.zip` and `dist/ota/latest.json`, signed when `OTA_SIGNING_PRIVATE_KEY` is set. |
| `add-pinyin-glyphs.py` | manual (needs fontTools) | Adds the precomposed pinyin letters pinyin-pro emits (ǹ ế ề) to the overlay fonts as composites of existing glyphs. |
| `compile-dict.cjs` | `npm run compile-dict` | Compiles `public/dict/cedict.json` offline from the vendored snapshot `cedict-source.zip` (pinned by `cedict.lock.json`). `--update-lock` fetches MDBG and re-vendors + re-pins (automated monthly via `update-dict.yml`). |
| `assert-single-instance.cjs` | `npm run check:single-instance` | Asserts exactly one physical copy each of yjs, zustand, lib0 and the firebase SDK is installed (the forked packages peer-depend on them). |
| `lint-debt-ratchet.mjs` | `npm run lintdebt:check` / `npm run lintdebt:update` | Lint-debt ratchet: production `any` usage and eslint-disable directives may only decrease, frozen in `lint-debt-allowlist.json`. |
| `generate-csp.mjs` | `npm run generate:csp` / `npm run generate:csp:check` | Renders the Content-Security-Policy from the egress destination registry (`src/kernel/net/`) and rewrites (or, with `--check`, verifies) `nginx.conf`. |
| `generate-trad2simp.mjs` | `npm run generate-trad2simp` | Regenerates the committed trad→simp character table (`src/domains/chinese/vocabulary/trad2simp.json` + `.meta.json`) from opencc-js's dictionaries. |
| `codemod-aliases.mjs` | manual (`node scripts/codemod-aliases.mjs`) | Rewrites cross-root relative imports under `src/` to the path aliases declared in `tsconfig.app.json`. |
| `codemod-types-db.mjs` | none (historical) | The `types/db.ts` shim-retirement codemod; the shim is deleted, and the script is kept only as a record of the migration. |
| `capture-ydoc-fixture.ts` | manual (`node scripts/capture-ydoc-fixture.ts [--era vN]`) | Builds era-shaped Y.Doc snapshots from `src/test/fixtures/ydoc/seed.ts` and writes the `*.update.bin` fixtures + `manifest.json` beside it. |
| `build-pinyin-font.py` | manual | Renames the modified pinyin TTFs off the OFL Reserved Font Names, producing `public/fonts/VersicleSansNarrow-*.ttf`. |
| `install_android_sdk.sh` | manual | Installs an Android SDK for local (non-Docker) Android builds. |

Testing commands themselves are documented in `TESTING.md` (repo root).
