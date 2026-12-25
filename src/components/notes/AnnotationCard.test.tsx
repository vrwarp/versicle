import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { AnnotationCard } from './AnnotationCard';
import { useAnnotationStore } from '@store/useAnnotationStore';
import type { UserAnnotation } from '~types/user-data';

const annotation: UserAnnotation = {
    id: '1', bookId: 'b1', cfiRange: 'cfi1', text: '滿紙荒唐言', type: 'highlight', color: 'yellow', created: 0,
};

describe('regression: IME composition keys stay inside the note editor', () => {
    const update = vi.fn();
    beforeEach(() => {
        update.mockClear();
        useAnnotationStore.setState({ update });
    });

    it.each([
        ['isComposing', { isComposing: true }],
        ['keyCode 229', { keyCode: 229 }],
    ])('ignores Enter and Escape while composing (%s)', (_label, init) => {
        render(<AnnotationCard annotation={annotation} onNavigate={vi.fn()} />);
        fireEvent.click(screen.getByLabelText('Edit Note'));
        const input = screen.getByRole('textbox');
        fireEvent.change(input, { target: { value: 'hao' } });

        fireEvent.keyDown(input, { key: 'Enter', ...init });
        fireEvent.keyDown(input, { key: 'Escape', ...init });
        expect(update).not.toHaveBeenCalled();
        expect(screen.getByRole('textbox')).toHaveValue('hao');

        fireEvent.change(input, { target: { value: '好' } });
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(update).toHaveBeenCalledWith('1', { note: '好' });
    });
});
