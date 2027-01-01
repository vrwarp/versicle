# Public Assets

This directory contains static assets that are served directly by the web server. These files are not processed by the build pipeline (mostly) and are copied to the root of the build output.

## Contents

### Directories

*   **`books/`**: Contains demo EPUB files.
    *   `alice.epub`: A copy of "Alice's Adventures in Wonderland", used as the default demo book for the "Empty Library" state and for automated verification tests.
    *   `Book of Citations - Gemini.epub`: Fixture loaded by `src/lib/tts/citation-skipping.integration.test.ts`.
*   **`fonts/`**: The `VersicleSansNarrow-*.ttf` pinyin overlay fonts (precached by the PWA via `includeAssets` in `vite.config.ts`).

### Files

*   **`pwa-192x192.png`, `pwa-512x512.png`**: Icons for the Progressive Web App (PWA) manifest (`vite.config.ts`); also linked as favicons from `index.html`.
*   **`pwa-32x32.png`**: Small favicon linked from `index.html`.
*   **`apple-touch-icon.png`**: The iOS home-screen icon, linked from `index.html`.
*   **`favicon.ico`**: Legacy favicon.
*   **`logo_drive_2020q4_color_2x_web_64dp.png`**: The Google Drive logo shown in `src/components/settings/SyncSettingsTab.tsx`.
