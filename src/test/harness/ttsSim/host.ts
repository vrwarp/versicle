/**
 * The simulated host: a small library of books and the state the app keeps
 * about them, wired into the engine through its ordinary `EngineContext`.
 *
 * Unlike the recording fakes, this state is LIVE: what the engine writes is
 * what it reads back, so a scenario can close the app and open it again
 * ({@link SimStore} outlives a rig) or switch books and see where each one
 * resumes.
 */
import { FakeEngineContext } from '@lib/tts/engine/FakeEngineContext';
import type { BookMetadata, PlaybackSessionRow, Progress, TTSSettingsData } from '@lib/tts/engine/EngineContext';
import type { SimTimeline } from './timeline';

export interface SimSection {
    readonly id: string;
    readonly title?: string;
    readonly sentences: readonly string[];
}

export interface SimBook {
    readonly id: string;
    readonly title: string;
    readonly language?: string;
    readonly sections: readonly SimSection[];
}

/**
 * A book of `sections` chapters with `sentences` sentences each. Every sentence
 * names its book, chapter and position, so a transcript shows at a glance what
 * was skipped, repeated or read from the wrong place.
 */
export function makeSimBook(id: string, { sections = 3, sentences = 4 } = {}): SimBook {
    return {
        id,
        title: `The book ${id}`,
        sections: Array.from({ length: sections }, (_, s) => ({
            id: `${id}-ch${s + 1}.xhtml`,
            title: `Chapter ${s + 1}`,
            sentences: Array.from({ length: sentences }, (_, i) => `Book ${id} chapter ${s + 1} sentence ${i + 1}.`),
        })),
    };
}

/** What survives closing the app: everything the engine persisted. */
export interface SimStore {
    readonly progress: Record<string, { currentQueueIndex: number; currentSectionIndex: number }>;
    readonly sessions: Record<string, PlaybackSessionRow>;
    readonly lastPlayedCfi: Record<string, string>;
    /** Sentences recorded as read, per book, in order. */
    readonly completed: Record<string, string[]>;
}

export function makeSimStore(): SimStore {
    return { progress: {}, sessions: {}, lastPlayedCfi: {}, completed: {} };
}

export class SimHost {
    readonly ctx = new FakeEngineContext();
    private readonly cfiOwner = new Map<string, string>();
    /** Writes that attributed one book's position to another. Always a bug. */
    readonly foreignWrites: string[] = [];

    constructor(
        readonly books: readonly SimBook[],
        readonly store: SimStore,
        settings: Partial<TTSSettingsData>,
        private readonly timeline: SimTimeline,
    ) {
        const { ctx } = this;
        ctx.ttsSettings = {
            customAbbreviations: [],
            alwaysMerge: [],
            sentenceStarters: [],
            isBibleLexiconEnabled: false,
            sanitizationEnabled: false,
            // Keep one queue item per sentence, so transcripts line up with the book.
            profiles: { en: { voiceId: null, rate: 1, pitch: 1, volume: 1, minSentenceLength: 0 } },
            ...settings,
        } as Partial<TTSSettingsData>;
        ctx.genAISettings = { isEnabled: false };
        ctx.minSentenceLengthByLang = () => 0;

        books.forEach((book, b) => {
            ctx.bookLanguages[book.id] = book.language ?? 'en';
            ctx.sections[book.id] = book.sections.map((section) => ({
                sectionId: section.id,
                title: section.title,
                characterCount: section.sentences.join(' ').length,
            }));
            book.sections.forEach((section, s) => {
                ctx.ttsContent[`${book.id}/${section.id}`] = {
                    sentences: section.sentences.map((text, i) => {
                        // Spine positions differ per book: a CFI tells whose it is.
                        const cfi = `epubcfi(/6/${(b * 100 + s + 1) * 2}!/4/${(i + 1) * 2},/1:0,/1:${text.length})`;
                        this.cfiOwner.set(cfi, book.id);
                        return { text, cfi, sourceIndices: [i] };
                    }),
                };
            });
        });

        ctx.book.getMetadata = async (bookId) => this.metadataOf(bookId);
        ctx.readingState = {
            getProgress: (bookId) => (store.progress[bookId] ?? null) as Progress,
            updateTTSProgress: (bookId, currentQueueIndex, currentSectionIndex) => {
                store.progress[bookId] = { currentQueueIndex, currentSectionIndex };
            },
            addCompletedRange: (bookId, cfi) => {
                this.checkOwner('completed range', bookId, cfi);
                (store.completed[bookId] ??= []).push(cfi);
            },
            updatePlaybackPosition: (bookId, cfi) => {
                this.checkOwner('playback position', bookId, cfi);
                store.lastPlayedCfi[bookId] = cfi;
            },
        };
        ctx.session = {
            loadSession: async (bookId) => store.sessions[bookId],
            persistQueue: (bookId, queue) => {
                const foreign = queue.find((item) => item.cfi && !this.owns(bookId, item.cfi));
                if (foreign?.cfi) this.checkOwner('playback queue', bookId, foreign.cfi);
                store.sessions[bookId] = { ...store.sessions[bookId], bookId, playbackQueue: [...queue], updatedAt: Date.now() };
            },
            persistPauseTime: async (bookId, lastPauseTime) => {
                const row = store.sessions[bookId];
                if (row) store.sessions[bookId] = { ...row, lastPauseTime: lastPauseTime ?? undefined, updatedAt: Date.now() };
            },
        };
    }

    /** The sentence a CFI points at, for readable assertions. */
    textAt(cfi: string): string | undefined {
        for (const { sentences } of Object.values(this.ctx.ttsContent).filter((c) => c !== undefined)) {
            const hit = sentences.find((sentence) => sentence.cfi === cfi);
            if (hit) return hit.text;
        }
        return undefined;
    }

    private metadataOf(bookId: string): BookMetadata {
        const book = this.books.find((candidate) => candidate.id === bookId);
        return {
            id: bookId,
            title: book?.title ?? '',
            author: 'Sim Author',
            language: book?.language ?? 'en',
            lastPlayedCfi: this.store.lastPlayedCfi[bookId],
            lastPauseTime: this.store.sessions[bookId]?.lastPauseTime,
        } as unknown as BookMetadata;
    }

    private owns(bookId: string, cfi: string): boolean {
        const owner = this.cfiOwner.get(cfi);
        return owner === undefined || owner === bookId;
    }

    private checkOwner(what: string, bookId: string, cfi: string): void {
        if (this.owns(bookId, cfi)) return;
        const line = `${what} of "${this.textAt(cfi)}" written to book ${bookId}`;
        this.timeline.record('host', 'WRONG BOOK', line);
        this.foreignWrites.push(line);
    }
}
