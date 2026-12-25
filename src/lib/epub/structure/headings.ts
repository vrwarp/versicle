/**
 * Name a chapter from the text blocks at its top.
 *
 * Real books rarely mark the title with one clean `<h1>`. The number and the
 * title are usually separate elements ("CHAPTER 7" / "The Long Road"), and the
 * title is often a styled paragraph. A heading is a tagged line, a number, the
 * name of a section ("Preface"), or a line set in the type of a title; a
 * tagged one beats the lines above it.
 *
 * A wrong title is worse than a plain one, so whatever is in doubt is left
 * out: "Chapter 7" stays "Chapter 7" unless the line below is certainly its
 * name. When the page shows no heading the answer says so in its `kind`: the
 * opening words, quoted, never a sentence dressed up as a title.
 */
import { MAX_BLOCK_TEXT, type TextBlock } from './textBlocks';

export interface HeadingContext {
  /** `<title>` of the document. Trusted only for things a book title cannot be ("Dedication", "Chapter 4"). */
  docTitle?: string;
  /** Title of the book: what a document title must not be. */
  bookTitle?: string;
  /** Position of the document in the spine, from 0. */
  index?: number;
}

type HeadingKind =
  /** Text the page presents as its heading. */
  | 'heading'
  /** A named front/back-matter page (cover, copyright, dedication…). */
  | 'matter'
  /** No heading: the first words of the text, quoted. */
  | 'opening'
  /** An empty or picture-only page. */
  | 'none';

export interface ChapterHeading {
  kind: HeadingKind;
  /** Display title: one line as printed, or a number and a name the page sets apart, joined ("Chapter 7: The Long Road"). */
  title: string;
  /** The number part on its own ("Chapter 7", "12"), when there is one. */
  ordinal?: string;
  /** The name part on its own ("The Long Road"), when there is one. Never shortened. */
  name?: string;
}

/** Titles longer than this are shortened at a natural break. */
export const MAX_HEADING_LENGTH = 100;
const MAX_OPENING_LENGTH = 48;

// ── Ordinals ────────────────────────────────────────────────────────────────

const ROMAN = '(?=[MDCLXVImdclxvi])[Mm]{0,4}(?:[Cc][Mm]|[Cc][Dd]|[Dd]?[Cc]{0,3})(?:[Xx][Cc]|[Xx][Ll]|[Ll]?[Xx]{0,3})(?:[Ii][Xx]|[Ii][Vv]|[Vv]?[Ii]{0,3})';
const UNITS = 'one|two|three|four|five|six|seven|eight|nine';
const TEENS = 'ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen';
const TENS = 'twenty|thirty|forty|fourty|fifty|sixty|seventy|eighty|ninety';
const BELOW_HUNDRED = `(?:(?:${TENS})(?:[\\s-]+(?:${UNITS}))?|${TEENS}|${UNITS})`;
const NUMBER_WORD = `(?:(?:${UNITS}|a)\\s+hundred(?:[\\s-]+(?:and[\\s-]+)?${BELOW_HUNDRED})?|${BELOW_HUNDRED})`;
/** "Two: The Mill", the way `joinOrdinal` writes a number that is a word. */
const NUMBER_WORD_TITLE = new RegExp(`^(${NUMBER_WORD}):\\s+(\\S.*)$`, 'is');
const KEYWORD =
  'chapter|chap\\.?|ch\\.?|part|section|sect\\.?|book|volume|vol\\.?|act|scene|unit|lesson|lecture|letter|week|day|session|step|episode|appendix|kapitel|teil|chapitre|partie|cap[ií]tulo|parte|capitolo|hoofdstuk|deel';
/** `Chapter 7`, `PART TWO`, `Appendix B`, `Section 3.4`, `Chapters 10–12` — then whatever follows. */
const KEYWORD_ORDINAL = new RegExp(
  `^(${KEYWORD})(?!\\p{L})\\s*(?:no\\.?\\s*|#\\s*)?(\\d{1,4}(?:[.–-]\\d+)*(?:\\s?&\\s?\\d+)?|${NUMBER_WORD}|${ROMAN}|[A-Z](?:[.–-]\\d+)?(?![\\p{L}’']))(?![\\p{L}\\d])`,
  'iu',
);
/** After these a lone letter is a word: "Letter I Never Sent", "Day A New Start". */
const LETTER_IS_WORD = /^(?:unit|lesson|lecture|letter|week|day|session|step|episode|scene)$/;
/** The word without its number: never a name. */
const LONE_KEYWORD = new RegExp(`^(?:${KEYWORD})[.:]?$`, 'iu');
const CJK_NUMERAL = '[〇○零一二三四五六七八九十百千两兩廿卅壹贰貳叁參肆伍陆陸柒捌玖拾佰仟\\d０-９]';
/**
 * Chinese/Japanese `第三章`, `第１２回`, `第一部分`, `卷一`, `上篇`. The
 * characters after some counters make another word of them: 第三回合 is a round
 * and 第一集團 a group. The counters that also count everyday things (第一場雪)
 * must end the number.
 */
