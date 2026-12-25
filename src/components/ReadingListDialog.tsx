import React, { useState, useMemo, useCallback } from 'react';
import { Modal, ModalContent } from './ui/Modal';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { Checkbox } from './ui/Checkbox';
import { useReadingListStore } from '@store/useReadingListStore';
import type { ReadingListEntry } from '~types/user-data';
import { ArrowUpDown, Trash2, Edit2, Download, ArrowUp, ArrowDown, BookOpen, Wand2 } from 'lucide-react';
import { EditReadingListEntryDialog } from './EditReadingListEntryDialog';
import { exportFile } from '@lib/export';
import { exportReadingListToCSV } from '@lib/csv';
import { formatDate } from '@kernel/locale/format';
import { useGenAIStore } from '@store/useGenAIStore';
import { getGenAIClient } from '@domains/google';
import { SmartLinkDialog } from './SmartLinkDialog';

interface ReadingListDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
}

const HAN = /\p{Script=Han}/u;

const HAN_DIGITS = '一二三四五六七八九';
/** A volume or chapter number written in Han: 第十二…, 卷三, （上）, 下册. */
const HAN_VOLUME = /(?<=[第卷])[一二两三四五六七八九十]+|(?<=[（(])[上中下](?=[）)])|[上中下](?=[卷册冊])/gu;

/** 二 → 2, 十二 → 12, 二十 → 20; 上/中/下 → 1/2/3. Collation alone reads 二, 三, 一. */
function volumeValue(numeral: string): string {
    const part = '上中下'.indexOf(numeral);
    if (part >= 0) return String(part + 1);
    let total = 0;
    let digit = 0;
    for (const char of numeral.replace('两', '二')) {
        if (char === '十') {
            total += (digit || 1) * 10;
            digit = 0;
        } else {
            digit = HAN_DIGITS.indexOf(char) + 1;
        }
    }
    return String(total + digit);
}

/**
 * Orders two cells the way a reader expects. Only a Chinese locale orders Han
 * text by reading; any other leaves it in code-point order, so two Chinese
 * strings are compared as Chinese whatever the browser language.
 */
function compareText(a: string, b: string): number {
    const needsChinese = HAN.test(a) && HAN.test(b) && !navigator.language.startsWith('zh');
    return a.replace(HAN_VOLUME, volumeValue).localeCompare(
        b.replace(HAN_VOLUME, volumeValue),
        needsChinese ? 'zh' : undefined,
        { sensitivity: 'base', numeric: true },
    );
}

/**
 * A single row in the reading list table.
 */
