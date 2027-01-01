/**
 * Who wrote a book and what it is called, read from the OPF `<metadata>`.
 *
 * The declared strings are often not what a reader expects to see: several
 * `dc:creator`s where only some are authors (the rest translate, illustrate,
 * or wrote a foreword), sort-form names (`Doe, Jane`), role words typed into
 * the name (`Jane Doe, Gen. Ed.`), the publisher credited as the author, and
 * titles cut off mid-parenthesis. This module parses everything the package
 * says ({@link parsePackageMetadata}) and derives the display strings
 * ({@link principalAuthor}, {@link displayTitle}).
 *
 * Every rule is conservative: a creator that can be read in more than one
 * way is shown as declared. Pure: nothing here reads the archive; the
 * fallbacks that open content documents live in `./copyrightPage`.
 */
import { byLocalName } from './markup';

// ── Parsing ─────────────────────────────────────────────────────────────────

/** One `dc:creator` or `dc:contributor`, as declared. */
interface PackageCredit {
  name: string;
  /** Sort form (`opf:file-as` or a `file-as` refinement). */
  fileAs?: string;
  /** Raw role codes: MARC relators, ONIX list 17 codes, or free words. */
  roles: string[];
  /** EPUB 3 `display-seq`, when declared. */
  seq?: number;
  element: 'creator' | 'contributor';
}

interface PackageTitle {
  text: string;
  /** EPUB 3 `title-type` (`main`, `subtitle`, …), when declared. */
  type?: string;
  seq?: number;
}

export interface PackageMetadata {
  titles: PackageTitle[];
  credits: PackageCredit[];
  /** `dc:publisher` plus any imprint named in a `<meta>`. */
  publishers: string[];
  language?: string;
  rights: string[];
  description?: string;
  /** Series names declared for the book (EPUB 3 collection, Calibre). */
  series: string[];
}

function attribute(el: Element, localName: string): string | undefined {
  for (const attr of Array.from(el.attributes)) {
    const name = attr.name.toLowerCase();
    if (name === localName || name.endsWith(`:${localName}`)) return attr.value.trim() || undefined;
  }
  return undefined;
}

const textOf = (el: Element): string => (el.textContent ?? '').replace(/\s+/g, ' ').trim();

/** Read the OPF's metadata block into plain data. */
export function parsePackageMetadata(opf: Document): PackageMetadata {
  const root = byLocalName(opf, 'metadata')[0] ?? opf;
  const metas = byLocalName(root, 'meta');
  const creators = byLocalName(root, 'creator');

  // EPUB 3 refinements, by the id they point at. Some packages write
  // `refines="creator"` while the only creator has no id: with a single
  // creator there is no doubt which element was meant.
  const refinements = new Map<string, Map<string, string[]>>();
  for (const meta of metas) {
    const target = attribute(meta, 'refines')?.replace(/^#/, '');
    const property = attribute(meta, 'property');
    const value = textOf(meta) || attribute(meta, 'content');
    if (!target || !property || !value) continue;
    let byProperty = refinements.get(target);
    if (!byProperty) refinements.set(target, (byProperty = new Map()));
    const values = byProperty.get(property);
    if (values) values.push(value);
    else byProperty.set(property, [value]);
  }
  const refined = (el: Element, property: string): string[] => {
    const id = attribute(el, 'id');
    if (id) return refinements.get(id)?.get(property) ?? [];
    return creators.length === 1 && el === creators[0] ? (refinements.get('creator')?.get(property) ?? []) : [];
  };
  const seqOf = (el: Element): number | undefined => {
    const n = Number.parseInt(refined(el, 'display-seq')[0] ?? '', 10);
    return Number.isFinite(n) ? n : undefined;
  };

  const creditOf = (el: Element, element: PackageCredit['element']): PackageCredit => ({
    name: textOf(el),
    fileAs: attribute(el, 'file-as') ?? refined(el, 'file-as')[0],
    roles: [attribute(el, 'role'), ...refined(el, 'role')].filter((r): r is string => !!r),
    seq: seqOf(el),
    element,
  });
  const credits = [
    ...creators.map((el) => creditOf(el, 'creator')),
    ...byLocalName(root, 'contributor').map((el) => creditOf(el, 'contributor')),
  ].filter((c) => c.name);

  const titles: PackageTitle[] = byLocalName(root, 'title')
    .map((el) => ({ text: textOf(el), type: refined(el, 'title-type')[0]?.toLowerCase(), seq: seqOf(el) }))
    .filter((t) => t.text);

  // Packages that only carry the EPUB 3 `dcterms:` mirror of the DC elements.
  const property = (name: string) => metas.filter((m) => attribute(m, 'property') === name && textOf(m)).map(textOf);
  if (!credits.some((c) => c.element === 'creator')) {
    credits.unshift(...property('dcterms:creator').map((name) => ({ name, roles: [], element: 'creator' as const })));
  }
  if (titles.length === 0) titles.push(...property('dcterms:title').map((text) => ({ text })));

  const named = (name: string) =>
    metas.filter((m) => attribute(m, 'name') === name).map((m) => attribute(m, 'content') ?? '');
  const texts = (localName: string) => byLocalName(root, localName).map(textOf).filter(Boolean);

  return {
    titles,
    credits,
    publishers: [...texts('publisher'), ...named('imprint')].filter(Boolean),
    language: texts('language')[0],
    rights: texts('rights'),
    description: texts('description')[0],
    series: [...property('belongs-to-collection'), ...named('calibre:series')].filter(Boolean),
  };
}

// ── Text cleanup ────────────────────────────────────────────────────────────

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', trade: '™',
  ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…',
  eacute: 'é', egrave: 'è', aacute: 'á', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ', ccedil: 'ç',
  auml: 'ä', ouml: 'ö', uuml: 'ü', szlig: 'ß', aring: 'å', aelig: 'æ', oslash: 'ø',
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (!body.startsWith('#')) {
      const name = body.toLowerCase();
      // Own names only: `&constructor;` is no entity, and would read `Object.prototype`.
      const character = Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, name) ? NAMED_ENTITIES[name] : whole;
      // `&Eacute;` is the capital of `&eacute;`.
      return character !== whole && /^[A-Z]/.test(body) ? character.toUpperCase() : character;
    }
    const hex = /^#x/i.test(body);
    const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** Entities and tags that were escaped into the text, invisible characters, runs of whitespace. */