const CJK_ORDINAL = new RegExp(
  `^(?:第\\s*${CJK_NUMERAL}(?:\\s*${CJK_NUMERAL})*\\s*(?:部分|章|[节節](?![课課日目])|回(?![合见見到来來])|部(?![队隊门門])|[卷篇]|[話话](?![题題])|集(?![团團合])|[编編辑輯幕场場课課讲講册冊折](?!\\p{L}))` +
    `|卷\\s*(?:之\\s*)?${CJK_NUMERAL}+(?!\\p{L})|卷\\s*[上中下](?!\\p{L})|[上中下]\\s*[篇卷部编編册冊](?!\\p{L}))`,
  'u',
);
/** "附錄一", "附录A", "番外 2": numbered apart from the chapters. */
const CJK_EXTRA_ORDINAL = new RegExp(`^(附[錄录]|番外)\\s*(?:${CJK_NUMERAL}+|[A-Z])(?![\\p{L}\\d])`, 'u');
const BARE_NUMBER = new RegExp(`^(?:\\d{1,3}|${NUMBER_WORD})$`, 'i');
/** "一", "十二", "一百零二": a chapter that is only numbered. 百 and 千 alone are words. */
const BARE_CJK = /^(?=.*[〇○零一二三四五六七八九十廿卅])[〇○零一二三四五六七八九十百廿卅]{1,6}$/u;
/** "一、雨夜", the way `joinOrdinal` writes such a number. */
const BARE_CJK_TITLE = /^([〇○零一二三四五六七八九十百廿卅]{1,6})[、．.:：]\s*(\S.*)$/su;
/** "1、雨夜", "１．雨夜": digits before a Chinese title need no space after them. "3．5" is a decimal. */
const CJK_DIGIT_TITLE = /^([\d０-９]{1,3})[、．.：:]\s*(\p{Script=Han}.*)$/su;
/** Longest text that can be nothing but a number, ornaments included. */
const MAX_BARE_LENGTH = 60;
/** A numeral with no keyword must be upper case and below 200: "Mix" and "MD" are words. */
const BARE_ROMAN = /^(?=[CLXVI])(?!C$)C?(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})$/;
const UPPER_ROMAN = /^[MDCLXVI]+$/;
const TRAILING_SEPARATOR = /^\s*[:.,\-–—|•·：．，、。｜・／～】］）〕]*\s*/;

export interface Ordinal {
  /** As written, without trailing punctuation. */
  text: string;
  keyword: string;
  /** What follows it in the same text ('' when the text is only an ordinal). */
  rest: string;
}

/** Split a leading "Chapter 7" / "第三章" (or a text that is ONLY a number) from what follows. */
export function parseOrdinal(value: string): Ordinal | null {
  const text = value.replace(/\s+/g, ' ').trim().replace(/^[-–—•·*~[(【［（〔\s]+(?=[\p{L}\d])/u, '')
    // Converters of plain-text novels head every chapter "正文 第一章": the word only says it is the text.
    .replace(/^正文[\s:：]+(?=第)/u, '');
  if (!text) return null;
  const keyed = KEYWORD_ORDINAL.exec(text);
  if (keyed) {
    const keyword = keyed[1].toLowerCase();
    const after = text.slice(keyed[0].length);
    // "Part of the problem", "Section I agree with": a real ordinal is followed
    // by punctuation, a capital, a digit or nothing.
    if (/^\s+\p{Ll}/u.test(after)) return null;
    if (/^[A-Z]$/i.test(keyed[2]) && LETTER_IS_WORD.test(keyword) && /^\s+\p{L}/u.test(after)) return null;
    return { text: `${keyed[1]} ${keyed[2]}`, keyword, rest: after.replace(TRAILING_SEPARATOR, '').trim() };
  }
  const cjk = CJK_ORDINAL.exec(text);
  if (cjk) return { text: cjk[0], keyword: '第', rest: text.slice(cjk[0].length).replace(TRAILING_SEPARATOR, '').trim() };
  const extra = CJK_EXTRA_ORDINAL.exec(text);
  if (extra) return { text: extra[0], keyword: extra[1], rest: text.slice(extra[0].length).replace(TRAILING_SEPARATOR, '').trim() };
  if (text.length > MAX_BARE_LENGTH) return null;
  const bare = text.normalize('NFKC').replace(/[\s.:)\]\-–—*~·•|、．：）】］〕]+$/, '');
  return BARE_NUMBER.test(bare) || BARE_CJK.test(bare) || BARE_ROMAN.test(bare) ? { text: bare, keyword: '', rest: '' } : null;
}

const WORD_VALUES = new Map<string, number>([
  ...`${UNITS}|${TEENS}`.split('|').map((word, i): [string, number] => [word, i + 1]),
  ...'twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety'.split('|').map((word, i): [string, number] => [word, (i + 2) * 10]),
  ['fourty', 40],
  ['hundred', 100],
]);
const ROMAN_VALUES: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };

/** What the number counts: chapters (the default) or something that holds chapters. */
function ordinalKind(ordinal: Ordinal): string {
  if (ordinal.keyword === '第') {
    // A section lies inside a chapter: the first one's heading does not name the chapter.
    if (/[节節]$/u.test(ordinal.text)) return 'section';
    return /(?:部分|[部卷篇集编編辑輯册冊])$|^卷/u.test(ordinal.text) ? 'part' : 'chapter';
  }
  const keyword = ordinal.keyword.replace(/\.$/, '');
  if (/^(?:|chapter|chap|ch|kapitel|chapitre|cap[ií]tulo|capitolo|hoofdstuk)$/.test(keyword)) return 'chapter';
  if (/^(?:part|teil|partie|parte|deel)$/.test(keyword)) return 'part';
  return keyword.replace(/^vol$/, 'volume').replace(/^sect$/, 'section');
}

/** The numerals of banknotes, printed on title pages (第壹章), in the order of the plain ones. */
const FORMAL_NUMERALS = ['壹贰叁肆伍陆柒捌玖拾佰仟', '壹貳參肆伍陸柒捌玖拾佰仟'];
const PLAIN_NUMERALS = '一二三四五六七八九十百千';
const CJK_DIGITS = '〇一二三四五六七八九';
const CJK_UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };

/** "二十一" → 21, "一百零二" → 102. */
function cjkNumber(numeral: string): number {
  let total = 0;
  let digits = 0;
  const written = Array.from(numeral, (char) => {
    const at = Math.max(...FORMAL_NUMERALS.map((set) => set.indexOf(char)));
    return at < 0 ? char : PLAIN_NUMERALS[at];
  }).join('');
  const plain = written.replace(/[零○]/g, '〇').replace(/[两兩]/g, '二').replace(/廿/g, '二十').replace(/卅/g, '三十');
  for (const char of plain) {
    const unit = CJK_UNITS[char];
    if (unit) total += (digits || 1) * unit;
    digits = unit ? 0 : digits * 10 + CJK_DIGITS.indexOf(char);
  }
  return total + digits;
}

