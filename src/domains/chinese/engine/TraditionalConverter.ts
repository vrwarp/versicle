/**
 * TraditionalConverter — the simplified→traditional display pass.
 *
 * In-place `nodeValue` mutation with an `_originalText` cache on the text
 * node for clean restore — DOM structure (and therefore every computed CFI)
 * is never touched.
 *
 * CH-7 guard: the conversion is applied ONLY when it preserves
 * the code-unit length. OpenCC cn→tw is single-char (length-preserving) by
 * configuration, but a violation would silently corrupt CFI/Range offsets
 * computed against the displayed text — so a mismatch skips the node and
 * records a diagnostics event instead of mutating.
 */
import { RingRecorder } from '@kernel/diagnostics/ringRecorder';
import { createLogger } from '@lib/logger';
import { withLookbehind } from '@lib/lookbehind';

const logger = createLogger('TraditionalConverter');

type OpenCCConverter = (text: string) => string;

/** cn→tw, for the display pass. */
let converter: OpenCCConverter | null = null;
/** tw→cn, for normalizing the pinyin source to Simplified (see below). */
let simplifier: OpenCCConverter | null = null;

/** Diagnostics ring for CH-7 guard violations (namespaced buffer pattern). */
export const traditionalGuardRecorder = new RingRecorder<'chinese'>({ capacity: 100 });

/** Lazily load opencc-js and build both converters (idempotent). */
export async function ensureOpenCC(): Promise<void> {
  if (converter && simplifier) return;
  // Types: src/types/opencc-js.d.ts (the package ships none).
  const OpenCC = await import('opencc-js');
  converter = converter ?? OpenCC.Converter({ from: 'cn', to: 'tw' });
  simplifier = simplifier ?? OpenCC.Converter({ from: 'tw', to: 'cn' });
}

/**
 * Convert to Traditional. Requires {@link ensureOpenCC} to have resolved —
 * synchronous on purpose (no awaits between DOM reads/writes).
 */
export function toTraditional(text: string): string {
  return repairPhrases(text, alignCodeUnits(text, requireConverter()(text)));
}

function requireConverter(): OpenCCConverter {
  if (!converter) {
    throw new Error('OpenCC module not loaded. Call ensureOpenCC() first.');
  }
  return converter;
}

/**
 * Characters cn→tw rewrites although they are ordinary Traditional text in
 * their own right: distinct words Simplified merged (皇后, 公里, 余先生, 干涉)
 * and forms Hong Kong or looser Taiwan typesetting keeps (着, 裏, 温, 户).
 * Their presence says nothing about which script a text is written in.
 */
const SCRIPT_NEUTRAL = new Set(
  '后里余干云征于松系占台制卷升咸吁周范沈郁仆朴舍游丰佣伙冲准几凶划厘布志愿折杆杰涂症筑累致谷辟采表须饥岩朱秋弦雇挂栖沉捆奸晒' +
    '踪迹污册群强温户内恒黄决奥吴兑卧叁啓喫囱媪嫺嬀峯幺悦愠捝揾擡敚棁棱榅檐氲泄涚潙潨煴爲牀痹癡皁着睾祕税竈糉緼繮纔羣脣脱腽葱蒀蔘蔿藴蜕衆裏覈踊輼醖鉢鍼鮎麪齶' +
    // Traditional-side glyphs that are also correct Simplified in some words
    // (著名, 乾坤, 角徵羽, 慰藉).
    '著乾么於夥徵藉',
);

/**
 * Surnames that are also the Simplified merge of a commoner word (余/餘,
 * 范/範, 于/於, 郁/鬱). OpenCC's phrase table only knows famous full names,
 * so outside those the surname has to be recognised by its context: after 姓,
 * or opening a clause (or following a verb/preposition that takes a person)
 * in front of a form of address. 于 is itself a preposition, hence the
 * narrower lead-in.
 */
const TITLE =
  '(?=先生|老师|小姐|太太|女士|夫人|师傅|教授|医生|大夫|经理|队长|局长|校长|主任|警官|大人|姑娘|总(?![额数量值和体共是部统计理会])|某(?![种些个一天年日月时地处次类方刻点层])|[伯叔]|哥(?!哥)|姐(?!姐))';
