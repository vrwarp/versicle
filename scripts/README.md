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
| `compile-dict.cjs` | manual | Compiles `public/dict/cedict.json` offline from the vendored snapshot `cedict-source.zip` (pinned by `cedict.lock.json`). `--update-lock` fetches MDBG and re-vendors + re-pins (automated monthly via `update-dict.yml`). |
| `install_android_sdk.sh` | manual | Installs an Android SDK for local (non-Docker) Android builds. |

Testing commands themselves are documented in `TESTING.md` (repo root).