/** The number as written, without what it counts: "XII", "twelve", "十二". */
function numeralOf(ordinal: Ordinal): string {
  if (ordinal.keyword !== '第') return ordinal.text.slice(ordinal.keyword.length).trim();
  const text = ordinal.text.replace(/\s+/g, '').normalize('NFKC');
  return new RegExp(`${CJK_NUMERAL}+`, 'u').exec(text)?.[0] ?? text.replace(/[^上中下]/gu, '');
}

/** "XII", "12", "Twelve", "十二" → `12`; "3.4" and "B" stay as written. */
function ordinalNumber(ordinal: Ordinal): number | string {
  const token = numeralOf(ordinal);
  if (/^\d+$/.test(token)) return Number(token);
  if (BARE_CJK.test(token)) return cjkNumber(token);
  if (ordinal.keyword === '第') return /[上中下]/u.test(token) ? token : cjkNumber(token);
  const words = token.toLowerCase().split(/[\s-]+/).filter((w) => w !== 'and' && w !== 'a');
  if (words.length > 0 && words.every((w) => WORD_VALUES.has(w))) {
    return words.reduce((sum, w) => (w === 'hundred' ? (sum || 1) * 100 : sum + (WORD_VALUES.get(w) ?? 0)), 0);
  }
  if (token.length > 0 && /^[MDCLXVI]+$/i.test(token)) {
    const digits = Array.from(token.toUpperCase(), (c) => ROMAN_VALUES[c]);
    return digits.reduce((sum, d, i) => sum + (d < (digits[i + 1] ?? 0) ? -d : d), 0);
  }
  return token.toLowerCase();
}

/** Do two ordinals number the same thing, however each is written ("Chapter 12", "XII", "TWELVE")? */
export function sameOrdinal(a: Ordinal, b: Ordinal): boolean {
  return ordinalKind(a) === ordinalKind(b) && ordinalNumber(a) === ordinalNumber(b);
}

/** Is a number written with digits, with letters ("XII", "B") or in words? One series of headings keeps to one way. */
function notation(ordinal: Ordinal): string {
  const token = numeralOf(ordinal);
  if (/^\d/.test(token)) return 'digits';
  return UPPER_ROMAN.test(token) ? 'roman' : 'words';
}

/**
 * Can a TOC label and the heading of its page count the same thing? "Chapter 5"
 * does not name a part, but a label that is only a number does not say what it
 * counts: "5" is also "Lesson 5", and "II" is "Part II". The numbers may
 * differ, because tools that count the files of a book count its preface too.
 */
export function mayCountSame(label: Ordinal, heading: Ordinal): boolean {
  if (ordinalKind(label) === ordinalKind(heading)) return true;
  if (label.keyword) return false;
  return !isGroupOrdinal(heading) || (ordinalNumber(label) === ordinalNumber(heading) && notation(label) === notation(heading));
}

/** Part, book, volume: a page that introduces the chapters after it. A section or a unit is as often inside a chapter. */
export function isGroupOrdinal(ordinal: Ordinal): boolean {
  return /^(?:part|book|volume)$/.test(ordinalKind(ordinal));
}

function isAllCaps(text: string): boolean {
  return /\p{Lu}{2}/u.test(text) && !/\p{Ll}/u.test(text);
}

/** "CHAPTER TWENTY-ONE" → "Chapter Twenty-One"; numerals keep their case. */
function presentOrdinal(ordinal: string, name: string): string {
  if (!isAllCaps(ordinal) || (name && isAllCaps(name))) return ordinal;
  return ordinal.replace(/\p{L}+/gu, (word) =>
    UPPER_ROMAN.test(word) || word.length === 1 ? word : word[0] + word.slice(1).toLowerCase(),
  );
}

/** One format for a number and a name that the page sets apart: "Chapter 7: Name", "7. Name". */
export function joinOrdinal(ordinal: string, name: string): string {
  const number = presentOrdinal(ordinal.trim(), name);
  if (!name) return number;
  if (CJK_ORDINAL.test(number)) return `${number} ${name}`;
  if (BARE_CJK.test(number)) return `${number}、${name}`;
  // "楔子 風起": a Latin colon has no place between two Chinese words.
  if (/^\p{Script=Han}+$/u.test(number) || CJK_EXTRA_ORDINAL.test(number)) return `${number} ${name}`;
  return /^(?:\d+|[MDCLXVI]+)$/.test(number) ? `${number}. ${name}` : `${number}: ${name}`;
}

/** Undo `joinOrdinal`: the number of a finished title (null when it has none) and the name after it. */
export function splitTitle(title: string): { ordinal: Ordinal | null; name: string } {
  const text = title.trim();
  const numbered = /^(\d{1,3}|[CLXVI]+)[.:)]\s+(\S.*)$/s.exec(text) ?? CJK_DIGIT_TITLE.exec(text) ?? NUMBER_WORD_TITLE.exec(text) ?? BARE_CJK_TITLE.exec(text);
  const ordinal = numbered ? parseOrdinal(numbered[1]) : parseOrdinal(text);
  if (!ordinal) return { ordinal: null, name: text };
  return { ordinal, name: numbered ? numbered[2] : ordinal.rest };
}

/**
 * Put the number of a label in front of a title that does not show it:
 * "Chapter 7" and "The Long Road". "7 Forgotten Ruins" shows it already.
 */
export function numberTitle(label: Ordinal, title: string): string {
  return splitTitle(title).ordinal || /^\d{1,3}\s/.test(title) ? title : joinOrdinal(label.text, title);
}

// ── Front and back matter ───────────────────────────────────────────────────

