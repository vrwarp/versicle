import { useSyncExternalStore } from 'react';

const subscribe = (onChange: () => void): (() => void) => {
    window.addEventListener('online', onChange);
    window.addEventListener('offline', onChange);
    return () => {
        window.removeEventListener('online', onChange);
        window.removeEventListener('offline', onChange);
    };
};

const isOnline = (): boolean => navigator.onLine !== false;

/**
 * Whether the browser reports a network connection, live. The sync transport
 * does not say when the network goes away — it queues and retries — so any
 * "connected" text has to be read together with this.
 */
export const useOnlineStatus = (): boolean => useSyncExternalStore(subscribe, isOnline);
