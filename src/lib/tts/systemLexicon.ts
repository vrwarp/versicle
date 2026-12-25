/**
 * System lexicon providers (design: phase5-tts-strangler.md §5c.3): rule
 * sets the APP ships (vs user CRUD rules), loaded lazily and compiled ONCE
 * per language into frozen arrays with stable identity — the assembler's
 * memoized output then keeps LexiconApplier's WeakMap compilation cache hot.
 *
 * `appliesTo` takes the resolved global flag (the provider composes
 * resolveBiblePreference) and `load` takes the language so the per-language
 * filter can be memoized here.
 */
import type { LexiconRule } from '~types/user-data';
import { lexiconLanguageKey } from './LexiconApplier';
import { loadBibleLexicon, type BibleLexiconData } from './bible-lexicon';
import { resolveBiblePreference, type BiblePreference } from './biblePreference';

export interface SystemLexiconProvider {
    readonly id: string;
    /** Whether this provider's rules apply for a book's preference + the global flag. */
    appliesTo(pref: BiblePreference | undefined, globalEnabled: boolean): boolean;
    /** Lazily loads + compiles the frozen rule set for a language ('' = unfiltered). */
    load(language?: string): Promise<ReadonlyArray<LexiconRule>>;
}

type RawRule = BibleLexiconData['rules'][number];

/**
 * A Chinese book-abbreviation rule as the data spells it:
 * `(?<![\u4e00-\u9fa5])(创|創)(?=\s?\d+)`. The data keeps this shape because
 * ./scriptureDetector derives its book tables from it.
 */
const ZH_BOOK_RULE = /^\(\?<!\[\\u4e00-\\u9fa5\]\)\((.+)\)\(\?=\\s\?\\d\+\)$/;

/** Where an abbreviation may start: not inside a word, unless after "see" / "and". */
const ZH_LEAD = '(?:(?<![\\u4e00-\\u9fff])|(?<=[见見参參和与與及]))';
/** `5:3`, `5章3`, `23篇`, `5-7章` — a chapter that is unmistakably a citation. */
const ZH_CHAPTER = '\\d{1,3}\\s?(?::\\s?\\d|(?:[-–—~至]\\s?\\d{1,3}\\s?)?[章篇])';
/** `五3` — the printed-Bible form, a Chinese chapter glued to an Arabic verse. */
const ZH_NUMERAL_CHAPTER = '[一二三四五六七八九十百〇○]{1,6}\\d{1,3}(?!\\d|\\s?[:章篇])';

/**
 * Narrow one Chinese book rule to text that is a citation. Most abbreviations
 * are everyday words (太, 可, 约, 但, 提前), so a bare number after one is a
 * quantity (约3天, 提前30分钟) unless the pair is bracketed (（太5）).
 */
function zhBookPattern(alternatives: string): string {
    const isEverydayWord = !/[^|]{2}/.test(alternatives) || /^提/.test(alternatives);
    if (!isEverydayWord) {
        // 约三16 is John 3:16; 3 John needs its own chapter or a space (约三1:4, 约三 4).
        const tail = /^[约約]/.test(alternatives) ? `(?=\\s\\d|${ZH_CHAPTER})` : `(?=\\s?\\d|${ZH_NUMERAL_CHAPTER})`;
        return `${ZH_LEAD}(${alternatives})${tail}`;
    }
    const cited = `${ZH_LEAD}(?:${alternatives})(?=\\s?${ZH_CHAPTER}|${ZH_NUMERAL_CHAPTER})`;
    const bracketed = `(?<=[(;]\\s?)(?:${alternatives})(?=\\s?\\d{1,3}\\s?[);])`;
    return `${cited}|${bracketed}`;
}

/** Printed forms the data lacks: John's letters in formal numerals (约壹, 約貳), and 啓 for 啟. */
const ZH_VARIANT_CHARS: Record<string, string[]> = { 一: ['壹'], 二: ['贰', '貳'], 三: ['叁', '參', '叄'], 啟: ['啓'] };

function zhSpellings(abbreviation: string): string[] {
    const last = abbreviation.slice(-1);
    return [abbreviation, ...(ZH_VARIANT_CHARS[last] ?? []).map((char) => abbreviation.slice(0, -1) + char)];
}

