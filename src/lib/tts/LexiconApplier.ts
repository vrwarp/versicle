/**
 * LexiconApplier — the pure text-transformation half of the lexicon.
 *
 * Applies a given set of {@link LexiconRule}s to text (regex compilation + caching). It has NO
 * store / yjs dependency, so it can run inside the TTS engine worker. The yjs-backed *fetching*
 * of rules (`getRules`, bible preference, CRUD) stays in {@link LexiconService} on the main
 * thread; the engine obtains rules through the `EngineContext` lexicon port and applies them
 * with this module.
 *
 * Kept separate from LexiconService so importing the engine does not drag `useLexiconStore`
 * (and its Y.Doc + IndexedDB connection) into the worker bundle.
 */
import type { LexiconRule } from '~types/user-data';

interface CompiledLexiconRule {
    originalRule: LexiconRule;
    regex: RegExp;
    replacement: string;
    /** The pattern can only match where a digit follows, so digit-free text skips it. */
    requiresDigit: boolean;
}

/** Primary subtags that all name written Chinese (ISO 639-1/-2/-3, Mandarin, Cantonese). */
const CHINESE_PRIMARY_SUBTAGS = new Set(['zh', 'zho', 'chi', 'cmn', 'yue']);

/**
 * The language a lexicon scope is compared by. Rules and books spell Chinese
 * many ways (`zh`, `zh-CN`, `zh_TW`, `zho`) while the editor only offers `zh`,
 * so every Chinese tag folds to it; other tags compare as written.
 */
export function lexiconLanguageKey(language: string): string {
    const primary = language.trim().toLowerCase().split(/[-_]/)[0];
    return CHINESE_PRIMARY_SUBTAGS.has(primary) ? 'zh' : language;
}

const HAS_DIGIT_RE = /\d/;

/**
 * The shape of the shipped Bible book rules: one alternation group, then a
 * lookahead for a number — `\b(Gen|Ge)\.?(?=\s?\d+)`, `(?<![…])(創)(?=\s?\d+)`.
 * Hundreds of them run on every sentence, and most sentences hold no digit.
 * The match is structural (nothing outside the one group may alternate), so it
 * proves the lookahead is mandatory for any rule it accepts.
 */
const NUMBER_LOOKAHEAD_RULE_RE = /^(?:\\b|\(\?<!\[[^\]]*\]\))?\((?!\?)[^()[\]]*\)(?:\\\.\?)?\(\?=\\s\?\\d\+\)$/;

/**
 * Outputs remembered per rule array: a sentence is processed once to preload
 * it and again to play it, and a pause or a seek back asks for it once more.
 */
const MAX_REMEMBERED_OUTPUTS = 8;

const INITIALISM_PHONETIC_MAP: Record<string, string> = {
    'A': 'Eigh',
    // Future additions mapped here only as specific failures are identified
};

/**
 * Characters that continue a word in a script that separates words with
 * spaces (plus the combining accents NFKD splits off). `\b` is ASCII-only;
 * CJK and other scripts are left out so rules keep matching inside them.
 */
const WORD_CHAR = '[\\p{sc=Latin}\\p{sc=Greek}\\p{sc=Cyrillic}\\u0300-\\u036f0-9_]';
const STARTS_WITH_WORD_CHAR = new RegExp(`^${WORD_CHAR}`, 'u');
const ENDS_WITH_WORD_CHAR = new RegExp(`${WORD_CHAR}$`, 'u');

/** Capitalized words that open a sentence far more often than they are a surname. */
const SENTENCE_STARTERS = new Set([
    'The', 'A', 'An', 'He', 'She', 'It', 'We', 'They', 'You', 'I', 'His', 'Her', 'Its', 'Our', 'Their', 'My',
    'This', 'That', 'These', 'Those', 'There', 'Then', 'When', 'Where', 'What', 'Why', 'How', 'Who',
    'And', 'But', 'Or', 'So', 'If', 'In', 'On', 'At', 'As', 'For', 'To', 'Of', 'By', 'No', 'Not', 'Now', 'Yet',
]);

/**
 * Transforms initialisms to prevent prosodic breaks and phonetic errors.
 * Example: "A. W. Tozer" -> "Eigh W Tozer"
 */
export function processInitialisms(text: string): string {
    const initialismRegex = /\b([A-Z])\.\s*(?=([A-Z])(\.|[a-z]*))/g;

    return text.replace(initialismRegex, (match, letter: string, nextLetter: string, nextRest: string) => {
        // A capital + period is ALSO how a sentence ends on a one-letter word
        // ("So did I. He left", "Plan A. The next…"). Unless another initial
        // follows ("A. W. Tozer"), leave the stop alone when the letter is the
        // pronoun "I" or the next word is one that starts sentences, not names.
        const anotherInitialFollows = nextRest === '.';
        if (!anotherInitialFollows && (letter === 'I' || SENTENCE_STARTERS.has(nextLetter + nextRest))) {
            return match;
        }

        const replacement = INITIALISM_PHONETIC_MAP[letter];
        if (replacement) {
            // Replace the letter and strip the period, maintaining the trailing space
            return `${replacement} `;
        }
        // If no phonetic patch is needed, just strip the period to fix prosody
        return `${letter} `;
    });
}

