/**
 * Subtags that name written Chinese: the ISO 639-2/3 codes of the languages
 * under the `zh` macrolanguage, and the Windows and country codes that
 * Chinese conversion tools write in `dc:language` instead of a language.
 */
const CHINESE_SUBTAGS = new Set([
    'zh', 'zho', 'chi',
    'cmn', 'yue', 'lzh', 'wuu', 'nan', 'hak', 'gan', 'hsn', 'cdo', 'cjy', 'cpx', 'czh', 'czo', 'mnp',
    'cn', 'chs', 'cht', 'zhs', 'zht',
]);

/** The language's own names, for packages that declare a name and not a tag. */
const CHINESE_NAME = /\b(?:chinese|mandarin|cantonese|zhongwen)\b|[中华華][文语語]|[汉漢][语語]|普通[话話]|国语|國語|[简簡繁正][体體]|[粤粵][语語]|文言/;

/** Is `tag` (NFKC-folded, lowercase) some way of declaring Chinese? */
function declaresChinese(tag: string): boolean {
    // Any separator ends the first subtag: `zh/en`, `zh, en`, `zh CN`.
    return CHINESE_SUBTAGS.has(tag.split(/[^a-z]/)[0]) || CHINESE_NAME.test(tag);
}

/**
 * Normalizes a language code to a standard ISO 639-1 (2-letter) code if possible.
 * Handles ISO 639-2 (3-letter) codes and locale tags (e.g., 'en-US' -> 'en').
 */
export function normalizeLanguageCode(lang: string | null | undefined): string {
    if (!lang) return 'en';
    
    // NFKC folds the fullwidth letters and hyphens a Chinese input method types.
    const tag = lang.normalize('NFKC').trim().toLowerCase();
    if (declaresChinese(tag)) return 'zh';

    const cleaned = tag.split(/[-_]/)[0];
    
    const langMap: Record<string, string> = {
        'eng': 'en',
        'fra': 'fr',
        'fre': 'fr',
        'spa': 'es',
        'ger': 'de',
        'deu': 'de',
        'jpn': 'ja',
        'kor': 'ko',
        'ita': 'it',
        'rus': 'ru',
        'por': 'pt',
        'nld': 'nl',
        'dut': 'nl',
        'swe': 'sv',
        'nor': 'no',
        'dan': 'da',
        'pol': 'pl',
        'tur': 'tr',
        'ara': 'ar',
        'hin': 'hi'
    };
    
    const result = langMap[cleaned] || cleaned;
    if (!/^[a-z]{2,3}$/.test(result)) {
        return 'en';
    }
    return result;
}
