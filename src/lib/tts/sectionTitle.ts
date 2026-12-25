/**
 * Section display-title resolution for TTS. Reads only through the
 * narrow ports it is handed; the generic `Section N` fallback lives in the
 * pure SectionQueueBuilder.
 *
 * Priority: AI-extracted title (when synthetic TOC preferred) → stored TOC
 * label (synthetic or real) → the spine-provided title → the TOC label of the
 * chapter this file continues.
 */
import { findTocItem, resolveSyntheticPreference } from '../reader/titleResolver';
import type { BookMetadata, NavigationItem } from '~types/book';
import type { ContentAnalysisPort, BookContentPort } from './engine/EngineContext';

export interface SectionTitlePorts {
    contentAnalysis: Pick<ContentAnalysisPort, 'getContentAnalysis'>;
    content: Pick<BookContentPort, 'getBookStructure'>;
}

const inTocOrder = (items: NavigationItem[]): NavigationItem[] =>
    items.flatMap((item) => [item, ...inTocOrder(item.subitems ?? [])]);

/**
 * The entry in force at a file the TOC does not list: the last one of the
 * nearest file before it that has any. A long chapter is often cut into several files,
 * and a TOC names only the first. `spineItems` may leave out files that are
 * not in the TOC, but not `sectionId`.
 */
export function enclosingTocItem(
    toc: NavigationItem[],
    spineItems: readonly { id: string; index: number }[],
    sectionId: string,
): NavigationItem | null {
    const order = [...spineItems].sort((a, b) => a.index - b.index).map((item) => item.id);
    const lastFirst = inTocOrder(toc).reverse();
    for (let i = order.indexOf(sectionId) - 1; i >= 0; i--) {
        const last = lastFirst.find((item) => findTocItem([{ ...item, subitems: [] }], order[i]));
        // Rows sharing one target (a part and its first chapter) go to the outer one.
        if (last) return findTocItem(toc, last.href);
    }
    return null;
}

export async function resolveSectionTitle(
    ports: SectionTitlePorts,
    args: {
        bookId: string;
        sectionId: string;
        /** Already-fetched book metadata (avoids a second getMetadata round-trip). */
        metadata: BookMetadata | undefined;
        /** The spine-provided title (lowest priority). */
        spineTitle?: string;
    },
): Promise<string | undefined> {
    const { bookId, sectionId, metadata, spineTitle } = args;

    let title: string | undefined = undefined;
    let enclosingTitle: string | undefined = undefined;

    const useSynthetic = resolveSyntheticPreference(metadata);

    if (useSynthetic) {
        // Priority 1: AI-extracted title
        const analysis = await ports.contentAnalysis.getContentAnalysis(bookId, sectionId);
        if (analysis && analysis.structure && analysis.structure.title) {
            title = analysis.structure.title.trim();
        }
    }

    // Priority 2: Label from the stored TOC
    if (!title) {
        const structure = await ports.content.getBookStructure(bookId);

        const tocSource = (useSynthetic && metadata?.syntheticToc)
            ? metadata.syntheticToc
            : structure?.toc;

        const tocEntry = tocSource ? findTocItem(tocSource, sectionId) : null;

        if (tocEntry) {
            title = tocEntry.label.trim();
        } else if (tocSource) {
            enclosingTitle = enclosingTocItem(tocSource, structure?.spineItems ?? [], sectionId)?.label.trim();
        }
    }

    // Priority 3: the spine-provided title
    if (!title && spineTitle) {
        title = spineTitle.trim();
    }

    return title || enclosingTitle;
}
