import React, { useState, useMemo, useCallback, useRef } from 'react';
import { Modal, ModalContent, ModalDescription, ModalHeader, ModalTitle } from './ui/Modal';
import { Button } from './ui/Button';
import { Checkbox } from './ui/Checkbox';
import { useReadingListStore } from '@store/useReadingListStore';
import { useToastStore } from '@store/useToastStore';
import { BackButtonPriority } from '@store/useBackNavigationStore';
import { useNavigationGuard } from '@hooks/useNavigationGuard';
import type { ReadingListEntry } from '~types/user-data';
import { ArrowUpDown, Trash2, Edit2, Download, ArrowUp, ArrowDown, BookOpen, Wand2 } from 'lucide-react';
import { EditReadingListEntryDialog } from './EditReadingListEntryDialog';
import { exportFile, isExportCancelled } from '@lib/export';
import { exportReadingListToCSV } from '@lib/csv';
import { formatDate, formatNumber } from '@kernel/locale/format';
import { useGenAIStore } from '@store/useGenAIStore';
import { getGenAIClient } from '@domains/google';
import { SmartLinkDialog } from './SmartLinkDialog';

interface ReadingListDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
}

/** Extends the small checkbox's touch area to about 44px without changing how it looks. */
const CHECKBOX_HIT_AREA = "relative after:absolute after:-inset-3.5 after:content-['']";

/**
 * Text sorts the way a reader expects: `<` on strings is code-unit order, which
 * puts every lowercase or accented title after "Z". One collator serves every
 * comparison, since `localeCompare` with options builds one per call.
 */
const textCollator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

const NO_ENTRIES: Record<string, ReadingListEntry> = {};

/**
 * A single row in the reading list table.
 */
const ReadingListRow = React.memo(({ entry, isSelected, onToggleSelection, onEdit, onDelete }: {
    entry: ReadingListEntry,
    isSelected: boolean,
    onToggleSelection: (filename: string) => void,
    onEdit: (entry: ReadingListEntry) => void,
    onDelete: (entry: ReadingListEntry) => void
}) => {
    return (
        <tr className={`border-b hover:bg-muted/20 transition-colors ${isSelected ? 'bg-muted/30' : ''}`}>
            <td className="px-4 py-3 text-center">
                <Checkbox
                    className={CHECKBOX_HIT_AREA}
                    checked={isSelected}
                    onCheckedChange={() => onToggleSelection(entry.filename)}
                    aria-label={`Select ${entry.title}`}
                />
            </td>
            <td className="px-4 py-3 min-w-40 font-medium [overflow-wrap:anywhere]">{entry.title}</td>
            <td className="px-4 py-3 min-w-32 text-muted-foreground [overflow-wrap:anywhere]">{entry.author}</td>
            <td className="px-4 py-3">
                <span className={`whitespace-nowrap px-2 py-0.5 rounded text-xs border ${entry.status === 'read' ? 'bg-success/10 text-success border-success/20' :
                    entry.status === 'currently-reading' ? 'bg-primary/10 text-primary border-primary/20' :
                        'bg-muted text-muted-foreground border-border'
                    }`}>
                    {entry.status === 'currently-reading' ? 'Reading' :
                        entry.status === 'to-read' ? 'To Read' : 'Read'}
                </span>
            </td>
            <td className="px-4 py-3">
                {Math.round(entry.percentage * 100)}%
            </td>
            <td className="px-4 py-3 whitespace-nowrap text-warning">
                {entry.rating
                    ? <span role="img" aria-label={`${entry.rating} out of 5 stars`}>{'★'.repeat(entry.rating)}</span>
                    : <span className="text-muted-foreground">-</span>}
            </td>
            <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">
                {formatDate(entry.lastUpdated)}
            </td>
            <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">
                {entry.finishedAt ? formatDate(entry.finishedAt) : <span className="text-muted-foreground">-</span>}
            </td>
            <td className="sticky right-0 bg-background px-2 sm:px-4 py-3 text-right">
                <div className="flex items-center justify-end gap-1 sm:gap-2">
                    <Button
                        variant="ghost"
                        size="sm"
                        className="h-8 w-8 p-0 pointer-coarse:h-11 pointer-coarse:w-11"
                        onClick={() => onEdit(entry)}
                        aria-label={`Edit ${entry.title}`}
                    >
                        <Edit2 className="w-4 h-4" />
                    </Button>
                    <Button
                        variant="ghost"
                        size="sm"
                        className="h-8 w-8 p-0 pointer-coarse:h-11 pointer-coarse:w-11 text-destructive hover:text-destructive"
                        onClick={() => onDelete(entry)}
                        aria-label={`Delete ${entry.title}`}
                    >
                        <Trash2 className="w-4 h-4" />
                    </Button>
                </div>
            </td>
        </tr>
    );
});
ReadingListRow.displayName = 'ReadingListRow';

