/**
 * Keeps README.md honest: the first scenario it shows is run here, and the
 * last test fails when the two stop saying the same thing.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TtsRig } from './index';

let rig: TtsRig;

afterEach(() => { rig?.dispose(); });

describe('the README scenario', () => {
    // --- scenario ---
    it('finishes the sentence it was cut off in after a phone call', async () => {
        rig = await TtsRig.create({ speech: 'lateCancelEnd' });
        await rig.open('A');
        await rig.loadChapter(0);
        await rig.until('sentence 2', () => rig.audible === 'Book A chapter 1 sentence 2.');

        rig.media.press('pause');
        await rig.advance(60_000);
        expect(rig.audible).toBeNull();

        rig.media.press('play');
        await rig.until('sentence 3', () => rig.audible === 'Book A chapter 1 sentence 3.');
        expect(rig.heard).toEqual(['Book A chapter 1 sentence 1.', 'Book A chapter 1 sentence 2.']);
        await rig.close();
    });
    // --- end scenario ---

    it('is the first code block of the README', () => {
        // Vitest runs from the repository root.
        const read = (file: string) => readFileSync(join(process.cwd(), 'src/test/harness/ttsSim', file), 'utf8');
        const shown = /```ts\n([\s\S]*?)```/.exec(read('README.md'))?.[1];
        const run = /\/\/ --- scenario ---\n([\s\S]*?)\n *\/\/ --- end scenario ---/.exec(read('readme.test.ts'))?.[1];
        const lines = (code = '') => code.split('\n').map((line) => line.trim()).filter(Boolean);
        expect(lines(run).length).toBeGreaterThan(0);
        expect(lines(shown)).toEqual(lines(run));
    });
});
