/**
 * Sentences that content analysis marks as skipped (a chapter's notes) must
 * never be heard, wherever the listener goes and whenever the verdict arrives.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { TtsRig, makeSimBook } from './index';

const line = (chapter: number, sentence: number) => `Book A chapter ${chapter} sentence ${sentence}.`;

let live: TtsRig | null = null;
afterEach(() => { live?.dispose(); live = null; });

async function rigWithSkipping(): Promise<TtsRig> {
    const rig = (live = await TtsRig.create({ books: [makeSimBook('A')] }));
    rig.host.ctx.genAISettings = {
        isEnabled: true,
        isContentAnalysisEnabled: true,
        contentFilterSkipTypes: ['reference'],
    } as typeof rig.host.ctx.genAISettings;
    return rig;
}

/** The verdict for one chapter: everything from sentence `from` on is notes. */
function markNotes(rig: TtsRig, chapter: number, from: number): void {
    const sectionId = `A-ch${chapter}.xhtml`;
    const key = `A/${sectionId}`;
    const { ctx } = rig.host;
    const referenceStartCfi = ctx.ttsContent[key]?.sentences[from - 1]?.cfi;
    ctx.contentAnalyses[key] = { referenceStartCfi } as (typeof ctx.contentAnalyses)[string];
    ctx.analyses[key] = { status: 'success', generatedAt: 1, referenceStartCfi } as (typeof ctx.analyses)[string];
    ctx.emitAnalysisChange();
}

const finished = (rig: TtsRig) => rig.until('playback to end', () => rig.status === 'stopped' || rig.status === 'completed');

describe('TTS simulator: skipped notes', () => {
    it('known before play: the notes are never heard and the next chapter follows', async () => {
        const rig = await rigWithSkipping();
        markNotes(rig, 1, 3);
        await rig.open('A');
        await rig.loadChapter(0);
        await finished(rig);
        expect(rig.begun).toEqual([line(1, 1), line(1, 2), ...[2, 3].flatMap((c) => [1, 2, 3, 4].map((s) => line(c, s)))]);
        await rig.close();
    });

    it('arriving while the sentence before the notes is read', async () => {
        const rig = await rigWithSkipping();
        await rig.open('A');
        await rig.loadChapter(0);
        await rig.until('sentence 2', () => rig.audible === line(1, 2));
        markNotes(rig, 1, 3);
        await rig.until('chapter 2', () => rig.audible === line(2, 1));
        expect(rig.begun).toEqual([line(1, 1), line(1, 2), line(2, 1)]);
        await rig.close();
    });

    // Known gap: the previous chapter starts at its very end before the
    // verdict for it is applied, so the last note is read aloud.
    it.fails('going back into the previous chapter lands on its last read sentence', async () => {
        const rig = await rigWithSkipping();
        markNotes(rig, 1, 3);
        await rig.open('A');
        await rig.loadChapter(1);
        await rig.advance(100);
        await rig.seek(-10);
        await rig.advance(100);
        expect(rig.audible).toBe(line(1, 2));
        await rig.close();
    });

    it('the lock screen duration and a scrub past it leave the notes out', async () => {
        const rig = await rigWithSkipping();
        markNotes(rig, 1, 3);
        await rig.open('A');
        await rig.loadChapter(0);
        await rig.advance(200);
        expect(rig.media.position?.duration).toBeCloseTo((line(1, 1).length + line(1, 2).length) / 15);
        rig.media.scrub(1_000);
        await rig.advance(1_000);
        expect(rig.begun).not.toContain(line(1, 3));
        expect(rig.begun).not.toContain(line(1, 4));
        await rig.close();
    });
});
