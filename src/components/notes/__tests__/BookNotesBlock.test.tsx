import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { BookNotesBlock } from '../BookNotesBlock';
import { exportNotesToMarkdown } from '@lib/export-notes';
import { useAnnotationStore } from '@store/useAnnotationStore';
import { useToastStore } from '@store/useToastStore';
import type { UserAnnotation } from '~types/user-data';

vi.mock('@store/libraryViewStore', () => ({
    useBook: () => null,
    useAllBooks: () => [{ id: 'known', title: 'Known Book' }],
}));
vi.mock('@lib/export-notes', () => ({
    exportNotesToMarkdown: vi.fn(),
    copyAnnotationAsMarkdown: vi.fn(),
}));

const note = (id: string): UserAnnotation => ({
    id, bookId: 'lost', cfiRange: 'epubcfi(/1)', text: `Text ${id}`, type: 'highlight', color: 'yellow', created: 1,
});

describe('BookNotesBlock', () => {
    beforeEach(() => {
        useAnnotationStore.setState({ annotations: { a: note('a'), b: note('b') } });
        useToastStore.setState({ toasts: [] });
        render(
            <BookNotesBlock
                group={{ bookId: 'lost', annotations: [note('a')], latestActivity: 1 }}
                onNavigate={vi.fn()}
                onOpenBook={vi.fn()}
            />,
        );
    });

    describe('regression: reassigning during a search', () => {
        it('moves annotations the search has hidden too', () => {
            fireEvent.click(screen.getByTitle('Reassign to known book'));
            fireEvent.click(screen.getByRole('button', { name: 'Known Book' }));
            fireEvent.click(screen.getByRole('button', { name: 'Reassign' }));
            const { annotations } = useAnnotationStore.getState();
            expect([annotations.a.bookId, annotations.b.bookId]).toEqual(['known', 'known']);
            expect(useToastStore.getState().toasts).toHaveLength(1);
        });
    });

    describe('regression: export outcome', () => {
        const exportWith = async (error: Error) => {
            vi.mocked(exportNotesToMarkdown).mockRejectedValueOnce(error);
            const button = screen.getByTitle('Export as Markdown');
            fireEvent.click(button);
            expect(button).toHaveProperty('disabled', true);
            await waitFor(() => expect(button).toHaveProperty('disabled', false));
        };

        it('stays silent when the share sheet is closed', async () => {
            await exportWith(Object.assign(new Error('cancelled'), { name: 'AbortError' }));
            expect(useToastStore.getState().toasts).toHaveLength(0);
        });

        it('reports a real failure', async () => {
            await exportWith(new Error('disk full'));
            expect(useToastStore.getState().toasts).toHaveLength(1);
        });
    });
});
