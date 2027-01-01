# Hooks

This directory contains custom React hooks that encapsulate reusable logic and integrate with application services.

## Files

*   **`useTTS.ts`**: Manages Text-to-Speech for the reader UI — loads sentences from the DB and synchronizes with the engine through the `useAudioCommands` command facade (`@app/tts/useAudioCommands`) and the TTS playback / reader-UI stores. (The old `AudioPlayerService` it once wrapped no longer exists.)
*   **`useAudioFollowDetach.ts`**: Drops out of audio-follow mode when the user manually scrolls during playback; a no-op when audio is idle or already not following.
*   **`useCoverUrl.ts`**: Resolves a book cover URL, falling back to `URL.createObjectURL(coverBlob)` (revoked on unmount / dependency change) when the Service Worker is not controlling the page.
*   **`useEpubReader.ts`**: The EpubReader hook (its suites are split by concern: `useEpubReader_Sanitization`, `_Security`, `_Selection`, `_Theming`).
*   **`useFirestoreSync.ts`**: Starts sync when Firebase is configured (at boot or later from the settings UI, without a reload) and exposes the signIn/signOut commands and the `isConfigured` derivation.
*   **`useNavigationGuard.ts`**: Registers a back-button handler with a priority and an enabled flag.
*   **`useOnlineStatus.ts`**: Whether the browser reports a network connection, live.
*   **`useReaderNavigation.ts`**: Reader-area wheel + touch navigation (scrolled mode). Keyboard page-turns are NOT handled here — they are `useReaderPageTurnShortcuts` registrations on the KeyboardShortcutService (`src/app/shortcuts/`).
*   **`useSyncToasts.ts`**: Shows toast notifications when reading progress arrives from OTHER devices (mounted once via `SyncToastPropagator`).
*   Also in this directory (see each file): `useCfiCoordinates.ts`, `useDebounce.ts`, `useGroupedAnnotations.ts`, `useReducedMotion.ts`, `useRemoteProgress.ts`, `useSectionDuration.ts`, `useSidebarState.ts`, `useSmartTOC.ts`.

Tests are co-located as `<hook>.test.ts(x)`.