const surnames = withLookbehind(() => new RegExp(
  '(?<=(?<!百)姓)[余范于郁云游]' +
    '|(?<=老)[余范](?=$|[^\\p{Script=Han}]|[说道笑问也就的和])' +
    `|(?<=^|[^\\p{Script=Han}]|[是和的跟与叫找给请见让说问被把])[余范郁]${TITLE}` +
    `|(?<=^|[^\\p{Script=Han}]|[是和跟叫找请问])于${TITLE}` +
    '|余(?=秋雨)|(?<![其业剩多残课节])余(?=华(?![人侨语文裔]))',
  'gu',
), /(?!)/gu);

/**
 * Common words OpenCC's longest-match segmentation cuts in the wrong place
 * (有面|包 for 有|面包) or has no phrase for (衣服干了): character → form.
 */
const phraseRepairs = withLookbehind<ReadonlyArray<readonly [RegExp, string]>>(() => [
  [/(?<=有)面(?=包(?![含括围裹容抄])|[条粉馆])/g, '麵'],
  [/(?<=好几)只/g, '隻'],
  [
    /(?<=(?:头发|衣服|嘴唇|眼泪|泪水|汗水|喉咙|墨迹|油漆)(?:都|也|就|快|已经|还没|还没有)?)干(?=了|透|得(?:快|很)|[，。！？；、”’]|$)/g,
    '乾',
  ],
  // The second earthly branch, not 醜.
  [/(?<=子)丑(?=寅)/g, '丑'],
], []);

/**
 * Correct what the phrase table gets wrong in context: surnames mistaken for
 * the merged word go back to the source character, {@link phraseRepairs}
 * get the form the word needs. Every repair is one code unit for one.
 */
function repairPhrases(source: string, translated: string): string {
  if (translated.length !== source.length) return translated;
  let result = translated;
  for (const [pattern, form] of phraseRepairs()) {
    for (const { index } of source.matchAll(pattern)) {
      result = result.slice(0, index) + form + result.slice(index + 1);
    }
  }
  for (const { index } of source.matchAll(surnames())) {
    result = result.slice(0, index) + source[index] + result.slice(index + 1);
  }
  return result;
}

/** Longest text prefix weighed when classifying a document's script. */
const SCRIPT_SAMPLE_LENGTH = 20_000;

interface ScriptEvidence {
  simplified: number;
  traditional: number;
}

/** Count the characters only Simplified, respectively only Traditional, text uses. */
function weighScript(text: string): ScriptEvidence {
  const evidence = { simplified: 0, traditional: 0 };
  if (!converter || !simplifier) return evidence;
  const source = Array.from(text);
  const asTraditional = Array.from(converter(text));
  const asSimplified = Array.from(simplifier(text));
  source.forEach((char, i) => {
    if (SCRIPT_NEUTRAL.has(char)) return;
    if (asTraditional.length === source.length && asTraditional[i] !== char) evidence.simplified++;
    if (asSimplified.length === source.length && asSimplified[i] !== char) evidence.traditional++;
  });
  return evidence;
}

/**
 * Per-document verdict. Taken on the first forced pass, before any node of
 * the document has been mutated, so it always describes the source text.
 */
const nativeTraditionalDocuments = new WeakMap<Document, boolean>();

function isNativeTraditionalDocument(doc: Document): boolean {
  const known = nativeTraditionalDocuments.get(doc);
  if (known !== undefined) return known;
  const text = (doc.body ?? doc.documentElement)?.textContent ?? '';
  const { simplified, traditional } = weighScript(text.slice(0, SCRIPT_SAMPLE_LENGTH));
  const verdict =
    simplified === traditional
      ? /^zh-(?:hant|tw|hk|mo)\b/i.test(doc.documentElement?.lang ?? '')
      : traditional > simplified;
  nativeTraditionalDocuments.set(doc, verdict);
  return verdict;
}

/**
 * True when the node already holds Traditional text. cn→tw is only defined
 * on Simplified input: on Traditional it corrupts words (余先生 → 餘先生,
 * 看着 → 看著). The document decides; a passage in the other script overrides
 * it only on unanimous evidence, so a stray variant glyph does not.
 */
function isNativeTraditional(textNode: CachedTextNode, text: string): boolean {
  if (textNode._nativeTraditional === undefined) {
    const native = isNativeTraditionalDocument(textNode.ownerDocument);
    const { simplified, traditional } = weighScript(text);
    textNode._nativeTraditional = native
      ? !(simplified >= 2 && traditional === 0)
      : traditional >= 2 && simplified === 0;
  }
  return textNode._nativeTraditional;
}

