import { render, screen, fireEvent } from '@testing-library/react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { TOCPanel, BROKEN_TOC_LINK_MESSAGE, type TOCPanelProps } from './TOCPanel';
import type { NavigationItem } from '~types/book';
import { captureToasts } from '@test/harness';
import { usePreferencesStore } from '@store/usePreferencesStore';

// Mock the ReadingHistoryPanel since it has complex dependencies
vi.mock('../ReadingHistoryPanel', () => ({
    ReadingHistoryPanel: () => <div data-testid="reading-history-panel-mock">History Panel</div>
}));

// Mock DeviceIcon
vi.mock('../DeviceIcon', () => ({
    DeviceIcon: ({ platform, className }: { platform: string; className?: string }) => (
        <span data-testid={`device-icon-${platform}`} className={className}>📱</span>
    )
}));

describe('TOCPanel', () => {
    const mockToc: NavigationItem[] = [
        { id: 'ch1', href: 'chapter1.xhtml', label: 'Chapter 1', subitems: [] },
        { id: 'ch2', href: 'chapter2.xhtml', label: 'Chapter 2', subitems: [] },
        {
            id: 'ch3', href: 'chapter3.xhtml', label: 'Chapter 3', subitems: [
                { id: 'ch3-1', href: 'chapter3-1.xhtml', label: 'Section 3.1', subitems: [] }
            ]
        }
    ];

    const defaultProps: TOCPanelProps = {
        toc: mockToc,
        syntheticToc: [],
        useSyntheticToc: false,
        onUseSyntheticTocChange: vi.fn(),
        activeTocId: undefined,
        deviceMarkers: {},
        onNavigate: vi.fn(),
        isEnhancing: false,
        tocProgress: null,
        onEnhanceTOC: vi.fn(),
        bookId: 'test-book',
        engine: undefined,
        onHistoryNavigate: vi.fn()
    };

    it('renders TOC panel with chapters', () => {
        render(<TOCPanel {...defaultProps} />);

        expect(screen.getByTestId('reader-toc-sidebar')).toBeInTheDocument();
        expect(screen.getByText('Chapter 1')).toBeInTheDocument();
        expect(screen.getByText('Chapter 2')).toBeInTheDocument();
        expect(screen.getByText('Chapter 3')).toBeInTheDocument();
    });

    it('renders tabs for chapters and history', () => {
        render(<TOCPanel {...defaultProps} />);

        expect(screen.getByTestId('tab-chapters')).toBeInTheDocument();
        expect(screen.getByTestId('tab-history')).toBeInTheDocument();
    });

    it('renders nested TOC items', () => {
        render(<TOCPanel {...defaultProps} />);

        expect(screen.getByText('Section 3.1')).toBeInTheDocument();
    });

    it('calls onNavigate when TOC item clicked', () => {
        const onNavigate = vi.fn();
        render(<TOCPanel {...defaultProps} onNavigate={onNavigate} />);

        fireEvent.click(screen.getByText('Chapter 1'));
        expect(onNavigate).toHaveBeenCalledWith('chapter1.xhtml');
    });

    it('highlights active TOC item', () => {
        render(<TOCPanel {...defaultProps} activeTocId="ch2" />);

        const ch2Button = screen.getByText('Chapter 2').closest('button');
        expect(ch2Button).toHaveClass('text-primary');
    });

    it('shows synthetic TOC toggle', () => {
        render(<TOCPanel {...defaultProps} />);

        expect(screen.getByText('Generated Titles')).toBeInTheDocument();
    });

    it('calls onUseSyntheticTocChange when toggle clicked', () => {
        const onUseSyntheticTocChange = vi.fn();
        render(<TOCPanel {...defaultProps} onUseSyntheticTocChange={onUseSyntheticTocChange} />);

        const toggle = screen.getByRole('switch');
        fireEvent.click(toggle);
        expect(onUseSyntheticTocChange).toHaveBeenCalledWith(true);
    });

    it('shows enhance button when synthetic TOC is enabled', () => {
        render(<TOCPanel {...defaultProps} useSyntheticToc={true} syntheticToc={mockToc} />);

        expect(screen.getByText('Enhance Titles with AI')).toBeInTheDocument();
    });

    it('shows enhancing state', () => {
        render(
            <TOCPanel
                {...defaultProps}
                useSyntheticToc={true}
                syntheticToc={mockToc}
                isEnhancing={true}
                tocProgress={{ current: 2, total: 5 }}
            />
        );

        expect(screen.getByText('Enhancing... (2/5)')).toBeInTheDocument();
    });

    it('calls onEnhanceTOC when enhance button clicked', () => {
        const onEnhanceTOC = vi.fn();
        render(<TOCPanel {...defaultProps} useSyntheticToc={true} syntheticToc={mockToc} onEnhanceTOC={onEnhanceTOC} />);

        fireEvent.click(screen.getByText('Enhance Titles with AI'));
        expect(onEnhanceTOC).toHaveBeenCalled();
    });

    it('shows device markers on TOC items', () => {
        const deviceMarkers = {
            'chapter1.xhtml': [
                { id: 'device1', name: 'iPhone', platform: 'ios' }
            ]
        };
        render(<TOCPanel {...defaultProps} deviceMarkers={deviceMarkers} />);

        expect(screen.getByTestId('device-icon-ios')).toBeInTheDocument();
    });

    it('shows empty state for synthetic TOC', () => {
        render(<TOCPanel {...defaultProps} useSyntheticToc={true} syntheticToc={[]} />);

        expect(screen.getByText('No generated titles available.')).toBeInTheDocument();
    });

    describe('regression: unresolved entries render greyed out and toast on click', () => {
        // A TOC link that lands nowhere in the book (missing file, or a
        // document outside the spine) must not look normal and silently do
        // nothing. It stays visible — the book's structure is still useful —
        // but greyed, with a tooltip, and a click explains instead of jumping.
        const brokenToc: NavigationItem[] = [
            { id: 'ok', href: 'chapter1.xhtml', label: 'Fine Chapter' },
            { id: 'bad', href: 'missing.xhtml', label: 'Missing Chapter', unresolved: true },
        ];

        it('marks the broken entry and explains on click without navigating', () => {
            const toasts = captureToasts();
            const onNavigate = vi.fn();
            try {
                render(<TOCPanel {...defaultProps} toc={brokenToc} onNavigate={onNavigate} />);
                const broken = screen.getByTestId('toc-item-1');
                expect(broken).toHaveAttribute('data-unresolved', 'true');
                expect(broken).toHaveAttribute('aria-disabled', 'true');
                expect(broken).toHaveAttribute('title', BROKEN_TOC_LINK_MESSAGE);
                expect(broken.className).toContain('cursor-not-allowed');

                fireEvent.click(broken);
                expect(onNavigate).not.toHaveBeenCalled();
                expect(toasts.messages()).toEqual([BROKEN_TOC_LINK_MESSAGE]);

                const fine = screen.getByTestId('toc-item-0');
                expect(fine).not.toHaveAttribute('data-unresolved');
                fireEvent.click(fine);
                expect(onNavigate).toHaveBeenCalledWith('chapter1.xhtml');
            } finally {
                toasts.restore();
            }
        });
    });

    describe('regression: deep TOCs render every level', () => {
        // Part › chapter › subtitle › section › subsection: the panel capped
        // rendering at three levels, hiding every section of such a book.
        const leaf = (depth: number): NavigationItem =>
            depth === 5
                ? { id: 'd5', href: 'c.xhtml#d5', label: 'Level 5' }
                : { id: `d${depth}`, href: `c.xhtml#d${depth}`, label: `Level ${depth}`, subitems: [leaf(depth + 1)] };

        it('shows and highlights entries below the third level, with capped indentation', () => {
            render(<TOCPanel {...defaultProps} toc={[leaf(1)]} activeTocId="d5" />);
            const deepest = screen.getByText('Level 5').closest('button');
            expect(screen.getByText('Level 4')).toBeInTheDocument();
            expect(deepest).toHaveClass('text-primary');
            expect(deepest).toHaveStyle({ paddingLeft: '4.5rem' });
        });
    });

    describe('regression: long titles with Chinese text', () => {
        const long = 'The Expedition Finds the Forgotten Ruins (探險隊發現被遺忘的廢墟)';

        it('wraps them, so that the Chinese after a translation is not cut off', () => {
            render(<TOCPanel {...defaultProps} toc={[{ id: 'a', href: 'a.xhtml', label: long }]} contentLang="zh-TW" />);
            const label = screen.getByText(long);
            expect(label).toHaveClass('line-clamp-2', 'whitespace-normal');
            expect(label).not.toHaveClass('truncate');
        });

        it('keeps a Latin title on one line', () => {
            render(<TOCPanel {...defaultProps} />);
            expect(screen.getByText('Chapter 1')).toHaveClass('truncate');
        });
    });

    describe('regression: Force Traditional in the contents list', () => {
        const toc: NavigationItem[] = [
            { id: 'a', href: 'a.xhtml', label: '第一章 汉语学习', subitems: [{ id: 'b', href: 'b.xhtml', label: '说话' }] },
        ];

        afterEach(() => usePreferencesStore.setState({ forceTraditionalChinese: false }));

        it('shows every level in Traditional, marked as such', async () => {
            usePreferencesStore.setState({ forceTraditionalChinese: true });
            render(<TOCPanel {...defaultProps} toc={toc} contentLang="zh-CN" />);
            expect(await screen.findByText('第一章 漢語學習')).toHaveAttribute('lang', 'zh-Hant');
            expect(screen.getByText('說話')).toBeInTheDocument();
        });

        it('shows the stored labels while the preference is off', () => {
            render(<TOCPanel {...defaultProps} toc={toc} contentLang="zh-CN" />);
            expect(screen.getByText('第一章 汉语学习')).toHaveAttribute('lang', 'zh-CN');
        });
    });


    describe('regression: entries are not rebuilt when the owner re-renders', () => {
        it('leaves the list alone for a new handler, and navigates with the latest handler', () => {
            let reads = 0;
            const toc: NavigationItem[] = [
                { id: 'ch1', href: 'chapter1.xhtml', get label() { reads += 1; return 'Chapter 1'; } },
            ];
            const { rerender } = render(<TOCPanel {...defaultProps} toc={toc} />);
            const before = reads;

            const onNavigate = vi.fn();
            rerender(<TOCPanel {...defaultProps} toc={toc} onNavigate={onNavigate} />);

            expect(reads).toBe(before);
            fireEvent.click(screen.getByText('Chapter 1'));
            expect(onNavigate).toHaveBeenCalledWith('chapter1.xhtml');
        });
    });
});
