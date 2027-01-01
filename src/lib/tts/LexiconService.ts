/**
 * LexiconService — main-thread lexicon facade: CRUD over the yjs-backed
 * useLexiconStore plus the {@link LexiconAssembler} that compiles rules into
 * stable {@link CompiledLexicon} value objects keyed by (bookId, language,
 * store version) and invalidated via `useLexiconStore.subscribe`. System
 * (Bible) rules are compiled once per language in ./systemLexicon, loaded
 * lazily from bible-lexicon.json.
 *
 * The global Bible flag is PUSHED by the app layer (TtsController reads the
 * settings store and calls setGlobalBibleLexiconEnabled) — a direct
 * settings-store read here would violate the lib-not-to-store boundary rule.
 *
 * A book left on the automatic ('default') Bible preference gets the Bible
 * rules only when its text cites scripture (./scriptureProfile). The scan
 * runs lazily, once per book, over the cached TTS sentences and is stored on
 * the book's manifest ({@link BookScriptureProfiles}); this service owns the
 * one instance, and both the assembler and the engine's lexicon port read it.
 *
 * Text transformation stays in the yjs-free LexiconApplier (worker-safe).
 */
import { bookContent } from '@data/repos/bookContent';
import { useLexiconStore, type NewLexiconRule } from '@store/useLexiconStore';
import { waitForYjsSync } from '@store/yjs-provider';
import type { LexiconRule } from '~types/user-data';
import { effectiveBiblePreference, type BiblePreference } from './biblePreference';
import { BookScriptureProfiles } from './bookScriptureProfiles';
import { lexiconApplier } from './LexiconApplier';
import { LexiconAssembler, type CompiledLexicon } from './LexiconEngine';
import { citesScripture, type ScriptureProfile } from './scriptureProfile';

export type { CompiledLexicon };

let scriptConverters: Promise<Array<(text: string) => string>> | null = null;

/**
 * Both script spellings of a Chinese string. Rejects when the converter
 * cannot load (offline): the assembler then leaves that lexicon un-memoized,
 * so the retry armed here is actually taken on the next request.
 */
async function scriptVariants(text: string): Promise<string[]> {
    scriptConverters ??= import('opencc-js').then((OpenCC) => [
        OpenCC.Converter({ from: 'cn', to: 'tw' }),
        OpenCC.Converter({ from: 'tw', to: 'cn' }),
    ]);
    const loading = scriptConverters;
    try {
        return (await loading).map((convert) => convert(text));
    } catch (e) {
        // Only forget the load that failed, not a retry already under way.
        if (scriptConverters === loading) scriptConverters = null;
        throw e;
    }
}

/** Rules match against NFKD text, so both sides are stored in that form. */
const normalizeRule = <T extends NewLexiconRule>(rule: T): T => ({
    ...rule,
    original: rule.original ? rule.original.normalize('NFKD') : rule.original,
    replacement: rule.replacement ? rule.replacement.normalize('NFKD') : rule.replacement,
});

/**
 * Service for managing pronunciation lexicon rules.
 * Handles CRUD operations via the Yjs-backed useLexiconStore.
 */
export class LexiconService {
    private static instance: LexiconService;

    /** The (bookId, language, version)-memoized lexicon compiler. */
    readonly assembler: LexiconAssembler;

    /** Lazy per-book scripture scans, stored on the book manifest. */
    private readonly scriptureProfiles = new BookScriptureProfiles({
        readStored: async (bookId) => (await bookContent.getManifest(bookId))?.scriptureProfile,
        readSections: async (bookId) =>
            (await bookContent.listTtsPrepForBook(bookId)).map((row) => row.sentences.map((s) => s.text)),
        store: async (bookId, scriptureProfile) => {
            // Re-read: the scan ran between the first read and this write.
            const manifest = await bookContent.getManifest(bookId);
            if (manifest) await bookContent.putManifests([{ ...manifest, scriptureProfile }]);
        },
    });

    private constructor() {
        this.assembler = new LexiconAssembler({
            getState: () => useLexiconStore.getState(),
            subscribe: (listener) => useLexiconStore.subscribe(listener),
            whenReady: () => waitForYjsSync(),
            citesScripture: (bookId) => this.citesScripture(bookId),
            scriptVariants,
        });
    }

    static getInstance(): LexiconService {
        if (!LexiconService.instance) {
            LexiconService.instance = new LexiconService();
        }
        return LexiconService.instance;
    }

