import { describe, it, expect } from 'vitest';
import { enclosingTocItem, resolveSectionTitle } from './sectionTitle';

describe('regression: a continuation file after a file that holds several chapters', () => {
    it('continues the last entry of the earlier file, not its first', () => {
        const spine = [{ id: 'a.xhtml', index: 0 }, { id: 'b.xhtml', index: 1 }];
        const toc = [
            { id: '1', href: 'a.xhtml#one', label: 'Chapter 1' },
            { id: '2', href: 'a.xhtml#two', label: 'Chapter 2' },
        ];

        expect(enclosingTocItem(toc, spine, 'b.xhtml')?.label).toBe('Chapter 2');
    });

    it('follows the reading order into subsections', () => {
        const spine = [{ id: 'a.xhtml', index: 0 }, { id: 'b.xhtml', index: 1 }];
        const toc = [{
            id: 'p', href: 'a.xhtml', label: 'Part One',
            subitems: [{ id: 'c', href: 'a.xhtml#c1', label: 'Chapter 1' }],
        }];

        expect(enclosingTocItem(toc, spine, 'b.xhtml')?.label).toBe('Chapter 1');
    });
});

describe('regression: a blank title is not announced', () => {
    const ports = (label: string) => ({
        contentAnalysis: { getContentAnalysis: async () => undefined },
        content: {
            getBookStructure: async () => ({ toc: [{ id: '1', href: 'a.xhtml', label }], spineItems: [] }) as never,
        },
    });
    const args = { bookId: 'b', sectionId: 'a.xhtml', metadata: undefined };

    it('falls through a whitespace-only TOC label to the spine title', async () => {
        expect(await resolveSectionTitle(ports('\n   '), { ...args, spineTitle: 'Spine' })).toBe('Spine');
        expect(await resolveSectionTitle(ports('  '), { ...args, spineTitle: ' ' })).toBeUndefined();
    });

    it('trims the label it does use', async () => {
        expect(await resolveSectionTitle(ports('\n  Salt\n'), args)).toBe('Salt');
    });
});