function plainText(raw: string): string {
  return decodeEntities(decodeEntities(raw))
    .replace(/<\/?[a-z][^<>]*>/gi, ' ')
    .replace(/[\u00ad\u200b-\u200f\u2060\ufeff]/g, '')
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim();
}

/** `text` without any of `characters` at its end. A regular expression would rescan every run of them inside the text. */
export function trimEnd(text: string, characters: string): string {
  let end = text.length;
  while (end > 0 && characters.includes(text[end - 1])) end--;
  return text.slice(0, end);
}

const wordCount = (s: string): number => s.split(/\s+/).filter(Boolean).length;

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

const HAN_LETTER = /\p{Script=Han}/u;

/** The words of `text` for comparing: letters only, without case or accents. */
export const foldedWords = (text: string): string[] => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/\p{L}+/gu) ?? [];

// ── Names ───────────────────────────────────────────────────────────────────

/** What a credited person did, as far as choosing whom to show is concerned. */
type CreditKind = 'author' | 'editor' | 'seriesEditor' | 'other' | 'publisher';

const AUTHOR_ROLES = new Set([
  // MARC relators and the words people type instead of a code.
  'aut', 'cre', 'dub', 'auth', 'author', 'authors', 'writer', 'creator', 'by',
  // ONIX list 17: by, with, created by, text by, original author, comic script, other primary creator.
  'a01', 'a02', 'a09', 'a14', 'a38', 'a45', 'a99',
]);
const EDITOR_ROLES = new Set([
  'edt', 'edc', 'com', 'ed', 'eds', 'editor', 'editors', 'compiler',
  // ONIX: edited, revised, edited & translated, (chief | guest | volume | managing | general) editor, compiled, selected.
  'b01', 'b02', 'b10', 'b11', 'b12', 'b13', 'b16', 'b21', 'c01', 'c02',
]);
const PUBLISHER_ROLES = new Set(['pbl', 'publisher', 'bkp', 'dst', 'isb']);

/** What a Chinese credit line writes behind a name (`鲁迅 著`), or before one with a colon (`作者：余华`). */
const CHINESE_ROLES =
  '原著者?|原作者?|编著者?|編著者?|合著|著者|著作|作者|撰文|著|撰|主编|主編|编者|編者|选编|選編|编选|編選|编辑|編輯|编|編|编译|編譯|译注|譯注|译者|譯者|翻译|翻譯|译|譯|校注|校译|校譯|校|注释|注釋|注|绘者|繪者|绘图|繪圖|插图|插圖|插画|插畫|绘|繪|续|續|作序|序';
const CHINESE_ROLE_WORD = new RegExp(`(?:${CHINESE_ROLES})$`, 'u');

function kindOfChineseRole(role: string): CreditKind {
  if (/^(?:编译|編譯)$/.test(role) || /[译譯校注绘繪插续續序]/.test(role)) return 'other';
  return /[著作撰]/.test(role) ? 'author' : 'editor';
}

