import React, { useState } from 'react';
import { Dialog } from '../ui/Dialog';
import { Button } from '../ui/Button';
import { Loader2 } from 'lucide-react';

interface ReplaceBookDialogProps {
    isOpen: boolean;
    onClose: () => void;
    onConfirm: () => Promise<void>;
    fileName: string;
}

export const ReplaceBookDialog: React.FC<ReplaceBookDialogProps> = ({
    isOpen,
    onClose,
    onConfirm,
    fileName
}) => {
    const [isReplacing, setIsReplacing] = useState(false);

    // Callers clear the file as they close the dialog, which is still on screen
    // while it animates out: keep naming the file it asked about.
    const [askedAbout, setAskedAbout] = useState(fileName);
    if (isOpen && askedAbout !== fileName) setAskedAbout(fileName);

    const handleConfirm = async (e: React.MouseEvent) => {
        e.stopPropagation();

        if (isReplacing) return;
        setIsReplacing(true);

        try {
            await onConfirm();
            onClose();
        } catch (error) {
            console.error("Failed to replace book:", error);
            // We keep the dialog open if there's an error so the user can try again or cancel
        } finally {
            setIsReplacing(false);
        }
    };

    return (
        <Dialog
            isOpen={isOpen}
            onClose={() => {
                if (!isReplacing) onClose();
            }}
            hideCloseButton={isReplacing}
            title="Replace Book?"
            description={`"${isOpen ? fileName : askedAbout}" already exists in your library. Do you want to replace it?`}
            footer={
                <>
                    <Button
                        variant="ghost"
                        onClick={(e) => { e.stopPropagation(); onClose(); }}
                        disabled={isReplacing}
                        aria-label={isReplacing ? "Cancel (disabled while replacing)" : "Cancel"}
                    >
                        Cancel
                    </Button>
                    <Button
                        onClick={handleConfirm}
                        disabled={isReplacing}
                        data-testid="confirm-replace"
                        className="gap-2"
                    >
                        {isReplacing && (
                            <>
                                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                                <span className="sr-only" aria-live="polite">Replacing...</span>
                            </>
                        )}
                        <span aria-hidden={isReplacing}>{isReplacing ? "Replacing..." : "Replace"}</span>
                    </Button>
                </>
            }
        >
            <p className="text-sm text-muted-foreground">
                The book's content is rebuilt from the new file. Your reading progress and notes are kept.
            </p>
        </Dialog>
    );
};
