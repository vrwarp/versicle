import React, { useEffect, useRef, useState } from 'react';
import { libraryController } from '@app/library/useImportController';
import { Loader2 } from 'lucide-react';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { presentError } from '@app/errors/presentError';

interface ReprocessingInterstitialProps {
    isOpen: boolean;
    bookId: string | null;
    onComplete: () => void;
    onClose: () => void;
}

export const ReprocessingInterstitial: React.FC<ReprocessingInterstitialProps> = ({
    isOpen,
    bookId,
    onComplete,
    onClose
}) => {
    const [error, setError] = useState<string | null>(null);
    const [attempt, setAttempt] = useState(0);

    // Held in a ref so that a parent re-render, which passes a new callback,
    // does not start the whole upgrade over again.
    const onCompleteRef = useRef(onComplete);
    useEffect(() => {
        onCompleteRef.current = onComplete;
    });

    useEffect(() => {
        if (!isOpen || !bookId) return;
        let cancelled = false;

        const runReprocessing = async () => {
            setError(null);
            try {
                // Routed through the ImportOrchestrator queue — the per-book
                // mutex makes overlapping reprocess runs impossible, and the
                // job refreshes the static-metadata projection itself (no
                // manual hydrate needed).
                await libraryController.reprocessBook(bookId);
                if (!cancelled) onCompleteRef.current();
            } catch (e) {
                console.error("Reprocessing failed", e);
                if (!cancelled) setError(presentError(e));
            }
        };

        runReprocessing();
        return () => {
            cancelled = true;
        };
    }, [isOpen, bookId, attempt]);

    return (
        <Dialog
            isOpen={isOpen}
            onClose={() => {
                if (error) onClose();
            }}
            hideCloseButton={!error}
            className="max-w-sm"
            title={error ? "Couldn't upgrade this book" : 'Upgrading Book...'}
            contentClassName="mb-0"
            footer={error ? (
                <>
                    <Button variant="secondary" onClick={onClose}>
                        Cancel
                    </Button>
                    <Button onClick={() => setAttempt((n) => n + 1)}>
                        Try again
                    </Button>
                </>
            ) : undefined}
        >
            {error ? (
                <p className="text-sm text-destructive" role="alert">{error}</p>
            ) : (
                <div className="flex flex-col items-center gap-4 py-4" role="status">
                    <Loader2 className="h-8 w-8 animate-spin text-primary" aria-hidden="true" />
                    <p className="text-sm text-muted-foreground text-center">
                        We're updating this book to the latest format to improve performance and features.
                    </p>
                </div>
            )}
        </Dialog>
    );
};
