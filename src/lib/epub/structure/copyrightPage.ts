/**
 * Title/author fallback read from a book's own front matter, for packages
 * whose OPF carries no usable `dc:creator` (none at all, a placeholder, or
 * just the publisher's name) and/or a file-name `dc:title` (the InDesign →
 * Sigil exports that ship `The Tide.501159.int` and no creator at
 * all), while the book's pages still say who wrote it.
 *
 * What a page can say (see {@link FrontMatter}):
 *  - the Library of Congress CIP block: `Title : subtitle / Author.—3rd ed.`
 *    (statement of responsibility), the `Names:` line of newer blocks and
 *    the `Last, First.` main entry of older ones;
 *  - a spelled-out byline: a cover image's alt text (`Title by Author`) or a
 *    title page's `by Author` / `Edited by …` / `Editors` list;
 *  - the copyright notice: `Copyright © 1984, 2008 by Author` (rejected
 *    when the holder is evidently an organization, e.g. a publisher);
 *  - the Chinese imprint page: its CIP entry (`活着 / 余华著. —北京：…`) and
 *    its labelled fields (`书 名：`, `作者／`);
 *  - for the title only, the page's first line when the notice follows it.
 * A bare line under the title names nobody by itself: it may as well be a
 * place, an imprint, a format or a subtitle.
 *
 * Pure: callers hand in a text reader.
 */
import type { NavigationItem } from '~types/book';
import { normalizeLanguageCode } from '../../language-utils';
import { parseMarkup } from './markup';
import type { PackageIndex } from './packageIndex';
import { isGenericTitle } from '@lib/entity-resolution';
import {
  completeTitle,
  detectLanguage,
  displayTitle,
  foldedWords,
  isOrganizationName,
  isPublisherOf,
  isSamePerson,
  joinNames,
  listedNames,
  ncxDocTitle,
  principalAuthor,
  readingOrder,
  trimEnd,
  withoutFullStop,
} from './packageMetadata';
import { resolveTocHref } from './tocResolver';

export interface BookIdentity {
  title?: string;
  author?: string;
}

const BLOCK_TAGS = new Set([
  'p', 'div', 'section', 'article', 'header', 'footer', 'aside', 'blockquote', 'li', 'dt', 'dd',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'tr', 'td', 'th', 'table', 'ul', 'ol', 'dl', 'pre', 'address', 'figure', 'figcaption',
]);

/** A content document's visible text as trimmed, non-empty lines (block elements and `<br>` break). */
function pageLines(doc: Document): string[] {
  const root = doc.getElementsByTagName('body')[0] ?? doc.documentElement;
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      // Source-markup newlines are whitespace; only blocks and <br> break lines.
      parts.push((node.nodeValue ?? '').replace(/\s+/g, ' '));
      return;
    }
    if (node.nodeType !== 1) return;
    const name = (node as Element).localName.toLowerCase();
    if (name === 'script' || name === 'style') return;
    if (name === 'br') {
      parts.push('\n');
      return;
    }
    const block = BLOCK_TAGS.has(name);
    if (block) parts.push('\n');
    node.childNodes.forEach(walk);
    if (block) parts.push('\n');
  };
  if (root) walk(root);
  return parts
    .join('')
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

/** Cheap pre-check on raw markup before parsing a document. */
function mayBeCopyrightPage(text: string): boolean {
  return /copyright|©|&copy;|&#169;|&#xa9;/i.test(text) || isChineseImprint(text);
}

// ── Names on a page ─────────────────────────────────────────────────────────

const CJK_NAME = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}·・、\s]{2,24}$/u;
const CJK_ORGANIZATION = /出版|公司|集團|集团|書局|书局|書店|书店|編輯|编辑|委员会|委員會|文化|傳媒|传媒|图书|圖書|工作室|[编編][写寫]?[组組]|社$/u;

/** `CARL F. H. DOE` → `Carl F. H. Doe`; mixed case is left alone. */
function recase(name: string): string {
  if (name !== name.toUpperCase() || name === name.toLowerCase()) return name;
  return name.replace(/\p{L}[\p{L}\p{M}]+/gu, (word) => {
    if (/^(?:I{2,3}|IV|MD|PHD)$/.test(word)) return word;
    if (/^(?:AND|OF|DE|VAN|VON|DER|DEL|LA|WITH|BY)$/.test(word)) return word.toLowerCase();
    const lower = word[0] + word.slice(1).toLowerCase();
    return lower.replace(/^(Mc)(\p{L})/u, (_, mc: string, c: string) => mc + c.toUpperCase());
  });
}

/** The people free text names, or `undefined` when it does not look like names. */
function peopleIn(text: string): string[] | undefined {
  // `林小雨 (Lin Xiaoyu)`: a romanized gloss.
  const cjk = text.replace(/^([\p{Script=Han}·・]+)\s*[(（][^)）]*[)）]$/u, '$1');
  if (CJK_NAME.test(cjk)) return CJK_ORGANIZATION.test(cjk) ? undefined : [cjk];
  return listedNames(recase(text));
}

/**
 * Text that stands where the author's name belongs but leaves open who it
 * names (`Homer`; `Jane Doe and the Harbor Collective`), as it is written.
 */