/**
 * Keep every UTF-16 offset of `source` valid in `converted`. Some rare
 * characters pair a BMP form with an astral one (鱇 ↔ 𩾌), one code unit
 * against two; only those characters revert to the source glyph, so one of
 * them does not cost its whole paragraph the conversion. When even the
 * code-point counts differ there is no alignment to repair and the
 * mismatched conversion is returned for the caller's length guard.
 */
function alignCodeUnits(source: string, converted: string): string {
  if (converted === source) return source;
  const from = Array.from(source);
  const to = Array.from(converted);
  if (from.length !== to.length) return converted;
  return to.map((char, i) => (char.length === from[i].length ? char : from[i])).join('');
}

/** Test seam: reset the lazy module cache. */
export function __resetOpenCCForTests(): void {
  converter = null;
  simplifier = null;
}

/** Test seam: install stub converters (CH-7 guard tests). */
export function __setOpenCCForTests(stub: OpenCCConverter, simpStub?: OpenCCConverter): void {
  converter = stub;
  if (simpStub) simplifier = simpStub;
}

/** The `_originalText` cache rides on the text node itself. */
interface CachedTextNode extends Text {
  _originalText?: string | null;
  /** Script verdict for `_originalText`; the pass re-runs on every page turn. */
  _nativeTraditional?: boolean;
  /** The text the last pass left in the node. */
  _displayedText?: string;
}

/** One conversion result, valid for exactly this converter and source string. */
interface CachedConversion {
  convert: OpenCCConverter;
  source: string;
  result: string;
}

/**
 * Per-node conversion caches, one per direction. The content pass visits every
 * text node of the chapter on each page turn, while a node's original text
 * stays the same, so OpenCC runs once per node and direction. Keyed weakly on
 * the node: an unloaded section takes its entries with it.
 */
const traditionalCache = new WeakMap<Text, CachedConversion>();
const simplifiedCache = new WeakMap<Text, CachedConversion>();

function convertNodeText(
  cache: WeakMap<Text, CachedConversion>,
  textNode: Text,
  convert: OpenCCConverter,
  source: string,
  compute: (convert: OpenCCConverter) => string,
): string {
  const cached = cache.get(textNode);
  if (cached && cached.convert === convert && cached.source === source) return cached.result;
  const result = compute(convert);
  cache.set(textNode, { convert, source, result });
  return result;
}

/**
 * The node's source text. The cache only speaks for the text the last pass
 * wrote: when the node holds anything else, the content was replaced since
 * (a script in the book, an edit), and restoring the cache would overwrite it.
 */
function sourceText(node: CachedTextNode): string {
  const current = node.nodeValue ?? '';
  if (!node._originalText || (current !== node._displayedText && current !== node._originalText)) {
    node._originalText = current;
    node._displayedText = current;
    node._nativeTraditional = undefined;
  }
  return node._originalText;
}

/**
 * Traditional and Hong Kong spellings tw→cn passes through although
 * Simplified writes them differently. pinyin-pro then reads the rare glyph on
 * its own (妳 → nǎi, 祇是 → qí shì) or misses the word (砲弹 → tán). One
 * character for one character, so readings stay aligned. 祇 keeps its own
 * reading qí in 神祇 and in names (祇园, 祇洹).
 */
const pinyinSpellings = withLookbehind<ReadonlyArray<readonly [RegExp, string]>>(() => [
  [/妳/g, '你'],
  [/砲/g, '炮'],
  [/甚(?=[么麼麽])/g, '什'],
  [/衹|(?<![神地灵靈])祇(?![园園洹陀树樹])/g, '只'],
], []);

/**
 * The Simplified pinyin source for a node. pinyin-pro's dictionary is
 * Simplified-centric, so it mis-reads Traditional glyphs wholesale (樂→lè not
 * yuè, 難→nán, 應→yīng, 間→jiàn, 乾淨's 乾→qián not gān…). Computing readings
 * on a Simplified form and rendering them above the displayed glyphs fixes
 * that for BOTH book kinds:
 *  - cn→tw books: the node's cached `_originalText` is already Simplified, and
 *    tw→cn is identity on it;
 *  - tw-native books: `_originalText` is Traditional, and tw→cn normalizes it
 *    to Simplified.
 *
 * tw→cn is 1:1 code-point aligned, as is the cn→tw display pass, so the
 * readings line up with the displayed characters. {@link alignCodeUnits} keeps
 * that invariant for characters whose forms differ in code units; a conversion
 * it cannot align falls back to the unconverted original rather than desyncing
 * the reading array from the rects.
 * Before {@link ensureOpenCC} resolves, returns the original unchanged.
 */
