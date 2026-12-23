/**
 * BookScriptureProfiles suite: the scan-once/remember contract, driven with
 * plain injected fakes (no store or repo mocks). The scanner itself is
 * covered by scriptureDetector.test.ts.
 */
import { describe, it, expect, vi } from 'vitest';
import { BookScriptureProfiles, type ScriptureProfileDeps } from './bookScriptureProfiles';
import { SCRIPTURE_PROFILE_VERSION, type ScriptureProfile } from './scriptureProfile';

const CITING_SECTION = ['See Rom. 8:28 and John 3:16.', 'Then Gen. 1:1.'];

function makeProfiles(opts: {
    stored?: Record<string, ScriptureProfile>;
    sections?: Record<string, string[][]>;
    overrides?: Partial<ScriptureProfileDeps>;
} = {}) {
    const stored = { ...opts.stored };
    const sections = { ...opts.sections };
    const deps = {
        readStored: vi.fn(async (bookId: string) => stored[bookId]),
        readSections: vi.fn(async (bookId: string) => sections[bookId] ?? []),
        store: vi.fn(async (bookId: string, profile: ScriptureProfile) => { stored[bookId] = profile; }),
        ...opts.overrides,
    };
    return { profiles: new BookScriptureProfiles(deps), deps, stored, sections };
}

describe('BookScriptureProfiles', () => {
    it('scans a never-scanned book and stores the result with it', async () => {
        const h = makeProfiles({ sections: { b1: [CITING_SECTION] } });

        const profile = await h.profiles.get('b1');

        expect(profile).toMatchObject({ version: SCRIPTURE_PROFILE_VERSION, references: 3, books: 3 });
        expect(h.stored.b1).toEqual(profile);
    });

    it('answers from the stored profile without reading the book text', async () => {
        const current: ScriptureProfile = { version: SCRIPTURE_PROFILE_VERSION, references: 40, books: 9, chars: 1000 };
        const h = makeProfiles({ stored: { b1: current }, sections: { b1: [CITING_SECTION] } });

        expect(await h.profiles.get('b1')).toBe(current);
        expect(h.deps.readSections).not.toHaveBeenCalled();
        expect(h.deps.store).not.toHaveBeenCalled();
    });

    it('rescans a profile written by an older detector version', async () => {
        const stale: ScriptureProfile = { version: SCRIPTURE_PROFILE_VERSION - 1, references: 0, books: 0, chars: 10 };
        const h = makeProfiles({ stored: { b1: stale }, sections: { b1: [CITING_SECTION] } });

        expect(await h.profiles.get('b1')).toMatchObject({ version: SCRIPTURE_PROFILE_VERSION, references: 3 });
        expect(h.stored.b1.version).toBe(SCRIPTURE_PROFILE_VERSION);
    });

    it('keeps an older profile when there is no text to rescan', async () => {
        const stale: ScriptureProfile = { version: SCRIPTURE_PROFILE_VERSION - 1, references: 12, books: 4, chars: 10 };
        const h = makeProfiles({ stored: { b1: stale } });

        expect(await h.profiles.get('b1')).toBe(stale);
        expect(h.deps.store).not.toHaveBeenCalled();
    });

    it('scans a section as one string, so a citation split across sentence rows still counts', async () => {
        // Raw extraction splits at the period: "…in Rom." | "8:28 Paul says…".
        const h = makeProfiles({ sections: { b1: [['As we read in Rom.', '8:28 Paul says so.']] } });

        expect((await h.profiles.get('b1'))?.references).toBe(1);
    });

    it('reports a book with text but no citations as scanned, not unknown', async () => {
        const h = makeProfiles({ sections: { b1: [['Call me Ishmael.']] } });

        expect(await h.profiles.get('b1')).toMatchObject({ references: 0, books: 0, chars: 16 });
    });

    it('shares one scan between concurrent callers and remembers the answer', async () => {
        const h = makeProfiles({ sections: { b1: [CITING_SECTION] } });

        const [a, b] = await Promise.all([h.profiles.get('b1'), h.profiles.get('b1')]);
        const c = await h.profiles.get('b1');

        expect(a).toBe(b);
        expect(c).toBe(a);
        expect(h.deps.readStored).toHaveBeenCalledTimes(1);
        expect(h.deps.store).toHaveBeenCalledTimes(1);
    });

    it('does not remember "unknown": text that arrives later is scanned on the next ask', async () => {
        const h = makeProfiles();

        expect(await h.profiles.get('b1')).toBeUndefined();

        h.sections.b1 = [CITING_SECTION]; // e.g. the book was restored
        expect(await h.profiles.get('b1')).toMatchObject({ references: 3 });
    });

    it('still answers when the profile cannot be stored', async () => {
        const h = makeProfiles({
            sections: { b1: [CITING_SECTION] },
            overrides: { store: vi.fn(async () => { throw new Error('quota'); }) },
        });

        expect(await h.profiles.get('b1')).toMatchObject({ references: 3 });
    });

    it('never rejects: a storage read failure reads as unknown', async () => {
        const h = makeProfiles({
            overrides: { readStored: vi.fn(async () => { throw new Error('idb closed'); }) },
        });

        await expect(h.profiles.get('b1')).resolves.toBeUndefined();
    });
});