/** `epub:type` / `role` token → what a reader calls the page. */
const MATTER_BY_TYPE: Record<string, string> = {
  cover: 'Cover',
  titlepage: 'Title Page',
  halftitlepage: 'Half Title',
  'copyright-page': 'Copyright',
  dedication: 'Dedication',
  epigraph: 'Epigraph',
  toc: 'Contents',
  colophon: 'Colophon',
  acknowledgments: 'Acknowledgments',
  foreword: 'Foreword',
  preface: 'Preface',
  prologue: 'Prologue',
  introduction: 'Introduction',
  epilogue: 'Epilogue',
  afterword: 'Afterword',
  conclusion: 'Conclusion',
  bibliography: 'Bibliography',
  glossary: 'Glossary',
  index: 'Index',
  endnotes: 'Notes',
  footnotes: 'Notes',
};
/** Pages whose own text is not a heading: the type names them better than their first line. */
const UNTITLED_MATTER = new Set(['Cover', 'Title Page', 'Half Title', 'Copyright', 'Dedication', 'Epigraph']);
/**
 * Longest text of such a page. Beyond it the type or class belongs to
 * something inside the chapter: the epigraph it opens with, a mistyped wrapper.
 */
const MAX_PAGE_CHARS = 1500;
const MAX_COPYRIGHT_CHARS = 9000;
/** Files among which the title page, the dedication and the epigraph of the book stand. */
const FRONT_FILES = 12;

/** A page name that stands on its own and takes a title after it ("Introduction" / "Why Trees Lean"). */
const SECTION_WORD =
  /^(?:cover(?: page)?|half[- ]title(?: page)?|title page|copyright(?: page| notice| information)?|dedication(?: page)?|epigraph|(?:table of )?contents|foreword|preface|prelude|prologue|introduction|interlude|epilogue|afterword|postscript|conclusion|coda|acknowledge?ments?|appendix|appendices|glossary|bibliography|notes?|endnotes|index|maps?|about the authors?|(?:also|(?:[\p{L}.]+ ){0,3}books) by .{3,50}|praise for .{3,80}|封[面底]|扉[頁页]|書名頁|书名页|版[權权](?:[頁页]|[聲声]明|信息|[資资][訊讯料]|所有)?|目[錄录次]|[獻献][詞词給给辭辞]?|[題题][詞词獻献]|(?:[總总自代原新前後后再小]|推[薦荐]|[譯译作編编]者|中文版|再版|新版)?序[言文]?|序[章幕曲]|前言|[導导][言讀读論论]|引[言子]|緒[論言]|绪[论言]|楔子|致[謝谢]|[謝谢鳴鸣][辭辞謝谢]|[後后跋][記记]|(?:[譯译作編编]者)?[後后][記记]|跋[文語语]?|尾[聲声]|[終终][章幕]|[結结][語语論论]|餘論|余论|番外篇?|附[錄录]|[註注][釋释]|[譯译]者[註注]|[參参]考(?:文[獻献]|[書书]目)|索引|作者[簡简]介|[關关][於于]作者)$/iu;

/** Chinese pages space out a short name to fill the line: "目 錄", "前 言". */
function closeUp(text: string): string {
  return text.length <= MAX_SPACED_NAME ? text.replace(/(\p{Script=Han})\s+(?=\p{Script=Han})/gu, '$1') : text;
}
const MAX_SPACED_NAME = 12;

/** The section words that are commonly followed by a title of their own. */
const TITLED_SECTION = /^(?:preface|prelude|prologue|introduction|interlude|excursus|epilogue|afterword|postscript|conclusion|coda|appendix|[導导][言論论]|引[言子]|緒論|绪论|楔子|序[章幕曲]|尾[聲声]|[終终][章幕]|番外篇?|[結结][語语論论]|附[錄录])[.:：]?$/iu;

/** "番外 雪夜", "楔子 風起": a space is all that stands between the name of the page and its title. */
const TITLED_CJK_SECTION = /^(?:[導导][言論论]|引[言子]|緒論|绪论|楔子|序[章幕曲]|尾[聲声]|[終终][章幕]|番外篇?|[結结][語语論论]|附[錄录])\s/u;

export function isSectionWord(text: string): boolean {
  return SECTION_WORD.test(closeUp(text.replace(/\s+/g, ' ').trim().replace(/[.:：]$/, '')));
}

/** "1. Overview", "1.1 Overview", "II. Overview", "A. Overview", "(a) Overview", "§ 1": the first section of a chapter. Not "A. B. Example". */
const SECTION_NUMBER = /^(?:§|\(?(?:\d{1,3}|[ivxlc]+|[a-z])[.)]\s(?!\p{L}\.)|\d{1,3}\.\d)/iu;
/** What textbooks call the sections that every chapter has. */
const STOCK_SECTION =
  /^(?:(?:chapter |lesson |unit |learning )?(?:overview|outline|objectives|outcomes|goals|summary|review)|abstract|background|key (?:terms|words|ideas|points|concepts)|before you (?:begin|start|read)|in this (?:chapter|lesson|unit)|exercises?(?: \d+)?|warm-?up)$/i;

/** What a copyright page says and a photo credit does not. */
const COPYRIGHT_MARK = /all rights reserved|\bISBN\b|^(?:first )?published (?:by|in)\b|版[權权]所有|[圖图][書书]在版[編编]目|侵[權权]必究|翻印必究|著作[權权]所有|(?:[國国][際际]|[標标][準准])[書书][號号]/imu;
const COPYRIGHT_NOTICE = /copyright infringement is against the law/i;
/** Words that open a dedication and nothing else. */
const DEDICATION = /^(?:(?:lovingly |affectionately )?dedicated (?:in .{3,20} )?to|in (?:loving |fond )?memory of|this book is (?:dedicated to|for))\b|^(?:[謹谨]?以此[書书].{0,12}|[謹谨]以本[書书]|[謹谨]|本[書书])?[獻献][給给](?!\p{L}*(?:了|的.*[。，]))/iu;
/** "For Anna", "To my parents, who kept the lamps lit", when that is all there is on the page: with more text below it may be a poem. */
const DEDICATED_TO_NAME =
  /^(?:To|TO|For|FOR)\s+(?:my\s|our\s|\p{Lu}[\p{L}.’'-]*(?:\s\p{Lu}[\p{L}.’'-]*)*\s?(?:$|[,.:;&(]|(?:and|with|who|in)\b))/u;