/**
 * Dialog for managing the user's reading list.
 * Supports sorting, selection, batch deletion, and CSV export.
 * Also provides access to individual entry editing.
 */
export const ReadingListDialog: React.FC<ReadingListDialogProps> = ({ open, onOpenChange }) => {
    // A closed dialog ignores store writes. It keeps the last entries it
    // showed, so the exit animation has its rows.
    const liveEntries = useReadingListStore(state => (open ? state.entries : null));
    const [heldEntries, setHeldEntries] = useState(liveEntries);
    if (liveEntries && liveEntries !== heldEntries) setHeldEntries(liveEntries);
    const entriesMap = liveEntries ?? heldEntries ?? NO_ENTRIES;
    const entries = useMemo(() => Object.values(entriesMap), [entriesMap]);

    const [sortField, setSortField] = useState<keyof ReadingListEntry>('lastUpdated');
    const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');
    const [checkedFilenames, setSelectedEntries] = useState<Set<string>>(new Set());
    const [editEntry, setEditEntry] = useState<ReadingListEntry | null>(null);
    // The entries stay set while the confirmation fades out, so its text does not change on the way.
    const [entriesToDelete, setEntriesToDelete] = useState<ReadingListEntry[]>([]);
    const [isDeleteOpen, setIsDeleteOpen] = useState(false);
    const [isExporting, setIsExporting] = useState(false);
    const deletedRef = useRef(false);
    const listRef = useRef<HTMLDivElement>(null);
    const [isSmartLinkOpen, setIsSmartLinkOpen] = useState(false);
    const isGenAIEnabled = useGenAIStore(state => state.isEnabled);

    // The domain client reports whether any provider is configured (API key or mock).
    const canUseGenAI = isGenAIEnabled && getGenAIClient().isConfigured();

    // An entry can go away while checked (linked to a library book, or deleted
    // on another device). It must not keep counting toward the selection.
    const selectedEntries = useMemo(
        () => new Set(entries.filter(e => checkedFilenames.has(e.filename)).map(e => e.filename)),
        [entries, checkedFilenames]
    );

    // Hardware back closes the dialog on top, not the reading list under it.
    const closeTopDialog = useCallback(() => {
        setEditEntry(null);
        setIsDeleteOpen(false);
        setIsSmartLinkOpen(false);
    }, []);
    useNavigationGuard(closeTopDialog, BackButtonPriority.OVERLAY + 1, !!editEntry || isDeleteOpen || isSmartLinkOpen);

    // Wrap the original onOpenChange to reset selection when closing
    const handleOpenChange = (newOpen: boolean) => {
        if (!newOpen) {
            setSelectedEntries(new Set());
        }
        onOpenChange(newOpen);
    };

    /**
     * Memoized list of sorted entries based on current sort field and direction.
     * Handles undefined values by placing them at the end.
     */
    const sortedEntries = useMemo(() => {
        return [...entries].sort((a, b) => {
            const aVal = a[sortField];
            const bVal = b[sortField];

            if (aVal === undefined && bVal === undefined) return 0;
            if (aVal === undefined) return 1;
            if (bVal === undefined) return -1;

            if (typeof aVal === 'string' && typeof bVal === 'string') {
                const order = textCollator.compare(aVal, bVal);
                return sortDirection === 'asc' ? order : -order;
            }

            if (aVal < bVal) return sortDirection === 'asc' ? -1 : 1;
            if (aVal > bVal) return sortDirection === 'asc' ? 1 : -1;
            return 0;
        });
    }, [entries, sortField, sortDirection]);

    const handleSort = (field: keyof ReadingListEntry) => {
        if (sortField === field) {
            setSortDirection(prev => prev === 'asc' ? 'desc' : 'asc');
        } else {
            setSortField(field);
            setSortDirection('desc'); // Default to desc for new field
        }
    };

    const handleEdit = useCallback((entry: ReadingListEntry) => {
        setEditEntry(entry);
    }, []);

    /**
     * Toggles selection state of a single entry.
     */
    const toggleSelection = useCallback((filename: string) => {
        setSelectedEntries(prev => {
            const newSelection = new Set(prev);
            if (newSelection.has(filename)) {
                newSelection.delete(filename);
            } else {
                newSelection.add(filename);
            }
            return newSelection;
        });
    }, []);

    /**
     * Toggles selection of all entries.
     * If all are selected, deselects all. Otherwise, selects all.
     */
    const toggleSelectAll = () => {
        if (selectedEntries.size === entries.length) {
            setSelectedEntries(new Set());
        } else {
            setSelectedEntries(new Set(entries.map(e => e.filename)));
        }
    };

    const askToDelete = useCallback((targets: ReadingListEntry[]) => {
        deletedRef.current = false;
        setEntriesToDelete(targets);
        setIsDeleteOpen(true);
    }, []);

    const handleDelete = useCallback((entry: ReadingListEntry) => askToDelete([entry]), [askToDelete]);

    const showToast = useToastStore(state => state.showToast);
    const removeEntries = useReadingListStore(state => state.removeEntries);
    const upsertEntry = useReadingListStore(state => state.upsertEntry);

    const handleBatchDelete = () => askToDelete(entries.filter(e => selectedEntries.has(e.filename)));

    const confirmDelete = () => {
        const removed = new Set(entriesToDelete.map(e => e.filename));
        removeEntries(removed);
        setSelectedEntries(prev => new Set([...prev].filter(f => !removed.has(f))));
        deletedRef.current = true;
        setIsDeleteOpen(false);
        showToast(
            entriesToDelete.length === 1
                ? { key: 'readingList.deleted.one', params: { title: entriesToDelete[0].title } }
                : { key: 'readingList.deleted.many', params: { count: entriesToDelete.length } },
            'success'
        );
    };

    /**
     * Exports selected entries to a CSV file.
     */
    const handleExportCSV = async () => {
        const entriesToExport = entries.filter(e => selectedEntries.has(e.filename));
        if (entriesToExport.length === 0) return;

        // The SAME format Settings exports and "Import CSV" reads. The dialog
        // used to write its own columns (no Filename, a "Progress" header the
        // parser does not know), so importing its file added every book a
        // second time, at 0%.
        const blob = new Blob([exportReadingListToCSV(entriesToExport)], { type: 'text/csv;charset=utf-8;' });
        setIsExporting(true);
        try {
            await exportFile({
                filename: 'reading_list.csv',
                data: blob,
                mimeType: 'text/csv'
            });
        } catch (error) {
            // Closing the share sheet is a choice, not a failure.
            if (!isExportCancelled(error)) showToast('data.exportReadingList.failed', 'error');
        } finally {
            setIsExporting(false);
        }
    };

    const handleEditSave = async (updatedEntry: ReadingListEntry) => {
        upsertEntry(updatedEntry);
    };

    return (
        <>
            <Modal open={open} onOpenChange={handleOpenChange}>
                <ModalContent aria-describedby={undefined} className="max-w-4xl h-[80dvh] flex flex-col p-0 overflow-hidden sm:rounded-lg">
                    <div className="flex items-center justify-between p-4 pr-12 border-b">
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 min-h-[2.25rem]">
                            <ModalTitle className="px-0 text-xl font-bold">Reading List</ModalTitle>
                            <div className="flex flex-wrap items-center gap-2">
                                {canUseGenAI && (
                                    <Button variant="outline" size="sm" onClick={() => setIsSmartLinkOpen(true)}>
                                        <Wand2 className="w-4 h-4 mr-2" />
                                        Smart Link
                                    </Button>
                                )}
                                {selectedEntries.size > 0 && (
                                    <>
                                        <Button variant="outline" size="sm" onClick={handleBatchDelete} className="text-destructive hover:text-destructive">
                                            <Trash2 className="w-4 h-4 mr-2" />
                                            Delete ({selectedEntries.size})
                                        </Button>
                                        <Button variant="outline" size="sm" onClick={handleExportCSV} disabled={isExporting}>
                                            <Download className="w-4 h-4 mr-2" />
                                            {isExporting ? 'Exporting...' : 'Export CSV'}
                                        </Button>
                                    </>
                                )}
                            </div>
                        </div>
                    </div>

                    <div
                        ref={listRef}
                        tabIndex={-1}
                        role="group"
                        aria-label="Reading list entries"
                        className="flex-1 overflow-auto p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                        {entries.length === 0 ? (
                            <div className="flex flex-col items-center justify-center py-12 px-4 text-center">
                                <div className="bg-muted/30 p-4 rounded-full mb-4">
                                    <BookOpen className="w-8 h-8 text-muted-foreground/60" />
                                </div>
                                <h3 className="text-lg font-medium mb-1">Your reading list is empty</h3>
                                <p className="text-muted-foreground text-sm max-w-xs">
                                    Books are automatically added here when you import them to your library.
                                </p>
                            </div>
                        ) : (
                            <table className="w-full text-sm text-left">
                                <thead className="text-xs uppercase bg-muted/50 sticky top-0 backdrop-blur-sm z-10">
                                    <tr>
                                        <th className="px-4 py-3 w-[40px] text-center">
                                            <Checkbox
                                                className={CHECKBOX_HIT_AREA}
                                                checked={entries.length > 0 && selectedEntries.size === entries.length}
                                                onCheckedChange={toggleSelectAll}
                                                aria-label="Select all"
                                            />
                                        </th>
                                        {[
                                            { id: 'title', label: 'Title' },
                                            { id: 'author', label: 'Author' },
                                            { id: 'status', label: 'Status' },
                                            { id: 'percentage', label: 'Progress' },
                                            { id: 'rating', label: 'Rating' },
                                            { id: 'lastUpdated', label: 'Last Read' },
                                            { id: 'finishedAt', label: 'Finished' }
                                        ].map((column) => (
                                            <th
                                                key={column.id}
                                                className="px-4 py-3"
                                                aria-sort={sortField === column.id ? (sortDirection === 'asc' ? 'ascending' : 'descending') : undefined}
                                            >
                                                <button
                                                    className="flex items-center gap-1 whitespace-nowrap pointer-coarse:min-h-11 hover:text-foreground/80 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 rounded-sm"
                                                    onClick={() => handleSort(column.id as keyof ReadingListEntry)}
                                                    aria-label={`Sort by ${column.label}`}
                                                >
                                                    {column.label}
                                                    {sortField === column.id ? (
                                                        sortDirection === 'asc' ? <ArrowUp className="w-3 h-3" /> : <ArrowDown className="w-3 h-3" />
                                                    ) : (
                                                        <ArrowUpDown className="w-3 h-3 text-muted-foreground/50" />
                                                    )}
                                                </button>
                                            </th>
                                        ))}
                                        <th className="sticky right-0 bg-muted px-4 py-3 text-right">Actions</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {sortedEntries.map((entry) => (
                                        <ReadingListRow
                                            key={entry.filename}
                                            entry={entry}
                                            isSelected={selectedEntries.has(entry.filename)}
                                            onToggleSelection={toggleSelection}
                                            onEdit={handleEdit}
                                            onDelete={handleDelete}
                                        />
                                    ))}
                                </tbody>
                            </table>
                        )}
                    </div>

                    <div className="p-4 border-t bg-muted/10 flex justify-between items-center">
                        <p className="text-xs text-muted-foreground">
                            {entries.length === 1 ? '1 book' : `${formatNumber(entries.length)} books`} in your list. Progress updates as you read.
                        </p>
                    </div>
                </ModalContent>
            </Modal>

            <EditReadingListEntryDialog
                key={editEntry?.filename ?? 'new'}
                open={!!editEntry}
                onOpenChange={(open) => !open && setEditEntry(null)}
                entry={editEntry}
                onSave={handleEditSave}
            />

            <Modal open={isDeleteOpen} onOpenChange={setIsDeleteOpen}>
                <ModalContent
                    className="max-w-md"
                    onCloseAutoFocus={(event) => {
                        // The button that opened this went away with the entry; keep focus in the list.
                        if (!deletedRef.current) return;
                        event.preventDefault();
                        listRef.current?.focus();
                    }}
                >
                    <ModalHeader>
                        <ModalTitle>{entriesToDelete.length === 1 ? 'Delete Entry' : 'Delete Entries'}</ModalTitle>
                        <ModalDescription className="[overflow-wrap:anywhere]">
                            {entriesToDelete.length === 1
                                ? `Are you sure you want to delete "${entriesToDelete[0].title || 'this book'}" from your reading list?`
                                : `Are you sure you want to delete ${entriesToDelete.length} entries from your reading list?`}
                            {' '}Ratings and dates saved with {entriesToDelete.length === 1 ? 'it' : 'them'} are deleted too. Books in your library are not removed.
                        </ModalDescription>
                    </ModalHeader>
                    <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
                        <Button variant="ghost" onClick={() => setIsDeleteOpen(false)}>Cancel</Button>
                        <Button variant="destructive" onClick={confirmDelete}>Delete</Button>
                    </div>
                </ModalContent>
            </Modal>

            <SmartLinkDialog
                open={isSmartLinkOpen}
                onOpenChange={setIsSmartLinkOpen}
            />
        </>
    );
};