function refineChineseRule(rule: RawRule): RawRule {
    if (rule.language !== 'zh') return rule;
    // `v.5`, `ch 3`: a Chinese unit follows its number (第5節), so the match takes the number in.
    if (/^[節章]$/.test(rule.replacement)) {
        return { ...rule, original: rule.original.replace(/\(\?=(.*)\\d\+\)$/, '$1(\\d+)'), replacement: `第$2${rule.replacement}` };
    }
    const alternatives = ZH_BOOK_RULE.exec(rule.original)?.[1].split('|').flatMap(zhSpellings).join('|');
    return alternatives ? { ...rule, original: zhBookPattern(alternatives) } : rule;
}

const zhReadingRule = (original: string, replacement: string): RawRule => ({
    original,
    replacement,
    isRegex: true,
    matchType: 'regex',
    language: 'zh',
});

/**
 * Chapter-and-verse wording, run after the book names are expanded: a voice
 * reads a bare `3:16` as the time 三点十六分. Anchored to a full book name so
 * real times keep their form. Psalms count in 篇, every other book in 章.
 */
function zhVerseRules(rules: ReadonlyArray<RawRule>): RawRule[] {
    const names = new Set(rules.filter((r) => r.language === 'zh' && ZH_BOOK_RULE.test(r.original)).map((r) => r.replacement));
    const psalms = [...names].filter((name) => /篇$/.test(name));
    const others = [...names].filter((name) => !/篇$/.test(name));
    const chapter = '\\s?([一二三四五六七八九十百〇○]{1,6}(?=\\d)|\\d{1,3}(?=:))';
    const verse = ':?\\s?(\\d{1,3})(?![\\d:])';
    return [
        zhReadingRule('(?<=\\d:\\d{1,3})\\s?[—~]\\s?(?=\\d{1,3})', '至'),
        ...([[psalms, '篇'], [others, '章']] as const).flatMap(([books, unit]) => {
            const book = `(${books.join('|')})`;
            return [
                zhReadingRule(`${book}${chapter}:?\\s?(\\d{1,3})至(\\d{1,3}):(\\d{1,3})(?![\\d:])`, `$1$2${unit}$3节至$4${unit}$5节`),
                zhReadingRule(`${book}${chapter}:?\\s?(\\d{1,3})(?:至|[-–—~])(\\d{1,3})(?![\\d:])`, `$1$2${unit}$3至$4节`),
                zhReadingRule(`${book}${chapter}${verse}`, `$1$2${unit}$3节`),
            ];
        }),
    ];
}

/** Per-language compiled Bible rules; stable references per language key. */
const compiledByLanguage = new Map<string, Promise<ReadonlyArray<LexiconRule>>>();

async function compileBibleRules(language?: string): Promise<ReadonlyArray<LexiconRule>> {
    const { rules } = await loadBibleLexicon();
    const allRules = [...rules, ...zhVerseRules(rules)];
    const totalCount = allRules.length;
    const compiled: LexiconRule[] = allRules
        // Language semantics: a rule without a language always applies;
        // a request without a language matches everything; otherwise
        // prefix-match (zh matches zh-TW).
        .filter(r => !r.language || !language || language.toLowerCase().startsWith(r.language.toLowerCase()))
        .map(refineChineseRule)
        .map((r, i) => Object.freeze({
            id: `bible-${i}`,
            original: r.original,
            replacement: r.replacement,
            isRegex: r.isRegex,
            matchType: r.matchType || (r.isRegex ? 'regex' as const : 'ignore_case' as const),
            applyBeforeGlobal: false,
            created: 0,
            // Bible rules act as lowest-priority system defaults
            order: Number.MAX_SAFE_INTEGER - totalCount + i,
        }));
    return Object.freeze(compiled);
}

export const bibleLexiconProvider: SystemLexiconProvider = {
    id: 'bible',
    appliesTo: (pref, globalEnabled) => resolveBiblePreference(pref, globalEnabled),
    load(language?: string) {
        const key = language ? lexiconLanguageKey(language).toLowerCase() : '';
        let promise = compiledByLanguage.get(key);
        if (!promise) {
            promise = compileBibleRules(key);
            compiledByLanguage.set(key, promise);
        }
        return promise;
    },
};
