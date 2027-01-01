import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent, within } from '@testing-library/react';
import { ReadingListDialog } from './ReadingListDialog';
import { parseReadingListCSV } from '@lib/csv';
import { useToastStore } from '@store/useToastStore';
import { useBackNavigationStore } from '@store/useBackNavigationStore';

// Mock Radix UI Modal
vi.mock('./ui/Modal', () => {
    return {
        Modal: ({ open, children }: { open: boolean, children: React.ReactNode }) => open ? <div role="dialog">{children}</div> : null,
        ModalContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
        ModalHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
        ModalTitle: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
        ModalDescription: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    };
});

const mockExportFile = vi.hoisted(() => vi.fn());
vi.mock('@lib/export', async (importOriginal) => ({
    ...await importOriginal<typeof import('@lib/export')>(),
    exportFile: mockExportFile,
}));

// Mock dependencies
vi.mock('./EditReadingListEntryDialog', () => ({
    EditReadingListEntryDialog: () => <div data-testid="edit-dialog" />
}));

// Mock Checkbox to ensure it renders accessible elements for testing
vi.mock('./ui/Checkbox', () => ({
    Checkbox: ({ checked, onCheckedChange, 'aria-label': ariaLabel }: { checked: boolean, onCheckedChange: (c: boolean) => void, 'aria-label': string }) => (
        <button
            role="checkbox"
            aria-checked={checked}
            aria-label={ariaLabel}
            onClick={() => onCheckedChange(!checked)}
        />
    )
}));

// Mock store with data
const mockEntries = {
    'book1.epub': {
        filename: 'book1.epub',
        title: 'Book A',
        author: 'Author Z',
        status: 'read',
        percentage: 1.0,
        rating: 5,
        lastUpdated: 1000
    },
    'book2.epub': {
        filename: 'book2.epub',
        title: 'Book B',
        author: 'Author Y',
        status: 'to-read',
        percentage: 0.0,
        rating: 3,
        lastUpdated: 2000
    },
    'book3.epub': {
        filename: 'book3.epub',
        title: 'Book C',
        author: 'Author X',
        status: 'currently-reading',
        percentage: 0.5,
        rating: 4,
        lastUpdated: 3000
    }
};

const { mockRemoveEntry, mockRemoveEntries, mockUpsertEntry } = vi.hoisted(() => ({
    mockRemoveEntry: vi.fn(),
    mockRemoveEntries: vi.fn(),
    mockUpsertEntry: vi.fn()
}));

vi.mock('@store/useReadingListStore', () => ({
    useReadingListStore: Object.assign(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (selector: any) => selector ? selector({
            entries: mockEntries,
            removeEntry: mockRemoveEntry,
            removeEntries: mockRemoveEntries,
            upsertEntry: mockUpsertEntry
        }) : { entries: mockEntries, removeEntry: mockRemoveEntry, removeEntries: mockRemoveEntries, upsertEntry: mockUpsertEntry },
        {
            getState: () => ({
                entries: mockEntries,
                removeEntry: mockRemoveEntry,
                upsertEntry: mockUpsertEntry
            })
        }
    )
}));