const MAX_DEDICATION_CHARS = 400;
const ENDORSER = /^[\p{Lu}][^“”]{3,160},\s.*\b(?:author|professor|pastor|president|editor|founder|dean|director|chair\w*|fellow|university|seminary|college|magazine|times|review|church|minist\w+)\b/iu;

/** Can a section of `total` characters be a page of that name and nothing else? */
function fitsPage(name: string, total: number): boolean {
  return !UNTITLED_MATTER.has(name) || total <= (name === 'Copyright' ? MAX_COPYRIGHT_CHARS : MAX_PAGE_CHARS);
}

function typedMatter(types: string, total: number): string | undefined {
  for (const token of types.split(' ')) {
    const name = MATTER_BY_TYPE[token.replace(/^doc-/, '')];
    if (name) return fitsPage(name, total) ? name : undefined;
  }
  return undefined;
}

/** A class or id that names a page of the front matter (`<div class="dedication">`). */
function classedMatter(hint: string, total: number, index: number): string | undefined {
  if (total > MAX_PAGE_CHARS || index >= FRONT_FILES) return undefined;
  if (/(?:^|\s)title-?_?page/.test(hint)) return 'Title Page';
  const page = /(?:^|[\s_-])(dedication|epigraph)(?=$|[\s_-])/.exec(hint);
  return page ? MATTER_BY_TYPE[page[1]] : undefined;
}

