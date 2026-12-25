import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { NavigationItem } from '~types/book';
import { useBookStore } from '@store/useBookStore';
import { useContentAnalysisStore } from '@store/useContentAnalysisStore';
import { useReaderUIStore } from '@store/useReaderUIStore';
import { ContentAnalysisReport } from './ContentAnalysisReport';

const chapter = (href: string, label: string): NavigationItem => ({ id: href, href, label });

describe('regression: the report of a Chinese book', () => {
    beforeEach(() => {
        useReaderUIStore.setState({
            currentBookId: 'book',
            toc: [
                {
                    ...chapter('上部.xhtml', '上部'),
                    subitems: [
                        chapter('第一章.xhtml', '第一章 海岸'),
                        chapter('第二章.xhtml', '第二章 磨坊'),
                        chapter('第十章.xhtml', '第十章 歸途'),
                    ],
                },
            ],
        });
        useContentAnalysisStore.setState({
            sections: Object.fromEntries(
                ['第十章', '第二章', '第一章'].map((name) => [
                    `book/${name}.xhtml`,
                    { referenceStartCfi: 'epubcfi(/6/2!/4/2)', generatedAt: 0 },
                ]),
            ),
        });
        useBookStore.setState({
            books: { book: { bookId: 'book', title: '路', author: '', language: 'zh-TW' } as never },
        });
    });

    const titles = () => screen.getAllByText(/^第.+章/);

    it('lists the chapters inside a part in the order of the contents', () => {
        render(<ContentAnalysisReport isOpen onClose={() => {}} />);
        expect(titles().map((title) => title.textContent)).toEqual(['第一章 海岸', '第二章 磨坊', '第十章 歸途']);
    });

    it('marks the titles with the language of the book', () => {
        render(<ContentAnalysisReport isOpen onClose={() => {}} />);
        expect(titles().map((title) => title.getAttribute('lang'))).toEqual(['zh-TW', 'zh-TW', 'zh-TW']);
    });
});
