/**
 * Per-book scripture profiles — scan a book's text once, remember the counts
 * with the book, and answer from memory after that.
 *
 * The scan is lazy: it runs the first time a book's lexicon is assembled (or
 * its per-book lexicon settings are shown), so books imported before
 * detection existed, restored books and re-ingested books all take the same
 * path as a fresh import. A stored profile produced by an older
 * {@link SCRIPTURE_PROFILE_VERSION} is rescanned when the text is available.
 *
 * Storage is INJECTED ({@link ScriptureProfileDeps}): production reads the
 * book's cached TTS sentences and writes the profile onto its manifest
 * (LexiconService wires that); the suite drives it with plain fakes.
 */
import { createLogger } from '../logger';
import { loadBibleLexicon, type BibleLexiconData } from './bible-lexicon';
import { SCRIPTURE_PROFILE_VERSION, type ScriptureProfile } from './scriptureProfile';

const logger = createLogger('ScriptureProfiles');

export interface ScriptureProfileDeps {
    /** The profile stored with the book; undefined when never scanned or the book is unknown. */
    readStored(bookId: string): Promise<ScriptureProfile | undefined>;
    /** The book's sentences, grouped by section; empty when its content is not on this device. */
    readSections(bookId: string): Promise<ReadonlyArray<ReadonlyArray<string>>>;
    /** Persist a fresh scan with the book. */
    store(bookId: string, profile: ScriptureProfile): Promise<void>;
    /** The data the scanner derives book names from (defaults to the lazy lexicon chunk). */
    loadLexicon?(): Promise<BibleLexiconData>;
}

export class BookScriptureProfiles {
    private readonly answers = new Map<string, Promise<ScriptureProfile | undefined>>();

    constructor(private readonly deps: ScriptureProfileDeps) {}

    /**
     * The book's scripture profile: the stored one when current, else a fresh
     * scan (stored for next time). `undefined` means there is nothing to
     * judge by — no stored profile and no text on this device.
     *
     * Never rejects: detection is an optimisation, and a storage failure must
     * not take lexicon assembly (and with it playback) down. Concurrent
     * callers share one scan.
     */
    get(bookId: string): Promise<ScriptureProfile | undefined> {
        let answer = this.answers.get(bookId);
        if (!answer) {
            answer = this.load(bookId).catch((error) => {
                logger.warn(`Scripture scan failed for ${bookId}:`, error);
                return undefined;
            });
            this.answers.set(bookId, answer);
            // "Unknown" is not remembered: the text may arrive later in the
            // session (a restore), and the next caller should look again.
            const pending = answer;
            void pending.then((profile) => {
                if (!profile && this.answers.get(bookId) === pending) this.answers.delete(bookId);
            });
        }
        return answer;
    }

    private async load(bookId: string): Promise<ScriptureProfile | undefined> {
        const stored = await this.deps.readStored(bookId);
        if (stored?.version === SCRIPTURE_PROFILE_VERSION) return stored;

        const sections = await this.deps.readSections(bookId);
        // No text to rescan: an older scan still beats no answer.
        if (sections.length === 0) return stored;

        // Lazy: a book is scanned once, so the scanner (like the lexicon data
        // it reads) stays out of the entry chunk.
        const [{ createScriptureScanner }, lexicon] = await Promise.all([
            import('./scriptureDetector'),
            (this.deps.loadLexicon ?? loadBibleLexicon)(),
        ]);
        const scanner = createScriptureScanner(lexicon);
        // A section is scanned as ONE string: raw sentence rows are split at
        // every period, which separates "Rom." from its "8:28".
        for (const sentences of sections) scanner.scan(sentences.join(' '));
        const profile = scanner.profile();
        try {
            await this.deps.store(bookId, profile);
        } catch (error) {
            // The answer is still good for this session; it is rescanned next time.
            logger.warn(`Could not store the scripture profile for ${bookId}:`, error);
        }
        return profile;
    }
}
