import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ReprocessingInterstitial } from './ReprocessingInterstitial';
import { libraryController } from '@app/library/useImportController';

// Reprocess routes through the orchestrator queue via the shared controller
// (the job refreshes the projection itself — no manual hydrate).
vi.mock('@app/library/useImportController', () => {
    const controller = { reprocessBook: vi.fn() };
    return { libraryController: controller, useImportController: () => controller };
});
const reprocessBook = libraryController.reprocessBook;

describe('ReprocessingInterstitial', () => {
    const mockOnComplete = vi.fn();
    const mockOnClose = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('routes reprocessing through the controller on mount when open', async () => {
        const bookId = 'test-book-123';
        (reprocessBook as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);

        render(
            <ReprocessingInterstitial
                isOpen={true}
                bookId={bookId}
                onComplete={mockOnComplete}
                onClose={mockOnClose}
            />
        );

        expect(reprocessBook).toHaveBeenCalledWith(bookId);

        await waitFor(() => {
            expect(mockOnComplete).toHaveBeenCalled();
        });
    });

    it('shows error message if reprocessing fails', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const bookId = 'test-book-123';
        (reprocessBook as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Reprocessing failed'));

        const { getByText } = render(
            <ReprocessingInterstitial
                isOpen={true}
                bookId={bookId}
                onComplete={mockOnComplete}
                onClose={mockOnClose}
            />
        );

        await waitFor(() => {
            expect(getByText("Couldn't upgrade this book")).toBeInTheDocument();
        });

        expect(mockOnComplete).not.toHaveBeenCalled();
    });

    describe('regression: one upgrade per opening, with a way out of a failure', () => {
        const reprocess = reprocessBook as unknown as ReturnType<typeof vi.fn>;

        it('does not start over when the parent re-renders with new callbacks', async () => {
            let finish!: () => void;
            reprocess.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
            const latest = vi.fn();
            const { rerender } = render(
                <ReprocessingInterstitial isOpen bookId="b" onComplete={() => mockOnComplete()} onClose={mockOnClose} />
            );
            rerender(<ReprocessingInterstitial isOpen bookId="b" onComplete={latest} onClose={mockOnClose} />);
            finish();

            await waitFor(() => expect(latest).toHaveBeenCalledTimes(1));
            expect(reprocess).toHaveBeenCalledTimes(1);
            expect(mockOnComplete).not.toHaveBeenCalled();
        });

        it('hides the raw error and retries', async () => {
            vi.spyOn(console, 'error').mockImplementation(() => {});
            reprocess.mockRejectedValueOnce(new Error('raw detail')).mockResolvedValueOnce(undefined);
            render(<ReprocessingInterstitial isOpen bookId="b" onComplete={mockOnComplete} onClose={mockOnClose} />);

            fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));

            expect(screen.queryByText(/raw detail/)).not.toBeInTheDocument();
            await waitFor(() => expect(mockOnComplete).toHaveBeenCalledTimes(1));
        });
    });
});
