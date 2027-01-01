# Assets

This directory contains static assets that are imported directly into the TypeScript code (e.g., via `import logo from './assets/logo.svg'`).

## Contents

*   **`react.svg`**: The React logo, left over from the initial project template (no `src/` module imports it).
*   **`silence.ogg`** and **`10s_8k_sub_bass_vbr_off.webm`**: Audio clips imported by the TTS background keep-alive code (`src/lib/tts/BackgroundAudio.ts`, `src/lib/tts/WebAudioKeepalive.ts`). The `*.ogg` module declaration lives in `src/types/assets.d.ts`.
