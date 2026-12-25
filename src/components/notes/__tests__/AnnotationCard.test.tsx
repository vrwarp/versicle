import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AnnotationCard } from '../AnnotationCard';
import { ConfirmHost } from '../../ui/ConfirmDialog';
import { useAnnotationStore } from '@store/useAnnotationStore';
import type { UserAnnotation } from '~types/user-data';

const annotation: UserAnnotation = {
    id: 'a1',
    bookId: 'book-1',
    cfiRange: 'epubcfi(/1)',
    text: 'Highlighted text',
    note: 'first line\nsecond line',
    type: 'highlight',
    color: 'yellow',
    created: 1,
};

describe('AnnotationCard', () => {
    const onNavigate = vi.fn();

    beforeEach(() => {
        onNavigate.mockClear();
        useAnnotationStore.setState({ annotations: { a1: annotation } });
    });

    describe('regression: editing a note', () => {
        const openEditor = () => {
            render(<AnnotationCard annotation={annotation} onNavigate={onNavigate} />);
            fireEvent.click(screen.getByRole('button', { name: 'Edit Note' }));
        };

        it('keeps line breaks through a save', () => {
            openEditor();
            fireEvent.click(screen.getByRole('button', { name: 'Save' }));
            expect(useAnnotationStore.getState().annotations.a1.note).toBe('first line\nsecond line');
        });

        it('does not navigate away when the card is clicked mid-edit', () => {
            openEditor();
            fireEvent.click(screen.getByTestId('annotation-card-a1'));
            expect(onNavigate).not.toHaveBeenCalled();
        });

        it('keeps the draft safe from a second press of Edit', () => {
            openEditor();
            fireEvent.change(screen.getByRole('textbox'), { target: { value: 'draft' } });
            fireEvent.click(screen.getByRole('button', { name: 'Edit Note' }));
            expect(screen.getByRole('textbox')).toHaveProperty('value', 'draft');
        });

        it('treats a note of only spaces as no note', () => {
            openEditor();
            fireEvent.change(screen.getByRole('textbox'), { target: { value: '  ' } });
            fireEvent.click(screen.getByRole('button', { name: 'Save' }));
            expect(useAnnotationStore.getState().annotations.a1.note).toBe('');
        });

        it('returns focus to the edit button on Escape', () => {
            openEditor();
            fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
            expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Note' }));
        });
    });

    describe('regression: deleting an annotation', () => {
        it('names it in the question and moves focus to the next card', async () => {
            const other = { ...annotation, id: 'a2', text: 'Other passage' };
            useAnnotationStore.setState({ annotations: { a1: annotation, a2: other } });
            const List = () => {
                const annotations = useAnnotationStore(state => state.annotations);
                return (
                    <>
                        <div>{Object.values(annotations).map(a => <AnnotationCard key={a.id} annotation={a} onNavigate={onNavigate} />)}</div>
                        <ConfirmHost />
                    </>
                );
            };
            render(<List />);
            fireEvent.click(screen.getAllByRole('button', { name: 'Delete Annotation' })[0]);
            expect((await screen.findByRole('alertdialog')).textContent).toContain('Highlighted text');
            fireEvent.click(screen.getByTestId('confirm-dialog-confirm'));
            await waitFor(() => expect(document.activeElement?.textContent).toContain('Other passage'));
            expect(useAnnotationStore.getState().annotations.a1).toBeUndefined();
        });
    });

    describe('regression: nested buttons', () => {
        it('opens from the keyboard without wrapping the action buttons in a button', () => {
            render(<AnnotationCard annotation={annotation} onNavigate={onNavigate} />);
            const remove = screen.getByRole('button', { name: 'Delete Annotation' });
            expect(remove.parentElement?.closest('[role="button"]')).toBeNull();
            fireEvent.keyDown(screen.getByRole('button', { name: /Highlighted text/ }), { key: 'Enter' });
            expect(onNavigate).toHaveBeenCalledWith('epubcfi(/1)');
        });
    });
});
