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
    NOTE_GLYPH_IS_CONTENT: /^[图圖表式例第题題选選由见見和与與或及是为為即在从從把将將对對按如以到至号號项項点點步骤驟有括填]$/,
    LENGTH_UNIT_CHINESE: /^[米尺寸里吋]$/,

    // The same inside parentheses, "([1])" or "([1], [2])", which go with it
    CITATION_NUMERIC_IN_PARENTHESES: /\(\s*\[\s*\d+(?:\s*,\s*\d+)*\s*\](?:\s*[,;]?\s*\[\s*\d+(?:\s*,\s*\d+)*\s*\])*\s*\)/,

    // Parenthetical citations are harder to distinguish from normal text.
    // We'll target specific common patterns like (Name, Year) or (Name Year)
    // careful not to match "(He said hello)"
    CITATION_AUTHOR_YEAR: /\([A-Z][a-zA-Z\s]+,?\s+\d{4}(?::\d+)?\)/,

    // Chinese author-year citations: （鲁迅，1921） (李泽厚、刘纲纪, 1984：23) （张三等，2019；李四，2020）
    // （Smith，2020）. Groups are not captured; CITED_CHINESE_NAME decides whether each Han name is one,
    // since （绍兴，1881） and （商务印书馆，1980） have the same shape.
    CITATION_AUTHOR_YEAR_CHINESE: /[（(]\s*(?:见|見|参见|參見)?(?:[\u3400-\u9fff]{2,4}(?:[、与與和及][\u3400-\u9fff]{2,4})*|[A-Z][a-zA-Z.&\s]+)(?:\s?等)?\s*[，,\s]\s*(?:1[5-9]|20)\d\d[a-z]?(?:\s*[：:]\s*\d+(?:[-－–—~～]\d+)?)?(?:\s*[；;]\s*[\u3400-\u9fff]{2,4}(?:\s?等)?\s*[，,\s]\s*(?:1[5-9]|20)\d\d[a-z]?)*\s*[）)]/,

    // A personal name: a common surname plus one or two characters...
    CITED_CHINESE_NAME: /^[赵趙钱錢孙孫李周吴吳郑鄭王冯馮陈陳褚卫衛蒋蔣沈韩韓杨楊朱秦尤许許何吕呂施张張孔曹严嚴华華魏陶姜戚谢謝邹鄒窦竇苏蘇潘葛范彭郎鲁魯韦韋马馬苗方俞任袁柳史唐费費薛雷贺賀倪汤湯罗羅郝邬安常乐樂于傅齐齊康伍余顾顧孟黄黃穆萧蕭肖尹姚邵汪毛狄戴宋庞龐熊纪紀舒屈项項祝董梁杜阮季贾賈江郭梅林钟鍾徐邱骆駱高夏蔡田樊胡凌霍万萬柯卢盧莫房解丁邓鄧洪左石崔龚龔程邢裴陆陸翁段侯武刘劉龙龍叶葉白蒲乔喬闻聞翟谭譚温溫庄莊晏瞿阎閻习易廖耿文欧歐聂聶曾关關游权權丘老巴][\u3400-\u9fff]{1,2}$/,
    // ...that is not a place, an era, a season, a term, a book or a publisher.
    NOT_A_CHINESE_NAME: /(?:[州县縣市省城镇鎮村年间間代朝版刊社印馆館报報局月日初末春夏秋冬季期书書]$|^(?:武[汉漢昌]|成都|江[西苏蘇南]|安[徽庆慶阳陽]|黄[山河石海]|黃[山河石海]|石家|马来|馬來|高雄|华[北东東南中盛]|華[北東南中盛]|康熙|乐山|樂山|温哥|溫哥|文革|白[宫宮]|巴[黎西]|李庄|李莊|万[历隆]|萬[曆隆]|秦皇|林肯$|常[熟德]|余姚|齐齐|齊齊|方志|高[考等中]|文[学化献獻]|史[学料]|解放|关[东中]|關[東中]))/,

    // Dates have the same shape as (Name Year) but belong to the story:
    // "(June 1944)", "(Summer 1920)", "(In April 1945)", "(Born 1903)"
    PARENTHESISED_DATE: /^\((?:In|On|At|By|From|Since|Until|Till|Before|After|During|Around|About|Circa|Early|Late|Born|Died|Founded|Published|Written)\s|\b(?:January|February|March|April|May|June|July|August|September|October|November|December|Spring|Summer|Autumn|Fall|Winter),?\s+\d{4}/,

    // Visual separators like ***, ---, ___
    SEPARATOR: /^\s*[-*_]{3,}\s*$/,

    // Separators in Chinese typesetting: ＊＊＊, ————, ……, ◆◆◆. A circle run (〇〇〇)
    // counts only as a whole line, since inside a sentence it masks a name.
    SEPARATOR_CHINESE: /^\s*(?:(?:[＊－＿＝～—―─━═·・•●○◯〇■□◆◇★☆▲△▼▽※❖✦✽]\s*){3,}|(?:——|(?:…|⋯){2,})\s*)$/,

    // Multiple spaces
    MULTIPLE_SPACES: /\s{2,}/
};
