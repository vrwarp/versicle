import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { ImportSourceDialog } from './ImportSourceDialog';
import { useBookStore } from '@store/useBookStore';
import { useDriveStore } from '@store/useDriveStore';
import { makeInventoryItem } from '@test/harness';

describe('ImportSourceDialog', () => {
    const dialog = (open: boolean) => (
        <ImportSourceDialog open={open} onOpenChange={vi.fn()} onImportFromDevice={vi.fn()} onImportFromDrive={vi.fn()} />
    );
    const driveFile = (id: string, name: string) => ({ id, name, mimeType: 'application/epub+zip' });

    beforeEach(() => {
        useDriveStore.setState({
            linkedFolderId: 'folder',
            index: [driveFile('1', 'have.epub'), driveFile('2', 'new.epub')] as ReturnType<typeof useDriveStore.getState>['index'],
        });
        useBookStore.setState({ books: { b1: makeInventoryItem({ bookId: 'b1', sourceFilename: 'have.epub' }) } });
    });

    it('counts the Drive files that are not in the library', () => {
        render(dialog(true));
        expect(screen.getByLabelText('1 new on Drive')).toBeInTheDocument();
        expect(screen.getByText('1 new')).toBeInTheDocument();
    });

    describe('regression: a closed dialog does not scan the library', () => {
        it('reads no book on an inventory write until it is opened', () => {
            const readFilename = vi.fn(() => 'new.epub');
            const watched = Object.defineProperty(makeInventoryItem({ bookId: 'b2' }), 'sourceFilename', {
                enumerable: true,
                get: readFilename,
            });
            const { rerender } = render(dialog(false));
            act(() => useBookStore.setState((state) => ({ books: { ...state.books, b2: watched } })));
            readFilename.mockClear();
            act(() => useBookStore.setState((state) => ({ books: { ...state.books } })));
            expect(readFilename).not.toHaveBeenCalled();

            rerender(dialog(true));
            expect(readFilename).toHaveBeenCalled();
            expect(screen.queryByLabelText(/new on Drive/)).not.toBeInTheDocument();
        });
    });
});