describe('ReadingListDialog', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    describe('regression: batch delete is one store write', () => {
        it('hands every selected entry to the store at once', () => {
            render(<ReadingListDialog open={true} onOpenChange={vi.fn()} />);
            fireEvent.click(screen.getByRole('checkbox', { name: /select all/i }));
            fireEvent.click(screen.getByRole('button', { name: /delete \(3\)/i }));
            const confirmation = screen.getAllByRole('dialog').at(-1)!;
            fireEvent.click(within(confirmation).getByRole('button', { name: /^delete$/i }));

            expect(mockRemoveEntry).not.toHaveBeenCalled();
            expect(mockRemoveEntries).toHaveBeenCalledTimes(1);
            expect([...mockRemoveEntries.mock.calls[0][0]].sort()).toEqual(['book1.epub', 'book2.epub', 'book3.epub']);
        });
    });

    it('renders correctly', () => {
        render(<ReadingListDialog open={true} onOpenChange={vi.fn()} />);
        expect(screen.getByText('Reading List')).toBeInTheDocument();
        expect(screen.getByText('Book A')).toBeInTheDocument();
        expect(screen.getByText('Book B')).toBeInTheDocument();
        expect(screen.getByText('Book C')).toBeInTheDocument();
    });

    it('sorts entries by title', () => {
        render(<ReadingListDialog open={true} onOpenChange={vi.fn()} />);

        // Find header for Title
        const titleButton = screen.getByRole('button', { name: /Title/i });
        expect(titleButton).toBeInTheDocument();

        // Should default to lastUpdated desc, so Book C should be first
        const rows = screen.getAllByRole('row');
        // row 0 is header, row 1 is first data row
        expect(rows[1]).toHaveTextContent('Book C');

        // Click title to sort (defaults to desc)
        fireEvent.click(titleButton);

        const rowsAfterSort = screen.getAllByRole('row');
        expect(rowsAfterSort[1]).toHaveTextContent('Book C'); // Book C is last alphabetically, so first in desc

        // Click title again to sort asc
        fireEvent.click(titleButton);
        const rowsAfterSortAsc = screen.getAllByRole('row');
        expect(rowsAfterSortAsc[1]).toHaveTextContent('Book A');
    });

    it('selects and deselects entries', () => {
        render(<ReadingListDialog open={true} onOpenChange={vi.fn()} />);

        // Select Book A
        const checkboxA = screen.getByRole('checkbox', { name: /Select Book A/i });
        fireEvent.click(checkboxA);
        expect(checkboxA).toBeChecked();

        // Select Book B
        const checkboxB = screen.getByRole('checkbox', { name: /Select Book B/i });
        fireEvent.click(checkboxB);
        expect(checkboxB).toBeChecked();

        // Verify batch actions appear
        expect(screen.getByText(/Delete \(2\)/)).toBeInTheDocument();
        expect(screen.getByText('Export CSV')).toBeInTheDocument();

        // Deselect Book A
        fireEvent.click(checkboxA);
        expect(checkboxA).not.toBeChecked();
        expect(checkboxB).toBeChecked();
        expect(screen.getByText(/Delete \(1\)/)).toBeInTheDocument();
    });

    it('selects all entries via header checkbox', () => {
        render(<ReadingListDialog open={true} onOpenChange={vi.fn()} />);

        // Get select all checkbox
        const selectAll = screen.getByRole('checkbox', { name: /Select all/i });
        fireEvent.click(selectAll);

        // All checkboxes should be checked
        expect(selectAll).toBeChecked();
        expect(screen.getByRole('checkbox', { name: /Select Book A/i })).toBeChecked();
        expect(screen.getByRole('checkbox', { name: /Select Book B/i })).toBeChecked();
        expect(screen.getByRole('checkbox', { name: /Select Book C/i })).toBeChecked();

        // Deselect all
        fireEvent.click(selectAll);
        expect(selectAll).not.toBeChecked();
        expect(screen.getByRole('checkbox', { name: /Select Book A/i })).not.toBeChecked();
    });

    describe('regression: the dialog exports a CSV that Import CSV reads back', () => {
        it('round-trips filename, progress, status and rating', async () => {
            render(<ReadingListDialog open={true} onOpenChange={vi.fn()} />);

            fireEvent.click(screen.getByRole('checkbox', { name: /Select Book C/i }));
            fireEvent.click(screen.getByText('Export CSV'));

            await vi.waitFor(() => expect(mockExportFile).toHaveBeenCalled());
            const blob: Blob = mockExportFile.mock.calls[0][0].data;
            const [entry, ...rest] = parseReadingListCSV(await blob.text());

            expect(rest).toHaveLength(0);
            expect(entry).toMatchObject({
                filename: 'book3.epub',
                percentage: 0.5,
                status: 'currently-reading',
                rating: 4,
            });
        });
    });

    describe('regression: an entry without a stored status is not shown as Read', () => {
        it('labels it by its progress', () => {
            const extra = mockEntries as Record<string, unknown>;
            extra['n1'] = { filename: 'n1', title: 'Unopened', author: 'A', percentage: 0, lastUpdated: 1 };
            extra['n2'] = { filename: 'n2', title: 'Halfway', author: 'A', percentage: 0.4, lastUpdated: 1 };
            extra['n3'] = { filename: 'n3', title: 'Read to the end', author: 'A', percentage: 1, lastUpdated: 1 };
            try {
                render(<ReadingListDialog open={true} onOpenChange={vi.fn()} />);
                const statusOf = (title: string) =>
                    within(screen.getByText(title).closest('tr')!).getAllByRole('cell')[3].textContent;

                expect(statusOf('Unopened')).toBe('To Read');
                expect(statusOf('Halfway')).toBe('Reading');
                expect(statusOf('Read to the end')).toBe('Read');
            } finally {
                delete extra['n1'];
                delete extra['n2'];
                delete extra['n3'];
            }
        });
    });

    describe('regression: text columns sort the way a reader expects', () => {
        it('does not put lowercase and accented titles after Z', () => {
            const extra = mockEntries as Record<string, unknown>;
            extra['x1'] = { filename: 'x1', title: 'apple pie', author: 'A', status: 'to-read', percentage: 0, lastUpdated: 1 };
            extra['x2'] = { filename: 'x2', title: 'Éclairs', author: 'A', status: 'to-read', percentage: 0, lastUpdated: 1 };
            extra['x3'] = { filename: 'x3', title: 'Zebra', author: 'A', status: 'to-read', percentage: 0, lastUpdated: 1 };
            try {
                render(<ReadingListDialog open={true} onOpenChange={vi.fn()} />);
                const titles = () => screen.getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[1].textContent);
                fireEvent.click(screen.getByRole('button', { name: /Sort by Title/i }));
                if (titles()[0] !== 'apple pie') fireEvent.click(screen.getByRole('button', { name: /Sort by Title/i }));

                expect(titles()).toEqual(['apple pie', 'Book A', 'Book B', 'Book C', 'Éclairs', 'Zebra']);
            } finally {
                delete extra['x1'];
                delete extra['x2'];
                delete extra['x3'];
            }
        });
    });

    /** Adds rows with these titles and returns the ascending title order of the Han ones. */
    const ascendingHanTitles = (added: string[]) => {
        const extra = mockEntries as Record<string, unknown>;
        added.forEach((title, i) => {
            extra[`zh${i}`] = { filename: `zh${i}`, title, author: 'A', status: 'to-read', percentage: 0, lastUpdated: 1 };
        });
        try {
            const { unmount } = render(<ReadingListDialog open={true} onOpenChange={vi.fn()} />);
            const titles = () => screen.getAllByRole('row').slice(1)
                .map((row) => within(row).getAllByRole('cell')[1].textContent ?? '')
                .filter((title) => added.includes(title));
            const sort = () => fireEvent.click(screen.getByRole('button', { name: /Sort by Title/i }));
            sort();
            sort();
            const ascending = titles();
            unmount();
            return ascending;
        } finally {
            added.forEach((_, i) => { delete extra[`zh${i}`]; });
        }
    };

    describe('regression: Chinese titles under an English browser', () => {
        it('sorts them by reading, not by code point', () => {
            expect(ascendingHanTitles(['三体', '活着', '白鹿原', '围城'])).toEqual(['白鹿原', '活着', '三体', '围城']);
        });
    });

    describe('regression: titles wrapped in 《》', () => {
        it('files them under their first character, not the bracket', () => {
            expect(ascendingHanTitles(['《白鹿原》', '三体', '活着'])).toEqual(['《白鹿原》', '活着', '三体']);
        });
    });

    describe('regression: volumes numbered in Chinese', () => {
        it('keeps 第一卷, 第二卷 … 第十二卷 in volume order', () => {
            const ordered = ['史记 第一卷', '史记 第二卷', '史记 第三卷', '史记 第十卷', '史记 第十二卷'];
            expect(ascendingHanTitles([...ordered].reverse())).toEqual(ordered);
        });

        it('keeps 上, 中, 下 in reading order', () => {
            const ordered = ['三国（上）', '三国（中）', '三国（下）'];
            expect(ascendingHanTitles([ordered[2], ordered[0], ordered[1]])).toEqual(ordered);
        });
    });

    it('has accessible table headers', () => {
        render(<ReadingListDialog open={true} onOpenChange={vi.fn()} />);

        const headers = ['Title', 'Author', 'Status', 'Progress', 'Rating', 'Last Read'];

        headers.forEach(header => {
            const button = screen.getByRole('button', { name: new RegExp(header, 'i') });
            expect(button).toBeInTheDocument();
            // Verify it's inside a TH
            const th = button.closest('th');
            expect(th).toBeInTheDocument();
        });
    });

    it('shows confirmation dialog when deleting an entry', () => {
        render(<ReadingListDialog open={true} onOpenChange={vi.fn()} />);

        // Find delete button for "Book A"
        const row = screen.getByRole('row', { name: /Book A/i });
        const deleteButton = within(row).getByRole('button', { name: /delete/i });

        fireEvent.click(deleteButton);

        // Check if confirmation dialog appears
        expect(screen.getByText('Delete Entry')).toBeInTheDocument();
        expect(screen.getByText(/Are you sure you want to delete "Book A"/i)).toBeInTheDocument();

        // Click confirm
        const confirmationDialog = screen.getByText(/Are you sure you want to delete "Book A"/i).closest('div[role="dialog"]');
        expect(confirmationDialog).toBeInTheDocument();

        const confirmButton = within(confirmationDialog as HTMLElement).getByRole('button', { name: 'Delete' });
        fireEvent.click(confirmButton);

        expect(mockRemoveEntries).toHaveBeenCalledWith(new Set(['book1.epub']));
    });

    describe('regression: deleting and exporting show their result', () => {
        beforeEach(() => useToastStore.getState().hideToast());

        it('names the deleted book', () => {
            render(<ReadingListDialog open={true} onOpenChange={vi.fn()} />);
            fireEvent.click(screen.getByRole('button', { name: 'Delete Book A' }));
            fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

            expect(useToastStore.getState().toasts.map(t => t.message)).toEqual(['Deleted “Book A” from your reading list.']);
        });

        it('names the book when a batch holds only one', () => {
            render(<ReadingListDialog open={true} onOpenChange={vi.fn()} />);
            fireEvent.click(screen.getByRole('checkbox', { name: 'Select Book B' }));
            fireEvent.click(screen.getByRole('button', { name: 'Delete (1)' }));

            expect(screen.getByText(/Are you sure you want to delete "Book B"/)).toBeInTheDocument();
        });

        it('reports a failed export and allows another try', async () => {
            mockExportFile.mockRejectedValueOnce(new Error('no space'));
            render(<ReadingListDialog open={true} onOpenChange={vi.fn()} />);
            fireEvent.click(screen.getByRole('checkbox', { name: 'Select Book B' }));
            fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));

            expect(screen.getByRole('button', { name: 'Exporting...' })).toBeDisabled();
            expect(await screen.findByRole('button', { name: 'Export CSV' })).toBeEnabled();
            expect(useToastStore.getState().toasts.map(t => t.message)).toEqual(['Failed to export reading list.']);
        });

        it('stays silent when the share sheet is dismissed', async () => {
            useToastStore.setState({ toasts: [] });
            mockExportFile.mockRejectedValueOnce(Object.assign(new Error('Share canceled'), { name: 'AbortError' }));
            render(<ReadingListDialog open={true} onOpenChange={vi.fn()} />);
            fireEvent.click(screen.getByRole('checkbox', { name: 'Select Book B' }));
            fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));

            expect(await screen.findByRole('button', { name: 'Export CSV' })).toBeEnabled();
            expect(useToastStore.getState().toasts).toEqual([]);
        });
    });

    describe('regression: hardware back closes only the dialog on top', () => {
        it('dismisses the delete question and leaves the list open', () => {
            const onOpenChange = vi.fn();
            render(<ReadingListDialog open={true} onOpenChange={onOpenChange} />);
            expect(useBackNavigationStore.getState().handlers).toHaveLength(0);
            fireEvent.click(screen.getByRole('button', { name: 'Delete Book A' }));

            act(() => { void useBackNavigationStore.getState().handlers[0].handler(); });

            expect(screen.queryByText('Delete Entry')).not.toBeInTheDocument();
            expect(onOpenChange).not.toHaveBeenCalled();
            expect(useBackNavigationStore.getState().handlers).toHaveLength(0);
        });
    });

    it('describes ratings in words', () => {
        render(<ReadingListDialog open={true} onOpenChange={vi.fn()} />);
        expect(screen.getByRole('img', { name: '5 out of 5 stars' })).toBeInTheDocument();
    });
});

describe('regression: a closed dialog does no per-entry work', () => {
    it('does not read or sort the entries while closed', () => {
        const entry = mockEntries['book1.epub'];
        const read = vi.fn(() => 1000);
        Object.defineProperty(entry, 'lastUpdated', { configurable: true, enumerable: true, get: read });
        try {
            render(<ReadingListDialog open={false} onOpenChange={() => { }} />);
            expect(read).not.toHaveBeenCalled();
        } finally {
            Object.defineProperty(entry, 'lastUpdated', { configurable: true, enumerable: true, writable: true, value: 1000 });
        }
    });
});
