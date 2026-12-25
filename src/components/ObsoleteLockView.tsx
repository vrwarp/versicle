import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Capacitor } from '@capacitor/core';
import { useUIStore } from '@store/useUIStore';
import { CURRENT_SCHEMA_VERSION } from '@store/yjs-provider';
import { updateServiceWorkerNow } from '@lib/serviceWorkerUtils';
import { updateAndroidAppNow } from '@app/update/agent';
import { Button } from './ui/Button';

type UpdateState = 'idle' | 'checking' | 'downloading' | 'none' | 'failed' | 'store';

/**
 * Fetch and switch to the newest build, whichever way this install updates.
 * A plain reload does neither on the web (a newer service worker keeps
 * waiting) nor in the Android app (an over-the-air build is only downloaded
 * on request) — and the prompts that normally do it are covered by this lock.
 */
async function updateNow(setState: (state: UpdateState) => void): Promise<void> {
    setState('checking');
    if (Capacitor.getPlatform() === 'android') {
        const outcome = await updateAndroidAppNow(() => setState('downloading'));
        if (outcome === 'reloading') return;
        setState(outcome === 'failed' ? 'failed' : outcome === 'unavailable' ? 'store' : 'none');
        return;
    }
    try {
        const outcome = await updateServiceWorkerNow();
        if (outcome === 'reloading') return;
        if (outcome === 'unavailable') {
            // No service worker in the way: a reload fetches the current build.
            window.location.reload();
            return;
        }
        setState('none');
    } catch {
        setState('failed');
    }
}

const STATUS_TEXT: Partial<Record<UpdateState, string>> = {
    checking: 'Checking for the update…',
    downloading: 'Downloading the update…',
    none: 'No newer version is available yet. Please try again in a little while.',
    failed: 'The update could not be downloaded. Check your connection and try again.',
    store: 'Please install the latest version of the Versicle app, then open it again.',
};

/**
 * Non-dismissible full-screen overlay when the app detects a newer
 * Yjs schema version from the cloud than it can support.
 *
 * This prevents a stale client from overwriting migrated data.
 * The user must update the app to continue — and the button here does the
 * update itself, because this overlay sits above everything else that could.
 *
 * It is drawn next to the app rather than inside it so that everything else on
 * the page can be made inert: covering the app stops the mouse, but Tab would
 * still reach the library behind the lock and Enter would still act on it.
 */
export const ObsoleteLockView: React.FC = () => {
    const obsoleteLock = useUIStore(state => state.obsoleteLock);
    const [updateState, setUpdateState] = useState<UpdateState>('idle');
    const titleId = React.useId();
    const descriptionId = React.useId();
    const lockRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const lock = lockRef.current;
        if (!obsoleteLock || !lock) return;
        const behind = Array.from(document.body.children).filter(
            (element): element is HTMLElement =>
                element instanceof HTMLElement && element !== lock && !element.inert,
        );
        for (const element of behind) element.inert = true;
        lock.focus();
        return () => {
            for (const element of behind) element.inert = false;
        };
    }, [obsoleteLock]);

    if (!obsoleteLock) return null;

    const busy = updateState === 'checking' || updateState === 'downloading';
    const status = STATUS_TEXT[updateState];

    return createPortal(
        <div
            ref={lockRef}
            tabIndex={-1}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby={titleId}
            aria-describedby={descriptionId}
            style={{
                position: 'fixed',
                inset: 0,
                zIndex: 99999,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: 'var(--background, #111)',
                color: 'var(--foreground, #eee)',
                padding: '2rem',
            }}
        >
            <div style={{ maxWidth: '28rem', textAlign: 'center' }}>
                <div aria-hidden="true" style={{ fontSize: '3rem', marginBottom: '1rem' }}>⚠️</div>
                <h1 id={titleId} style={{ fontSize: '1.5rem', fontWeight: 700, marginBottom: '0.75rem' }}>
                    Update Required
                </h1>
                <p id={descriptionId} style={{ fontSize: '1rem', opacity: 0.8, marginBottom: '1.5rem', lineHeight: 1.5 }}>
                    Your data has been upgraded to a newer format by another device.
                    This version of Versicle (schema v{CURRENT_SCHEMA_VERSION}) cannot safely
                    read or write the new format.
                </p>
                <p style={{ fontSize: '0.875rem', opacity: 0.6, lineHeight: 1.5 }}>
                    Update to the latest version to continue.
                    Your data is safe — this lock prevents any accidental overwrites.
                </p>
                <Button
                    onClick={() => void updateNow(setUpdateState)}
                    disabled={busy}
                    className="mt-8"
                    size="lg"
                    data-testid="obsolete-lock-update-button"
                >
                    Update Now
                </Button>
                {status && (
                    <p role="status" style={{ fontSize: '0.875rem', marginTop: '1rem', lineHeight: 1.5 }}>
                        {status}
                    </p>
                )}
            </div>
        </div>,
        document.body,
    );
};
