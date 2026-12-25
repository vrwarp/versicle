/**
 * ReaderShell — the reader route as pure composition; every concern lives
 * in a named module:
 *
 *  - engine construction + lifecycle + ReadingSessionRecorder + commands
 *      → app/reader/useReaderController
 *  - "Resume from Reading List?"   → shell/ImportJumpPrompt
 *  - annotations (highlights, audio-bookmark triage, note markers)
 *      → shell/AnnotationLayer
 *  - GenAI debug highlights        → shell/DebugHighlightLayer
 *  - header + immersive chrome     → shell/ReaderChrome
 *  - TOC/annotations/search mounts → shell/ReaderSidebars (+ useTocController,
 *      useDeviceMarkers)
 *  - TTS highlight/keyboard        → ReaderTTSController (rides the
 *      ReaderCommands context)
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Outlet, useParams } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useReaderUIStore } from '@store/useReaderUIStore';
import { usePreferencesStore } from '@store/usePreferencesStore';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';
import { useTTS } from '@hooks/useTTS';
import { useSidebarState } from '@hooks/useSidebarState';
import { useReaderController } from '@app/reader/useReaderController';
import { ReaderCommandsProvider } from '@domains/reader/ui/ReaderCommands';
import { isRtlLanguage } from '@lib/utils';
import { useImportJumpPrompt } from './shell/ImportJumpPrompt';
import { AnnotationLayer } from './shell/AnnotationLayer';
import { DebugHighlightLayer } from './shell/DebugHighlightLayer';
import { ReaderChrome } from './shell/ReaderChrome';
import { ReaderSidebars } from './shell/ReaderSidebars';
import { ReaderViewport } from './shell/ReaderViewport';
import { ReaderTTSController } from './ReaderTTSController';
import { HistoryHighlighter } from './HistoryHighlighter';
import { PinyinOverlayHost } from './PinyinOverlay';
import { SyncStatusPanel } from './SyncStatusPanel';
import { ContentAnalysisLegend } from './ContentAnalysisLegend';
import { ReaderHighlightsStyles } from './ReaderHighlightsStyles';
import { useTraditionalDisplay } from './useTraditionalDisplay';

export const ReaderShell: React.FC = () => {
    const { id: bookId } = useParams<{ id: string }>();
    const { activeSidebar } = useSidebarState();

    const { isLoading, currentSectionTitle, immersiveMode, dispatchCompass } =
        useReaderUIStore(useShallow(state => ({
            isLoading: state.isLoading,
            currentSectionTitle: state.currentSectionTitle,
            immersiveMode: state.immersiveMode,
            dispatchCompass: state.dispatchCompass,
        })));
    const { fontSize, pinyinSize, currentTheme } = usePreferencesStore(useShallow(state => ({
        fontSize: state.fontSize,
        pinyinSize: state.pinyinSize,
        currentTheme: state.currentTheme,
    })));
    const isPlaying = useTTSPlaybackStore(state => state.isPlaying);

    // ImportJumpPrompt gates the controller's onLocationChange; the prompt
    // itself needs the controller's engine — a render-assigned ref breaks
    // the cycle without an extra render pass.
    const checkImportJumpRef = useRef<(percentage: number) => boolean>(() => false);
    const controller = useReaderController(bookId, {
        checkImportJump: (percentage) => checkImportJumpRef.current(percentage),
    });
    const importJump = useImportJumpPrompt({
        bookId,
        engine: controller.engine,
        areLocationsReady: controller.areLocationsReady,
        bookMetadata: controller.bookMetadata,
    });
    useEffect(() => {
        checkImportJumpRef.current = importJump.checkImportJump;
    }, [importJump.checkImportJump]);

    // Titles follow the page's script under "Force Traditional" (display only).
    const toDisplay = useTraditionalDisplay(controller.bookMetadata?.language);
    const inDisplayScript = (text: string) => (toDisplay ? toDisplay(text) : text);
    const bookTitle = controller.bookMetadata?.title;

    const [syncPanelOpen, setSyncPanelOpen] = useState(false);
    // Stable, so the memoized header can skip the shell's renders.
    const openSyncPanel = useCallback(() => setSyncPanelOpen(true), []);

    // Any compass interaction collapses whenever a sidebar/immersive mode opens.
    useEffect(() => {
        if (activeSidebar !== 'none' || immersiveMode) {
            dispatchCompass({ type: 'CONTEXT_INVALIDATED' });
        }
    }, [activeSidebar, immersiveMode, dispatchCompass]);

    // TTS session wiring (queue building, progress following).
    useTTS();

    return (
        <ReaderCommandsProvider commands={controller.commands} engine={controller.engine}>
            <div
                data-testid="reader-view"
                className="flex flex-col h-[calc(100vh-var(--safe-area-inset-top)-var(--safe-area-inset-bottom))] bg-background text-foreground relative"
                onClick={() => {
                    useReaderUIStore.getState().dispatchCompass({ type: 'OUTSIDE_TAP' });
                }}
            >
                {importJump.dialog}

                <ReaderTTSController viewMode={controller.readerViewMode} />

                <ReaderChrome
                    title={inDisplayScript(currentSectionTitle || bookTitle || 'Reading')}
                    titleLang={currentSectionTitle || bookTitle ? (toDisplay ? 'zh-Hant' : controller.bookMetadata?.language) : undefined}
                    onOpenSyncPanel={openSyncPanel}
                />

                {/* Main Content — a real <main> landmark so the reader body
                    sits inside a landmark region */}
                <main aria-label="Book" className="flex-1 relative overflow-hidden flex justify-center">
                    <ReaderSidebars
                        bookId={bookId}
                        engine={controller.engine}
                        bookMetadata={controller.bookMetadata}
                        searchSession={controller.searchSession}
                        onSearchNavigate={(result) => {
                            void controller.navigateToSearchResult(result);
                        }}
                    />

                    {/* Pinyin Overlay (Ephemeral UI) — subscribes to the
                        controller's positions source itself, so geometry
                        churn re-renders only the overlay subtree. */}
                    <PinyinOverlayHost
                        source={controller.pinyinPositionsSource}
                        pinyinSize={pinyinSize}
                        containerNode={controller.containerNode}
                    />

                    {/* User annotations: highlights + note markers */}
                    <AnnotationLayer
                        bookId={bookId}
                        engine={controller.engine}
                        highlights={controller.highlights}
                        isReady={controller.isReady}
                        containerNode={controller.containerNode}
                        viewerRef={controller.viewerRef}
                        measureDeps={[fontSize, controller.readerViewMode]}
                    />

                    <ReaderViewport
                        viewerRef={controller.viewerRef}
                        scrollWrapperRef={controller.scrollWrapperRef}
                        readerViewMode={controller.readerViewMode}
                        direction={isRtlLanguage(controller.bookMetadata?.language) ? 'rtl' : 'ltr'}
                    />

                    {isLoading && !controller.isReady && (
                        <div
                            data-testid="reader-loading-overlay"
                            role="status"
                            aria-live="polite"
                            className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-background/80 backdrop-blur-[1px] pointer-events-none"
                        >
                            <Loader2 className="h-8 w-8 animate-spin text-primary" aria-hidden="true" />
                            <p className="text-sm font-medium text-muted-foreground px-6 text-center max-w-sm truncate">
                                {bookTitle
                                    ? `Opening “${inDisplayScript(bookTitle)}”…`
                                    : 'Opening book…'}
                            </p>
                        </div>
                    )}
                </main>

                <DebugHighlightLayer
                    bookId={bookId}
                    engine={controller.engine}
                    highlights={controller.highlights}
                    isReady={controller.isReady}
                />

                {/* Content Analysis Debug Legend */}
                <ContentAnalysisLegend engine={controller.engine} />

                <SyncStatusPanel
                    open={syncPanelOpen}
                    onOpenChange={setSyncPanelOpen}
                    bookId={bookId || ''}
                    onJump={(cfi) => controller.commands.jumpTo(cfi)}
                />

                <HistoryHighlighter
                    highlights={controller.highlights}
                    isRenditionReady={controller.isReady}
                    bookId={bookId || null}
                    isPlaying={isPlaying}
                />

                <ReaderHighlightsStyles currentTheme={currentTheme} />
            </div>

            {/* Settings opened from the reader nests at /read/:id/settings/:tab
                and mounts here (SettingsShell is a portaled Modal, so the slot
                placement is incidental). Keeping it inside ReaderShell is what
                preserves the book context behind the overlay. */}
            <Outlet />
        </ReaderCommandsProvider>
    );
};