/**
 * The VISIBLE system rule under which initialism processing appears in
 * applyLexiconWithTrace (phase5-tts-strangler.md, content D12). It is not a real regex rule
 * — processInitialisms runs as code — but giving it a rule identity makes the
 * step traceable in the lexicon preview UI and toggleable per call. Default
 * output stays byte-identical (the golden cache-key test pins it: audio cache
 * keys are SHA-256 of processed text).
 */
export const INITIALISMS_SYSTEM_RULE: LexiconRule = Object.freeze({
    id: 'system:initialisms',
    original: 'Initialisms (system): strip periods / phonetic patches',
    replacement: 'e.g. "A. W. Tozer" → "Eigh W Tozer"',
    isRegex: false,
    matchType: 'ignore_case',
    applyBeforeGlobal: true,
    created: 0,
    order: Number.MIN_SAFE_INTEGER,
});

/** Per-call options for the appliers. */
interface ApplyLexiconOptions {
    /** Run the initialisms system rule first (default true). */
    initialisms?: boolean;
}

/** Id prefix systemLexicon.ts gives every shipped Bible rule. */
const BIBLE_RULE_ID_PREFIX = 'bible-';

const HAN = /\p{Script=Han}/u;

function isLiteralChinese(rule: LexiconRule): boolean {
    const isRegex = rule.matchType ? rule.matchType === 'regex' : !!rule.isRegex;
    return !isRegex && HAN.test(rule.original ?? '');
}

/**
 * Chinese has no word boundary to keep a rule for 长 out of 长大, so once the
 * short rule has rewritten the text a later rule for the longer term can never
 * match. Such a longer term moves ahead of the first rule it contains; every
 * other rule keeps its place.
 */
function longerChineseTermsFirst(rules: ReadonlyArray<LexiconRule>): ReadonlyArray<LexiconRule> {
    if (rules.filter(isLiteralChinese).length < 2) return rules;
    const ordered: LexiconRule[] = [];
    for (const rule of rules) {
        const shorter = isLiteralChinese(rule)
            ? ordered.findIndex((r) => isLiteralChinese(r) && r.original.length < rule.original.length && rule.original.includes(r.original))
            : -1;
        if (shorter === -1) ordered.push(rule);
        else ordered.splice(shorter, 0, rule);
    }
    return ordered;
}

class LexiconApplier {
    // Fast path cache for stable rule arrays (O(1) lookup).
    private compiledRulesCache = new WeakMap<ReadonlyArray<LexiconRule>, CompiledLexiconRule[]>();
    // Secondary cache for individual compiled rules, to avoid expensive regex re-compilation
    // when the rule array is regenerated but the rules themselves haven't changed.
    private compiledRegexCache = new Map<string, CompiledLexiconRule>();
    /** Recent default-option outputs, oldest first; dropped with their rule array. */
    private recentOutputs = new WeakMap<ReadonlyArray<LexiconRule>, Map<string, string>>();