function asWritten(text: string): string | undefined {
  const name = trimEnd(trimEnd(text, ' .,;:]').replace(/\s\[?et al$/i, ''), ' .,;:');
  return name.length <= 120 && /\p{Lu}/u.test(name) && !/\d/.test(name) && !isOrganizationName(name) ? name : undefined;
}

/** Names come early in a statement, however much legal text follows on the same line. */
const MAX_STATEMENT_LENGTH = 1_500;

// ── Library of Congress CIP block ───────────────────────────────────────────

/** `Doe, Jane Q., 1949-` → `Jane Q. Doe`. */
function invertMainEntry(line: string): string | undefined {
  if (/[:/]/.test(line)) return undefined;
  const entry = line
    .replace(/\s?\([^()]*\)/g, '')
    .replace(/,?\s?(?:active\s|b\.\s?|ca\.\s?)?\d{4}\b.*$/i, '');
  return readingOrder(recase(withoutFullStop(trimEnd(entry, ' ,'))));
}

/** Who the catalog says wrote the book, and who edited it. */
interface Cataloged {
  authors?: string[];
  editors?: string[];
  /** The statement about the author as it is written, when it is not certain whom it names. */
  statement?: string;
}

/** `Names: Doe, Jane, 1970– author. | Roe, John, editor.` */
function parseNamesLine(line: string): Cataloged {
  const authors: string[] = [];
  const editors: string[] = [];
  for (const entry of /^names?:/i.test(line) ? line.slice(line.indexOf(':') + 1).split('|') : []) {
    // The role ends the entry: a `writer of foreword` is no author.
    const role = /[,\s–—-](author|editor|compiler)\.?$/i.exec(entry.trim());
    const name = role && invertMainEntry(entry.trim().slice(0, role.index));
    if (name) (/^author/i.test(role[1]) ? authors : editors).push(name);
  }
  return { ...(authors.length > 0 && { authors }), ...(editors.length > 0 && { editors }) };
}

const BY = /^(?:written\s+)?by\s+/i;
const OTHER_CREDIT_START = /^(?:edited|compiled|translated|selected|illustrated)\b/i;

/** `Title : subtitle / by Author.—3rd ed.` → title and responsibility. */
function parseTitleStatement(line: string): Cataloged & { title?: string } {
  const slash = line.indexOf(' / ');
  if (slash <= 0) return {};
  const title = trimEnd(line.slice(0, slash).replace(/^title:\s*/i, '').replace(/\s+:\s*/g, ': '), ' .').trim();
  const responsibility = (line.slice(slash + 3).split(/\s?[—–;]\s?|\s--?\s|\.\s?-\s?/)[0] ?? '').replace(/[[\]]/g, '');
  const [, edited, rest] = /^((?:edited|compiled)\s+by\s+)?(.*)$/i.exec(responsibility)!;
  const names = peopleIn(rest);
  return {
    // A lower-case start is the second half of a title wrapped across lines.
    title: title && !/^\p{Ll}/u.test(title) ? title : undefined,
    [edited ? 'editors' : 'authors']: names,
    statement: names || OTHER_CREDIT_START.test(responsibility) ? undefined : asWritten(rest.replace(BY, '')),
  };
}

/** Lines of a CIP block that never continue the title statement. */
const CIP_OTHER_FIELD = /^(?:p\.|pages?\b|\d|isbn|includes|description|identifiers|subjects|other titles|series|summary|[—–-])/i;

function parseCipBlock(block: readonly string[]): Cataloged & { title?: string } {
  // Lines wrap on narrow pages: a statement that stops mid-name (no final
  // period, or only an initial's) goes on in the next line.
  const statements = block.map((line, i) => {
    const next = block[i + 1];
    const open = line.includes(' / ') && (!/\.$/.test(line) || /\b\p{Lu}\.$/u.test(line));
    return open && next && !CIP_OTHER_FIELD.test(next) ? `${line} ${next}` : line;
  });
  const statement = statements.map(parseTitleStatement).find((s) => s.title) ?? {};
  const named = block.map(parseNamesLine).find((names) => names.authors || names.editors);
  const mainEntry = named ? undefined : invertMainEntry(block[0] ?? '');
  return {
    title: statement.title,
    authors: statement.authors ?? named?.authors ?? (mainEntry ? [mainEntry] : undefined),
    editors: statement.editors ?? named?.editors,
    statement: statement.statement,
  };
}

// ── Chinese imprint page (版权页) ────────────────────────────────────────────

const CIP_HEADING = /[图圖][书書]在版[编編]目\s*(?:[(（]\s*C\s?I\s?P\s*[)）])?\s*(?:[数數][据據]|[资資]料)?/iu;

/** The catalog heading, or two of the fields only an imprint has. */
function isChineseImprint(text: string): boolean {
  if (CIP_HEADING.test(text)) return true;
  const fields = [/[书書][号號]|ISBN|[国國][际際][书書][码碼]/iu, /定\s*[价價]/u, /[版印]\s*次|初版|[开開]\s*本|字\s*[数數]/u, /[责責]任[编編][辑輯]|[发發]\s*行/u];
  return fields.filter((field) => field.test(text)).length >= 2;
}

/** `书 名：…`, `【作者】…`, `作者／…`, `作  者 …`: labels are letter-spaced to one width, and may have a space for a colon. */
const imprintField = (label: string): RegExp =>
  new RegExp(`^[【\\[〔■●◎◆]?\\s?(?:${label})\\s?(?:[】\\]〕]\\s?[:：]?|[:：/／|｜丨︱]|[—─–-]{1,2}|\\s)\\s?(\\S.*)$`, 'u');
const TITLE_FIELD = imprintField('[书書]\\s?名');
const AUTHOR_FIELD = imprintField('作\\s?者|著\\s?者|著\\s?作\\s?人|[编編]\\s?著|原\\s?著|著');
const EDITOR_FIELD = imprintField('主\\s?[编編]|[编編]\\s?者');

/** What someone did for the book, behind the name: `余华著`, `范晔 译`. */
const CHINESE_ROLE = /\s?(?:等\s?)?(原著|[编編]著|著[编編]?|撰|主[编編]|[选選]?[编編]|[编編]?[译譯](?:注|註|著)?|校[注註]?|[绘繪]|插?[图圖]|[续續]|注|註|作序|序|[审審]校|整理)$/u;
/** The country or dynasty in front of a name: `（美）`, `[清]`. */
const ORIGIN = /^\s?[(（[［〔【][^()（）[\]［］〔〕【】]{1,8}[)）\]］〕】]\s?/u;
const FOREIGN_NAME_GLOSS = /\s?[(（][^()（）\p{Script=Han}]+[)）]/gu;
/** A name in Chinese, which may keep a foreigner's initials: `F.S.菲茨杰拉德`. */
const CHINESE_NAME = /^(?:\p{Lu}[.．]\s?){0,3}[\p{Script=Han}·•・‧．\s]{1,30}$/u;

/** What else follows `作者`: `作者 简介`, `作者：余华，浙江海盐人，当代作家`. */
const NOT_A_CHINESE_NAME = /[简簡][介历歷]|介[绍紹]|^(?:不[详詳]|未知|自述|自序)$|\p{Script=Han}{3}[人家生]$/u;

/** The authors and editors in `（美）海明威著；吴劳译`. Somebody without a role has done what the next one with a role did, or `role`. */
function readChinesePeople(text: string, role: 'authors' | 'editors' = 'authors'): Cataloged {
  const found = { authors: [] as string[], editors: [] as string[] };
  for (const group of trimEnd(text.replace(FOREIGN_NAME_GLOSS, ''), ' .．。,，;；').split(/\s?[;；]\s?/)) {
    let kind: string | undefined;
    const authors: string[] = [];
    const editors: string[] = [];
    for (const part of group.split(/\s?[,，、/／]\s?/).reverse()) {
      let does = CHINESE_ROLE.exec(part);
      // `张译`, `王绘` are whole names: a role never leaves one character of a name.
      if (does && does[0] === does[1] && part.slice(0, does.index).replace(ORIGIN, '').trim().length === 1) does = null;
      if (does) kind = does[1];
      const name = part.slice(0, does?.index).replace(ORIGIN, '').trim();
      if (!CHINESE_NAME.test(name) || CJK_ORGANIZATION.test(name) || NOT_A_CHINESE_NAME.test(name)) continue;
      const isAuthor = kind ? /著|撰/.test(kind) && !/[译譯]/.test(kind) : role === 'authors';
      const isEditor = kind ? /^(?:主|[选選])?[编編]$/u.test(kind) : role === 'editors';
      const words = name.split(' ');
      // Two people, or a name of two characters set wide: `余 华`.
      const people = words.length > 1 && words.every((w) => /^\p{Script=Han}{2,3}$/u.test(w)) ? words : [/^[\p{Script=Han}\s]+$/u.test(name) ? words.join('') : name];
      const own = people.filter((person) => [...person].length > 1);
      if (isAuthor) authors.unshift(...own);
      else if (isEditor) editors.unshift(...own);
    }
    found.authors.push(...authors);
    found.editors.push(...editors);
  }
  return { ...(found.authors.length > 0 && { authors: found.authors }), ...(found.editors.length > 0 && { editors: found.editors }) };
}

/** `活着 / 余华著. —北京：作家出版社，2012.8` */
function parseChineseCip(lines: readonly string[]): Cataloged & { title?: string } {
  const at = lines.findIndex((l) => CIP_HEADING.test(l));
  if (at < 0) return {};
  // The statement wraps on narrow pages; the place of publication ends it.
  const block = [lines[at].replace(CIP_HEADING, '\n').split('\n')[1], ...lines.slice(at + 1, at + 6)]
    .filter((l) => l && !/^(?:中国|中國)?版本|^ISBN|核字/iu.test(l.trim())).join(' ');
  const [, name, responsibility] = /^\s*([^/／]{1,120}?)\s?[/／]\s?([^—–]{1,200}?)\.?\s?(?:[—–]|--|\.\s?-|ISBN|$)/iu.exec(block) ?? [];
  if (!name || !/\p{Script=Han}/u.test(name)) return {};
  // Behind `=` stands the title in another language.
  const title = trimEnd(name.split(/\s?[=＝]/)[0].replace(/\s?[:：]\s?/g, '：'), ' .。');
  return { title: title || undefined, ...readChinesePeople(responsibility) };
}

/** What a Chinese imprint page says, by its catalog entry or its labelled fields. */
function readChineseImprint(lines: readonly string[]): Cataloged & { title?: string } {
  if (!isChineseImprint(lines.join('\n'))) return {};
  const field = (label: RegExp) => lines.map((l) => label.exec(l)?.[1]).find(Boolean);
  const cip = parseChineseCip(lines);
  const author = field(AUTHOR_FIELD);
  const editor = field(EDITOR_FIELD);
  const people = { ...(editor && readChinesePeople(editor, 'editors')), ...(author && readChinesePeople(author)) };
  const title = field(TITLE_FIELD)?.replace(/^《([^《》]+)》$/u, '$1');
  return { ...people, ...cip, title: title ?? cip.title };
}

// ── Copyright notice ────────────────────────────────────────────────────────

const NOTICE = /(?:copyright|©|\(c\))/i;
/** What a notice covers when it is not the book's text. */
const OTHER_WORK =
  /\b(?:cover|jacket|art|artwork|illustrations?|photographs?|photos?|images?|maps?|design|translation|foreword|introduction|afterword|preface|excerpt|scripture|quotations?|bible|recordings?)\b/i;
const CHINESE_OTHER_WORK = /封面|[设設][计計]|插[图圖画畫]|[图圖]片|[摄攝]影|[译譯]|序言|前言|[导導][读讀]/u;
/** "Text and illustrations copyright ©": the book's text is among what it covers. "Scripture text" and "text design" are something else. */
const COVERS_TEXT = /\b(?:text|story|words)\s*(?:,|&|and\b)|(?:,|&|\band)\s*(?:text|story|words)\b(?!\s+design)/i;

/**
 * Is `before`, up to the notice, about such a work alone? Only its last
 * sentence counts. The title may stand there, with or without its subtitle, and
 * its words say nothing about what is covered: "The Art of Lanterns, Third
 * Edition © 2012", "Lanterns: An Introduction © 2012".
 */
function coversOtherWork(before: string, title = ''): boolean {
  const covered = before.slice(before.lastIndexOf('.') + 1);
  const words = foldedWords(covered);
  const name = [title, title.split(':')[0]].map(foldedWords).find((n) => n.length > 0 && n.every((word, i) => words[i] === word));
  const own = name ? words.slice(name.length).join(' ') : covered;
  return (OTHER_WORK.test(own) || (CHINESE_OTHER_WORK.test(own) && !/文字|文本|正文/u.test(own))) && !COVERS_TEXT.test(covered);
}

/** Up to the first period that ends a word, as opposed to an initial. */
const firstSentence = (text: string): string => text.replace(/(\p{L}{3})\.\s+\p{Lu}.*$/u, '$1');

/** Whom a notice line names as holders: `Text copyright © 2015, 2019 by Jane Q. Public.` */
function noticeHolders(line: string, nextLine = '', title?: string): { holders?: string[]; notice?: string } {
  let notice: string | undefined;
  const parts = line.split(/(?:copyright|©|\(c\)|℗)(?:\s?(?:copyright|©|\(c\)|℗))*/i);
  for (let i = 1; i < parts.length; i++) {
    if (coversOtherWork(parts[i - 1], title)) continue;
    const claim = trimEnd(parts[i], ' ,')
      .replace(/^[\s,:]*(?:\d{4}(?:\s?(?:,|-|–|\/|and|&)\s?\d{2,4})*\s?,?\s?)?/i, '')
      .split(/[.。]?\s?(?:all rights reserved|(?:版|著作)\s?[权權]\s?所有|保留[^。]{0,8}[权權]利|[侵翻]\s?[权權印]\s?必究)|\s+published\b/i)[0]
      .replace(BY, '')
      // `© 余华，2012`, `© 2012 余华著`
      .replace(/(\p{Script=Han})(?:\s?[,，]?\s?\d{4}\s?年?|\s?著)$/u, '$1');
    const sentence = firstSentence(claim) || nextLine.replace(BY, '');
    // `Jane Doe; John Roe`, but also `Jane Doe; maps by …`.
    const holders = peopleIn(sentence) ?? peopleIn(sentence.split(/\s?;/)[0]);
    if (holders) return { holders };
    // A single word is almost always an imprint (`© 2008 Lantern`), and what
    // stands before another sign says what it covers (`Copyright this edition ©`).
    notice ??= i === parts.length - 1 && claim.includes(' ') ? asWritten(claim) : undefined;
  }
  return { notice };
}

/** The people the package's `dc:rights` name (`© 2015 by Jane Doe`), if any. */
const rightsHolders = (rights: readonly string[]): string[] | undefined =>
  rights.map((statement) => noticeHolders(statement.slice(0, MAX_STATEMENT_LENGTH)).holders).find(Boolean);

const normalizeTitle = (s: string) => trimEnd(s.toLowerCase().replace(/\s*:\s*/g, ':').replace(/\s+/g, ' '), ' .');

/** First lines that head the page rather than name the book. */
const PAGE_HEADING =
  /^(?:about the authors?|also by\b.*|credits|contents|title page|dedication|(?:permissions? )?acknowledge?ments?\b.*|permissions|imprint|版\s?[权權](?:信息|資訊|页|頁|声明|聲明|所有.*)?|[扉书書][名]?[页頁]|目\s?[录錄次]|.*\bedition\b.*\d{4}|by\b.*)$/i;

interface CopyrightClaims extends Cataloged {
  title?: string;
  /** From the copyright notice. */
  holders?: string[];
  /** The holder as written, when it is not certain whom that names. */
  notice?: string;
}

function readCopyrightLines(page: readonly string[], bookTitle?: string): CopyrightClaims {
  const lines = page.map((line) => line.slice(0, MAX_STATEMENT_LENGTH));
  // The first notice line, skipping a bare `Copyright` heading, and notices
  // for the cover or a quoted work unless there is no other. Such a one still
  // tells where the title stands, though not who wrote the book.
  const isNotice = (l: string) => NOTICE.test(l) && !/^copyright(?:\s+page)?$/i.test(l);
  const ofBook = lines.findIndex((l) => isNotice(l) && !coversOtherWork(l.split(NOTICE)[0], bookTitle));
  const noticeAt = ofBook >= 0 ? ofBook : lines.findIndex(isNotice);
  const imprint = readChineseImprint(lines);
  if (noticeAt < 0) return imprint;

  const cipAt = lines.findIndex((l) => /cataloging[\s-]*in[\s-]*publication/i.test(l));
  const cip = cipAt >= 0 ? parseCipBlock(lines.slice(cipAt + 1, cipAt + 8)) : {};

  let title: string | undefined;
  if (cip.title) {
    // The CIP title is sentence-cased; prefer the page's own casing of it.
    const want = normalizeTitle(cip.title);
    title = lines.slice(0, noticeAt).find((l) => normalizeTitle(l) === want) ?? cip.title;
  } else if (lines.findIndex(isNotice) === 1 && lines[0].length <= 200 && !NOTICE.test(lines[0]) && !PAGE_HEADING.test(lines[0])) {
    title = lines[0];
  }
  return { ...cip, ...imprint, title: imprint.title ?? title, ...noticeHolders(lines[noticeAt], lines[noticeAt + 1], bookTitle) };
}

// ── Cover alt text and title page ───────────────────────────────────────────

/** Words of an alt text that go with the title of a book. */
const WITH_TITLE = /^(?:cover|image|front|of|for|book|novel|a|an|the)$/;

/**
 * Who a cover's alt text credits: `Title by Author, illustrated by …` or
 * `Book Title, X, Author, Y, Imprint, Z`. Only the title may stand before the
 * `by`: a picture has a designer, a photographer or a painter too.
 */
function parseCoverAlt(alt: string, title: string | undefined): string[] | undefined {
  const text = alt.replace(/\s+/g, ' ').trim().slice(0, MAX_STATEMENT_LENGTH);
  if (/^book title,/i.test(text)) {
    const fields = text.split(/\s?,\s?/);
    const isLabel = (field: string) => /^(?:authors?|imprint|publisher|illustrator)$/i.test(field);
    const start = fields.findIndex((field) => /^authors?$/i.test(field)) + 1;
    const end = fields.findIndex((field, i) => i >= start && isLabel(field));
    return start > 0 ? peopleIn(fields.slice(start, end < 0 ? undefined : end).join(', ')) : undefined;
  }
  if (title && /\p{Script=Han}/u.test(title) && text.includes(title)) {
    // Without spaces between words, only the title itself tells where the name begins.
    const rest = text.slice(text.indexOf(title) + title.length).replace(/^[\s》」』】,，:：]+/u, '').replace(/\s?封面[图圖]?$/u, '');
    const credit = /^[(（]([^()（）]+)[)）]$/u.exec(rest)?.[1] ?? rest;
    const credited = chineseByline(credit.replace(/\s?著$/u, ' 著'));
    if (credited) return credited;
  }
  const byline = /,?\s(?:written\s)?by\s(.+)$/i.exec(text);
  const titleWords = new Set(foldedWords(title ?? ''));
  const before = foldedWords(text.slice(0, byline?.index));
  const isOfTitle = before.every((w) => titleWords.has(w) || WITH_TITLE.test(w)) && before.some((w) => titleWords.has(w) && !WITH_TITLE.test(w));
  if (!byline || !isOfTitle || /^(?:cover|image|front)$/.test(before[before.length - 1])) return undefined;
  return peopleIn(firstSentence(byline[1].split(/,\s(?=\p{Ll})|\s[–—-]\s/u)[0]));
}

const BYLINE = /^(?:written\s+)?by\b\s*:?\s*(.*)$/i;
const EDITED_BY = /^(?:edited|compiled)\s+by\b\s*:?\s*(.*)$/i;
/** Heads the names below it, or is a caption for those above. */
const EDITORS_LABEL = /^(?:(?:general|volume|managing)\s+)?editors(:?)$/i;
/** A line about someone or something other than the author. A `by` under it does not credit the author. */
const OTHER_CREDIT =
  /\b(?:foreword|afterword|introduction|preface|notes|illustrat\w*|edit(?:ed|ors?)|translat\w*|cover|design\w*|photograph\w*|publish\w*|print\w*|abridg\w*|adapt\w*|retold|also|books|novels)\b/i;
/** A title page is short; longer pages are tables of contents and `Also by` lists. */
const MAX_TITLE_PAGE_LINES = 25;

interface TitlePageClaims {
  /** `by …` */
  credited?: string[];
  /** `Edited by …`, `Editors`. */
  editors?: string[];
  /** Everyone on a line of their own, whatever they did. */
  displayed: string[];
}

/** `[美] 海明威 著`, `作者：余华`, or `著` below the name. A line that merely ends in 著 (`名家名著`) has no space, sign or origin to set the role apart. */
function chineseByline(line: string, lineAbove = ''): string[] | undefined {
  if (line.length > 60) return undefined;
  const labelled = AUTHOR_FIELD.exec(line)?.[1];
  if (labelled) return readChinesePeople(labelled).authors;
  const credit = /^(?:原|[编編])?著$/u.test(line) ? `${lineAbove} ${line}` : line.replace(/\s?[◎●○⊙·•]\s?(?=(?:原|[编編])?著$)/u, ' ');
  return /\s(?:原|[编編])?著$/u.test(credit) || (ORIGIN.test(credit) && credit.endsWith('著')) ? readChinesePeople(credit).authors : undefined;
}

/** Who a title page says the book is by, if this is one: a short page with the title, or the editors' own page facing it. */
function parseTitlePage(lines: readonly string[], title: string | undefined): TitlePageClaims | undefined {
  // Whole chapters come through here too: their length alone settles it, without folding every line.
  if (lines.length > MAX_TITLE_PAGE_LINES) return undefined;
  const titleWords = new Set(foldedWords(title ?? ''));
  const ofTitle = (line: string) => foldedWords(line).every((w) => titleWords.has(w));
  const [firstWord] = titleWords;
  const titleAt = firstWord ? lines.findIndex((l) => foldedWords(l).includes(firstWord) && ofTitle(l)) : -1;
  if (titleAt < 0 && !(lines.length > 1 && EDITORS_LABEL.test(lines[0]))) return undefined;

  const namesOn = (line = ''): string[] => (line.length <= 60 && !ofTitle(line) && peopleIn(line)) || [];
  /** The run of name lines from `at` on, downwards or upwards. */
  const run = (at: number, step: 1 | -1): string[] => {
    const names = namesOn(lines[at]);
    if (names.length === 0) return [];
    return step > 0 ? [...names, ...run(at + step, step)] : [...run(at + step, step), ...names];
  };
  const some = (names: string[]) => (names.length > 0 ? names : undefined);

  const claims: TitlePageClaims = { displayed: lines.flatMap(namesOn) };
  /** Has a line about somebody else been passed? A `by` below may belong to it. */
  let ofOther = titleAt < 0;
  claims.credited = lines.map((line, i) => chineseByline(line, lines[i - 1])).find(Boolean);
  lines.forEach((line, i) => {
    const byline = BYLINE.exec(line);
    if (byline && !ofOther) claims.credited ??= some(namesOn(byline[1] || lines[i + 1]));
    ofOther ||= OTHER_CREDIT.test(line) && !ofTitle(line);
    const edited = EDITED_BY.exec(line);
    if (edited) claims.editors ??= some(namesOn(edited[1] || lines[i + 1]));
    const label = EDITORS_LABEL.exec(line);
    if (label) {
      const below = run(i + 1, 1);
      claims.editors ??= some(label[1] || below.length > 1 ? below : run(i - 1, -1));
    }
  });
  return claims;
}

// ── Reading a book's front matter ───────────────────────────────────────────

/** Spine documents scanned from the front, then from the back. */
const SCAN_FRONT = 12;
const SCAN_BACK = 4;
/** A document longer than this is a chapter, not front matter. */
const MAX_PAGE_CHARS = 200_000;

/** What a book's identity is read from: its parsed package and a text reader. */
export interface BookTextSource {
  index: PackageIndex;
  /** Text of a content document by OPF-relative path. */
  readText(path: string): Promise<string | undefined>;
  landmarks?: readonly { type: string; href: string }[];
  toc?: readonly NavigationItem[];
}

/** Everything the front matter claims, by how it was stated. */
interface FrontMatter extends TitlePageClaims {
  title?: string;
  /** The author by the library catalog (CIP) block. */
  cataloged?: string[];
  /** From the copyright notice. */
  holders?: string[];
  /** The catalog's statement about the author, and the notice's holder, as written: it is not certain whom they name. */
  statement?: string;
  notice?: string;
  /** All that was read, the images' alt text included, to look a name up in. */
  text: string;
}

/** Guide/landmark types and TOC labels that point straight at the pages wanted here. */
const FRONT_PAGE_TYPE = /^(?:copyright-page|title-?page|cover)$/;
const FRONT_PAGE_LABEL = /^\s*(?:(?:copyright|title\s*page)\b|版\s*[权權]|扉\s*[页頁]|[书書]名[页頁])/iu;

/** Read the pages that say who and what the book is. The title as far as it is known tells the title page. */
async function readFrontMatter(source: BookTextSource, title: string | undefined): Promise<FrontMatter> {
  const { index } = source;
  const declared = index.model.guide.filter((ref) => FRONT_PAGE_TYPE.test(ref.type)).map((ref) => ref.href);
  for (const landmark of source.landmarks ?? []) {
    if (!FRONT_PAGE_TYPE.test(landmark.type)) continue;
    const href = resolveTocHref(landmark.href, { index, tocPath: index.model.navPath, order: 'raw' });
    if (href) declared.push(href);
  }
  const visit = (items: readonly NavigationItem[]) => {
    for (const item of items) {
      if (item.href && FRONT_PAGE_LABEL.test(item.label)) declared.push(item.href);
      if (item.subitems) visit(item.subitems);
    }
  };
  visit(source.toc ?? []);

  const { spine } = index;
  const front = new Set([...declared.map((href) => href.split('#')[0]), ...spine.slice(0, SCAN_FRONT)]);
  // Some books print the copyright page last; other title-like pages back
  // there advertise other books.
  const pages = new Set([...front, ...spine.slice(Math.max(SCAN_FRONT, spine.length - SCAN_BACK))]);

  const found: FrontMatter = { displayed: [], text: '' };
  /** Alt texts from pages that show next to nothing but a picture. */
  const labels: string[] = [];
  for (const page of pages) {
    const text = await source.readText(page);
    if (!text || (text.length > MAX_PAGE_CHARS && !mayBeCopyrightPage(text))) continue;
    const doc = parseMarkup(text, 'application/xhtml+xml');
    const lines = pageLines(doc);
    const alts = Array.from(doc.getElementsByTagName('img'), (img) => img.getAttribute('alt') ?? '');
    found.text += ` ${lines.join(' ')} ${alts.join(' ')}`;
    if (lines.length <= 2) labels.push(...alts);
    let titlePage: readonly string[] = front.has(page) ? lines : [];
    if (mayBeCopyrightPage(text)) {
      const claims = readCopyrightLines(lines, title);
      found.title ??= claims.title;
      found.cataloged ??= claims.authors;
      found.editors ??= claims.editors;
      found.holders ??= claims.holders;
      found.statement ??= claims.statement;
      found.notice ??= claims.notice;
      // The title page may be on the same page, above the notice.
      titlePage = lines.slice(0, Math.max(0, lines.findIndex((l) => NOTICE.test(l) || CIP_HEADING.test(l))));
    }
    const claims = parseTitlePage(titlePage, title ?? found.title);
    found.credited ??= claims?.credited;
    found.editors ??= claims?.editors;
    found.displayed.push(...(claims?.displayed ?? []));
  }
  found.credited = labels.map((alt) => parseCoverAlt(alt, title ?? found.title)).find(Boolean) ?? found.credited;
  return found;
}

/** Does `text` have the surname of someone in `author`? Part of a longer word counts: not every script puts spaces between words. */
function hasSurname(author: string, text: string): boolean {
  const folded = foldedWords(text).join(' ');
  return (listedNames(author) ?? author.split(',')).some((name) => {
    const surname = foldedWords(name.split(',')[0]).filter((w) => !/^(?:jr|sr|ii|iii|iv)$/.test(w)).pop();
    return !!surname && folded.includes(surname);
  });
}

/** What Chinese editors call a new document, with the number they add to the next one: `未命名-1`, `无标题文档`. */
const CHINESE_PLACEHOLDER_TITLE = /^(?:(?:未命名|[无無][标標][题題])(?:文[档檔件])?|新建(?:文本|\s?Word\s?)?文[档檔]|[书書]名)[\s\-_]?[(（]?\d{0,3}[)）]?$/iu;

/**
 * An OPF title that is really a file or job name (`The Tide.501159.int`,
 * `Book_Interior_v3.indd`) or a placeholder — worth replacing when the
 * copyright page offers one.
 */
export function isPlaceholderTitle(title: string | undefined): boolean {
  const t = title?.trim() ?? '';
  if (isGenericTitle(t) || CHINESE_PLACEHOLDER_TITLE.test(t)) return true;
  return (
    /\.(?:x?html?|xml|indd|idml|int|docx?|rtf|pdf|epub|txt|qxd)$/i.test(t) ||
    /\.\d{3,}(?:\.|$)/.test(t) ||
    (/_/.test(t) && !/\s/.test(t))
  );
}

// ── The display title, author and language ──────────────────────────────────

/**
 * Is the declared creator evidently a mistake, such as a neighbouring book's
 * author? Rights are also held by heirs, by editors, and by people who write
 * under another name. So the library catalog and the title page have to name
 * the `holders` too, and nothing in the book may mention the creator.
 */
function isMisattributed(creator: string, holders: readonly string[], front: FrontMatter, titles: string): boolean {
  const namesHolder = (names: readonly string[] = []) => names.some((name) => holders.some((holder) => isSamePerson(name, holder)));
  return namesHolder(front.cataloged) && namesHolder(front.displayed) && !hasSurname(creator, `${front.text} ${titles}`);
}

/**
 * The title and author to show for a book. The package's own statement wins;
 * the book's pages are opened only when that statement is missing, is merely
 * the publisher or a file name, can be read in two ways, or is contradicted
 * by the package's own copyright notice. Fields nothing supplies are left out.
 */
export async function resolveTitleAndAuthor(source: BookTextSource): Promise<BookIdentity> {
  const { model } = source.index;
  const { metadata } = model;
  if (!metadata) return {};

  const declared = displayTitle(metadata);
  let title = isPlaceholderTitle(declared.declared) || isPlaceholderTitle(declared.title) ? undefined : declared.title;
  if (declared.incomplete && model.ncxPath) {
    title = completeTitle(metadata, ncxDocTitle((await source.readText(model.ncxPath)) ?? '')) ?? title;
  }

  const { author, publisher, stated } = principalAuthor(metadata);
  const holders = rightsHolders(metadata.rights);
  const isDisputed = !!holders && !!author && !stated && !holders.some((holder) => foldedWords(holder).some((w) => w.length > 2 && foldedWords(author).includes(w)));
  // `Doe, Jane Roe`: a name in sort form, or a single name and somebody else's?
  const turned = author && readingOrder(author);
  if (title && author && !isDisputed && !turned) return { title, author };

  const front = await readFrontMatter(source, title);
  title ??= front.title ?? declared.title;
  if (!author) {
    const isNamedIn = (names: readonly string[], holder: string) => names.some((name) => isSamePerson(name, holder));
    // `Based on the play / by Cy Reed`: a holder whom the title page shows as well is the better guess.
    // An imprint named like a person (`Harper Quill`) stands there too, and is no better guess.
    const rivals = front.holders?.filter((holder) => !isPublisherOf(holder, metadata)) ?? [];
    const isRivalled = !!front.credited && rivals.length > 0
      && rivals.every((holder) => isNamedIn(front.displayed, holder) && !isNamedIn(front.credited!, holder));
    const named = front.cataloged ?? (isRivalled ? rivals : front.credited);
    if (named) return { title, author: joinNames(named) };
    // An imprint may hold the copyright and look like a person's name
    // (`© Harper Quill`), so a notice does not outweigh a declared publisher.
    if (publisher) return { title, author: front.editors ? joinNames(front.editors) : publisher };
    if (front.statement) return { title, author: front.statement };
    const others = front.holders ?? holders ?? front.editors;
    return { title, author: others ? joinNames(others) : front.notice };
  }
  if (turned && [...front.displayed, ...(front.holders ?? [])].some((name) => name === turned)) return { title, author: turned };
  const isWrong = isDisputed && isMisattributed(author, holders, front, metadata.titles.map((t) => t.text).join(' '));
  return { title, author: isWrong ? joinNames(front.cataloged!) : author };
}

/** Markup without its tags, near enough for counting words. */
const stripMarkup = (markup: string): string =>
  markup
    .replace(/<[^<>]*\/>/g, ' ')
    .replace(/<(style|script)\b[\s\S]*?(?:<\/\1>|$)/gi, ' ')
    .replace(/<[^<>]*>/g, ' ')
    // Some converters write every character outside ASCII as `&#x6D3B;`.
    .replace(/&#(?:x([0-9a-f]{1,6})|(\d{1,7}));/gi, (_, hex?: string, decimal?: string) => {
      const code = hex ? parseInt(hex, 16) : Number(decimal);
      return code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
    })
    .replace(/&\w+;/g, ' ')
    .replace(/\s+/g, ' ');

