/**
 * Display-only Simplified→Traditional conversion for reader chrome, so the
 * queue and titles use the same script as the page under "Force Traditional".
 * The result is for rendering: never hand it to a voice or persist it.
 */
import { useEffect, useState } from 'react';
import { getBookBaseLanguage } from '@domains/chinese';
import { ensureOpenCC, toTraditional } from '@domains/chinese/engine/TraditionalConverter';
import { usePreferencesStore } from '@store/usePreferencesStore';

/**
 * The converter to apply to a book's text, or null when the text is shown as
 * stored (preference off, not a Chinese book, or converter still loading).
 */
export function useTraditionalDisplay(language: string | undefined): ((text: string) => string) | null {
    const forced = usePreferencesStore(state => state.forceTraditionalChinese);
    const wanted = forced && getBookBaseLanguage(language) === 'zh';
    const [loaded, setLoaded] = useState(false);

    useEffect(() => {
        if (!wanted) return;
        let live = true;
        ensureOpenCC().then(
            () => { if (live) setLoaded(true); },
            () => { /* offline chunk failure: keep the stored text */ },
        );
        return () => { live = false; };
    }, [wanted]);

    return wanted && loaded ? toTraditional : null;
}
