import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ReassignBookDialog } from '../ReassignBookDialog';

const { rowRenders, books } = vi.hoisted(() => ({
    rowRenders: vi.fn(),
    books: ['Beta', 'Alpha', 'Gamma'].map((title) => ({ id: title, title })),
}));

vi.mock('@store/libraryViewStore', () => ({ useAllBooks: () => books }));

vi.mock('../../ui/Button', () => ({
    Button: ({ children, onClick, disabled, className, 'aria-pressed': pressed }: React.ButtonHTMLAttributes<HTMLButtonElement>) => {
        if (className?.includes('flex-col')) rowRenders();
        return <button onClick={onClick} disabled={disabled} aria-pressed={pressed}>{children}</button>;
    },
}));

vi.mock('@hooks/useDebounce', () => ({ useDebounce: (value: string) => value }));

describe('ReassignBookDialog', () => {
    it('lists books by title', () => {
        render(<ReassignBookDialog isOpen onClose={vi.fn()} onConfirm={vi.fn()} />);

        const rows = screen.getAllByRole('button', { name: /^(Alpha|Beta|Gamma)$/ });
        expect(rows.map((row) => row.textContent)).toEqual(['Alpha', 'Beta', 'Gamma']);
    });

    describe('regression: selecting a book re-renders only the affected rows', () => {
        it('renders one row for the first selection', () => {
            render(<ReassignBookDialog isOpen onClose={vi.fn()} onConfirm={vi.fn()} />);
            rowRenders.mockClear();

            fireEvent.click(screen.getByRole('button', { name: 'Beta' }));

            expect(rowRenders).toHaveBeenCalledTimes(1);
            expect(screen.getByRole('button', { name: 'Reassign' })).toBeEnabled();
        });
    });

    describe('regression: selection hidden by search', () => {
        it('cannot confirm a book the search has filtered out', () => {
            render(<ReassignBookDialog isOpen onClose={vi.fn()} onConfirm={vi.fn()} />);
            const book = screen.getByRole('button', { name: 'Beta' });
            fireEvent.click(book);
            expect(book).toHaveAttribute('aria-pressed', 'true');

            fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } });
            expect(screen.getByRole('button', { name: 'Reassign' })).toBeDisabled();
        });
    });
});