/**
 * The first `limit` characters of a content document's running text. A book
 * may be one file of several megabytes, so only as much markup is read as it
 * takes. Every piece ends right before a `<`: no tag, entity or word is cut,
 * and the text of a piece is how the text of the whole begins.
 */
function openingText(markup: string, limit: number): string {
  const start = Math.max(0, markup.search(/<body\b/i));
  for (let size = limit * 4; start + size < markup.length; size *= 4) {
    const end = markup.lastIndexOf('<', start + size);
    const text = end > start ? stripMarkup(markup.slice(start, end)) : '';
    if (text.length >= limit) return text.slice(0, limit);
  }
  return stripMarkup(markup.slice(start)).slice(0, limit);
}

/** Places in the book a language sample is taken from, and its size at each. */
const LANGUAGE_SAMPLES = 3;
const LANGUAGE_SAMPLE_CHARS = 10_000;
/** Shorter documents (chapter dividers, plates) are passed over for the next one… */
const LANGUAGE_MIN_CHARS = 1_000;
/** A Han character says as much as this many letters. */
const LETTERS_PER_HAN = 3;
/** …within this many documents in all. */
const LANGUAGE_MAX_READS = 9;

/**
 * The book's language: the declared one unless it is missing or undetermined
 * (`und`), or the text is plainly in another language.
 */
