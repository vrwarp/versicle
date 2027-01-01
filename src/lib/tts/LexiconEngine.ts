/**
 * LexiconEngine — the assembled-lexicon value object + assembler.
 *
 * {@link CompiledLexicon} is keyed by (bookId, language, store version):
 * the assembler memoizes per key and bumps its version on every lexicon
 * store change (rules/settings), on global-Bible-flag changes, and on
 * explicit invalidation — so a memo hit returns the SAME frozen rules array
 * (LexiconApplier's WeakMap compilation cache stays hot). The memo is
 * written before EVERY return path by construction — assembly is a
 * single-exit function.
 *
 * Whether the Bible rules join a book's lexicon follows ./biblePreference:
 * the per-book preference, automatic ('default') books narrowed by the
 * injected `citesScripture` scan, resolved against the global flag.
 *
 * Store access is INJECTED (AssemblerDeps): the production wiring hands in
 * useLexiconStore reads + subscription (LexiconService) and the
 * settings-store global flag (pushed by TtsController — a direct lib→store
 * read here would violate the lib-not-to-store boundary rule); tests hand in
 * plain objects.
 */
import type { LexiconRule } from '~types/user-data';
import { lexiconLanguageKey } from './LexiconApplier';
import { effectiveBiblePreference, type BiblePreference } from './biblePreference';
import type { SystemLexiconProvider } from './systemLexicon';
import { bibleLexiconProvider } from './systemLexicon';
import { createLogger } from '../logger';

const logger = createLogger('LexiconEngine');

export interface CompiledLexicon {
    /** Frozen, stable-identity rule array (the applier's WeakMap key). */
    readonly rules: ReadonlyArray<LexiconRule>;
    /** Bumps on every lexicon-affecting change (store CRUD, bible flag). */
    readonly version: number;
    readonly language?: string;
}

/** The lexicon-store state slice the assembler reads. */
export interface LexiconStateView {
    rules: Record<string, LexiconRule>;
    settings: Record<string, { bibleLexiconEnabled: BiblePreference }>;
}

export interface AssemblerDeps {
    /** Current lexicon store state (rules + per-book settings). */
    getState(): LexiconStateView;
    /** Lexicon store change stream; the assembler bumps its version per event. */
    subscribe(listener: () => void): () => void;
    /** Yjs hydration gate (waitForYjsSync) — awaited before every read. */
    whenReady?(): Promise<unknown>;
    /** System rule sets (defaults to the Bible provider). */
    systemProviders?: SystemLexiconProvider[];
    /**
     * Whether the book's text cites scripture — what an undecided ('default')
     * per-book Bible preference resolves by. `undefined` (or no dep at all)
     * means unknown: the global flag alone decides. Must not reject.
     */
    citesScripture?(bookId: string): Promise<boolean | undefined>;
    /**
     * The Simplified and Traditional spellings of a Chinese string. A reader
     * picks a term in the DISPLAYED script, while rules run on the book's own.
     * Rejects when the converter is unavailable: the lexicon is then built
     * without the variants and not memoized, so the next request retries.
     */
    scriptVariants?(text: string): Promise<string[]>;
}

export class LexiconAssembler {
    private version = 0;
    private globalBibleEnabled = true;
    private readonly cache = new Map<string, { version: number; compiled: CompiledLexicon }>();
    private readonly listeners = new Set<() => void>();
    private readonly providers: SystemLexiconProvider[];

    constructor(private readonly deps: AssemblerDeps) {
        this.providers = deps.systemProviders ?? [bibleLexiconProvider];
        deps.subscribe(() => this.invalidate());
    }

    /** The current invalidation version (cache keys embed it). */
    getVersion(): number {
        return this.version;
    }

    /** App-layer push of the global Bible flag (settings store). Bumps on change. */
    setGlobalBibleEnabled(enabled: boolean): void {
        if (this.globalBibleEnabled === enabled) return;
        this.globalBibleEnabled = enabled;
        this.invalidate();
    }

    /** The global Bible flag last pushed by the app layer. */
    isGlobalBibleEnabled(): boolean {
        return this.globalBibleEnabled;
    }

    /** Forget all memoized lexicons and notify invalidation listeners. */
    invalidate(): void {
        this.version++;
        this.cache.clear();
        this.listeners.forEach((l) => l());
    }