export function getPinyinSourceText(textNode: Text): string {
  const original = sourceText(textNode);
  if (!simplifier) return original;
  const simplified = convertNodeText(simplifiedCache, textNode, simplifier, original, (convert) => {
    let result = alignCodeUnits(original, convert(original));
    for (const [spelling, standard] of pinyinSpellings()) result = result.replace(spelling, standard);
    return result;
  });
  return simplified.length === original.length ? simplified : original;
}

/** Elements that style part of a line without ending the word around them. */
const INLINE_TAGS = new Set(['a', 'b', 'big', 'em', 'font', 'i', 'mark', 'small', 'span', 'strong', 'u']);

const isInline = (node: Node | null): boolean =>
  node !== null && node.nodeType === Node.ELEMENT_NODE && INLINE_TAGS.has((node as Element).localName);

/** Code points of context per neighbour: enough for phrase matching to settle after the cut. */
const CONTEXT_LENGTH = 12;

/** Source text of the node that continues the line before/after `textNode`, if any. */
function adjacentSource(textNode: Text, direction: 'previousSibling' | 'nextSibling'): string {
  let node: Node = textNode;
  while (!node[direction]) {
    if (!isInline(node.parentNode) || !node.parentNode) return '';
    node = node.parentNode;
  }
  let neighbour: Node | null = node[direction];
  while (isInline(neighbour) && neighbour) {
    neighbour = direction === 'nextSibling' ? neighbour.firstChild : neighbour.lastChild;
  }
  return neighbour?.nodeType === Node.TEXT_NODE ? sourceText(neighbour as Text) : '';
}

/**
 * cn→tw of a node's text, read together with the text it touches: a drop cap
 * or an emphasised character splits a word over two nodes, and 后 or 发 alone
 * converts differently than in 皇后 or 头发.
 */
function toTraditionalInContext(textNode: Text, text: string): string {
  const before = Array.from(adjacentSource(textNode, 'previousSibling')).slice(-CONTEXT_LENGTH).join('');
  const after = Array.from(adjacentSource(textNode, 'nextSibling')).slice(0, CONTEXT_LENGTH).join('');
  if (!before && !after) return toTraditional(text);
  const joined = before + text + after;
  const translated = toTraditional(joined);
  if (translated.length !== joined.length) return toTraditional(text);
  return translated.slice(before.length, before.length + text.length);
}

/**
 * Apply the display script to one text node: Traditional when
 * `forceTraditional`, otherwise the cached original — byte-for-byte
 * round-trip via `_originalText`.
 *
 * Returns the node's CURRENT text after the pass (the geometry pass runs on
 * the displayed text).
 */
export function applyDisplayScript(textNode: Text, forceTraditional: boolean): string {
  const cached = textNode as CachedTextNode;

  // 1. Cache original text for clean reversion/toggling
  const originalText = sourceText(cached);

  // 2. In-place string mutation (structure untouched)
  if (forceTraditional && !isNativeTraditional(cached, originalText)) {
    const translated = convertNodeText(traditionalCache, textNode, requireConverter(), originalText, () =>
      toTraditionalInContext(textNode, originalText),
    );
    // CH-7 guard: a length-changing conversion would desync every
    // code-unit offset computed against the displayed text. Skip + record.
    if (translated.length !== originalText.length) {
      traditionalGuardRecorder.record('chinese', 'traditional-length-mismatch', {
        originalLength: originalText.length,
        translatedLength: translated.length,
      });
      logger.warn(
        `Traditional conversion changed text length (${originalText.length} → ${translated.length}); node skipped.`,
      );
      if (textNode.nodeValue !== originalText) {
        textNode.nodeValue = originalText;
      }
      return originalText;
    }
    if (textNode.nodeValue !== translated) {
      textNode.nodeValue = translated;
    }
    cached._displayedText = translated;
    return translated;
  }

  if (textNode.nodeValue !== originalText) {
    textNode.nodeValue = originalText;
  }
  return originalText;
}