export async function resolveLanguage(source: BookTextSource, declared: string | undefined): Promise<string | undefined> {
  const { spine } = source.index;
  let sample = '';
  let next = 0;
  let reads = 0;
  for (let i = 1; i <= LANGUAGE_SAMPLES; i++) {
    let position = Math.max(next, Math.floor((spine.length * i) / (LANGUAGE_SAMPLES + 1)));
    for (; position < spine.length && reads < LANGUAGE_MAX_READS; position++) {
      reads++;
      const text = openingText((await source.readText(spine[position])) ?? '', LANGUAGE_SAMPLE_CHARS);
      const han = text.match(/\p{Script=Han}/gu)?.length ?? 0;
      if (text.length + han * (LETTERS_PER_HAN - 1) < LANGUAGE_MIN_CHARS) continue;
      sample += ` ${text}`;
      break;
    }
    next = position + 1;
  }
  const detected = detectLanguage(sample);
  const known = declared?.trim() && !/^(?:und|mul|zxx)\b/i.test(declared.trim()) ? declared : undefined;
  if (!detected) return known;
  if (!known) return detected.language;
  const inDeclared = detected.scoreOf(normalizeLanguageCode(known));
  // Closely related languages share function words, and quotations mix them
  // in; a wrong declaration leaves next to none of the declared language.
  const wrong = inDeclared !== undefined && inDeclared < 0.1 && detected.scoreOf(detected.language)! > 3 * inDeclared;
  return wrong ? detected.language : known;
}