/** Name a page that carries no heading from what is printed on it. */
function printedMatter(blocks: readonly TextBlock[], texts: readonly TextBlock[], total: number, { bookTitle = '', index = 0 }: HeadingContext): string | undefined {
  if (total === 0) {
    const hint = blocks.map((b) => b.hint).join(' ');
    if (/(?:^|[\s_-])(?:cover|cov|cvi)(?=$|[\s_-])/.test(hint)) return 'Cover';
    if (/(?:^|[\s_-])maps?\d*(?=$|[\s_-])/.test(hint)) return 'Map';
    return /(?:^|[\s_-])(?:tit|title(?:_?page)?|tp\d*)(?=$|[\s_-])/.test(hint) ? 'Title Page' : undefined;
  }
  const early = texts.slice(0, 8).map((b) => b.text).join('\n');
  if (total < MAX_COPYRIGHT_CHARS && COPYRIGHT_MARK.test(early)) return 'Copyright';
  if (total < MAX_PAGE_CHARS && COPYRIGHT_NOTICE.test(early)) return 'Copyright Notice';
  if (total < 500 && /\bnewsletters?\b/i.test(early)) return 'Newsletter';
  if (index < FRONT_FILES && total < MAX_PAGE_CHARS && DEDICATION.test(early)) return 'Dedication';
  // The half title of "To the River: A Novel" is no dedication.
  const isAlone = texts.length === 1 && total < MAX_DEDICATION_CHARS && !titleKey(bookTitle).startsWith(titleKey(early));
  if (index < FRONT_FILES && isAlone && DEDICATED_TO_NAME.test(early)) return 'Dedication';
  const endorsements = texts.filter((b, i) => i > 0 && /^[“"]/.test(texts[i - 1].text) && ENDORSER.test(flat(b.text)));
  return endorsements.length >= 2 ? 'Endorsements' : undefined;
}

// ── Lines of text ───────────────────────────────────────────────────────────

/** Text blocks examined before giving up on a heading. */
const SCAN_BLOCKS = 14;
/** Longest line that can be a heading without being tagged as one. */
const MAX_LINE = 130;
const DEFAULT_SIZE = 16;
/** Type this much larger than the text is title type. */
const LARGE = 1.15;
/**
 * `h1`–`h3` are titles. Smaller ones are as often the author, the series, a
 * date or an epigraph next to the title: they count for the number they carry,
 * or on a page that has no other heading.
 */
const TITLE_LEVELS = 3;
/** Characters of a page that holds a part's title and no chapter. */
const MAX_PART_PAGE = 2000;

/** A class that calls the line a title ("section-title", "chaptertitle")… */
const TITLE_CLASS = /(?:^|[\s_-]|chap(?:ter)?)(?:title|tit|head(?:ing|er)?)(?=$|[\s_\d-])/;
/** …and one that says it is the chapter's. */
const CHAPTER_TITLE_CLASS = /(?:^|[\s_-])chap(?:ter)?[_-]?(?:title|tit|name|head(?:ing)?)(?=$|[\s_\d-])/;

/** One CJK character carries about as much as two and a half Latin ones. */
function weight(block: TextBlock): number {
  const cjk = block.text.match(/[\u3040-\u30ff\p{Script=Han}\uac00-\ud7af]/gu)?.length ?? 0;
  return block.length + cjk * 1.5;
}

/** The size running text is set in, from the longer blocks. */
function baseSize(blocks: readonly TextBlock[]): number {
  const bySize = new Map<number, number>();
  for (const b of blocks) {
    if (b.style?.size && b.level === 0 && weight(b) > 60) bySize.set(b.style.size, (bySize.get(b.style.size) ?? 0) + b.length);
  }
  let best = 0;
  let most = 0;
  for (const [size, chars] of bySize) if (chars > most) [best, most] = [size, chars];
  return best || DEFAULT_SIZE;
}

function flat(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Comparison key: letters and digits only, case- and accent-insensitive. */
export function titleKey(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

function isLarge(block: TextBlock, base: number): boolean {
  return !!block.style && block.style.size >= base * LARGE;
}

/** Running text rather than display text. */
function isProse(block: TextBlock, base: number): boolean {
  if (block.level > 0) return false;
  const size = weight(block);
  return size > 160 || (size > 60 && !isLarge(block, base) && /[.!?。！？]["”’」』)]?$/.test(block.text));
}

/** "7", "Chapter 7", "Preface": a line that says it is a heading, however it is set. */
function isLabel(text: string): boolean {
  return !!parseOrdinal(text) || isSectionWord(text);
}

function isLabelled(block: TextBlock): boolean {
  // "第一章里我們講過這個故事。": without spaces the text runs on right behind what looks like a number.
  if (block.level === 0 && isCjkSentence(flat(block.text))) return false;
  return isLabel(flat(block.text)) || isLabel(flat(block.text.split('\n')[0]));
}

/** Chinese titles do not end in a full stop or a comma. A number may: "第一章：". */
function isCjkSentence(text: string): boolean {
  return /\p{Script=Han}.*[。，；、：][」』”’]?$/u.test(text) && !/^[^。，；、：]{1,8}[。、：]$/u.test(text);
}

/** "Nobody answered the door." Old books end headings in a full stop too, but short ones or in capitals: "THE MILL." */
function isSentence(text: string): boolean {
  return (/[.,;…]$/.test(text) && /\s\p{Ll}{4}/u.test(text)) || (isCjkSentence(text) && !isLabel(text));
}

/** Anything but an ornament ("* * *"). */
function hasWord(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

function isHeading(block: TextBlock, base: number): boolean {
  const text = flat(block.text);
  const labelled = isLabelled(block);
  // "CHAPTER" on a line of its own only announces the number below it.
  if (!hasWord(text) || (!labelled && LONE_KEYWORD.test(text))) return false;
  // Older novels sum up the whole chapter in its heading. Any other text of that length is a paragraph.
  if (block.level > 0) return labelled || block.length <= MAX_BLOCK_TEXT;
  if (weight(block) > MAX_LINE) return false;
  return labelled || TITLE_CLASS.test(block.classes) || (isLarge(block, base) && !isSentence(text));
}

/** A bold line that opens a page without any other heading. Bold are also the first words of many texts, so it must not look like a sentence. */
function isBoldTitle(block: TextBlock): boolean {
  const text = flat(block.text);
  return !!block.style?.bold && weight(block) <= MAX_LINE && !LONE_KEYWORD.test(text) && !/^\p{Ll}|[.,;…!?。，；！？：]["”’」』]?$/u.test(text);
}

// ── Assembly ────────────────────────────────────────────────────────────────

/** Cut an over-long title at a natural break rather than mid-word. */
export function shortenTitle(title: string, limit = MAX_HEADING_LENGTH): string {
  if (title.length <= limit) return title;
  const head = title.slice(0, limit);
  const clause = Math.max(...Array.from(head.matchAll(/[:;]\s|[：；。]|\?(?=\s)|\s—\s/g), (m) => (m[0] === '?' ? m.index + 1 : m.index)), 0);
  if (clause > limit * 0.4) return head.slice(0, clause);
  const space = head.lastIndexOf(' ');
  const whole = /[\ud800-\udbff]$/.test(head) ? limit - 1 : limit;
  return `${head.slice(0, space > limit * 0.5 ? space : whole).replace(/[\s,;:—–，、；：-]+$/, '')}…`;
}

/** The first words of the text, quoted so they cannot be mistaken for a title. */
export function openingWords(text: string): string {
  const clean = flat(text).replace(/["“”«»「」]/g, '');
  if (!clean) return '';
  const limit = /[\u3040-\u30ff\p{Script=Han}]/u.test(clean) ? MAX_OPENING_LENGTH / 2 : MAX_OPENING_LENGTH;
  const space = clean.lastIndexOf(' ', limit);
  // A rare character takes two code units: never keep half of one.
  const whole = /[\ud800-\udbff]/.test(clean[limit - 1] ?? '') ? limit - 1 : limit;
  const head = clean.length <= limit ? clean : clean.slice(0, space > limit * 0.5 ? space : whole);
  return `“${head.replace(/[\s,;:.。，；：、…–—-]+$/, '')}…”`;
}

/** Characters older imports kept of a chapter's first sentence, before "...". */
const CUT_SENTENCE = 60;

/**
 * True for a stored label made by `openingWords`, or by older imports that cut
 * off the first sentence. A title may be printed with quotation marks or an
 * ellipsis of its own; when the page is at hand, go by `ChapterHeading.kind`.
 */
export function isOpeningWords(label: string): boolean {
  const text = label.trim();
  return /^“[^“”"«»「」]{0,47}[^“”"«»「」\s,;:.。，；…–—-]…”$/.test(text) || (text.endsWith('...') && text.length === CUT_SENTENCE + 3);
}

/**
 * The heading that opens `blocks`. `bodyText` is the whole section's text,
 * used only for page-kind checks and as the last resort for opening words.
 */
export function findHeading(blocks: readonly TextBlock[], context: HeadingContext = {}, bodyText = ''): ChapterHeading {
  const { bookTitle = '', index = 0 } = context;
  const base = baseSize(blocks);
  const lines = blocks.filter((b) => b.text);
  const texts = lines.slice(0, SCAN_BLOCKS);
  const total = flat(bodyText).length;
  const typed = blocks.length > 0 ? typedMatter(blocks[0].types, total) : undefined;
  const start = headingIndex(texts, base, total);
  const found = start >= 0 ? texts[start] : undefined;

  // The page of a part is a title page of its own.
  const isPrinted = !!found?.level && (typed === 'Epigraph' || (typed === 'Title Page' && !!parseOrdinal(found.text.split('\n')[0])));
  if (typed && UNTITLED_MATTER.has(typed) && !isPrinted) return { kind: 'matter', title: typed };
  if (found && isLabelled(found)) return readHeading(lines, start, base);
  // Names and dates set large on a page of their own are not its heading.
  const classed = texts.length > 0 ? classedMatter((found ?? texts[0]).hint, total, index) : undefined;
  if (classed) return { kind: 'matter', title: classed };
  const named = documentLabel(context.docTitle, bookTitle);
  const isFrontPage = !!named && UNTITLED_MATTER.has(named) && index < FRONT_FILES && total <= MAX_PAGE_CHARS;
  if (found && (found.level > 0 || !isFrontPage)) return readHeading(lines, start, base);

  const page = (found ? undefined : pictureLabel(blocks, base, total)) ?? named;
  if (page) return printed(page);

  const matter = typed ?? printedMatter(blocks, texts, total, context);
  if (matter) return { kind: 'matter', title: matter };
  if (texts.length > 0 && isBoldTitle(texts[0])) return printed(texts[0].text);
  const opening = openingWords(texts[0]?.text ?? bodyText);
  return opening ? { kind: 'opening', title: opening } : { kind: 'none', title: '' };
}

/**
 * "Chapter 4" or "Preface" drawn as a picture. Any other alternative text
 * describes what the picture shows, and tools number the pictures of a book.
 */
function pictureLabel(blocks: readonly TextBlock[], base: number, total: number): string | undefined {
  for (const block of blocks.slice(0, 6)) {
    if (block.text && isProse(block, base)) return undefined;
    const alt = block.text ? '' : flat(block.image ?? '');
    if (alt.length <= MAX_BARE_LENGTH && isLabel(alt) && !/^\d+$/.test(alt) && fitsPage(printed(alt).title, total)) return alt;
  }
  return undefined;
}

/**
 * The page name in a document title: "Title Page, The Long Road", "Chapter 4 |
 * The Long Road". Tools also write the book's title into every file, so a
 * number counts only with its keyword.
 */
function documentLabel(title = '', bookTitle: string): string | undefined {
  if (titleKey(title) === titleKey(bookTitle)) return undefined;
  const parts = flat(title).split(/\s*[｜－_]\s*/);
  // "歸途－第一章 雨夜": Chinese tools put the book's title on either side of a fullwidth separator.
  const own = parts.filter((part) => titleKey(part) !== titleKey(bookTitle));
  const line = parts.length > 1 && own.length === 1 && /\p{Script=Han}/u.test(title) ? own[0] : flat(title);
  const page = line.split(/\s*[,|]\s+|\s*[–—]\s*|\s-\s/)[0];
  // "index" is what tools call a page nobody named.
  if (isSectionWord(page)) return /^\p{Ll}/u.test(page) ? undefined : page;
  const ordinal = parseOrdinal(page);
  if (!ordinal?.keyword) return undefined;
  // "Chapter 4, The Long Road" ends with the book's title, but "Part Two: Fire, Flood" with its own.
  return ordinal.rest ? line.split(/\s*\|\s+|\s[–—-]\s/)[0] : page;
}

/** Which block is the heading; -1 when none is. */
function headingIndex(texts: readonly TextBlock[], base: number, total: number): number {
  let paragraphs = 0;
  let styled = -1;
  let small = -1;
  for (let i = 0; i < texts.length; i++) {
    const { level, text } = texts[i];
    if (isHeading(texts[i], base)) {
      if (level > 0 && level <= TITLE_LEVELS) return styled >= 0 && standsAbove(texts[styled], texts[i], styled === i - 1, total) ? styled : i;
      if (level > 0 && !parseOrdinal(text.split('\n')[0])) small = small < 0 ? i : small;
      else if (styled < 0 && paragraphs === 0) styled = i;
    }
    if (isProse(texts[i], base)) paragraphs++;
  }
  return styled >= 0 ? styled : small;
}

/**
 * Is a line above the first tagged heading the real start of the chapter's
 * heading: its number, or what the class calls the chapter's title? Otherwise
 * it is a running head, the author's name or a page number.
 */
function standsAbove(line: TextBlock, tagged: TextBlock, isNext: boolean, total: number): boolean {
  if (CHAPTER_TITLE_CLASS.test(line.classes)) return true;
  const ordinal = parseOrdinal(line.text.split('\n')[0]);
  if (!ordinal || !isNext || splitTitle(flat(tagged.text.split('\n')[0])).ordinal) return false;
  // A part's name is printed over its chapters too, and digits may be the number of the page.
  return isGroupOrdinal(ordinal) ? total <= MAX_PART_PAGE : line.level > 0 || !/^\d+$/.test(ordinal.text);
}

/** Put the heading that starts at block `start` together: number and name may be separate lines or blocks. */
function readHeading(texts: readonly TextBlock[], start: number, base: number): ChapterHeading {
  const whole = flat(texts[start].text);
  // "CHAPTER⏎ONE" is one ordinal broken over two lines, not a number and a title.
  const broken = parseOrdinal(whole);
  const [lead, ...rest] = broken && !broken.rest ? [whole] : texts[start].text.split('\n').map(flat).filter(Boolean);
  const ordinal = parseOrdinal(lead);
  // "第一章（上）" is still only a number: the name of the chapter comes below it.
  const isHalf = !!ordinal && /^[(（]\s?[上中下]\s?[)）]$/u.test(ordinal.rest);
  const isNumber = !!ordinal && (!ordinal.rest || isHalf);
  if (!isNumber && !TITLED_SECTION.test(closeUp(lead))) return printed(extendTitle([lead, ...rest].join(' '), texts, start, base));

  const label = isNumber ? (isHalf ? lead : ordinal.text) : closeUp(lead).replace(/[.:：]$/, '');
  const next = texts[start + 1];
  let name = rest.filter(hasWord).join(' ');
  if (!name && next && isName(next, texts.slice(start + 2), base)) name = extendTitle(flat(next.text), texts, start + 1, base);
  if (isNumber) return assemble(label, name);
  return !name || isByLine(name) ? printed(label) : { ...assemble(label, name), kind: 'matter', ordinal: undefined };
}

/** A title that breaks off here goes on in the next line. Prepositions are not among them: "Moving On" is complete. */
const OPEN_END = /(?:[:&,]|\s(?:and|the)|^to)$/iu;

/** The two lines of a classical chapter title have the same number of characters: 甄士隱夢幻識通靈 / 賈雨村風塵懷閨秀. */
function isCoupletHalf(first: string, second: string): boolean {
  return /^\p{Script=Han}{5,}$/u.test(first) && /^\p{Script=Han}{5,}$/u.test(second) && first.length === second.length && !isLabel(second);
}

/** Add the rest of a title set as several elements ("Fire," / "Flood &" / "Famine"). */
function extendTitle(title: string, texts: readonly TextBlock[], at: number, base: number): string {
  let name = title;
  for (const next of texts.slice(at + 1, at + 3)) {
    if (isCoupletHalf(name, flat(next.text)) && next.level > 0 && next.level === texts[at].level) return `${name} ${flat(next.text)}`;
    if (!OPEN_END.test(name) || !isHeading(next, base) || parseOrdinal(next.text)) break;
    if (name.length + next.length > MAX_HEADING_LENGTH) break;
    name = `${name} ${flat(next.text)}`;
  }
  return name;
}

/** "by Ann Example", "Ann B. Example", "to the Second Edition": what may stand under "Preface" without being its title. */
function isByLine(text: string): boolean {
  if (/^(?:by|to the)\b/i.test(text)) return true;
  const words = text.split(' ');
  const names = words.every((w) => /^\p{Lu}[\p{L}.’'-]*$/u.test(w));
  return names && (words.length === 2 || (words.length <= 5 && words.some((w) => /^\p{Lu}\.$/u.test(w))));
}

/**
 * Is the block after "Chapter 7" its name, or already the text? Bold type,
 * capitals and centering say nothing: many books set the first words of the
 * text in them. It takes a heading tag, large type or a class that says so.
 */
function isName(line: TextBlock, following: readonly TextBlock[], base: number): boolean {
  const text = flat(line.text);
  const after = following.at(0);
  if (!hasWord(text) || weight(line) > MAX_LINE || parseOrdinal(text) || SECTION_NUMBER.test(text)) return false;
  if (CHAPTER_TITLE_CLASS.test(line.classes)) return true;
  if (line.level > TITLE_LEVELS || (after && isStoryLine(text, after))) return false;
  if (after && (isSectionWord(text) || STOCK_SECTION.test(text))) return false;
  // With another heading of its rank further down it is a section. Right below it stands the rest of the name.
  if (line.level > 0) return !following.some((b, i) => b.level === line.level && following.slice(0, i).some((before) => before.level === 0));
  if (isSpoken(text)) return false;
  // On the page of a part nothing follows that the line could belong to.
  return isLarge(line, base) || (!after && !!line.style && (line.style.bold || line.style.centered));
}

/** The first line of the text set off by its type: dialogue, or a sentence, perhaps one that the next block goes on with. */
function isStoryLine(text: string, after: TextBlock): boolean {
  const opened = text.match(/[“「]/g)?.length ?? 0;
  const closed = text.match(/[”」]/g)?.length ?? 0;
  return opened !== closed || /[.,!?…]["”’]$/.test(text) || isSentence(text) || /^\p{Ll}/u.test(after.text);
}

/**
 * Has the line the punctuation of speech or of a sentence? Large type alone
 * makes no name of it, unless it is capitalized like a title.
 */
function isSpoken(text: string): boolean {
  if (/^[-–—]|[«»„‹›「」『』]|,["'”’]|[.,;…。，—–]["'”’]*$/.test(text)) return true;
  return /^["'‘’“”]|["”—–]\s?\p{Ll}|[!?！？]["'”’]*$/u.test(text) && !isTitleCase(text);
}

/** "Who Goes There?" and "WHO GOES THERE?", but not "Who goes there?". */
function isTitleCase(text: string): boolean {
  const words = text.match(/\p{L}[\p{L}’']*/gu) ?? [];
  const capitals = words.filter((word) => /^\p{Lu}/u.test(word)).length;
  return words.length > 1 && capitals > words.length / 2 && /^\p{Lu}/u.test(words[words.length - 1]);
}

/** Without a separator left over at either end (": Rain"). ".NET" and "...And Then" are written that way. */
function trimSeparators(text: string): string {
  return flat(text).replace(/^[:.\-–—|•·]\s+(?=\S)/, '').replace(/[:|–—：｜-]$/, '').trim();
}

/** A heading that stands on one line keeps the words, case and punctuation it was printed with. */
function printed(text: string): ChapterHeading {
  const line = trimSeparators(text);
  if (isSectionWord(line)) {
    const page = closeUp(line);
    const name = (page[0].toUpperCase() + page.slice(1)).replace(/[.:：]$/, '');
    return { kind: 'matter', title: name, name };
  }
  const { ordinal, name } = splitTitle(line);
  if (ordinal && !name) return assemble(ordinal.text, '');
  const isTitledSection = TITLED_SECTION.test(closeUp(line.split(/[:–—：]/)[0].trim())) || TITLED_CJK_SECTION.test(line);
  return { kind: isTitledSection ? 'matter' : 'heading', title: shortenTitle(line), ...(ordinal ? { ordinal: ordinal.text } : {}), name };
}

/** A number and a name that the page sets apart. */
function assemble(label: string, text: string): ChapterHeading {
  const name = trimSeparators(text);
  return { kind: 'heading', title: shortenTitle(joinOrdinal(label, name)), ordinal: presentOrdinal(label, name), ...(name ? { name } : {}) };
}

/** Read a finished title back into its parts, for a chapter of which only that was kept. */
export function headingOfTitle(title: string): ChapterHeading {
  return isOpeningWords(title) ? { kind: 'opening', title } : { ...printed(title), title };
}
