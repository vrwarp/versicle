/**
 * A shared cache for Intl.Segmenter instances to avoid expensive re-creation.
 * Creating a new Intl.Segmenter instance is a heavy operation (loading locale data).
 * We cache instances by locale.
 */

const cache = new Map<string, Intl.Segmenter>();

/**
 * Books declare languages Intl rejects with a RangeError: `zh_CN`, ` zh-TW `,
 * `中文`. Sentence breaking barely varies by locale, so an unusable tag still
 * gets a real segmenter (the root rules) instead of none at all.
 */
function createSegmenter(locale: string): Intl.Segmenter {
    try {
        return new Intl.Segmenter(locale.trim().replace(/_/g, '-'), { granularity: 'sentence' });
    } catch {
        return new Intl.Segmenter('und', { granularity: 'sentence' });
    }
}

/**
 * Retrieves a cached Intl.Segmenter instance for the given locale.
 *
 * @param locale - The locale string (e.g., 'en', 'es'). Defaults to 'en'.
 * @returns The cached Intl.Segmenter instance, or undefined if Intl.Segmenter is not supported.
 */
export function getCachedSegmenter(locale: string = 'en'): Intl.Segmenter | undefined {
    if (typeof Intl === 'undefined' || !Intl.Segmenter) {
        return undefined;
    }

    if (!cache.has(locale)) {
        try {
            cache.set(locale, createSegmenter(locale));
        } catch (e) {
            console.warn(`Failed to create Intl.Segmenter for locale "${locale}"`, e);
            return undefined;
        }
    }
    return cache.get(locale);
}
