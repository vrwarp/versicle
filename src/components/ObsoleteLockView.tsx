import React, { useState } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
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
 * It is a real modal dialog: an open dialog underneath (settings, say) would
 * otherwise keep the focus and swallow clicks meant for the button.
 */
export const ObsoleteLockView: React.FC = () => {
    const obsoleteLock = useUIStore(state => state.obsoleteLock);
    const [updateState, setUpdateState] = useState<UpdateState>('idle');

    if (!obsoleteLock) return null;

    const busy = updateState === 'checking' || updateState === 'downloading';
    const status = STATUS_TEXT[updateState];

    return (
        <DialogPrimitive.Root open>
            <DialogPrimitive.Portal>
                <DialogPrimitive.Content
                    role="alertdialog"
                    aria-modal="true"
                    className="fixed inset-0 z-[99999] flex overflow-y-auto bg-background text-foreground p-8 outline-none"
                >
                    <div className="m-auto max-w-md text-center">
                        <div aria-hidden="true" className="text-5xl mb-4">⚠️</div>
                        <DialogPrimitive.Title className="text-2xl font-bold mb-3">
                            Update Required
                        </DialogPrimitive.Title>
                        <DialogPrimitive.Description className="mb-6 leading-normal text-muted-foreground">
                            Another of your devices runs a newer version of Versicle and has upgraded
                            your library. This version is too old to open it safely.
                        </DialogPrimitive.Description>
                        <p className="text-sm leading-normal text-muted-foreground">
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
                            <p role="status" className="mt-4 text-sm leading-normal">
                                {status}
                            </p>
                        )}
                        <p className="mt-8 text-xs text-muted-foreground">
                            Library format this version supports: {CURRENT_SCHEMA_VERSION}
                        </p>
                    </div>
                </DialogPrimitive.Content>
            </DialogPrimitive.Portal>
        </DialogPrimitive.Root>
    );
};
