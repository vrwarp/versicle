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
    Button: ({ children, onClick, disabled, className }: React.ButtonHTMLAttributes<HTMLButtonElement>) => {
        if (className?.includes('flex-col')) rowRenders();
        return <button onClick={onClick} disabled={disabled}>{children}</button>;
    },
}));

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
});
