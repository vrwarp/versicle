# Reader Tests

This directory contains the owning unit-test suites for the components in
`src/components/reader/` (the `shell/`, `panels/` and `pills/` subdirectories
keep their tests co-located instead).

## Files

*   **`ReaderShell.test.tsx`**, **`ReaderShell.versionCheck.test.tsx`**, **`ReaderShell.fakeEngine.smoke.test.tsx`**: Tests for the `ReaderShell` route composition.
*   **`ReaderOverlays.characterization.test.tsx`**: Characterization tests for the reader overlays.
*   **`ReaderControlBar.test.tsx`**: Tests for the pill variant router.
*   **`ReaderTTSController.test.tsx`**: Tests for the TTS sentence highlight / keyboard gating controller.
*   **`AnnotationList.test.tsx`**: Tests for the annotation sidebar list.
*   **`ReadingHistoryPanel.test.tsx`**, **`ReadingHistoryIntegration.test.tsx`**, **`useHistoryHighlights.test.ts`**: Tests for the reading-history panel and highlight layer.
*   **`SyncStatusPanel.test.tsx`**, **`ContentAnalysisLegend.test.tsx`**: Tests for the sidebar panels.
*   **`UnifiedAudioPanel.test.tsx`**, **`TTSQueue.test.tsx`**, **`LexiconManager.test.tsx`**, **`TTSAbbreviationSettings.test.tsx`**: Tests for the audio panel surfaces.
*   **`VisualSettings.test.tsx`**: Tests for the visual settings panel.
*   **`PinyinOverlay.test.tsx`**: Tests for the pinyin overlay.