const ReadingListRow = React.memo(({ entry, isSelected, onToggleSelection, onEdit, onDelete }: {
    entry: ReadingListEntry,
    isSelected: boolean,
    onToggleSelection: (filename: string) => void,
    onEdit: (entry: ReadingListEntry) => void,
    onDelete: (filename: string) => void
}) => {
    return (
        <tr className={`border-b hover:bg-muted/20 transition-colors ${isSelected ? 'bg-muted/30' : ''}`}>
            <td className="px-4 py-3 text-center">
                <Checkbox
                    checked={isSelected}
                    onCheckedChange={() => onToggleSelection(entry.filename)}
                    aria-label={`Select ${entry.title}`}
                />
            </td>
            <td className="px-4 py-3 font-medium">{entry.title}</td>
            <td className="px-4 py-3 text-muted-foreground">{entry.author}</td>
            <td className="px-4 py-3">
                <span className={`px-2 py-0.5 rounded text-xs border ${entry.status === 'read' ? 'bg-success/10 text-success border-success/20' :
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
            <td className="px-4 py-3 text-yellow-500">
                {entry.rating ? '★'.repeat(entry.rating) : <span className="text-muted-foreground">-</span>}
            </td>
            <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">
                {formatDate(entry.lastUpdated)}
            </td>
            <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">
                {entry.finishedAt ? formatDate(entry.finishedAt) : <span className="text-muted-foreground">-</span>}
            </td>
            <td className="px-4 py-3 text-right">
                <div className="flex items-center justify-end gap-2">
                    <Button
                        variant="ghost"
                        size="sm"
                        className="h-8 w-8 p-0"
                        onClick={() => onEdit(entry)}
                    >
                        <Edit2 className="w-4 h-4" />
                        <span className="sr-only">Edit</span>
                    </Button>
                    <Button
                        variant="ghost"
                        size="sm"
                        className="h-8 w-8 p-0 text-destructive hover:text-destructive"
                        onClick={() => onDelete(entry.filename)}
                    >
                        <Trash2 className="w-4 h-4" />
                        <span className="sr-only">Delete</span>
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
    const entriesMap = useReadingListStore(state => state.entries);
    const entries = useMemo(() => Object.values(entriesMap || {}), [entriesMap]);

    const [sortField, setSortField] = useState<keyof ReadingListEntry>('lastUpdated');
    const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');
    const [selectedEntries, setSelectedEntries] = useState<Set<string>>(new Set());
    const [editEntry, setEditEntry] = useState<ReadingListEntry | null>(null);
    const [deleteConfirmation, setDeleteConfirmation] = useState<{ type: 'single', filename: string } | { type: 'batch' } | null>(null);
    const [isSmartLinkOpen, setIsSmartLinkOpen] = useState(false);
    const isGenAIEnabled = useGenAIStore(state => state.isEnabled);

    // The domain client reports whether any provider is configured (API key or mock).
    const canUseGenAI = isGenAIEnabled && getGenAIClient().isConfigured();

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

            // Text sorts the way a reader expects: `<` on strings is code-unit
            // order, which put every lowercase or accented title after "Z".
            if (typeof aVal === 'string' && typeof bVal === 'string') {
                const order = compareText(aVal, bVal);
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

    const handleDelete = useCallback((filename: string) => {
        setDeleteConfirmation({ type: 'single', filename });
    }, []);

    const removeEntry = useReadingListStore(state => state.removeEntry);
    const upsertEntry = useReadingListStore(state => state.upsertEntry);

    const handleBatchDelete = () => {
        setDeleteConfirmation({ type: 'batch' });
    };

    const confirmDelete = () => {
        if (!deleteConfirmation) return;

        if (deleteConfirmation.type === 'single') {
            removeEntry(deleteConfirmation.filename);
            setSelectedEntries(prev => {
                const newSet = new Set(prev);
                newSet.delete(deleteConfirmation.filename);
                return newSet;
            });
        } else if (deleteConfirmation.type === 'batch') {
            const batch = Array.from(selectedEntries);
            batch.forEach(f => removeEntry(f));
            setSelectedEntries(new Set());
        }
        setDeleteConfirmation(null);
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
        await exportFile({
            filename: 'reading_list.csv',
            data: blob,
            mimeType: 'text/csv'
        });
    };

    const handleEditSave = async (updatedEntry: ReadingListEntry) => {
        upsertEntry(updatedEntry);
    };

    return (
        <>
            <Modal open={open} onOpenChange={handleOpenChange}>
                <ModalContent className="max-w-4xl h-[80vh] flex flex-col p-0 overflow-hidden sm:rounded-lg">
                    <div className="flex items-center justify-between p-4 border-b">
                        <div className="flex items-center gap-4 min-h-[2.25rem]">
                            <h2 className="text-xl font-bold">Reading List</h2>
                            <div className="flex items-center gap-2">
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
                                        <Button variant="outline" size="sm" onClick={handleExportCSV}>
                                            <Download className="w-4 h-4 mr-2" />
                                            Export CSV
                                        </Button>
                                    </>
                                )}
                            </div>
                        </div>
                    </div>

                    <div className="flex-1 overflow-auto p-4">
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
                                                    className="flex items-center gap-1 hover:text-foreground/80 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 rounded-sm"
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
                                        <th className="px-4 py-3 text-right">Actions</th>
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
                            {entries.length} books in list. Entries are managed via Sync logic.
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

            <Dialog
                isOpen={!!deleteConfirmation}
                onClose={() => setDeleteConfirmation(null)}
                title={deleteConfirmation?.type === 'batch' ? "Delete Entries" : "Delete Entry"}
                description={
                    deleteConfirmation?.type === 'batch'
                        ? `Are you sure you want to delete ${selectedEntries.size} entries?`
                        : `Are you sure you want to delete "${entriesMap[deleteConfirmation?.filename || '']?.title || 'this book'}"?`
                }
                footer={
                    <>
                        <Button variant="ghost" onClick={() => setDeleteConfirmation(null)}>Cancel</Button>
                        <Button variant="destructive" onClick={confirmDelete}>Delete</Button>
                    </>
                }
            />

            <SmartLinkDialog
                open={isSmartLinkOpen}
                onOpenChange={setIsSmartLinkOpen}
            />
        </>
    );
};
