/**
 * Closing and reopening: a second app is started on what the first one saved,
 * and listening must resume at the sentence the listener left.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { TtsRig } from './index';
import type { TtsRigOptions } from './rig';
import type { SimStore } from './host';

let rig: TtsRig;

afterEach(() => { rig?.dispose(); });

const line = (book: string, chapter: number, n: number) => `Book ${book} chapter ${chapter} sentence ${n}.`;

async function listenTo(sentence: string, options: TtsRigOptions = {}, book = 'A'): Promise<void> {
    rig = await TtsRig.create(options);
    await rig.open(book);
    await rig.loadChapter(0);
    await rig.until(sentence, () => rig.audible === sentence);
    await rig.advance(500);
}

/** The app is killed: only what was already saved survives. */
function kill(): SimStore {
    const saved = structuredClone(rig.host.store);
    rig.dispose();
    return saved;
}

async function reopen(store: SimStore, book = 'A'): Promise<void> {
    rig = await TtsRig.create({ store });
    await rig.open(book);
}

async function playsFrom(sentence: string): Promise<void> {
    await rig.play();
    await rig.until(sentence, () => rig.audible !== null);
    expect(rig.audible).toBe(sentence);
}

const completed = (book = 'A') => (rig.host.store.completed[book] ?? []).map((cfi) => rig.host.textAt(cfi));

describe('closing and reopening', () => {
    it('resumes the sentence that was paused', async () => {
        await listenTo(line('A', 1, 3));
        await rig.pause();
        await reopen(kill());
        await playsFrom(line('A', 1, 3));
        await rig.close();
    });

    it('resumes the sentence that was playing when the app was killed', async () => {
        await listenTo(line('A', 1, 3));
        await reopen(kill());
        await playsFrom(line('A', 1, 3));
        await rig.close();
    });

    it('continues into the following chapter after reopening', async () => {
        await listenTo(line('A', 1, 4));
        await rig.until('chapter 2', () => rig.audible === line('A', 2, 2));
        await reopen(kill());
        await playsFrom(line('A', 2, 2));
        await rig.until('chapter 3', () => rig.audible === line('A', 3, 1));
        await rig.close();
    });

    it('stays finished, without repeating the first chapter, after the book ends', async () => {
        await listenTo(line('A', 1, 1));
        await rig.until('the end', () => rig.status === 'completed');
        await reopen(kill());
        await playsFrom(line('A', 3, 4));
        await rig.close();
    });

    it('keeps each book its own place through several switches', async () => {
        await listenTo(line('A', 1, 2));
        await rig.pause();
        await rig.open('B');
        await rig.loadChapter(0);
        await rig.until('B 3', () => rig.audible === line('B', 1, 3));
        await rig.open('A');
        await playsFrom(line('A', 1, 2));
        await rig.open('B');
        await playsFrom(line('B', 1, 3));
        await rig.close();
    });

    it('keeps the place when the same book is reopened at once', async () => {
        await listenTo(line('A', 1, 3));
        await rig.pause();
        void rig.engine.setBookId(null);
        void rig.engine.setBookId('A');
        void rig.engine.setBookId('B');
        await rig.open('A');
        await playsFrom(line('A', 1, 3));
        await rig.close();
    });

    it('does not mark unheard sentences as read across a reopen', async () => {
        await listenTo(line('A', 1, 3));
        const store = kill();
        await reopen(store);
        expect(completed()).toEqual([line('A', 1, 1), line('A', 1, 2)]);
        await rig.close();
    });

    it('resumes from a saved queue that is shorter than the chapter now is', async () => {
        await listenTo(line('A', 1, 2));
        await rig.pause();
        const store = kill();
        const row = store.sessions.A;
        store.sessions.A = { ...row, playbackQueue: row.playbackQueue.slice(0, 2) };
        await reopen(store);
        await playsFrom(line('A', 1, 2));
        await rig.until('chapter 2', () => rig.audible === line('A', 2, 1));
        await rig.close();
    });

    it('still plays when the session store rejects', async () => {
        rig = await TtsRig.create();
        rig.host.ctx.session.loadSession = () => Promise.reject(new Error('IndexedDB is gone'));
        rig.host.ctx.session.persistPauseTime = () => Promise.reject(new Error('IndexedDB is gone'));
        await rig.open('A');
        await rig.loadChapter(0);
        await rig.pause();
        await playsFrom(line('A', 1, 1));
        await rig.close();
    });

    it('still plays when saving the pause time never answers', async () => {
        rig = await TtsRig.create();
        rig.host.ctx.session.persistPauseTime = () => new Promise<void>(() => {});
        await rig.open('A');
        await rig.loadChapter(0);
        await rig.pause();
        await playsFrom(line('A', 1, 1));
        await rig.close();
    });

    it('stays on this device\'s sentence when the synced page position moved to another chapter', async () => {
        await listenTo(line('A', 1, 3));
        await rig.pause();
        const store = kill();
        const elsewhere = 'epubcfi(/6/6!/4/4,/1:0,/1:31)';
        store.lastPlayedCfi.A = elsewhere;
        await reopen(store);
        await playsFrom(line('A', 1, 3));
        await rig.close();
    });

    /** A read queued behind a hung IndexedDB transaction never settles. */
    const hang = () => new Promise<undefined>(() => {});

    it('still plays when the saved session never loads', async () => {
        rig = await TtsRig.create();
        rig.host.ctx.session.loadSession = hang;
        await rig.open('A');
        await rig.loadChapter(0);
        await rig.until('sentence 1', () => rig.audible === line('A', 1, 1), 30_000);
        await rig.close();
    });

    it('finds the sentence by the saved page position when the session never loads', async () => {
        await listenTo(line('A', 1, 3));
        await rig.pause();
        const store = kill();
        rig = await TtsRig.create({ store });
        rig.host.ctx.session.loadSession = hang;
        await rig.open('A');
        await rig.loadChapter(0, false);
        await rig.advance(10_000);
        await playsFrom(line('A', 1, 3));
        await rig.close();
    });

    it('does not hold up the next book while one book\'s session never loads', async () => {
        rig = await TtsRig.create();
        const load = rig.host.ctx.session.loadSession;
        rig.host.ctx.session.loadSession = (bookId) => (bookId === 'A' ? hang() : load(bookId));
        await rig.open('A');
        await rig.open('B');
        await rig.loadChapter(0);
        await rig.until('book B', () => rig.audible === line('B', 1, 1), 1_000);
        await rig.close();
    });
});