    /** App-layer push of the global Bible flag (TtsController owns the settings-store read). */
    setGlobalBibleLexiconEnabled(enabled: boolean) {
        this.assembler.setGlobalBibleEnabled(enabled);
    }

    /** The assembled lexicon (stable identity per (bookId, language, version)). */
    getCompiled(bookId?: string, language?: string): Promise<CompiledLexicon> {
        return this.assembler.getCompiled(bookId, language);
    }

    /**
     * Retrieves all rules applicable to a specific book (Global + Book Specific).
     * Array view over {@link getCompiled}.
     */
    async getRules(bookId?: string, language?: string): Promise<LexiconRule[]> {
        const compiled = await this.assembler.getCompiled(bookId, language);
        return compiled.rules as LexiconRule[];
    }

    async saveRule(rule: Omit<LexiconRule, 'id' | 'created' | 'order'> & { id?: string }): Promise<void> {
        // Ensure Yjs is ready
        await waitForYjsSync();

        const normalizedRule = normalizeRule(rule);

        if (rule.id && useLexiconStore.getState().rules[rule.id]) {
            useLexiconStore.getState().updateRule(rule.id, normalizedRule);
        } else {
            useLexiconStore.getState().addRule(normalizedRule);
        }
    }

    /**
     * Adds many new rules in one store write (a CSV import). See
     * {@link deleteRules} for what each separate write costs.
     */
    async addRules(rules: readonly NewLexiconRule[]): Promise<void> {
        await waitForYjsSync();
        useLexiconStore.getState().addRules(rules.map(normalizeRule));
    }

    async setBibleLexiconPreference(bookId: string, preference: BiblePreference): Promise<void> {
        await waitForYjsSync();
        useLexiconStore.getState().setBiblePreference(bookId, preference);
    }

    /**
     * The book's Bible preference as the engine should act on it: the stored
     * choice, with an automatic ('default') book that does not cite scripture
     * reported as 'off' (see ./biblePreference). 'default' in the result
     * still means "the global flag decides".
     */
    async getEffectiveBiblePreference(bookId: string): Promise<BiblePreference> {
        await waitForYjsSync();
        const stored = useLexiconStore.getState().settings[bookId]?.bibleLexiconEnabled || 'default';
        // A disabled global flag settles an automatic book on its own; the scan
        // behind citesScripture reads the whole book's text, so it is not asked.
        if (stored !== 'default' || !this.assembler.isGlobalBibleEnabled()) return stored;
        return effectiveBiblePreference(stored, await this.citesScripture(bookId));
    }

    /**
     * The book's scripture-citation scan (scanned on first ask, then stored);
     * `undefined` when there is nothing to judge by. Never rejects.
     */
    getScriptureProfile(bookId: string): Promise<ScriptureProfile | undefined> {
        return this.scriptureProfiles.get(bookId);
    }

    private async citesScripture(bookId: string): Promise<boolean | undefined> {
        const profile = await this.scriptureProfiles.get(bookId);
        return profile && citesScripture(profile);
    }

    async reorderRules(updates: { id: string; order: number }[]): Promise<void> {
        await waitForYjsSync();
        useLexiconStore.getState().reorderRules(updates);
    }

    async deleteRule(id: string): Promise<void> {
        await waitForYjsSync();
        useLexiconStore.getState().deleteRule(id);
    }

    async deleteRules(ids: string[]): Promise<void> {
        await waitForYjsSync();
        // One write for the whole list: every store write invalidates the
        // assembler, tells the engine its lexicon went stale and re-renders the
        // rule list, and each single delete copies the full rule map.
        const removed = new Set(ids);
        useLexiconStore.setState((state) => {
            const entries = Object.entries(state.rules);
            const kept = entries.filter(([id]) => !removed.has(id));
            return kept.length === entries.length ? state : { rules: Object.fromEntries(kept) };
        });
    }

    // Text transformation is delegated to the yjs-free LexiconApplier (so the engine can apply
    // rules off the main thread without importing this store-backed service).
    applyLexiconWithTrace(text: string, rules: ReadonlyArray<LexiconRule>): { final: string, trace: { rule: LexiconRule, before: string, after: string }[] } {
        return lexiconApplier.applyLexiconWithTrace(text, rules);
    }

    applyLexicon(text: string, rules: ReadonlyArray<LexiconRule>): string {
        return lexiconApplier.applyLexicon(text, rules);
    }
}