    /** Invalidation stream (any lexicon-affecting change). */
    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    /**
     * The assembled lexicon for a (bookId, language) pair at the current
     * version. Assembly order: high-priority book rules → global rules →
     * system (Bible) rules → standard book rules.
     */
    async getCompiled(bookId?: string, language?: string): Promise<CompiledLexicon> {
        if (this.deps.whenReady) await this.deps.whenReady();

        const key = `${bookId || 'global'}:${language || 'any'}`;
        const cached = this.cache.get(key);
        if (cached && cached.version === this.version) {
            return cached.compiled;
        }

        const versionAtBuild = this.version;
        const { compiled, complete } = await this.assemble(bookId, language, versionAtBuild);
        // Rules that failed to load are asked for again on the next request.
        if (!complete) return compiled;

        // A version bump during the async assembly makes this result stale:
        // memoizing it would overwrite the entry a newer request has already
        // written for the current version, and cost that lexicon its identity.
        if (versionAtBuild === this.version) {
            this.cache.set(key, { version: versionAtBuild, compiled });
        }
        return compiled;
    }

    private async assemble(bookId: string | undefined, language: string | undefined, version: number): Promise<{ compiled: CompiledLexicon; complete: boolean }> {
        const state = this.deps.getState();
        const allRules = Object.values(state.rules);

        const languageKey = language && lexiconLanguageKey(language);
        const byLanguage = (r: LexiconRule) =>
            !r.language || !languageKey || lexiconLanguageKey(r.language) === languageKey;
        const byOrder = (a: LexiconRule, b: LexiconRule) => (a.order ?? 0) - (b.order ?? 0);

        // 1. Global rules (sorted by order)
        const globalRules = allRules
            .filter(r => !r.bookId || r.bookId === 'global')
            .filter(byLanguage)
            .sort(byOrder);

        // 2. Book rules, split into high priority (applyBeforeGlobal) and standard
        const bookRules = bookId
            ? allRules.filter(r => r.bookId === bookId).filter(byLanguage)
            : [];
        const highPriority = bookRules.filter(r => r.applyBeforeGlobal).sort(byOrder);
        const lowPriority = bookRules.filter(r => !r.applyBeforeGlobal).sort(byOrder);

        // 3. System rules (Bible): the per-book preference, with content
        // detection folded in, resolved against the global flag.
        const pref = await this.biblePreferenceFor(bookId, state);
        const systemRules: LexiconRule[] = [];
        let complete = true;
        for (const provider of this.providers) {
            if (provider.appliesTo(pref, this.globalBibleEnabled)) {
                try {
                    systemRules.push(...await provider.load(language));
                } catch (e) {
                    // A lazy chunk that is unreachable (offline, stale deploy)
                    // must not take the user's own rules and playback with it.
                    logger.warn(`System lexicon '${provider.id}' unavailable`, e);
                    complete = false;
                }
            }
        }

        const [high, global, low] = await Promise.all(
            [highPriority, globalRules, lowPriority].map((group) => this.withScriptVariants(group).catch((e) => {
                // Same as an unreachable system lexicon: speak with the rules
                // as written, and ask for the other spellings again next time.
                logger.warn('Script variants unavailable', e);
                complete = false;
                return group;
            })),
        );

        // Assembly order: high-priority book → global → system → standard book.
        const rules = Object.freeze([...high, ...global, ...systemRules, ...low]);

        return { compiled: { rules, version, language }, complete };
    }

    /**
     * Follow each literal Chinese rule with a copy per other-script spelling
     * of its original. Regex rules are left as the user wrote them, as are
     * single characters: conversion merges unrelated words (乾 and 幹 are both
     * 干), so only a longer term has the context to stay the same word.
     */
    private async withScriptVariants(rules: LexiconRule[]): Promise<LexiconRule[]> {
        const variantsOf = this.deps.scriptVariants;
        if (!variantsOf) return rules;
        const expanded = await Promise.all(rules.map(async (rule) => {
            const isRegex = rule.matchType ? rule.matchType === 'regex' : !!rule.isRegex;
            const original = rule.original ?? '';
            if (isRegex || !/\p{Script=Han}/u.test(original) || [...original].length < 2) return [rule];
            const others = new Set(await variantsOf(rule.original));
            others.delete(rule.original);
            return [rule, ...[...others].map((original) => ({ ...rule, original }))];
        }));
        return expanded.flat();
    }

    /**
     * The book's effective Bible preference. The scan behind `citesScripture`
     * is only asked for when it can change the outcome — an explicit per-book
     * choice or a disabled global flag already settles it.
     */
    private async biblePreferenceFor(bookId: string | undefined, state: LexiconStateView): Promise<BiblePreference | undefined> {
        if (!bookId) return undefined;
        const stored = state.settings[bookId]?.bibleLexiconEnabled;
        const undecided = (stored ?? 'default') === 'default' && this.globalBibleEnabled;
        if (!undecided || !this.deps.citesScripture) return stored;
        return effectiveBiblePreference(stored, await this.deps.citesScripture(bookId));
    }
}
