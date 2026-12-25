import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useDriveStore } from './useDriveStore';

describe('useDriveStore', () => {
    beforeEach(() => {
        useDriveStore.getState().clearLinkedFolder();
    });

    it('sets linked folder', () => {
        useDriveStore.getState().setLinkedFolder('folder-123', 'My Books');

        const state = useDriveStore.getState();
        expect(state.linkedFolderId).toBe('folder-123');
        expect(state.linkedFolderName).toBe('My Books');
    });

    it('clears linked folder', () => {
        useDriveStore.getState().setLinkedFolder('folder-123', 'My Books');
        useDriveStore.getState().clearLinkedFolder();

        const state = useDriveStore.getState();
        expect(state.linkedFolderId).toBeNull();
        expect(state.linkedFolderName).toBeNull();
    });
});

describe('regression: linking another folder does not keep the previous index', () => {
    const scanned = {
        id: 'f1', name: 'Old.epub', size: 1, modifiedTime: '2024-01-01T00:00:00Z', mimeType: 'application/epub+zip',
    };

    beforeEach(() => {
        useDriveStore.getState().clearLinkedFolder();
        useDriveStore.getState().setLinkedFolder('old', 'Old Shelf');
        useDriveStore.getState().setScannedFiles([scanned]);
    });

    it('drops the index and the scan stamp with the folder they describe', () => {
        useDriveStore.getState().setLinkedFolder('new', 'New Shelf');

        const state = useDriveStore.getState();
        expect(state.linkedFolderId).toBe('new');
        expect(state.index).toEqual([]);
        expect(state.lastScanTime).toBeNull();
    });

    it('keeps both when the same folder is picked again', () => {
        const { lastScanTime } = useDriveStore.getState();
        useDriveStore.getState().setLinkedFolder('old', 'Renamed Shelf');

        const state = useDriveStore.getState();
        expect(state.linkedFolderName).toBe('Renamed Shelf');
        expect(state.index).toEqual([scanned]);
        expect(state.lastScanTime).toBe(lastScanTime);
    });
});

describe('regression: findFile does not match arbitrary files for an empty title', () => {
    const file = (id: string, name: string) => ({
        id, name, size: 1, modifiedTime: '2024-01-01T00:00:00Z', mimeType: 'application/epub+zip',
    });

    beforeEach(() => {
        useDriveStore.getState().clearLinkedFolder();
        useDriveStore.getState().setScannedFiles([file('a', 'Alpha.epub'), file('b', 'Project Hail Mary.epub')]);
    });

    it('returns undefined for an empty or blank title with no filename match', () => {
        expect(useDriveStore.getState().findFile('')).toBeUndefined();
        expect(useDriveStore.getState().findFile('   ', 'missing.epub')).toBeUndefined();
    });

    it('still prefers an exact filename and falls back to title containment', () => {
        expect(useDriveStore.getState().findFile('', 'Alpha.epub')?.id).toBe('a');
        expect(useDriveStore.getState().findFile('project hail mary')?.id).toBe('b');
    });
});


/**
 * The scanned `index` is persisted (5–6 fields per row, thousands of rows
 * possible) and zustand persist re-runs partialize + JSON.stringify and calls
 * `localStorage.setItem` SYNCHRONOUSLY after EVERY set — including
 * `setScanning(true)`, whose flag is not even in the allowlist. The deduped
 * storage (src/lib/persistStorage.ts) wraps the backing store UNDER
 * `createJSONStorage`, so partialize and the stringify still run; what it drops
 * is the localStorage COMMIT when the payload is byte-identical to the last one
 * written. That is what the spy below counts.
 */
describe('regression: does not re-commit the Drive index to localStorage on unrelated writes', () => {
    const bigIndex = () =>
        Array.from({ length: 1000 }, (_, i) => ({
            id: `file-${i}`,
            name: `Book ${i}.epub`,
            size: 1_000_000 + i,
            modifiedTime: '2026-06-13T00:00:00.000Z',
            mimeType: 'application/epub+zip',
            md5Checksum: `md5-${i}`,
        }));

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('setScanning does not write the 1000-row index back to localStorage', () => {
        useDriveStore.getState().setScannedFiles(bigIndex());

        const setItem = vi.spyOn(window.localStorage, 'setItem');
        const writes = () => setItem.mock.calls.filter(([key]) => key === 'drive-config-storage').length;

        useDriveStore.getState().setScanning(true);
        useDriveStore.getState().setScanning(false);

        expect(writes()).toBe(0);
        expect(useDriveStore.getState().isScanning).toBe(false);
        expect(useDriveStore.getState().index).toHaveLength(1000);
    });

    it('clearing an already-cleared scanning flag does not serialize the index', () => {
        useDriveStore.getState().setScanning(true);
        useDriveStore.getState().setScannedFiles(bigIndex());
        const stringify = vi.spyOn(JSON, 'stringify');

        // DriveLibrarySync.scanAndIndex ends every scan with this call.
        useDriveStore.getState().setScanning(false);

        expect(stringify).not.toHaveBeenCalled();
        expect(useDriveStore.getState().isScanning).toBe(false);
    });

    it('a real index change is still persisted', () => {
        useDriveStore.getState().setScannedFiles(bigIndex());

        const setItem = vi.spyOn(window.localStorage, 'setItem');
        const writes = () => setItem.mock.calls.filter(([key]) => key === 'drive-config-storage').length;

        useDriveStore.getState().setScannedFiles(bigIndex().slice(0, 3));

        expect(writes()).toBe(1);
        const persisted = JSON.parse(localStorage.getItem('drive-config-storage')!);
        expect(persisted.state.index).toHaveLength(3);
    });
});
