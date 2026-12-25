import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ReassignBookDialog } from './ReassignBookDialog';

vi.mock('@store/libraryViewStore', () => ({
    useAllBooks: () => [
        { id: 'a', title: '紅樓夢', author: '曹雪芹', language: 'zh-Hant' },
        { id: 'b', title: '西遊記', author: '吳承恩', language: 'zh-Hant' },
    ],
}));
vi.mock('@hooks/useDebounce', () => ({ useDebounce: (value: string) => value }));

describe('regression: the reassign search matches Chinese across script', () => {
    it.each([['红楼梦'], ['《紅樓夢》'], ['曹 雪芹']])('finds the book for %s', (query) => {
        render(<ReassignBookDialog isOpen onClose={vi.fn()} onConfirm={vi.fn()} />);
        fireEvent.change(screen.getByLabelText('Search books'), { target: { value: query } });
        expect(screen.getByText('紅樓夢')).toBeInTheDocument();
        expect(screen.queryByText('西遊記')).not.toBeInTheDocument();
    });

    it('tags titles and authors with the book language', () => {
        render(<ReassignBookDialog isOpen onClose={vi.fn()} onConfirm={vi.fn()} />);
        expect(screen.getByText('紅樓夢')).toHaveAttribute('lang', 'zh-Hant');
        expect(screen.getByText('曹雪芹')).toHaveAttribute('lang', 'zh-Hant');
    });
});
