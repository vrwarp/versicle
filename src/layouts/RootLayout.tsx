import { useEffect } from 'react';
import { Outlet, useLocation, useMatch } from 'react-router-dom';
import { ReaderControlBar } from '@components/reader/ReaderControlBar';
import { ThemeSynchronizer } from '@components/ThemeSynchronizer';
import { LiveAnnouncer } from '@components/ui/LiveAnnouncer';
import { TtsAnnouncements } from '@components/TtsAnnouncements';

import { BackNavigationManager } from '@components/BackNavigationManager';
import { SyncToastPropagator } from '@components/sync/SyncToastPropagator';
import { KeyboardShortcutHost } from '@app/shortcuts/KeyboardShortcutHost';
import { useBookChrome } from '@store/libraryViewStore';
import { usePreferencesStore } from '@store/usePreferencesStore';

const PAGE_TITLES: Record<string, string> = {
    notes: 'Notes',
    search: 'Search',
    drive: 'Google Drive',
    settings: 'Settings',
};

/** Names the browser tab and history entries after the open book or page. */
function DocumentTitle() {
    const bookId = useMatch('/read/:id/*')?.params.id ?? null;
    const bookTitle = useBookChrome(bookId)?.title;
    const section = useLocation().pathname.split('/')[1];
    const page = bookId ? bookTitle : PAGE_TITLES[section];

    useEffect(() => {
        document.title = page ? `${page} – Versicle` : 'Versicle';
    }, [page]);

    return null;
}

/**
 * Colours the phone browser's toolbar to match the theme, and keeps the copy
 * of the theme that index.html applies to the next start screen. Must render
 * after ThemeSynchronizer, whose effect sets the class the colour is read from.
 */
function ThemeChrome() {
    const theme = usePreferencesStore((state) => state.currentTheme);

    useEffect(() => {
        const color = getComputedStyle(document.documentElement).getPropertyValue('--background').trim();
        const meta = document.querySelector('meta[name="theme-color"]');
        if (color) meta?.setAttribute('content', color);
        try {
            localStorage.setItem('versicle-theme', theme);
        } catch {
            // Storage blocked: the next start screen is simply light.
        }
    }, [theme]);

    return null;
}

// Settings are the /settings/:tab route (SettingsShell), not mounted here, so
// the shell does not subscribe to settings stores while settings are closed.
// The toast stack lives ABOVE the router gate (ToastHost in App.tsx), so
// boot-time toasts are not dropped. This layout mounts the screen-reader
// announcement outlet (LiveAnnouncer) and the TTS transition adapter that
// feeds it.
export function RootLayout() {
    return (
        <>
            <BackNavigationManager />
            <SyncToastPropagator />
            <ThemeSynchronizer />
            <ThemeChrome />
            <DocumentTitle />
            <LiveAnnouncer />
            <TtsAnnouncements />
            <KeyboardShortcutHost />
            <ReaderControlBar />
            <div className="min-h-screen bg-background text-foreground main_layout">
                <Outlet />
            </div>
        </>
    );
}
