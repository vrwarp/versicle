import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ReassignBookDialog } from '../ReassignBookDialog';

vi.mock('@store/libraryViewStore', () => ({
    useAllBooks: () => [{ id: 'b1', title: 'Emma', author: 'Austen' }],
}));

vi.mock('@hooks/useDebounce', () => ({
    useDebounce: (value: string) => value,
}));

describe('ReassignBookDialog', () => {
    describe('regression: selection hidden by search', () => {
        it('cannot confirm a book the search has filtered out', () => {
            render(<ReassignBookDialog isOpen onClose={vi.fn()} onConfirm={vi.fn()} />);
            const book = screen.getByRole('button', { name: /Emma/ });
            fireEvent.click(book);
            expect(book.getAttribute('aria-pressed')).toBe('true');

            fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } });
            expect((screen.getByRole('button', { name: 'Reassign' }) as HTMLButtonElement).disabled).toBe(true);
        });
    });
});