    private compileRule(rule: LexiconRule, effectiveMatchType: string): CompiledLexiconRule {
        const normalizedOriginal = rule.original.normalize('NFKD');
        const normalizedReplacement = rule.replacement.normalize('NFKD');
        // String.replace expands "$&", "$1", "$$"…: only regex rules mean that.
        const replacement = effectiveMatchType === 'regex'
            ? normalizedReplacement
            : normalizedReplacement.replace(/\$/g, '$$$$');
        let regex: RegExp;

        if (effectiveMatchType === 'regex') {
            // System Bible rules match book abbreviations AS WRITTEN (`Is 42`,
            // `Am 3`): case-insensitively they also rewrote ordinary prose —
            // "the answer is 42" → "Isaiah 42", "I am 30" → "Amos 30",
            // "pp. 475" → "Philippians 475". User regex rules keep `i`.
            regex = new RegExp(normalizedOriginal, rule.id?.startsWith(BIBLE_RULE_ID_PREFIX) ? 'g' : 'gi');
        } else {
            // Books print ’ where a keyboard types ' (and smart punctuation
            // does the reverse), so a plain rule matches either.
            const escapedOriginal = normalizedOriginal
                .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
                .replace(/['‘’ʼ]/g, "['‘’ʼ]");
            const startIsWord = STARTS_WITH_WORD_CHAR.test(normalizedOriginal);
            const endIsWord = ENDS_WITH_WORD_CHAR.test(normalizedOriginal);
            const regexStr = `${startIsWord ? `(?<!${WORD_CHAR})` : ''}${escapedOriginal}${endIsWord ? `(?!${WORD_CHAR})` : ''}`;
            const flags = effectiveMatchType === 'match_case' ? 'gu' : 'giu';
            regex = new RegExp(regexStr, flags);
        }

        return {
            originalRule: rule,
            regex,
            replacement,
            requiresDigit: effectiveMatchType === 'regex' && NUMBER_LOOKAHEAD_RULE_RE.test(normalizedOriginal),
        };
    }

    private getCompiledRules(rules: ReadonlyArray<LexiconRule>): CompiledLexiconRule[] {
        // Fast path: O(1) lookup if array reference hasn't changed.
        let compiled = this.compiledRulesCache.get(rules);
        if (compiled) return compiled;

        compiled = [];

        for (const rule of longerChineseTermsFirst(rules)) {
            if (!rule.original || !rule.replacement) continue;

            // Determine effective matchType for legacy support
            const effectiveMatchType = rule.matchType || (rule.isRegex ? 'regex' : 'ignore_case');

            // Use a safe delimiter (\0) to prevent cache key collisions
            const cacheKey = `${rule.id || 'anon'}\0${effectiveMatchType}\0${rule.original}\0${rule.replacement}`;

            let compiledRule = this.compiledRegexCache.get(cacheKey);

            if (!compiledRule) {
                try {
                    compiledRule = this.compileRule(rule, effectiveMatchType);

                    // Memory bounds for the Map cache to prevent unlimited growth if rules change frequently
                    if (this.compiledRegexCache.size > 2000) {
                        // Clear 10% of entries (oldest) if cache gets too large
                        let i = 0;
                        for (const key of this.compiledRegexCache.keys()) {
                            if (i++ > 200) break;
                            this.compiledRegexCache.delete(key);
                        }
                    }

                    this.compiledRegexCache.set(cacheKey, compiledRule);
                } catch (e) {
                    console.warn(`Invalid regex for lexicon rule: ${rule.original}`, e);
                    continue; // Skip appending if invalid
                }
            }

            if (compiledRule) {
                compiled.push(compiledRule);
            }
        }

        // Cache the result for this specific array reference.
        this.compiledRulesCache.set(rules, compiled);
        return compiled;
    }

    applyLexiconWithTrace(
        text: string,
        rules: ReadonlyArray<LexiconRule>,
        options: ApplyLexiconOptions = {},
    ): { final: string; trace: { rule: LexiconRule; before: string; after: string }[] } {
        const trace: { rule: LexiconRule; before: string; after: string }[] = [];
        let processedText = text;
        if (options.initialisms !== false) {
            const after = processInitialisms(processedText);
            if (after !== processedText) {
                // The system rule is VISIBLE in the trace (content D12).
                trace.push({ rule: INITIALISMS_SYSTEM_RULE, before: processedText, after });
                processedText = after;
            }
        }
        processedText = processedText.normalize('NFKD');
        const compiledRules = this.getCompiledRules(rules);
        let hasDigit = HAS_DIGIT_RE.test(processedText);

        for (const compiled of compiledRules) {
            if (compiled.requiresDigit && !hasDigit) continue;
            const before = processedText;
            const after = processedText.replace(compiled.regex, compiled.replacement);
            if (before !== after) {
                trace.push({ rule: compiled.originalRule, before, after });
                processedText = after;
                hasDigit = HAS_DIGIT_RE.test(after);
            }
        }
        return { final: processedText, trace };
    }

    applyLexicon(text: string, rules: ReadonlyArray<LexiconRule>, options: ApplyLexiconOptions = {}): string {
        if (options.initialisms === false) return this.transform(text, rules);

        let outputs = this.recentOutputs.get(rules);
        if (!outputs) {
            outputs = new Map();
            this.recentOutputs.set(rules, outputs);
        }
        const remembered = outputs.get(text);
        if (remembered !== undefined) return remembered;

        const output = this.transform(processInitialisms(text), rules);
        if (outputs.size >= MAX_REMEMBERED_OUTPUTS) {
            for (const oldest of outputs.keys()) {
                outputs.delete(oldest);
                break;
            }
        }
        outputs.set(text, output);
        return output;
    }

    private transform(text: string, rules: ReadonlyArray<LexiconRule>): string {
        let processedText = text.normalize('NFKD');
        let hasDigit = HAS_DIGIT_RE.test(processedText);

        for (const compiled of this.getCompiledRules(rules)) {
            if (compiled.requiresDigit && !hasDigit) continue;
            const after = processedText.replace(compiled.regex, compiled.replacement);
            if (after !== processedText) {
                processedText = after;
                hasDigit = HAS_DIGIT_RE.test(after);
            }
        }
        return processedText;
    }
}

/** Shared applier instance (the regex caches are safe to share). */
export const lexiconApplier = new LexiconApplier();
