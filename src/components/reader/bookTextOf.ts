import { getActiveReaderEngine } from '@domains/reader/engine/activeEngineRegistry';
import { textWithoutRuby } from '@lib/utils';
import { usePreferencesStore } from '@store/usePreferencesStore';

/**
 * The selection as the BOOK spells it. Forced Traditional display rewrites
 * only the rendered page, while read-aloud (and so the lexicon rules) works on
 * the book's own text: a rule keyed on the displayed 銀行 never fires in a
 * book that says 银行. The conversion keeps the length, so a different length
 * means the range is not the same passage and the displayed text stands.
 */
async function bookTextOf(cfiRange: string, displayed: string): Promise<string> {
    const range = await getActiveReaderEngine()?.getRange(cfiRange);
    // The selection came without its printed ruby, so read the source alike.
    const source = range ? textWithoutRuby(range, range.toString()) : undefined;
    return source?.length === displayed.length ? source : displayed;
}

/**
 * Hands `store` a selection's text as the book has it, for whatever is stored or
 * matched against the book: at once, unless "Force Traditional" is on.
 */
export function withBookText(cfiRange: string, displayed: string, store: (text: string) => void): void {
    if (usePreferencesStore.getState().forceTraditionalChinese) void bookTextOf(cfiRange, displayed).then(store);
    else store(displayed);
}
