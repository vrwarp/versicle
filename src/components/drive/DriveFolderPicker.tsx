import React from 'react';
import { useDriveBrowser } from './useDriveBrowser';
import { Button } from '../ui/Button';
import { Folder, ChevronRight, Home, FolderOpen, AlertCircle } from 'lucide-react';
import { ScrollArea } from '../ui/ScrollArea';
import { useToastStore } from '@store/useToastStore';
import { describeDriveError } from './driveErrors';

interface DriveFolderPickerProps {
    onSelect: (folderId: string, folderName: string) => void;
    onCancel: () => void;
}

export const DriveFolderPicker: React.FC<DriveFolderPickerProps> = ({ onSelect, onCancel }) => {
    const {
        currentFolderId,
        breadcrumbs,
        items,
        isLoading,
        error,
        openFolder,
        navigateToCrumb,
        refresh
    } = useDriveBrowser();

    const { showToast } = useToastStore();

    // Determine current folder name for display/selection
    const currentFolder = breadcrumbs[breadcrumbs.length - 1];

    const handleSelect = () => {
        if (!currentFolderId || !currentFolder) return;

        onSelect(currentFolderId, currentFolder.name);
        showToast(`Linked library to "${currentFolder.name}"`, 'success');
    };

    // Scroll breadcrumbs to end on update
    const breadcrumbsRef = React.useRef<HTMLDivElement>(null);
    React.useEffect(() => {
        if (breadcrumbsRef.current) {
            breadcrumbsRef.current.scrollLeft = breadcrumbsRef.current.scrollWidth;
        }
    }, [breadcrumbs]);

    // The row or crumb that was activated is gone once the folder changes, so
    // hand focus to the new folder's name. Skipped on open, where the dialog
    // places focus itself.
    const currentCrumbRef = React.useRef<HTMLSpanElement>(null);
    const focusedFolderRef = React.useRef(currentFolderId);
    React.useEffect(() => {
        if (focusedFolderRef.current === currentFolderId) return;
        focusedFolderRef.current = currentFolderId;
        currentCrumbRef.current?.focus();
    }, [currentFolderId]);

    return (
        <div className="flex flex-col h-full w-full bg-background overflow-hidden">
            {/* Header Area - Breadcrumbs only (Title handled by parent Modal) */}
            <div className="flex flex-col bg-background z-10 shrink-0">
                {/* Breadcrumb Bar */}
                <div className="px-6 pb-4 pt-4 border-b">
                    <nav
                        ref={breadcrumbsRef}
                        aria-label="Folder path"
                        className="flex items-center gap-1.5 overflow-x-auto no-scrollbar whitespace-nowrap text-sm scroll-smooth bg-muted/40 px-3 rounded-lg text-foreground"
                    >
                        <Home className="h-4 w-4 text-muted-foreground shrink-0" aria-hidden="true" />
                        <span className="text-muted-foreground" aria-hidden="true">/</span>

                        {breadcrumbs.map((crumb, index) => {
                            const isLast = index === breadcrumbs.length - 1;
                            return (
                                <React.Fragment key={crumb.id}>
                                    {index > 0 && (
                                        <ChevronRight className="h-3 w-3 text-muted-foreground shrink-0" aria-hidden="true" />
                                    )}
                                    {isLast ? (
                                        <span
                                            ref={currentCrumbRef}
                                            tabIndex={-1}
                                            aria-current="page"
                                            className="inline-flex min-h-11 items-center shrink-0 font-semibold text-foreground focus:outline-none"
                                        >
                                            {crumb.name}
                                        </span>
                                    ) : (
                                        <button
                                            type="button"
                                            onClick={() => navigateToCrumb(index)}
                                            className="inline-flex min-h-11 items-center shrink-0 rounded-sm text-muted-foreground hover:text-foreground hover:underline transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                                            aria-label={`Navigate to ${crumb.name}`}
                                        >
                                            {crumb.name}
                                        </button>
                                    )}
                                </React.Fragment>
                            );
                        })}
                    </nav>
                </div>
            </div>

            {/* Scrollable List Content */}
            <div role="status" className="sr-only">
                {isLoading ? 'Loading folders' : error ? '' : items.length === 0 ? 'This folder has no subfolders' : ''}
            </div>
            {/* Radix sizes its viewport child to the widest row (display: table),
                which would let a long folder name push the row off screen. */}
            <ScrollArea className="flex-1 min-h-0 bg-background [&_[data-radix-scroll-area-viewport]>div]:!block">
                <div className="p-2 space-y-0.5">
                    {/* Loading State: Skeleton List */}
                    {isLoading && items.length === 0 ? (
                        Array.from({ length: 8 }).map((_, i) => (
                            <div key={i} className="flex items-center p-2 rounded-md animate-pulse">
                                <div className="h-9 w-9 bg-muted rounded-md mr-3" /> {/* Icon placeholder */}
                                <div className="h-4 bg-muted rounded w-2/3" /> {/* Text placeholder */}
                            </div>
                        ))
                    ) : error ? (
                        /* Error State */
                        <div role="alert" className="flex flex-col items-center justify-center px-4 py-12 text-center text-muted-foreground">
                            <div className="p-3 bg-destructive/10 rounded-full mb-3">
                                <AlertCircle className="h-6 w-6 text-destructive" aria-hidden="true" />
                            </div>
                            <p className="font-medium text-foreground">Could not load folder</p>
                            <p className="text-sm mb-4">{describeDriveError(error, 'folder')}</p>
                            <Button variant="outline" onClick={refresh}>Try Again</Button>
                        </div>
                    ) : items.length === 0 ? (
                        /* Empty State */
                        <div className="flex flex-col items-center justify-center px-4 py-12 text-center text-muted-foreground">
                            <FolderOpen className="h-12 w-12 text-muted-foreground/40 mb-3" aria-hidden="true" />
                            <p className="text-sm font-medium text-foreground">No folders here</p>
                            <p className="text-sm mt-1">Books are not listed here. Select this folder to use the EPUBs inside it.</p>
                        </div>
                    ) : (
                        /* Loaded Items */
                        items.map((folder) => (
                            <button
                                key={folder.id}
                                type="button"
                                title={folder.name}
                                onClick={() => openFolder(folder.id, folder.name)}
                                className="w-full min-h-11 flex items-center p-2 rounded-lg hover:bg-accent transition-colors text-left group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                                aria-label={`Open folder ${folder.name}`}
                            >
                                {/* Folder Icon */}
                                <div className="mr-3 shrink-0">
                                    <Folder className="h-5 w-5 text-primary fill-primary/20" aria-hidden="true" />
                                </div>

                                {/* Folder Name */}
                                <div className="flex-1 min-w-0">
                                    <span className="text-sm font-medium truncate block text-foreground">{folder.name}</span>
                                </div>

                                {/* Action Indicator */}
                                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground group-hover:text-foreground transition-colors" aria-hidden="true" />
                            </button>
                        ))
                    )}
                </div>
            </ScrollArea>


            {/* Fixed Action Footer */}
            <div className="p-4 sm:p-6 border-t bg-background shrink-0 flex items-center justify-end gap-3">
                <Button variant="ghost" onClick={onCancel}>
                    Cancel
                </Button>
                <Button
                    onClick={handleSelect}
                    disabled={isLoading || !!error}
                    className="min-w-[140px] shadow-sm"
                >
                    Select This Folder
                </Button>
            </div>
        </div>
    );
};
