/**
 * Regular expression patterns for text sanitization.
 * Used to remove or replace non-narrative artifacts from text.
 */
export const RegexPatterns = {
    // Matches standalone page numbers (e.g., "12", "Page 12", "pg. 12") on a line by themselves
    PAGE_NUMBER: /^\s*(?:(?:page|pg\.?)\s*)?\d+\s*$/i,

    // Page numbers as Chinese books print them: 第12页, 第１２頁/共300頁, － 12 －, ·12·, １２.
    // A bare Han number is not one of them: it is usually a chapter heading (十二).
    PAGE_NUMBER_CHINESE: /^\s*(?:第\s*[\d０-９〇零一二三四五六七八九十百千]+\s*[页頁](?:\s*[/／,，]?\s*共\s*[\d０-９〇零一二三四五六七八九十百千]+\s*[页頁])?|([－—―─━·・•])\s*[\d０-９]+\s*\1|[\d０-９]+)\s*$/,

    // Matches URLs, capturing the domain.
    // Group 1: Domain (the only capture group; protocol, "www." and path/query are non-capturing)
    // Chinese puts no space after a URL, so its last character may not be Han, kana, CJK
    // punctuation or a surrogate half (rare Han): that would eat the start of the next words.
    URL: /https?:\/\/(?:www\.)?([-a-zA-Z0-9@:%._+~#=]{1,256}\.[a-zA-Z0-9]{1,63})\b(?:[-a-zA-Z0-9()@:%_+.~#?&//=]*[^.,?!:;"'\s\u2014\u2018-\u201d\u2026\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef\ud800-\udfff])?/,

    // Matches academic citations like [1], [12], (Author, 2020)
    // Simple numeric citations: \[ \d+ \]
    CITATION_NUMERIC: /\[\s*\d+(?:\s*,\s*\d+)*\s*\]/,

    // Any Chinese character or CJK punctuation: gates the patterns below, which are only
    // safe in Chinese text (an English "[1-3]" may be an interval).
    CHINESE_TEXT: /[\u3001-\u303f\u3400-\u9fff\uf900-\ufaff\uff01-\uff5e]|[\ud840-\ud88f][\udc00-\udfff]/,

    // The bracket shapes Chinese books print note numbers in: ［1］ 【1】 〔1〕 [1-3] [1、2] [注1].
    // At most three digits, so the year in 〔2023〕 is never taken for a note number.
    CITATION_NUMERIC_CHINESE: /[[［【〔](?:\s*[注註][释釋]?\s*[\d０-９一二三四五六七八九十]{0,3}|\s*[\d０-９]{1,3}(?:\s*[,，、;；\-－–—~～]\s*[\d０-９]{1,3})*)\s*[\]］】〕]/,

    // The bracketed year of a Chinese official document number: 国发[2023]12号.
    DOCUMENT_NUMBER_AFTER_YEAR: /^\s*第?\s*[\d０-９]+\s*[号號]/,

    // A circled or superscript note number after Chinese text: group 1 is the character before
    // it, group 2 the number. It must close a clause, because ① also opens list items.
    NOTE_GLYPH_CHINESE: /([\u3400-\u9fff。！？…”’」』》）])([①-⑳㉑-㉟]|[¹²³⁰⁴-⁹]{1,3})(?=\s*(?:[。！？，；、：”’」』》）]|$))/,

    // Characters that make the number part of the sentence: 如图①, 选②, 5平方米².
    NOTE_GLYPH_IS_CONTENT: /^[图圖表式例第题題选選由见見和与與或及是为為即在从從把将將对對按如以到至号號项項点點步骤驟]$/,
    LENGTH_UNIT_CHINESE: /^[米尺寸里吋]$/,

    // Parenthetical citations are harder to distinguish from normal text.
    // We'll target specific common patterns like (Name, Year) or (Name Year)
    // careful not to match "(He said hello)"
    CITATION_AUTHOR_YEAR: /\([A-Z][a-zA-Z\s]+,?\s+\d{4}(?::\d+)?\)/,

    // Visual separators like ***, ---, ___
    SEPARATOR: /^\s*[-*_]{3,}\s*$/,

    // Separators in Chinese typesetting: ＊＊＊, ————, ……, ◆　◆　◆. A circle run (〇〇〇)
    // counts only as a whole line, since inside a sentence it masks a name.
    SEPARATOR_CHINESE: /^\s*(?:(?:[＊－＿＝～—―─━═·・•●○◯〇■□◆◇★☆▲△▼▽※❖✦✽]\s*){3,}|(?:——|(?:…|⋯){2,})\s*)$/,

    // Multiple spaces
    MULTIPLE_SPACES: /\s{2,}/
};
