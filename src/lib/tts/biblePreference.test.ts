import { describe, it, expect } from 'vitest';
import { effectiveBiblePreference, resolveBiblePreference, type BiblePreference } from './biblePreference';

describe('resolveBiblePreference', () => {
    it('per-book "on" and "off" win over the global flag', () => {
        expect(resolveBiblePreference('on', false)).toBe(true);
        expect(resolveBiblePreference('off', true)).toBe(false);
    });

    it('"default" and an unset preference defer to the global flag', () => {
        expect(resolveBiblePreference('default', true)).toBe(true);
        expect(resolveBiblePreference('default', false)).toBe(false);
        expect(resolveBiblePreference(undefined, true)).toBe(true);
        expect(resolveBiblePreference(undefined, false)).toBe(false);
    });
});

describe('effectiveBiblePreference', () => {
    it('turns an automatic book off when its text does not cite scripture', () => {
        expect(effectiveBiblePreference('default', false)).toBe('off');
        expect(effectiveBiblePreference(undefined, false)).toBe('off');
    });

    it('leaves an automatic book to the global flag when it cites scripture or was never scanned', () => {
        expect(effectiveBiblePreference('default', true)).toBe('default');
        expect(effectiveBiblePreference('default', undefined)).toBe('default');
        expect(effectiveBiblePreference(undefined, undefined)).toBe('default');
    });

    it('never overrides an explicit per-book choice', () => {
        expect(effectiveBiblePreference('on', false)).toBe('on');
        expect(effectiveBiblePreference('off', true)).toBe('off');
    });

    it('composes with resolveBiblePreference into the full decision table', () => {
        const decide = (pref: BiblePreference | undefined, global: boolean, cites: boolean | undefined) =>
            resolveBiblePreference(effectiveBiblePreference(pref, cites), global);

        // Automatic: the global switch AND the book's content must both say yes…
        expect(decide('default', true, true)).toBe(true);
        expect(decide('default', true, false)).toBe(false);
        expect(decide('default', false, true)).toBe(false);
        // …an unscanned book follows the global switch alone…
        expect(decide('default', true, undefined)).toBe(true);
        expect(decide('default', false, undefined)).toBe(false);
        // …and an explicit choice beats both.
        expect(decide('on', false, false)).toBe(true);
        expect(decide('off', true, true)).toBe(false);
    });
});
