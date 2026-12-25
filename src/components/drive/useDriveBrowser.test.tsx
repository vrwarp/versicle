import { renderHook, act, waitFor } from '@testing-library/react';
import { useDriveBrowser } from './useDriveBrowser';
import { getDriveClient } from '@domains/google';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import type { DriveClient } from '@domains/google';

// The hook calls the domain client (holder-resolved) with explicit interactive
// options.
const listFolders = vi.fn();
vi.mock('@domains/google/drive/holder', () => ({
    getDriveClient: vi.fn(),
    setDriveClient: vi.fn(),
    getDriveLibrarySync: vi.fn(),
    setDriveLibrarySync: vi.fn(),
    resetDriveHoldersForTesting: vi.fn(),
}));
vi.mocked(getDriveClient).mockReturnValue({ listFolders } as unknown as DriveClient);

describe('useDriveBrowser race condition', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('ignores stale responses if folder changes rapidly', async () => {
        type ListFoldersResult = Awaited<ReturnType<DriveClient['listFolders']>>;
        let resolveFolder1: (value: ListFoldersResult | PromiseLike<ListFoldersResult>) => void;
        let resolveFolder2: (value: ListFoldersResult | PromiseLike<ListFoldersResult>) => void;

        listFolders.mockImplementation(async (folderId: string) => {
            if (folderId === 'folder1') {
                return new Promise(r => resolveFolder1 = r);
            }
            if (folderId === 'folder2') {
                return new Promise(r => resolveFolder2 = r);
            }
            return [];
        });

        const { result } = renderHook(() => useDriveBrowser('folder1'));

        act(() => {
            result.current.openFolder('folder2', 'Folder 2');
        });

        // Resolve folder 2 first
        act(() => {
            resolveFolder2([{ id: '2', name: 'File 2', mimeType: 'application/vnd.google-apps.folder' }]);
        });

        // Resolve folder 1 later
        act(() => {
            resolveFolder1([{ id: '1', name: 'File 1', mimeType: 'application/vnd.google-apps.folder' }]);
        });

        await waitFor(() => {
            expect(result.current.isLoading).toBe(false);
        });

        // Expect items to be from folder 2, not folder 1!
        expect(result.current.items).toEqual([{ id: '2', name: 'File 2', mimeType: 'application/vnd.google-apps.folder' }]);
    });
});

// Basic navigation semantics over the mocked domain DriveClient.
describe('regression: useDriveBrowser navigation (ex-DriveLogic.test.ts)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('fetches folders on mount', async () => {
        listFolders.mockResolvedValue([
            { id: '1', name: 'Folder 1', mimeType: 'application/vnd.google-apps.folder' },
        ]);

        const { result } = renderHook(() => useDriveBrowser());

        expect(result.current.isLoading).toBe(true);
        await waitFor(() => expect(result.current.isLoading).toBe(false));

        expect(result.current.items).toHaveLength(1);
        expect(result.current.items[0].name).toBe('Folder 1');
    });

    it('navigates to a folder and back up', async () => {
        listFolders.mockResolvedValue([]);

        const { result } = renderHook(() => useDriveBrowser());
        await waitFor(() => expect(result.current.isLoading).toBe(false));

        act(() => {
            result.current.openFolder('folder-2', 'Folder 2');
        });
        expect(result.current.currentFolderId).toBe('folder-2');
        expect(result.current.breadcrumbs).toHaveLength(2);
        expect(result.current.breadcrumbs[1].name).toBe('Folder 2');
        await waitFor(() => expect(result.current.isLoading).toBe(false));

        act(() => {
            result.current.navigateUp();
        });
        expect(result.current.currentFolderId).toBe('root');
        expect(result.current.breadcrumbs).toHaveLength(1);
        await waitFor(() => expect(result.current.isLoading).toBe(false));
    });

    it('regression: navigateToCrumb jumps straight to a distant ancestor', async () => {
        listFolders.mockResolvedValue([]);

        const { result } = renderHook(() => useDriveBrowser());
        await waitFor(() => expect(result.current.isLoading).toBe(false));

        act(() => {
            result.current.openFolder('a', 'A');
        });
        act(() => {
            result.current.openFolder('b', 'B');
        });
        expect(result.current.breadcrumbs.map(c => c.id)).toEqual(['root', 'a', 'b']);

        act(() => {
            result.current.navigateToCrumb(0);
        });
        expect(result.current.currentFolderId).toBe('root');
        expect(result.current.breadcrumbs.map(c => c.id)).toEqual(['root']);
        await waitFor(() => expect(result.current.isLoading).toBe(false));
    });

    it('navigateToCrumb ignores the current crumb and out-of-range indexes', async () => {
        listFolders.mockResolvedValue([]);

        const { result } = renderHook(() => useDriveBrowser());
        await waitFor(() => expect(result.current.isLoading).toBe(false));

        act(() => {
            result.current.openFolder('a', 'A');
        });
        act(() => {
            result.current.navigateToCrumb(1); // current folder
            result.current.navigateToCrumb(-1);
            result.current.navigateToCrumb(5);
        });
        expect(result.current.currentFolderId).toBe('a');
        expect(result.current.breadcrumbs).toHaveLength(2);
        await waitFor(() => expect(result.current.isLoading).toBe(false));
    });

    it('regression: drops the previous folder\'s rows as soon as another folder opens', async () => {
        listFolders.mockResolvedValueOnce([
            { id: '1', name: 'Folder 1', mimeType: 'application/vnd.google-apps.folder' },
        ]);
        listFolders.mockReturnValue(new Promise(() => {}));

        const { result } = renderHook(() => useDriveBrowser());
        await waitFor(() => expect(result.current.items).toHaveLength(1));

        act(() => {
            result.current.openFolder('1', 'Folder 1');
        });
        expect(result.current.items).toEqual([]);
        expect(result.current.isLoading).toBe(true);
    });
});

describe('regression: a folder just left offers no rows to click', () => {
    beforeEach(() => {
        listFolders.mockReset();
    });

    it('drops the old rows with the navigation, before the next listing arrives', async () => {
        const fiction = { id: 'fiction', name: 'Fiction', mimeType: 'application/vnd.google-apps.folder' };
        listFolders.mockResolvedValueOnce([fiction]);
        const { result } = renderHook(() => useDriveBrowser());
        await waitFor(() => expect(result.current.items).toEqual([fiction]));

        listFolders.mockReturnValue(new Promise(() => {}));
        act(() => {
            result.current.openFolder('fiction', 'Fiction');
        });
        expect(result.current.items).toEqual([]);
        expect(result.current.isLoading).toBe(true);

        // The folder that is already open is not stacked on top of itself.
        act(() => {
            result.current.openFolder('fiction', 'Fiction');
        });
        expect(result.current.breadcrumbs.map(c => c.id)).toEqual(['root', 'fiction']);
    });
});