/** The kind a role code or word stands for; `undefined` when there is no usable role. */
function kindOfRole(role: string): CreditKind | undefined {
  // Codes also appear as relator URIs (`…/relators/aut`) and as `marc:aut`.
  const code = role.toLowerCase().split(/[/:#]/).pop()!.replace(/[.\s]/g, '');
  if (!code) return undefined;
  const chinese = CHINESE_ROLE_WORD.exec(code)?.[0] === code ? kindOfChineseRole(code) : undefined;
  if (chinese) return chinese;
  if (AUTHOR_ROLES.has(code)) return 'author';
  if (EDITOR_ROLES.has(code)) return 'editor';
  if (code === 'b09' || /^serieseditors?$/.test(code)) return 'seriesEditor';
  if (PUBLISHER_ROLES.has(code)) return 'publisher';
  return 'other';
}

const KIND_RANK: Record<CreditKind, number> = { author: 0, editor: 1, seriesEditor: 2, other: 3, publisher: 4 };

function strongestKind(roles: readonly string[]): CreditKind | undefined {
  const kinds = roles.map(kindOfRole).filter((k): k is CreditKind => !!k);
  return kinds.sort((a, b) => KIND_RANK[a] - KIND_RANK[b])[0];
}

/** Words that make a name an organization wherever they stand. */
const ORGANIZATION_WORD =
  /\b(?:inc|llc|l\.l\.c|ltd|limited|pt[ey]|corp|corporation|company|plc|gmbh|publish\w*|publications?|media|group|ministr\w*|foundation|society|university|college|estate|editions?|verlag|association|council|institute|studios?|entertainment|holdings|enterprises|international|committee|department)\b/i;
/** Words that do so only when no initial or first name says otherwise (`Ann B. House`). */
const ORGANIZATION_OR_SURNAME = /\b(?:books?|press|house|bible|bibles|church|trust|co)\b/i;

const CHINESE_ORGANIZATION = /(?:出版社|出版公司|出版集[团團]|有限公司|[书書]局|印[书書][馆館]|研究所|[编編][辑輯]部|[编編]委[会會])$/;
/** Legal forms, which only some statements of a Chinese publisher's name include. */
const CHINESE_LEGAL_FORM = /[（(]?(?:股份|[责責]任)?有限(?:[责責]任)?公司[)）]?$/;

export function isOrganizationName(name: string): boolean {
  if (CHINESE_ORGANIZATION.test(name)) return true;
  if (ORGANIZATION_WORD.test(name)) return true;
  return ORGANIZATION_OR_SURNAME.test(name) && !/^\p{Lu}[\p{L}.'’-]*\s+(?:\p{Lu}\.\s*)+\p{Lu}\p{L}+$/u.test(name);
}

/** What tools write, and lists end with, where a name should be. */
const PLACEHOLDER_NAMES = new Set([
  '', 'unknown', 'unknown author', 'author', 'author unknown', 'undefined', 'null', 'none', 'n a', 'na', 'untitled', 'et al', '未知', '作者不详',
  '作者不詳', '不详', '不詳', '未知作者', '作者未知', '作者', '著者', '暂无', '暫無',
]);
const isPlaceholderName = (name: string): boolean => PLACEHOLDER_NAMES.has((name.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(' '));

/** `Jr.`, `III`: goes with the name before it, comma or not. `JR` may as well be someone's initials. */
const GENERATION = /^(?:[JS]r\.?|II|III|IV)$/;
/** `MPH`, `PharmD`, `M. Ed.`: the letters of a degree or an order. Behind a full name, never a first name. */
const CREDENTIAL = /^(?:[Ee]sq\.?|(?:\p{Lu}\p{Ll}{0,4}\.?){2,6}|\p{Lu}[\p{Lu}-]{1,7}|(?:\p{Lu}\p{Ll}{0,3}\.\s?){2,6})$/u;
/** Particles that go with a surname (`de la Cruz`). */
const PARTICLE = /^(?:van|von|de|del|della|der|den|di|da|dos|du|la|le|st\.?|bin|ibn|al|el|ter|ten|zu|y)$/;
const INITIAL = /^\p{Lu}\.?$/u;
/** A capitalized word: a name, or the first half of one (`al-Marshi`, `O'Doe`). */
const NAME_WORD = /^["“'‘]?(?:\p{Ll}{1,3}['’‑-])?[\p{Lu}\p{Lo}][\p{L}\p{M}'’‑–-]*\.?["”'’]?$/u;
/** All capitals may as well be a degree, or initials. */
const isMixedCase = (word: string): boolean => NAME_WORD.test(word) && /\p{Ll}$/u.test(word);

/** Words for what somebody other than the author did for a book. */
const SIDE_CREDIT = 'translat|illustrat|narrat|foreword|afterword|preface|introduc|cover|jacket|design|photograph';
const CREDIT_WORD = new RegExp(`^(?:by|(?:author|writer|edit|compil|contribut|${SIDE_CREDIT})\\w*)\\.?$`, 'i');
/** `Translated from the German by …`, `Cover design by …`, `Foreword: …`: says what somebody did, before saying who. */
const SIDE_CREDIT_TEXT = new RegExp(`^(?:(?:and|with|an?|the|new|\\p{L}+ish)\\s+)*(?:${SIDE_CREDIT})[^,;:]*(?:\\sby\\s|:)`, 'iu');
/** The other word that people are not called and that opens many a line: `The Harbor Coalition`. */
const NOT_A_NAME = /^the$/i;

/** The words of a name; a period ends one (`C.S. Doe` has three). */
const nameWords = (name: string): string[] => name.match(/[^\s.]+\.?/g) ?? [];

/**
 * Someone's name written out, for certain: two to five words, each of them
 * capitalized, an initial or a particle, and none that names a thing.
 */
function isFullName(name: string): boolean {
  const words = nameWords(name);
  const own = words.filter((w) => !PARTICLE.test(w));
  return (
    own.length > 1 &&
    own.length <= 5 &&
    own.every((w) => NAME_WORD.test(w) && !CREDIT_WORD.test(w) && !NOT_A_NAME.test(w)) &&
    // Letter-spaced display type (`A D A  M A R S H`) has no words to check.
    own.some((w) => !INITIAL.test(w)) &&
    !isOrganizationName(name)
  );
}

/** `Doe, Jane Q.(, Jr.)`, read as a library catalog's entry: surname first. */
export function readingOrder(entry: string): string | undefined {
  const parts = entry.split(/\s*,\s*/);
  const suffix = parts.slice(1).find((part) => GENERATION.test(part));
  const [family, given, ...rest] = parts.filter((part) => part !== suffix);
  if (!given || rest.length > 0) return undefined;
  if (CREDENTIAL.test(given) && !nameWords(given).every((w) => INITIAL.test(w))) return undefined;
  const name = `${given} ${family}${suffix ? ` ${suffix}` : ''}`;
  return isFullName(name) ? name : undefined;
}

/**
 * {@link readingOrder}, where the text itself shows that it is such an entry:
 * one surname, and a single first name or initials. Two words behind the
 * comma may be another person (`Homer, John Roe`), and two before it make a
 * full name of their own (`Núñez Arroyo, Carla`).
 */
function fromSortForm(text: string): string | undefined {
  const [family, ...others] = text.split(/\s*,\s*/);
  const surname = family.split(' ').filter((w) => !PARTICLE.test(w) && !GENERATION.test(w));
  const isJunior = GENERATION.test(others[0] ?? '') || family.split(' ').some((w) => GENERATION.test(w));
  const [first = '', ...more] = nameWords(others.find((part) => !GENERATION.test(part)) ?? '');
  const isEntry =
    !isPlaceholderName(first) &&
    surname.length === 1 &&
    isMixedCase(surname[0]) &&
    (INITIAL.test(first) || isMixedCase(first)) &&
    more.every((w) => INITIAL.test(w) || PARTICLE.test(w) || (isJunior && isMixedCase(w)));
  return isEntry ? readingOrder(text) : undefined;
}

/** The parts of a comma list, each suffix and degree kept with the name before it. */
function commaParts(text: string): string[] {
  const parts: string[] = [];
  for (const part of text.split(/\s*,\s*/)) {
    const previous = parts[parts.length - 1];
    if (previous !== undefined && GENERATION.test(part)) parts[parts.length - 1] = `${previous} ${part}`;
    else if (previous !== undefined && CREDENTIAL.test(part)) parts[parts.length - 1] = `${previous}, ${part}`;
    else parts.push(part);
  }
  return parts;
}

const isPerson = (text: string): boolean => isFullName(text.split(', ')[0]);

/** People some text names, and the role it gives them. */
interface NamedPeople {
  names: string[];
  kind?: CreditKind;
  /** Turned around from `Doe, Jane`. */
  inverted: boolean;
}

const LEADING_ROLE = /^(?:(written|edited)\s+)?by\s+/i;
/** `, eds.`, ` (Editor)`. "Ed" is a role only with its period or its plural: it is short for Edward too. */
const TRAILING_ROLE =
  /\s?(?:,\s?|[([]\s?)((?:(?:general|gen\.?|series|volume|managing)\s)?(?:authors?|editors?|eds\.?|ed\.|compilers?|translators?|illustrators?|narrators?|contributors?|foreword|introduction))\s?[)\]]?\.?$/i;

/** One person, or several that a conjunction or a plural role joins; `undefined` when the text leaves doubt who it names. */
function readNames(text: string): NamedPeople | undefined {
  const lead = LEADING_ROLE.exec(text);
  const tail = TRAILING_ROLE.exec(text);
  const role = tail?.[1].replace(/^(?:general|gen\.?|volume|managing)\s/i, '') ?? (/^edited/i.test(text) ? 'editor' : lead?.[0] && 'author');
  const isPlural = !!tail && /s\.?$/i.test(tail[1]);
  const joined = text.slice(lead?.[0].length ?? 0, tail?.index).split(/,?\s(?:and|&|with)\s/i);

  const entries = isPlural && joined.length === 1 ? [] : joined.map(fromSortForm);
  const inverted = entries.length > 0 && entries.every(Boolean);
  const names = inverted ? (entries as string[]) : joined.flatMap(commaParts);
  // Commas alone do not list people: a title, an employer or a place may follow one.
  if (!names.every(isPerson) || (names.length > 1 && joined.length === 1 && !isPlural)) return undefined;
  // `Jane Doe and John Roe, editor`: are both of them, or only the last?
  if (tail && isPlural !== names.length > 1) return undefined;
  return { names, kind: role ? kindOfRole(role) : undefined, inverted };
}

/** `text` without the full stop that ends it. An initial, `Jr.`, `ed.` and a degree with periods of its own keep theirs. */
export function withoutFullStop(text: string): string {
  const last = text.slice(text.lastIndexOf(',') + 1).trim();
  const isAbbreviated =
    /(?:^|[\s.(])(?:[JS]r|ed|esq)\.$/i.test(last) ||
    (/\..*\.$/.test(last) && CREDENTIAL.test(last)) ||
    // Italian for "several authors".
    /^AA\. ?VV\.$/.test(last);
  return isAbbreviated ? text : text.replace(/(\p{L}{2})\.$/u, '$1');
}

/** A creator line longer than this is no list of names. */
const MAX_LINE_LENGTH = 300;

/** Everyone `text` names, in groups by role, or `undefined` when any of it can be read in more than one way. */
function readPeople(text: string): NamedPeople[] | undefined {
  if (text.length > MAX_LINE_LENGTH) return undefined;
  const single = undoubleName(text);
  if (single) return [{ names: [single], inverted: false }];
  const groups = withoutFullStop(text)
    .split(/\s?[;/]\s?/)
    .filter(Boolean)
    .map(readNames);
  return groups.length > 0 && groups.every((group): group is NamedPeople => !!group) ? groups : undefined;
}

/** `[美]`, `（清）`, `【英】`: where, or under which dynasty, the person behind it lived. */
const CHINESE_ORIGIN = /^[([（［【〔]\s*\p{Script=Han}{1,6}\s*[)\]）］】〕]\s*/u;
const CHINESE_LABEL = new RegExp(`^(?:${CHINESE_ROLES})\\s*[:：]\\s*`, 'u');
const CHINESE_LABEL_START = new RegExp(`\\s+(?=(?:${CHINESE_ROLES})\\s*[:：])`, 'gu');
/** `(作者)`, ` 著`, `著`. The bracket or the space makes sure of a word that could end a name too. */
const CHINESE_TAIL = new RegExp(`(\\s*[(（[［【]\\s*|\\s+|)(${CHINESE_ROLES})\\s*[)）\\]］】]?$`, 'u');
/** Between people; not inside a bracket, which may hold a name's original spelling. */
const CHINESE_SEPARATOR = /\s*(?:[、，,；;/|]|\s[&＆]\s)\s*(?![^（(]*[）)])/u;
/** A space ends a credit once the role is said: `曹雪芹 著 高鹗 续`. */
const CHINESE_CREDIT_END = new RegExp(`(\\p{Script=Han}(?:\\s?(?:${CHINESE_ROLES})))\\s+(?=[\\p{L}[(（［【〔])`, 'gu');
/** Surnames of two characters, which a comma may part from the given name (`欧阳, 修`). */
const COMPOUND_SURNAME = /^(?:欧阳|歐陽|司马|司馬|诸葛|諸葛|上官|东方|東方|皇甫|尉迟|尉遲|公孙|公孫|慕容|令狐|夏侯|司徒|长孙|長孫|宇文|端木)$/;

/**
 * The people of a Chinese credit line, each with the role written beside the
 * name; a name without one shares the next role (`曹雪芹、高鹗 著`).
 * `undefined` when the line is not Chinese or a part of it may not be a name.
 */
function readChinesePeople(text: string): NamedPeople[] | undefined {
  if (text.length > MAX_LINE_LENGTH || !HAN_LETTER.test(text)) return undefined;
  const sorted = /^(\p{Script=Han}{1,2})\s*[,，]\s*(\p{Script=Han}{1,2})$/u.exec(text);
  if (sorted && (sorted[1].length === 1 || COMPOUND_SURNAME.test(sorted[1]))) {
    return [{ names: [sorted[1] + sorted[2]], inverted: false }];
  }
  const parts = text.replace(CHINESE_CREDIT_END, '$1；').replace(CHINESE_LABEL_START, '；').split(CHINESE_SEPARATOR).filter(Boolean);
  const groups: NamedPeople[] = [];
  let waiting: NamedPeople[] = [];
  // `译者：甲、乙`: names behind a labelled one share its label.
  let labelled: CreditKind | undefined;
  const settle = (kind: CreditKind) => {
    for (const group of waiting) group.kind = kind;
    waiting = [];
  };
  for (const part of parts) {
    // `余华/著`: a role on its own belongs to the name before it.
    if (CHINESE_ROLE_WORD.exec(part)?.[0] === part) {
      if (waiting.length === 0) return undefined;
      settle(kindOfChineseRole(part));
      continue;
    }
    const label = CHINESE_LABEL.exec(part)?.[0] ?? '';
    let name = part.slice(label.length).replace(CHINESE_ORIGIN, '');
    const tail = CHINESE_TAIL.exec(name);
    let role = label.replace(/[\s:：]/g, '');
    if (tail && tail.index > 0) {
      const rest = name.slice(0, tail.index);
      // `李嘉译` alone may be a person called so; `余华著` is not.
      const isName = !tail[1] && ([...rest].length < 2 || (parts.length === 1 && [...rest].length === 2 && !/[著者]$|../u.test(tail[2])));
      if (!isName) {
        name = rest;
        role ||= tail[2];
      }
    }
    if (!name || (!role && !HAN_LETTER.test(name)) || /[:：《》]/.test(name)) return undefined;
    const group: NamedPeople = { names: [name.trim()], inverted: false };
    groups.push(group);
    waiting.push(group);
    if (label) labelled = kindOfChineseRole(role);
    if (role) settle(kindOfChineseRole(role));
    else if (labelled) settle(labelled);
  }
  return groups.length > 0 ? groups : undefined;
}

/**
 * A name exported together with its own sort form and no separator:
 * `Jane DoeDoe, Jane`. Returns the reading form, or `undefined`.
 */
function undoubleName(text: string): string | undefined {
  const comma = text.lastIndexOf(',');
  if (comma < 0) return undefined;
  const given = text.slice(comma + 1).trim();
  const left = text.slice(0, comma);
  if (!given || !left.startsWith(`${given} `)) return undefined;
  const surnames = left.slice(given.length + 1);
  const half = surnames.length / 2;
  return Number.isInteger(half) && surnames.slice(0, half) === surnames.slice(half)
    ? `${given} ${surnames.slice(0, half)}`
    : undefined;
}

/** A name's words for comparison, without the degrees behind it. CJK names are one word. */
function identityWords(name: string): string[] {
  const [head, ...rest] = name.split(/\s*,\s*/);
  const kept = nameWords(head).length > 1 ? rest.filter((part) => !CREDENTIAL.test(part)) : rest;
  const words = foldedWords([head, ...kept].join(' ').slice(0, MAX_LINE_LENGTH));
  return CJK.test(name) ? [words.join('')] : words;
}

/**
 * Do two texts name the same person: with the words in any order, and with
 * some left out or cut down to an initial in one of them? Only a generation
 * (`Jr.`) tells two people apart who otherwise share a name.
 */
export function isSamePerson(one: string, other: string): boolean {
  const [short, spare] = [identityWords(one), identityWords(other)].sort((a, b) => a.length - b.length);
  const take = (matches: (word: string) => boolean): boolean => {
    const at = spare.findIndex(matches);
    if (at >= 0) spare.splice(at, 1);
    return at >= 0;
  };
  const unlike = short.filter((word) => !take((w) => w === word));
  return (
    short.length - unlike.length >= Math.min(2, short.length) &&
    unlike.every((word) => take((w) => w[0] === word[0] && (w.length === 1 || word.length === 1))) &&
    !spare.some((word) => /^(?:jr|sr|ii|iii|iv)$/.test(word))
  );
}

/** Drop repeats of a person, keeping the first spelling and the strongest role. */
function dedupePeople(people: readonly Person[]): Person[] {
  const unique: Person[] = [];
  for (const person of people) {
    const seen = unique.find((other) => isSamePerson(other.name, person.name));
    if (!seen) unique.push({ ...person });
    else if (KIND_RANK[person.kind] < KIND_RANK[seen.kind]) seen.kind = person.kind;
  }
  return unique;
}

/** Longest list spelled out; beyond it the first few stand for the rest. */
const MAX_LISTED = 6;
const LISTED_WHEN_CUT = 3;

/** `A`, `A and B`, `A, B, and C`; CJK names keep their own separator, names with commas or an `and` of their own get `;`. */
export function joinNames(names: readonly string[]): string {
  if (names.length > MAX_LISTED && names.every((n) => HAN_LETTER.test(n))) return `${names.slice(0, LISTED_WHEN_CUT).join('、')}等`;
  const listed = names.length > MAX_LISTED ? [...names.slice(0, LISTED_WHEN_CUT), 'et al.'] : names;
  if (listed.length > 1 && listed.some((n) => /, | and | & /.test(n))) return listed.join('; ');
  if (listed.length > 1 && listed.every((n) => CJK.test(n))) return listed.join('、');
  if (listed !== names) return listed.join(', ');
  if (names.length <= 2) return names.join(' and ');
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
}

/** The people `text` names in reading order, for text that may name nobody: a line of a page, say. */
export function listedNames(text: string): string[] | undefined {
  const groups = readPeople(text);
  return groups?.every(({ kind, inverted }) => !inverted && kind !== 'other') ? groups.flatMap((g) => g.names) : undefined;
}

const companyKey = (name: string): string =>
  plainText(name)
    .replace(CHINESE_LEGAL_FORM, '')
    .toLowerCase()
    .replace(/\b(?:the|inc|llc|ltd|co|company|corp|publish\w*|publications?|press|books?|group|house|media)\b\.?/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** Is this creator the package's publisher or imprint? `Lantern House` is `Lantern House, Inc.`, but `Homer` not `Homer Press`. */
export function isPublisherOf(name: string, metadata: PackageMetadata): boolean {
  const key = isOrganizationName(name) ? companyKey : (text: string) => foldedWords(text).join(' ');
  return !!key(name) && metadata.publishers.some((p) => p.split('/').some((part) => key(part) === key(name)));
}

/** A person to show, and what the package credits them with. */
interface Person {
  name: string;
  kind: CreditKind;
}

/** People a `file-as` lists when the creator element names only the first of them. */
function peopleOfSortList(credit: PackageCredit): string[] {
  if (!credit.fileAs || !/[;&]/.test(credit.fileAs)) return [];
  const listed = readPeople(plainText(credit.fileAs))?.flatMap((group) => group.names) ?? [];
  return listed.some((name) => isSamePerson(name, plainText(credit.name))) ? listed : [];
}

/**
 * The people one creator element names. What it leaves open is shown as
 * declared if it is the first; a later one is then left out, unless it has a
 * role and holds nothing but a name.
 */
function peopleOf(credit: PackageCredit, before: readonly Person[]): Person[] {
  const text = plainText(credit.name);
  if (isPlaceholderName(text)) return [];
  const declared = strongestKind(credit.roles);
  // Behind an author, a creator without a role may just as well be the
  // translator, a genre or a program, and say so in any language — unless the
  // name itself says it wrote the book (`高鹗 著`).
  const chinese = readChinesePeople(text);
  if (!declared && before.some(({ kind }) => kind !== 'other') && !chinese?.every(({ kind }) => kind === 'author')) return [];
  // `王大山 译` with nobody else credited: the role says more than the name alone.
  if (!declared && before.length === 0 && chinese?.every(({ kind }) => kind === 'other')) return [{ name: text, kind: 'other' }];
  const groups = chinese ?? readPeople(text);
  if (groups) {
    // A role in the text narrows a missing or `aut` role, which exporters
    // stamp on every creator; it never promotes a declared translator.
    const kindOf = (stated: CreditKind | undefined) => (declared && declared !== 'author' ? declared : (stated ?? declared ?? 'author'));
    const people = groups.flatMap(({ names, kind }) => names.map((name) => ({ name, kind: kindOf(kind) })));
    return [...people, ...peopleOfSortList(credit).map((name) => ({ name, kind: kindOf(undefined) }))];
  }
  if (before.length === 0) return [{ name: text, kind: declared ?? (SIDE_CREDIT_TEXT.test(text) ? 'other' : 'author') }];
  const isName = text.length <= MAX_LINE_LENGTH && !/[:()[\]\d]/.test(text) && !nameWords(text).some((w) => CREDIT_WORD.test(w));
  return declared && isName ? [{ name: text, kind: declared }] : [];
}

export interface PrincipalAuthor {
  /** The people to show, joined for display; `undefined` when the package names nobody. */
  author?: string;
  /**
   * What the package does credit when `author` is missing: its publisher or
   * imprint. Shown only when the book's own pages name no person either.
   */
  publisher?: string;
  /** A role code says outright who wrote the book, so no other evidence can say better. */
  stated: boolean;
}

/** Creators looked at in one package: past this nobody is reading the list. */
const MAX_CREATORS = 100;

/**
 * The people a reader would call the author(s): authors when there are any,
 * else editors, else series editors, else whoever is credited at all.
 * Foreword writers, translators, illustrators and contributors are never
 * listed beside an author or editor.
 */
export function principalAuthor(metadata: PackageMetadata): PrincipalAuthor {
  const { credits } = metadata;
  const creators = credits
    .filter((credit) => credit.element === 'creator')
    .map((credit, i) => ({ credit, i }))
    .sort((a, b) => (a.credit.seq ?? Infinity) - (b.credit.seq ?? Infinity) || a.i - b.i)
    .map(({ credit }) => credit);

  const people: Person[] = [];
  let publisher: string | undefined;
  for (const credit of creators.slice(0, MAX_CREATORS)) {
    for (const person of peopleOf(credit, people)) {
      // An author may publish the book, as long as nobody is credited before.
      const isAuthor = people.length === 0 && isFullName(person.name);
      if (person.kind === 'publisher' || (!isAuthor && isPublisherOf(person.name, metadata))) publisher ??= person.name;
      else people.push(person);
    }
  }
  if (people.length === 0) {
    const authors = credits.filter((credit) => credit.element === 'contributor' && strongestKind(credit.roles) === 'author');
    for (const credit of authors.slice(0, MAX_CREATORS)) people.push(...peopleOf(credit, people));
  }

  const unique = dedupePeople(people);
  const best = Math.min(...unique.map((p) => KIND_RANK[p.kind]));
  const names = unique.filter((p) => KIND_RANK[p.kind] === best).map((p) => p.name);
  return {
    author: names.length > 0 ? joinNames(names) : undefined,
    publisher,
    stated: names.length > 0 && credits.some((credit) => strongestKind(credit.roles) === 'author'),
  };
}

// ── Titles ──────────────────────────────────────────────────────────────────

const OPENERS = '([（［【《〔「『';
const CLOSERS = ')]）］】》〕」』';

/** Position of the first bracket never closed, or of the first closer never opened; -1 when balanced. */
function unbalancedAt(text: string): number {
  const open: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (OPENERS.includes(text[i])) open.push(i);
    else if (CLOSERS.includes(text[i])) {
      if (open.length === 0) return i;
      open.pop();
    }
  }
  return open[0] ?? -1;
}

/** `Name (Series Flight` — cut off inside a parenthesis, or explicitly elided. */
function isTruncatedTitle(title: string): boolean {
  const at = unbalancedAt(title);
  return (at > 0 && OPENERS.includes(title[at])) || /(?:…|\.\.\.)$/.test(title.trim());
}

const FORMAT_WORDS = '(?:e-?book|e-?pub|kindle)(?:\\s+(?:edition|version|format))?';
/** `, eBook`, `(Kindle Edition)`, ` - ePub edition` — describes the file, not the book. */
const FORMAT_SUFFIX = new RegExp(`(?:\\s*[,;:–—]\\s*${FORMAT_WORDS}|\\s+-\\s+${FORMAT_WORDS}|\\s*[([]\\s*${FORMAT_WORDS}\\s*[)\\]])$`, 'i');

/** Where a Chinese e-book file came from, in brackets: a site, an edition of the file, a review score. Never a volume or a translator. */
const FILE_NOTE = new RegExp(
  '\\s*[(\\[（［【]\\s*(?:' +
    '(?:www\\.)?[a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.(?:com|org|net|cn|cc|me|info|xyz|sk)|z-?library|(?:simplified |traditional )?chinese edition|' +
    '(?:豆瓣|亚马逊|亞馬遜|当当|京东)[^()\\[\\]（）［］【】]*|[^()\\[\\]（）［］【】]{0,8}(?:畅销书?|暢銷書?|推荐|推薦|必读|必讀)|(?:精校|全本精校|精排|电子|電子|完整|全本)版?|(?:精校|精排)[^()\\[\\]（）［］【】]{0,6}|电子书|電子書|e-?pub|mobi|azw3|txt' +
    ')\\s*[)\\]）］】]\\s*',
  'giu',
);

/** A note that says which volume this is names the book too, whatever else it says (`精校版下册`). */
const VOLUME_IN_NOTE = /[上中下]\s*(?:[册冊卷篇部]|[)\]）］】])|[第卷]\s*[0-9〇零一二两兩三四五六七八九十百]+/u;

/** {@link cleanTitle} for what only Chinese files carry. */
function cleanChineseTitle(raw: string): string {
  const title = raw
    .replace(/\.txt$/i, '')
    .replace(FILE_NOTE, (note) => (VOLUME_IN_NOTE.test(note) ? note : ' '))
    .trim();
  // `《三体》` names the book; `《三体》中的物理学` is about it.
  const quoted = /^《([^《》]+)》$/.exec(title)?.[1].trim();
  return quoted || title || raw;
}

/** Tidy one title without changing what it says. */
export function cleanTitle(raw: string, language?: string): string {
  let title = plainText(raw).replace(/\.(?:epub|mobi|azw3|pdf)$/i, '');
  if (HAN_LETTER.test(title)) title = cleanChineseTitle(title);
  // French typography puts a space before the colon; elsewhere it is an artifact.
  if (!/^fr/i.test(language ?? '')) title = title.replace(/\s+:(?=\s|$)/g, ':');
  title = title.replace(/\s+([,;])/g, '$1').replace(FORMAT_SUFFIX, '');

  const at = unbalancedAt(title);
  if (at > 0) {
    // An unclosed parenthesis at the end is the remains of a cut-off series
    // or edition note; a stray closer is just a stray character.
    title = OPENERS.includes(title[at]) ? title.slice(0, at) : title.slice(0, at) + title.slice(at + 1);
  }
  title = trimEnd(title, ' ,:;/–—-，：；、');

  const inverted = /^([^,:]+), (The|An?)$/.exec(title);
  if (inverted) title = `${inverted[2]} ${inverted[1]}`;
  return title || plainText(raw);
}

/** `title-type`s that name something other than the book's main title. */
const SECONDARY_TITLE = /^(?:subtitle|short|collection|edition|expanded|extended|series)$/;

/** The declared title a reader would call the book by, exactly as the package writes it. */
function mainTitle(metadata: PackageMetadata): string | undefined {
  const rank = (t: PackageTitle) =>
    t.type === 'main' || t.type === '01' ? 0 : t.type && SECONDARY_TITLE.test(t.type) ? 2 : 1;
  return metadata.titles
    .map((t, i) => ({ t, i }))
    .sort((a, b) => rank(a.t) - rank(b.t) || (a.t.seq ?? Infinity) - (b.t.seq ?? Infinity) || a.i - b.i)[0]?.t.text;
}

/** Words that name a series rather than a volume when a title ends in them. */
const SERIES_WORD = /\b(?:chronicles|saga|series|trilogy|cycle|collection|quartet|duology|tetralogy)$/i;

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Does the package itself show that `title` is the name of a series, not of this volume? */
function isSeriesName(title: string, metadata: PackageMetadata): boolean {
  if (wordCount(title) > 5 || title.length > 100) return false;
  if (SERIES_WORD.test(title)) return true;
  const same = (s: string) => plainText(s).toLowerCase() === title.toLowerCase();
  if (metadata.series.some(same)) return true;
  const series = new RegExp(`\\b${escapeRegExp(title)}\\s+(?:trilogy|series|saga|cycle|chronicles|quartet|universe)\\b`, 'i');
  return series.test(plainText(metadata.description ?? ''));
}

export interface DisplayTitle {
  /** The main title as the package writes it; a file name still has its extension. */
  declared?: string;
  /** The cleaned main title; `undefined` when the package declares none. */
  title?: string;
  /**
   * The declared title is evidently incomplete (cut off, or only the series
   * name): the NCX's own `docTitle` may complete it — see {@link completeTitle}.
   */
  incomplete: boolean;
}

/**
 * `余华 - 活着`, `活着_余华`, `《活着》作者：余华`: a Chinese file name used as the
 * title. Only a name the package itself credits is taken off, so that
 * `鲁迅传` and `鲁迅 - 胡适` (two names, one of them the title) stay whole.
 */
function withoutAuthor(title: string, metadata: PackageMetadata): string {
  if (!HAN_LETTER.test(title)) return title;
  for (const credit of metadata.credits.slice(0, MAX_CREATORS)) {
    if (credit.element !== 'creator') continue;
    for (const { names } of readChinesePeople(plainText(credit.name)) ?? []) {
      const name = escapeRegExp(names[0]);
      const byline = `(?:作者\\s*[:：]?\\s*)?${name}(?:\\s*著)?`;
      const rest =
        new RegExp(`^${byline}\\s*(?:[_－–—-]+\\s*|[:：]\\s*(?=《))(\\S.*)$`, 'u').exec(title)?.[1] ??
        new RegExp(`^${byline}\\s*(《[^《》]+》)$`, 'u').exec(title)?.[1] ??
        new RegExp(`^(.*[^\\s_－–—-])\\s*[_－–—-]+\\s*${byline}$`, 'u').exec(title)?.[1] ??
        new RegExp(`^(.*\\S)\\s*[(（［【[]\\s*${byline}\\s*[)）］】\\]]$`, 'u').exec(title)?.[1] ??
        new RegExp(`^(《[^《》]+》)\\s*${byline}$`, 'u').exec(title)?.[1] ??
        new RegExp(`^(.*\\S)\\s*作者\\s*[:：]\\s*${name}$`, 'u').exec(title)?.[1];
      if (rest) return cleanTitle(rest, metadata.language);
    }
  }
  return title;
}

export function displayTitle(metadata: PackageMetadata): DisplayTitle {
  const declared = mainTitle(metadata);
  if (!declared) return { incomplete: false };
  const title = withoutAuthor(cleanTitle(declared, metadata.language), metadata);
  return { declared, title, incomplete: isTruncatedTitle(plainText(declared)) || isSeriesName(title, metadata) };
}

/**
 * Complete an incomplete declared title from another statement of it in the
 * same package (the NCX `docTitle`, a cover's alt text): only a longer string
 * that starts with the declared one and is itself well-formed counts, so an
 * unrelated or equally broken statement changes nothing.
 */
export function completeTitle(metadata: PackageMetadata, alternative: string | undefined): string | undefined {
  const declared = mainTitle(metadata);
  if (!declared || !alternative) return undefined;
  const longer = plainText(alternative);
  if (isTruncatedTitle(longer)) return undefined;
  const fold = (s: string) => s.toLowerCase().replace(/[’‘]/g, "'");
  const start = plainText(declared);
  if (!fold(longer).startsWith(fold(start))) return undefined;
  const rest = longer.slice(start.length);
  if (isTruncatedTitle(start)) return rest ? cleanTitle(longer, metadata.language) : undefined;
  if (HAN_LETTER.test(start)) {
    // Chinese sets the subtitle behind a fullwidth colon or a dash without spaces, and two characters make one.
    const chinese = /^\s*(?:[:：]|[–—-]+)\s*(\S.+)$/.exec(rest)?.[1];
    return chinese ? cleanTitle(`${start}：${chinese}`, metadata.language) : undefined;
  }
  const subtitle = /^\s*(?::|\s[–—-]\s)\s*(\S.{2,})$/.exec(rest)?.[1];
  return subtitle ? cleanTitle(`${start}: ${subtitle}`, metadata.language) : undefined;
}

/** The NCX's `docTitle` text, read without parsing the whole (often large) document. */
export function ncxDocTitle(ncx: string): string | undefined {
  const start = /<(?:\w+:)?docTitle\b[^<>]*>/i.exec(ncx);
  if (!start) return undefined;
  const rest = ncx.slice(start.index + start[0].length);
  const end = rest.search(/<\/(?:\w+:)?docTitle>/i);
  return end > 0 ? plainText(rest.slice(0, end)) || undefined : undefined;
}

// ── Language ────────────────────────────────────────────────────────────────

/** Most frequent function words, which any running text is full of. */
const FUNCTION_WORDS: Record<string, string> = {
  en: 'the and of to in that is was he for it with as his on be at by had not are but from or have an they which you were her she this their',
  fr: 'le la les de des du et un une est que qui dans pour pas sur il elle ne ce se au aux avec sont par mais nous vous plus était',
  de: 'der die das und ist nicht ein eine zu den dem mit von sich auf für im des auch er sie es ich wir dass war als wie aber nur',
  es: 'el la los las de que y en un una es por con para no se del al lo su como más pero sus le ya porque cuando muy sin',
  it: 'il lo la gli le di che e un una è per con non si del della dei nel alla sono come più ma anche ha suo questo',
  pt: 'o os a as de que e em um uma é por com para não se do da dos das no na ao como mais mas foi sua seu ele',
  nl: 'de het een en van ik te dat die in is niet zijn op aan met als voor er maar om hij ze wat bij ook naar was',
  sv: 'och att det som en på är av för med den till inte har de om ett han var jag men sig från så vi kan när',
  da: 'og at det som en på er af for med den til ikke har de om et han var jeg men sig fra så vi kan når',
  no: 'og at det som en på er av for med den til ikke har de om et han var jeg men seg fra så vi kan når',
  pl: 'i w nie na się z że do to jest jak o co za od po ale tak jego był tym dla przez już może tylko czy',
};

const HAN = /\p{Script=Han}/gu;

/** Scripts that name a language by themselves, checked in this order. */
const SCRIPTS: [string, RegExp][] = [
  ['ja', /[\p{Script=Hiragana}\p{Script=Katakana}]/gu],
  ['ko', /\p{Script=Hangul}/gu],
  ['zh', HAN],
  ['ru', /\p{Script=Cyrillic}/gu],
  ['ar', /\p{Script=Arabic}/gu],
  ['hi', /\p{Script=Devanagari}/gu],
];

export interface DetectedLanguage {
  language: string;
  /** Share of the sample written in it, against the share of `other` (0 to 1). */
  scoreOf(other: string): number | undefined;
}

/**
 * The language a sample of running text is written in, or `undefined` when
 * the sample is too short or mixed to be sure.
 */
export function detectLanguage(sample: string): DetectedLanguage | undefined {
  const letters = sample.match(/\p{L}/gu)?.length ?? 0;
  if (letters < 400) return undefined;
  const words = sample.toLowerCase().match(/\p{L}+/gu) ?? [];
  const scores = Object.entries(FUNCTION_WORDS).map(([language, list]) => {
    const known = new Set(list.split(' '));
    return { language, share: words.filter((w) => known.has(w)).length / words.length };
  });
  const scoreOf = (other: string) => scores.find((s) => s.language === other)?.share;

  const shareOf = (script: RegExp) => (sample.match(script)?.length ?? 0) / letters;
  for (const [language, script] of SCRIPTS) {
    // Kana make up about half of Japanese text; kanji are the rest.
    const kana = language === 'ja' ? shareOf(script) : 0;
    const share = language === 'ja' ? kana + shareOf(HAN) : shareOf(script);
    // Most of the text, or it is a book about the script, not one written in it.
    if (language === 'ja' ? kana > 0.2 && share > 0.5 : share > 0.6) {
      return { language, scoreOf: (other) => (other === language ? share : other in FUNCTION_WORDS ? scoreOf(other)! * (1 - share) : undefined) };
    }
  }
  if (words.length < 150) return undefined;
  const [best, next] = [...scores].sort((a, b) => b.share - a.share);
  if (best.share < 0.2 || best.share < next.share * 1.4) return undefined;
  return { language: best.language, scoreOf };
}
