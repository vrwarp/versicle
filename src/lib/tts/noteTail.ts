/**
 * noteTail — locates the block of footnotes/endnotes that closes a section,
 * from structure alone.
 *
 * The idea: a note block is defined by its RELATION to the text above it. Each
 * entry opens with a label ("7", "*") that the body has already used to point
 * at it. So the boundary is the cut that best separates references from the
 * notes answering them: references before it, their notes after it. That
 * survives what defeats a "run of consecutive numbered paragraphs" rule —
 * notes that span several paragraphs, quote verse, or lost their marker in
 * extraction — and it rejects what fools such a rule: a closing list of
 * numbered questions, which nothing in the body refers to.
 *
 * The cost of the two mistakes is not equal. Everything from the start on is
 * skipped by the reader aloud, so a tail reported too early drops the author's
 * text, while a tail not reported is put to the model or merely read out. When
 * the evidence is mixed, the answer here is therefore null.
 *
 * Works on stored extraction rows of any age: every signal is read from the
 * group texts and citation markers, and a missing one only weakens the case.
 */
import type { CitationMarker } from '~types/cache';
import { elementPath } from '@kernel/cfi';
import { linksWithinSection } from '../epub/structure/paths';

type NoteMarker = Pick<CitationMarker, 'markerText' | 'leading' | 'super' | 'targetHref'> & { cfi?: string };

/** What is read of a group; the CFI only serves to check where links land. */
interface NoteGroup {
    fullText: string;
    rootCfi?: string;
}

/**
 * Grouping writes ". " after every sentence, so a heading arrives as "Notes. ".
 * Taken off once here, a group ends the way it is printed.
 */
function asPrinted<T extends NoteGroup>(groups: ReadonlyArray<T>): NoteGroup[] {
    return groups.map(({ fullText, rootCfi }) => ({ fullText: fullText.replace(/\. $/, ''), rootCfi }));
}

/** How a located tail was recognized (reported to telemetry). */
type NoteTailEvidence =
    /** Entries answer references made earlier in the same section. */
    | 'paired'
    /** A "Notes" heading followed by entries counting up from 1 to the end. */
    | 'heading'
    /** Unanswered, but every closing group opens with a marker linking back. */
    | 'linked-run'
    /** A "Bibliography" heading followed by source entries to the end. */
    | 'bibliography';

export interface NoteTail {
    /** Index of the first group of the tail, its heading included. */
    start: number;
    evidence: NoteTailEvidence;
    /** How many entries of the tail answer a reference above it. */
    pairs: number;
}

/** An entry label opening a group: a captured marker, or a number still in the text. */
interface NoteHead {
    group: number;
    label: string;
    /** The label is an anchor pointing back into this document. */
    linked: boolean;
    href?: string;
}

interface NoteReference {
    group: number;
    label: string;
    linked: boolean;
    /** The group its link lands on, where the CFIs record the id. */
    target?: number;
}

/**
 * The rest of a numbered book of the Bible ("1 Cor. 3:2", "2 Kings"), told
 * from a note that begins with a person ("7 Peter Singer") by what follows.
 */
const NUMBERED_BOOK = String.raw`(?:Sam(?:uel)?|Kings|Kgs|Chr(?:on(?:icles)?)?|Cor(?:inthians)?|Thess(?:alonians)?|Tim(?:othy)?|Pet(?:er)?|John|Jn|Macc(?:abees)?|Esd(?:ras)?|Baruch)\b[.\s]*(?:[\d:(—–-]|$)`;

/**
 * Note numbers as Chinese and Japanese books print them, written plainly:
 * "①" → "(1)", "〔１〕" → "[1]", "（1）" → "(1)".
 */
function plainLabel(text: string): string {
    return text
        .replace(/[①-⑳㉑-㉟㊱-㊿⑴-⒇]/gu, c => `(${c.normalize('NFKC').replace(/\D/g, '')})`)
        .replace(/[０-９（）［］]/gu, c => c.normalize('NFKC'))
        .replace(/[〔【]/g, '[')
        .replace(/[〕】]/g, ']');
}

/**
 * A number opening a group's text: `12. Smith`, `[12] Smith`, `(12) Smith`,
 * `12 Smith`. A number followed by a colon is a verse ("3:16"), and one whose
 * period runs into more digits is a decimal or a section number ("3.5").
 */
const TEXT_LABEL_RE = new RegExp(
    String.raw`^\s*(?:\[(\d{1,4})\]|\((\d{1,4})\)|(\d{1,4})(?:\.(?!\d)|[)。、．]|\s+(?=[^\s\d])(?!${NUMBERED_BOOK})))`,
    'i',
);

/** A label and what tells it from a book of the Bible lie within this many characters. */
const MAX_LABEL_CONTEXT = 60;

/** The label a group's own text opens with, or null. */
function textLabel(fullText: string): string | null {
    const m = TEXT_LABEL_RE.exec(plainLabel(fullText.slice(0, MAX_LABEL_CONTEXT)));
    return m ? m[1] ?? m[2] ?? m[3] : null;
}

const BARE_LABEL_RE = /^[^\p{L}\p{N}]*\d{1,4}[^\p{L}\p{N}]*$/u;

/** "参考", "引用"… + "文献", "书目"…, in either script. */
const CHINESE_SOURCES = '(?:(?:参考|參考|引用|引证|引證|征引|徵引)(?:文[献獻]|[书書][目籍]|[资資]料)|[书書]目)(?:目[录錄])?';

/** What may stand before the word in a Chinese heading: "本章", "第三章". */
const CHINESE_PART = '(?:[本全各][章篇卷书書]|第[\\d〇零一二三四五六七八九十百]{1,5}[章节節回篇卷])';

const NOTES_WORD = String.raw`(?:(?:foot|end)?\s?notes?(?: de (?:bas de page|fin))?|notas(?:\s+al\s+pie)?|anmerkungen|fu(?:ß|ss)noten|endnoten|voetnoten|примечания|(?:章节|章節|${CHINESE_PART})?(?:(?:[原译譯校]|作者|[译譯编編]者)?[注註](?:[释釋解脚腳]|脚注|腳註)?|[脚腳尾附][注註])(?:[与與和及、]${CHINESE_SOURCES})?)`;

const NOTES_HEADING_RE = new RegExp(
    String.raw`^[^\p{L}\p{N}]*(?:chapter \S+ ?[:.–—-]? ?)?${NOTES_WORD}(?: (?:to|for|on)\b.{0,60})?[^\p{L}\p{N}]*$`,
    'iu',
);

const NOTES_ON_RE = /\s(?:to|for|on)\s/i;
/** "Notes to Chapter 2": one division of a longer set of notes. */
const NOTES_DIVISION_RE = /\s(?:to|for)\s/i;

/** Lists of sources that carry no note numbers. */
const BIBLIOGRAPHY_HEADING_RE = new RegExp(
    String.raw`^[^\p{L}\p{N}]*(?:chapter \S+ )?(?:(?:select(?:ed)?|annotated|general|brief|additional) )?` +
    String.raw`(?:bibliograph(?:y|ie)|bibliograf[ií]a|references|works cited|sources|références|fuentes|quellen|literatur(?:verzeichnis)?|` +
    String.raw`литература|(?:附[录錄][一二三四五六七八九十\d]{0,2}[:：]?)?(?:主要|部分|${CHINESE_PART})?${CHINESE_SOURCES}|延伸[阅閱][读讀]|[资資]料[来來]源|(?:(?:suggest(?:ed|ions for)|recommended|additional|for) )?(?:further )?(?:readings?|study|resources))[^\p{L}\p{N}]*$`,
    'iu',
);

/** The longest line still taken for a heading. */
const MAX_HEADING_LENGTH = 120;

/** The group as a one-line heading, or null when it is too long to be one. */
function headingText(fullText: string): string | null {
    if (fullText.length > MAX_HEADING_LENGTH * 3) return null;
    // Chinese headings are often spaced out for looks: "注 释", "参 考 文 献".
    const text = fullText.replace(/\s+/g, ' ').replace(/(\p{Script=Han}) (?=\p{Script=Han})/gu, '$1').trim();
    return text.length <= MAX_HEADING_LENGTH ? text : null;
}

/** A line that announces the notes and nothing else. */
function isNotesHeading(fullText: string): boolean {
    const text = headingText(fullText);
    return text !== null && NOTES_HEADING_RE.test(text);
}

function isBibliographyHeading(fullText: string): boolean {
    const text = headingText(fullText);
    return text !== null && BIBLIOGRAPHY_HEADING_RE.test(text);
}

/** What only a citation of a source holds: years, volumes, editors, publishers, web addresses. */
const SOURCE_RE =
    /\b(?:1[5-9]|20)\d{2}\b|\b(?:ibid|op\.* cit|univ(?:ersity)?\.* press|press|vols?|pp?|eds?|trans)\b\.?|https?:|www\.|\.(?:com|org|net)\b/i;

/** Weaker signs that also occur in running text: chapter and verse, "see …", a closing page number. */
const POINTER_RE = /\b\d{1,6}[:.]\d|\bcf\b|\bsee\s+(?:also\s+)?[a-z]|,\s*\d{1,6}(?:[–-]\d{1,6})?\W{0,8}$/i;

const HAN_NUMBER = '[\\d〇零一二三四五六七八九十百]{1,6}';

/** A publisher with its year, a page, "同上" or "参见" at the start: what Chinese notes hold besides titles. */
const CJK_CITATION_RE = new RegExp(
    String.raw`出版社|(?:[书書][局店]|印[书書][馆館]|出版(?:公司|集[团團]|中心))[,，]\s?(?:\d{4}|民[国國])` +
    String.raw`|第\s?${HAN_NUMBER}\s?[页頁]|\d\s?[页頁]|[,，]\s?[页頁]\s?${HAN_NUMBER}` +
    String.raw`|^[^\p{L}]*(?:同[上前]|[参參][见見阅閱看]|[详詳][见見]|前引|前揭)`,
    'u',
);

/** True when the text might cite something. Sentences that mention a year or the press pass as well. */
function mayCite(fullText: string): boolean {
    return SOURCE_RE.test(fullText) || POINTER_RE.test(fullText) || CJK_CITATION_RE.test(fullText);
}

const YEAR = String.raw`(?:1[5-9]|20)\d{2}[a-z]?`;

/**
 * A source written the way lists of sources write it. A year is set off by
 * punctuation ("Boston: Quay Press, 1931.", "Hale (1931)"), where a sentence
 * runs on through it ("In 1874 the company…", "On May 3, 1931, the boats…").
 */
const PRINTED_SOURCE_RE = new RegExp(
    String.raw`[,.:;(\[，。：；（–—-]\s?(?:c\.\s?)?${YEAR}\b(?!,?\s+\p{Ll})|\b${YEAR}\s?[)\]）]|\p{Lu}\p{L}*\s${YEAR}[^\p{L}\p{N}]{0,8}$` +
    String.raw`|\b(?:[Ii]bid|[Oo]p\. cit|Press\b|(?:[Vv]ol|[Ee]d|[Tt]rans|[Rr]epr)s?\.)|(?:^|[^\p{L}\s]\s?|\p{Lu}\p{L}*\s)pp?\.\s?\d|https?:|www\.|\.(?:com|org|net)\b`,
    'u',
);

/** Dates that belong to people and events: "May 3, 1931", "3 May 1931", "(1820–1890)", "1931年". */
const DATE_RE = new RegExp(
    String.raw`\p{Lu}\p{Ll}+\.? \d{1,2}, ${YEAR}\b|\b\d{1,2} \p{Lu}\p{Ll}+ ${YEAR}\b|[(（](?:c\. ?)?${YEAR} ?[–-] ?(?:c\. ?)?${YEAR}[)）]|${YEAR}年`, 'gu',
);

/** Titles, which mark a source in Chinese and Japanese, where years are written alike in lists and sentences. */
const CJK_TITLE_RE = /《[^》]{1,60}》|〈[^〉]{1,60}〉|『[^』]{1,60}』/u;

/**
 * A book title alone is also what an essay on that book is made of. In a citation
 * the author, a pointer, a volume or the end of the entry stands next to it.
 */
const CITED_TITLE_RE =
    /(?:[:：,，]\s?|(?:参[见見阅閱看]|參[見閱看]|[详詳][见見]|[^\p{L}][见見]|[引载載]自))[《〈『]|[》〉』]\s?(?:[,，(（·]|第[\d〇零一二三四五六七八九十百]+[卷页頁期章回]|卷)|[》〉』][^\p{L}\p{N}]{0,3}$/u;

/** Pointers as notes print them: "Mark 4:35", "cf. Lowe", "See Hale", a closing page number. */
const PRINTED_POINTER_RE = /\b\d{1,3}:\d|\b[Cc]f\b|\b[Ss]ee\s+(?:also\s+)?\p{Lu}|,\s*\d{1,6}(?:[–-]\d{1,6})?[^\p{L}\p{N}]{0,8}$/u;

function namesSource(fullText: string): boolean {
    return PRINTED_SOURCE_RE.test(fullText.replace(DATE_RE, '')) || CJK_TITLE_RE.test(fullText) || CJK_CITATION_RE.test(fullText);
}

/** {@link namesSource} for a list nothing else identifies: a title in brackets must be cited, not discussed. */
function printsSource(fullText: string): boolean {
    return namesSource(CITED_TITLE_RE.test(fullText) ? fullText : fullText.replace(/[《》〈〉『』]/g, ''));
}

function cites(fullText: string): boolean {
    return namesSource(fullText) || PRINTED_POINTER_RE.test(fullText);
}

function share<T>(items: ReadonlyArray<T>, test: (item: T) => boolean): number {
    return items.length === 0 ? 0 : items.filter(test).length / items.length;
}

/**
 * When neither end of any pair is a link, the numbers alone must make the case:
 * this many matches, answering this share of the section's numbered
 * references, in entries of which this share names a source. Closing questions,
 * exercises and verse numbers match superscripts just as well; they do not cite.
 */
const MIN_UNLINKED_PAIRS = 3;
const MIN_UNLINKED_COVERAGE = 0.6;
const MIN_UNLINKED_SOURCES = 0.5;

/**
 * Entries that do not link back must be answered well enough to be notes at
 * all. Either references cover this share of the run, or there are at least
 * MIN_COUNTING_REFERENCES of them and they count upwards without exception
 * (extraction can miss most of a book's references, never their order).
 * Scripture fails both: its verse numbers look exactly like labels, but the
 * few cross-references sharing a number with one cover almost none of the
 * chapter and come in no order.
 */
const MIN_ANSWERED_SHARE = 0.5;
const MIN_COUNTING_REFERENCES = 3;
/** The share of steps that must go up for a covered run to read as one count. */
const MIN_COUNTING_SHARE = 0.8;

/** How far apart two consecutively numbered entries may lie when one has no matching reference. */
const MAX_HEAD_GAP = 4;

/**
 * A section headed "Notes" is all notes when this share of its groups opens
 * with a label and this share of those cites. An essay titled "Notes on
 * Harbors" may be written in numbered paragraphs, but they do not cite.
 */
const MIN_ENTRY_SHARE = 0.5;
const MIN_HEADED_CITING = 0.25;

/**
 * Notes stand one after the other. Where the typical entry is followed by more
 * than this many groups, the "entries" are numbered sections or chapters.
 */
const MAX_TYPICAL_ENTRY_LENGTH = 2;

/**
 * A linked run that answers nothing in the section must start at or past this
 * fraction of it. Without a floor, a chapter of scripture whose every verse
 * opens with a linked number would be silenced whole.
 */
export const LINKED_RUN_MIN_POSITION = 0.5;

/** "[12]" → "12", "12." → "12", "*" → "*". */
function normalizeLabel(text: string): string {
    return plainLabel(text).replace(/[\s[\]().:]/g, '').toLowerCase();
}

const ID_ASSERTION_RE = /\[((?:\^.|[^\]^])*)\]/g;

/** Element id → the first group holding it, as far as the CFIs mention ids. */
function locateIds(
    groups: ReadonlyArray<NoteGroup>,
    markers: ReadonlyArray<NoteMarker>,
    markerGroupIndex: ReadonlyArray<number>,
): Map<string, number> {
    const groupById = new Map<string, number>();
    const record = (cfi: string | undefined, group: number) => {
        // The step before "!" names the section's spine item, not an element.
        const path = cfi?.slice(cfi.indexOf('!') + 1) ?? '';
        for (const [, escaped] of path.matchAll(ID_ASSERTION_RE)) {
            const id = escaped.replace(/\^(.)/g, '$1');
            if ((groupById.get(id) ?? Infinity) > group) groupById.set(id, group);
        }
    };
    groups.forEach((g, i) => record(g.rootCfi, i));
    markers.forEach((m, i) => {
        if (markerGroupIndex[i] >= 0) record(m.cfi, markerGroupIndex[i]);
    });
    return groupById;
}

function fragmentOf(href: string): string {
    const fragment = href.slice(href.indexOf('#') + 1);
    try {
        return decodeURIComponent(fragment);
    } catch {
        return fragment;
    }
}

/**
 * Splits a section's markers into entry labels and references to them. Labels
 * linking into another file come back apart: they answer nothing here, but a
 * chapter of notes consists of them.
 */
function readLabels(
    groups: ReadonlyArray<NoteGroup>,
    markers: ReadonlyArray<NoteMarker>,
    markerGroupIndex: ReadonlyArray<number>,
    sectionId: string,
): { heads: NoteHead[]; outward: NoteHead[]; references: NoteReference[] } {
    const headByGroup = new Map<number, NoteHead>();
    const outward: NoteHead[] = [];
    const references: NoteReference[] = [];
    const groupById = locateIds(groups, markers, markerGroupIndex);
    markers.forEach((marker, i) => {
        const group = markerGroupIndex[i];
        if (group < 0 || group >= groups.length) return;
        const label = normalizeLabel(marker.markerText);
        const linked = linksWithinSection(marker.targetHref, sectionId);
        if (!label) return;
        if (marker.targetHref && !linked) {
            // A link that leaves the section is answered elsewhere: the other
            // end of the relation is not here.
            if (marker.leading) outward.push({ group, label, linked: false, href: marker.targetHref });
            return;
        }
        if (marker.leading) {
            if (!headByGroup.get(group)?.linked) {
                headByGroup.set(group, { group, label, linked, href: marker.targetHref });
            }
        } else {
            const target = marker.targetHref ? groupById.get(fragmentOf(marker.targetHref)) : undefined;
            references.push({ group, label, linked, target });
        }
    });
    groups.forEach((g, group) => {
        if (headByGroup.has(group)) return;
        const label = textLabel(g.fullText);
        if (label) headByGroup.set(group, { group, label, linked: false });
    });
    return { heads: [...headByGroup.values()].sort((a, b) => a.group - b.group), outward, references };
}

interface NotePair {
    reference: NoteReference;
    head: NoteHead;
}

/**
 * Matches every reference with the one entry that answers it; the pairs come
 * back in reading order. Where the CFIs show the place a link lands on, that
 * decides: a link is answered by the entry standing there, or by none ("chapter
 * 3" pointing at that chapter's title is not a reference to note 3). Otherwise
 * the entry lies between this use of the label and the next, unless it is the
 * only one linked, or the label's entries stand together below all its uses
 * (`pairInTurn`). One that links back
 * wins; failing that, the LAST one carrying the label does, because a
 * section's other numbered lists (steps, study questions) come before its notes.
 */
function pairReferences(
    heads: ReadonlyArray<NoteHead>,
    references: ReadonlyArray<NoteReference>,
): NotePair[] {
    const headsByLabel = new Map<string, NoteHead[]>();
    for (const head of heads) {
        const same = headsByLabel.get(head.label);
        if (same) same.push(head);
        else headsByLabel.set(head.label, [head]);
    }
    const linkedByLabel = new Map([...headsByLabel].map(([label, same]) => [label, same.filter(h => h.linked)]));
    const inTurn = pairInTurn(linkedByLabel, references);
    const pairs: NotePair[] = [];
    const nextUse = new Map<string, number>();
    const nextLink = new Map<string, number>();
    const inOrder = [...references].sort((a, b) => a.group - b.group);
    for (let i = inOrder.length - 1; i >= 0; i--) {
        const reference = inOrder[i];
        const same = headsByLabel.get(reference.label) ?? [];
        const linked = linkedByLabel.get(reference.label) ?? [];
        let head: NoteHead | undefined;
        if (reference.target === undefined) {
            const onlyEntry = reference.linked && linked.length - countUpTo(linked, reference.group) === 1;
            const until = (onlyEntry ? undefined : (reference.linked ? nextLink : nextUse).get(reference.label)) ?? Infinity;
            head = inTurn.get(reference)
                ?? lastBetween(linked, reference.group, until) ?? lastBetween(same, reference.group, until);
        } else {
            head = entryAt(same, reference.group, reference.target);
        }
        if (head) pairs.push({ reference, head });
        nextUse.set(reference.label, reference.group);
        if (reference.linked) nextLink.set(reference.label, reference.group);
    }
    // A superscript inside a note (an edition number, an exponent) can carry
    // the next note's label; the link from the text above is that note's own.
    const answeringLinks = new Set(pairs.filter(p => p.reference.linked).map(p => p.head));
    return pairs.filter(p => p.reference.linked || !answeringLinks.has(p.head)).reverse();
}

/**
 * One label used for several notes ("*"): when as many linked entries carry it
 * as there are linked references, all of them below the last reference, the
 * first reference belongs to the first entry, and so on.
 */
function pairInTurn(
    linkedByLabel: ReadonlyMap<string, ReadonlyArray<NoteHead>>,
    references: ReadonlyArray<NoteReference>,
): Map<NoteReference, NoteHead> {
    const usesByLabel = new Map<string, NoteReference[]>();
    for (const reference of references) {
        if (!reference.linked) continue;
        const same = usesByLabel.get(reference.label);
        if (same) same.push(reference);
        else usesByLabel.set(reference.label, [reference]);
    }
    const paired = new Map<NoteReference, NoteHead>();
    for (const [label, uses] of usesByLabel) {
        const heads = linkedByLabel.get(label) ?? [];
        if (uses.length < 2 || uses.length !== heads.length) continue;
        uses.sort((a, b) => a.group - b.group);
        if (uses[uses.length - 1].group < heads[0].group) uses.forEach((use, i) => paired.set(use, heads[i]));
    }
    return paired;
}

/** How many of these entries, in reading order, stand at `group` or above it. */
function countUpTo(heads: ReadonlyArray<NoteHead>, group: number): number {
    let low = 0;
    let high = heads.length;
    while (low < high) {
        const mid = (low + high) >> 1;
        if (heads[mid].group <= group) low = mid + 1;
        else high = mid;
    }
    return low;
}

/** The last of these entries below `above`, down to and including `until`. A group opens with one entry at most. */
function lastBetween(heads: ReadonlyArray<NoteHead>, above: number, until: number): NoteHead | undefined {
    const last = heads[countUpTo(heads, until) - 1];
    return last && last.group > above ? last : undefined;
}

/**
 * The entry at this group, or directly below it when the id stands on an empty
 * line above the note; only an entry below the group `above` counts.
 */
function entryAt(heads: ReadonlyArray<NoteHead>, above: number, group: number): NoteHead | undefined {
    return lastBetween(heads, Math.max(above, group - 1), group) ?? lastBetween(heads, Math.max(above, group), group + 1);
}

/**
 * The cut with the most references before it whose notes come after it, minus
 * the references left on the wrong side. Each pair votes for every cut between
 * its two ends, so one pass over the votes scores all cuts at once.
 */
function bestCut(groupCount: number, pairs: ReadonlyArray<NotePair>): { cut: number; strays: number } | null {
    const delta = new Int32Array(groupCount + 2);
    const referencesAt = new Int32Array(groupCount + 1);
    for (const { reference, head } of pairs) {
        delta[reference.group + 1]++;
        delta[head.group + 1]--;
        referencesAt[reference.group]++;
    }
    let strays = pairs.length;
    let spanning = 0;
    let best: { cut: number; score: number; strays: number } | null = null;
    for (let cut = 1; cut < groupCount; cut++) {
        spanning += delta[cut];
        strays -= referencesAt[cut - 1];
        // `>=` lands on the first entry itself rather than on the body above it.
        if (spanning > 0 && (!best || spanning - strays >= best.score)) {
            best = { cut, score: spanning - strays, strays };
        }
    }
    return best;
}

/** Gaps between consecutive entries of a block, in groups: 1 means the next group. */
function entryGaps(heads: ReadonlyArray<NoteHead>, first: NoteHead, last: NoteHead): number[] {
    const block = heads.filter(h => h.group >= first.group && h.group <= last.group);
    return block.slice(1).map((h, i) => h.group - block[i].group);
}

/** "Back to text", "← Return", "***": nothing that is read as text. */
const RETURN_LINK_RE = /^[^\p{L}\p{N}]*(?:(?:return|back)(?: to [\p{L}\p{N} ]{1,40})?|(?:点击|點擊)?返回(?:正文|原文|本章|章首|文中|目[录錄]|[页頁]首|[顶頂]部|上文)?)?[^\p{L}\p{N}]*$/iu;

const BRIEF_NOTE_RE = /^\W*(?:ibid|cf|see)\b/i;

/**
 * A line that may open a new part of the chapter: short, and not itself the
 * rest of a note. "Appendix 1" and "Week 3: Letting Go" do; "Luke 3:16" and
 * "Lowe, 12" do not.
 */
function mayOpenPart(fullText: string): boolean {
    const text = fullText.trim();
    return text.length <= 100 && !BRIEF_NOTE_RE.test(text) && !(/\d/.test(text) && mayCite(text));
}

/** True when a line reads as a heading in itself: capitalized or numbered, and not ended like a sentence. */
function readsAsHeading(fullText: string): boolean {
    return mayOpenPart(fullText) && /^[^\p{L}\p{N}]*[\p{Lu}\p{Lo}\p{N}]/u.test(fullText) && !/[.,;:…。，；："”’»)]\s*$/.test(fullText);
}

/** Below a heading stands a paragraph at least this long; a line of verse quoted in a note has another line below it. */
const MIN_PARAGRAPH_LENGTH = 100;

/**
 * The element that holds these groups and none of the text above them, as an
 * element path: the page's own box for its notes. Null when it has none.
 */
function ownContainer(groups: ReadonlyArray<NoteGroup>, first: number, last: number): string[] | null {
    let above = first - 1;
    while (above >= 0 && isNotesHeading(groups[above].fullText)) above--;
    if (above < 0) return null;
    const paths = [first, last, above].map(i => elementPath(groups[i].rootCfi ?? ''));
    const box = paths[0].slice(0, sharedDepth(paths[0], paths[1]));
    return box.length > sharedDepth(box, paths[2]) ? box : null;
}

function sharedDepth(a: ReadonlyArray<string>, b: ReadonlyArray<string>): number {
    let depth = 0;
    while (depth < a.length && depth < b.length && a[depth] === b[depth]) depth++;
    return depth;
}

/**
 * True when nothing but the rest of the last note follows it. A new part of
 * the chapter there (a response, study questions, a sidebar) would be skipped
 * along with the notes, so what follows may not look like a heading over more
 * text. It must also lie in the notes' own container; where the page has none,
 * the last note may run only as long as the longest one above it.
 */
function closesSection(
    groups: ReadonlyArray<NoteGroup>,
    heads: ReadonlyArray<NoteHead>,
    first: NoteHead,
    last: NoteHead,
): boolean {
    const after = groups.slice(last.group + 1).map(g => g.fullText);
    while (after.length > 0 && RETURN_LINK_RE.test(after[after.length - 1].slice(0, 200))) after.pop();
    if (after.length === 0) return true;
    if (after.slice(0, -1).some(mayOpenPart)) return false;
    const box = ownContainer(groups, first.group, last.group);
    if (box) {
        return sharedDepth(box, elementPath(groups[last.group + after.length].rootCfi ?? '')) === box.length;
    }
    const longest = entryGaps(heads, first, last).reduce((max, gap) => Math.max(max, gap), 1);
    return after.length < longest;
}

/**
 * The first entry after the last interruption of the block. Text of the
 * chapter lies between two entries when a paragraph there refers to a note
 * further down, or a heading there has text below it; skipping from the block's
 * first entry on would lose it. A note that is cited above the block as well may
 * be mentioned within it: "see note 9 below".
 */
function afterInterruptions(
    groups: ReadonlyArray<NoteGroup>,
    heads: ReadonlyArray<NoteHead>,
    pairs: ReadonlyArray<NotePair>,
    first: NoteHead,
    last: NoteHead,
): NoteHead {
    const citedAbove = new Set(pairs.filter(p => p.reference.group < first.group).map(p => p.head));
    const citing = new Set(pairs.filter(p => !citedAbove.has(p.head)).map(p => p.reference.group));
    const block = heads.filter(h => h.group >= first.group && h.group <= last.group);
    for (let i = block.length - 1; i > 0; i--) {
        const from = block[i - 1].group + 1;
        const between = groups.slice(from, block[i].group);
        const interrupts = (g: NoteGroup, k: number) => citing.has(from + k)
            || (readsAsHeading(g.fullText) && printedLength(between[k + 1]?.fullText ?? '') >= MIN_PARAGRAPH_LENGTH);
        if (between.some(interrupts)) return block[i];
    }
    return first;
}

/** The entry `step` places after (or, negative, before) `from` in the numbering, if it lies close by. */
function neighbour(heads: ReadonlyArray<NoteHead>, from: NoteHead, step: 1 | -1): NoteHead | undefined {
    const wanted = String(Number(from.label) + step);
    // A group opens with one entry at most, so `from` is the last one at its group.
    const i = countUpTo(heads, from.group) - 1;
    for (let j = i + step; j >= 0 && j < heads.length; j += step) {
        if (Math.abs(heads[j].group - from.group) > MAX_HEAD_GAP) return undefined;
        if (heads[j].label === wanted) return heads[j];
    }
    return undefined;
}

/** An entry of a table of contents or a list of questions is no longer than this. */
const MAX_LISTED_LENGTH = 100;

/** True for a question, or a line that ends without a full stop other than the dots that lead to its page number. */
function readsAsListed(fullText: string): boolean {
    const text = fullText.replace(/(?:\s*\.){3,}\s*$/, '').trim();
    return text.length <= MAX_LISTED_LENGTH && !/[.!…。！][”’"'»)\]]*$/.test(text);
}

/** The tail these pairs describe, or null when they do not add up to one. */
function tailFromPairs(
    groups: ReadonlyArray<NoteGroup>,
    heads: ReadonlyArray<NoteHead>,
    pairs: ReadonlyArray<NotePair>,
): NoteTail | null {
    const best = bestCut(groups.length, pairs);
    if (!best) return null;
    let spanning = pairs.filter(p => p.reference.group < best.cut && p.head.group >= best.cut);
    if (best.strays > Math.max(1, spanning.length * 0.1)) return null;

    let entries = [...new Set(spanning.map(p => p.head))].sort((a, b) => a.group - b.group);
    // A note whose label was lost lets its reference match the same number in
    // an earlier list; such an entry stands out by counting ahead of the next.
    while (entries.length > 2 && Number(entries[0].label) > Number(entries[1].label)) entries.shift();

    // Entries at either end whose reference was never captured (it sat in a
    // heading or a caption) still continue the count.
    let first = entries[0];
    let last = entries[entries.length - 1];
    let count = entries.length;
    const lastReference = spanning.reduce((max, p) => Math.max(max, p.reference.group), 0);
    for (let h = neighbour(heads, first, -1); h && h.group > lastReference; h = neighbour(heads, h, -1)) {
        first = h;
        count++;
    }
    for (let h = neighbour(heads, last, 1); h; h = neighbour(heads, h, 1)) {
        last = h;
        count++;
    }
    const start = afterInterruptions(groups, heads, pairs, first, last);
    if (start !== first) {
        first = start;
        spanning = pairs.filter(p => p.reference.group < start.group && p.head.group >= start.group);
        entries = entries.filter(h => h.group >= start.group);
        count = Math.min(count, heads.filter(h => h.group >= start.group && h.group <= last.group).length);
        if (entries.length === 0) return null;
    }
    if (!closesSection(groups, heads, first, last)) return null;
    const linkedBack = entries.every(e => e.linked);
    const gaps = entryGaps(heads, first, last).sort((a, b) => a - b);
    // Two or three notes that link back may all be long; bare numbers get no such benefit.
    if (gaps.length > (linkedBack ? 2 : 0) && gaps[gaps.length >> 1] > MAX_TYPICAL_ENTRY_LENGTH) return null;

    // Notes are cited from many paragraphs, and lead back to as many. A row of
    // numbers in one place is navigation: chapters, questions, verses.
    const citedFrom = new Set(spanning.map(p => p.reference.group)).size;
    if (citedFrom === 1 && spanning.length >= (linkedBack ? 4 : 2)) return null;
    if (linkedBack && entries.length > 2 && new Set(entries.map(e => e.href)).size === 1) return null;
    if (!linkedBack) {
        // The count began above, among the paragraphs that refer to it: rules
        // or articles that point forward to one another, not notes to a text.
        // Sub-items and headings may stand between two of them.
        const above = Number(first.label) - 1;
        if (heads.some(h => h.group < first.group && Number(h.label) === above)) return null;
        // Numbered paragraphs that fill the section are its text, whatever
        // refers to them above. Notes that do are headed, or name their sources.
        const isHeaded = first.group > 0 && isNotesHeading(groups[first.group - 1].fullText);
        const block = heads.filter(h => h.group >= first.group && h.group <= last.group);
        if (!isHeaded && first.group < groups.length * LINKED_RUN_MIN_POSITION
            && share(block, h => cites(groups[h.group].fullText)) < MIN_ENTRY_SHARE) return null;
        // Short lines that cite one after another are a table of contents or a
        // list of questions, and the numbers are where each is answered.
        const citing = new Set(spanning.map(p => p.reference.group));
        const listed = [...citing].filter(g => (citing.has(g - 1) || citing.has(g + 1)) && readsAsListed(groups[g].fullText));
        if (listed.length >= citing.size / 2) return null;
        // One number leading to one numbered paragraph is as likely "see step 3".
        if (spanning.length === 1 && !mayCite(groups[first.group].fullText)) return null;
        const byReference = risingShare(spanning.map(p => p.head));
        const covered = entries.length >= count * MIN_ANSWERED_SHARE
            && byReference >= MIN_COUNTING_SHARE
            && risingShare(entries) >= MIN_COUNTING_SHARE;
        const counting = spanning.length >= MIN_COUNTING_REFERENCES && byReference === 1;
        if (!covered && !counting) return null;
    }
    return { start: first.group, evidence: 'paired', pairs: spanning.length };
}

/** The share of steps between consecutive entries on which the label does not fall. */
function risingShare(entries: ReadonlyArray<NoteHead>): number {
    let rises = 0;
    for (let i = 1; i < entries.length; i++) {
        if (Number(entries[i].label) >= Number(entries[i - 1].label)) rises++;
    }
    return entries.length < 2 ? 1 : rises / (entries.length - 1);
}

/**
 * Tries the pairs in order of how much they prove: entries that link back,
 * then references that link into the section, then matching numbers alone.
 * The tiers are never mixed, because the weaker ones also match verse numbers
 * and exponents against whatever numbered list is nearby.
 */
function findPairedTail(
    groups: ReadonlyArray<NoteGroup>,
    heads: ReadonlyArray<NoteHead>,
    references: ReadonlyArray<NoteReference>,
): NoteTail | null {
    const pairs = pairReferences(heads, references);
    const byEntry = tailFromPairs(groups, heads, pairs.filter(p => p.head.linked));
    if (byEntry) return byEntry;
    const byReference = tailFromPairs(groups, heads, pairs.filter(p => p.reference.linked));
    if (byReference) return byReference;
    if (pairs.some(p => p.head.linked || p.reference.linked)) return null;
    const byNumber = tailFromPairs(groups, heads, pairs);
    if (!byNumber || byNumber.pairs < MIN_UNLINKED_PAIRS) return null;
    if (byNumber.pairs < references.length * MIN_UNLINKED_COVERAGE) return null;
    return share(groups.slice(byNumber.start), g => namesSource(g.fullText)) >= MIN_UNLINKED_SOURCES ? byNumber : null;
}

/**
 * A "Notes" heading whose entries count up from 1 and run to the end of the
 * section, or a heading that opens a section made mostly of entries (the notes
 * chapter at the back of a book, whose numbering restarts for every chapter).
 * Where that chapter is divided by "Notes to …" subheadings, the opening heading
 * wins over the last division.
 */
function findHeadedTail(
    groups: ReadonlyArray<NoteGroup>,
    heads: ReadonlyArray<NoteHead>,
): NoteTail | null {
    let division: NoteTail | null = null;
    // An entry runs to the next one whichever heading is tried, so whether it
    // cites is the same for all of them: a book's notes chapter repeats the
    // heading for every chapter.
    const citingEntries = new Map<NoteHead, boolean>();
    const sourcedEntries = new Map<NoteHead, boolean>();
    for (let i = groups.length - 2; i >= 0; i--) {
        if (!isNotesHeading(groups[i].fullText)) continue;
        // Above a division, only a heading that opens the section can widen it,
        // and an essay "on" something is not that heading.
        if (division && (i > 1 || /\son\s/i.test(groups[i].fullText))) continue;
        const entries = heads.filter(h => h.group > i);
        // "Notes to Chapter 3" and "Notes for Leaders" look alike, and the
        // second kind of list points to passages and times of day.
        const [isCiting, known] = NOTES_ON_RE.test(groups[i].fullText)
            ? [namesSource, sourcedEntries] as const : [cites, citingEntries] as const;
        const citing = entries.filter((h, k) => {
            const verdict = known.get(h) ?? groups.slice(h.group, entries[k + 1]?.group).some(g => isCiting(g.fullText));
            known.set(h, verdict);
            return verdict;
        });
        if (citing.length < entries.length * MIN_HEADED_CITING) continue;
        // A label on a line of its own makes an entry of two groups.
        const alone = i <= 1 ? entries.filter(h => BARE_LABEL_RE.test(groups[h.group].fullText)).length : 0;
        if (i <= 1 && entries.length + alone >= groups.length * MIN_ENTRY_SHARE
            && closesSection(groups, heads, entries[0], entries[entries.length - 1])) {
            return { start: 0, evidence: 'heading', pairs: 0 };
        }
        const first = entries[0];
        if (division || first?.group !== i + 1 || first.label !== '1') continue;
        let last = first;
        for (let h = neighbour(heads, last, 1); h; h = neighbour(heads, h, 1)) last = h;
        if (!closesSection(groups, heads, first, last)) continue;
        const tail: NoteTail = { start: i, evidence: 'heading', pairs: 0 };
        if (!NOTES_DIVISION_RE.test(groups[i].fullText)) return tail;
        division = tail;
    }
    return division;
}

/** The unbroken run of groups opening with a back-link that ends the section. */
function findLinkedRun(groupCount: number, heads: ReadonlyArray<NoteHead>): NoteTail | null {
    const linked = new Set(heads.filter(h => h.linked).map(h => h.group));
    let start = groupCount;
    while (start > 0 && linked.has(start - 1)) start--;
    if (start === groupCount || start < groupCount * LINKED_RUN_MIN_POSITION) return null;
    // Entries linked to earlier entries of the same numbers are the answers to
    // a set of questions, not notes to the text.
    const labels = new Set(heads.filter(h => h.linked && h.group < start).map(h => h.label));
    if (share(heads.filter(h => h.group >= start), h => labels.has(h.label)) >= 0.5) return null;
    return { start, evidence: 'linked-run', pairs: 0 };
}

/** A bibliography needs this many entries, of which this share names a source. */
const MIN_BIBLIOGRAPHY_ENTRIES = 3;
const MIN_BIBLIOGRAPHY_SOURCES = 0.8;
/** Narrower lines are subheadings ("Primary Sources"); longer entries than the second are prose. */
const MIN_SOURCE_LENGTH = 25;
const MAX_TYPICAL_SOURCE_LENGTH = 400;
/** The length in Latin letters: a Han character says and takes up as much as two of them. */
function printedLength(text: string): number {
    return text.length + (text.match(/\p{Script=Han}/gu)?.length ?? 0);
}

/** "Hale, Cora. …", or a dash for the same author again, as an entry opens and a sentence does not. */
function opensAsEntry(fullText: string): boolean {
    return /^[^\p{L}\p{N}]*(?:\p{Lu}[\p{L}’'-]+,\s\p{Lu}|[—_]{2})/u.test(fullText);
}

/** Subheadings divide a list; so few groups under the last one, none opening as an entry does, are another part. */
const MAX_FOREIGN_PART = 2;
/** One entry may lack every sign of a source; this many in a row under the heading are its introduction. */
const MIN_INTRODUCTION = 2;

/**
 * The first group of a bibliography that fills the groups up to `end`, or -1.
 * Publishers place one directly above the notes as often as after them. Every
 * entry is checked, and the last one must look like one, because what follows the
 * list (a hymn, a closing thought, a page about the author) may be text. So may the paragraphs under its
 * heading: a list that is introduced starts at its first source.
 */
function findBibliography(groups: ReadonlyArray<NoteGroup>, end: number): number {
    let start = -1;
    let sources = 0;
    /** Groups long enough to be entries, nearest to the end first. */
    const entries: { group: number; length: number; source: boolean }[] = [];
    let divided = false;
    for (let i = end - 1; i >= 0; i--) {
        const { fullText } = groups[i];
        if (!divided && entries.length > 0 && readsAsHeading(fullText) && !namesSource(fullText) && !opensAsEntry(fullText)) {
            divided = true;
            if (entries.length <= MAX_FOREIGN_PART && !entries.some(e => opensAsEntry(groups[e.group].fullText))) return -1;
        }
        if (isBibliographyHeading(fullText)) {
            let listed = entries.length;
            while (listed > 0 && !entries[listed - 1].source) listed--;
            const introduced = entries.length - listed >= MIN_INTRODUCTION;
            const list = introduced ? entries.slice(0, listed) : entries;
            const typical = list.map(e => e.length).sort((a, b) => a - b)[list.length >> 1];
            if (sources >= MIN_BIBLIOGRAPHY_ENTRIES && sources >= list.length * MIN_BIBLIOGRAPHY_SOURCES
                && list.length >= (end - 1 - i) * MIN_ENTRY_SHARE && typical <= MAX_TYPICAL_SOURCE_LENGTH) {
                start = introduced ? list[list.length - 1].group : i;
                while (start > i + 1 && printedLength(groups[start - 1].fullText) <= MIN_SOURCE_LENGTH) start--;
            }
        } else if (printedLength(fullText) > MIN_SOURCE_LENGTH) {
            const source = namesSource(fullText);
            if (entries.length === 0 && !source && !opensAsEntry(fullText)) return -1;
            entries.push({ group: i, length: fullText.length, source });
            if (source) sources++;
        }
    }
    return start;
}

/**
 * Locates the closing note block of a section, or null when the structure does
 * not prove one (which is not proof that there is none).
 */
export function findNoteTail(
    joined: ReadonlyArray<NoteGroup>,
    markers: ReadonlyArray<NoteMarker>,
    markerGroupIndex: ReadonlyArray<number>,
    sectionId: string,
): NoteTail | null {
    const groups = asPrinted(joined);
    const { heads, outward, references } = readLabels(groups, markers, markerGroupIndex, sectionId);
    const labelled = new Set(outward.map(h => h.group));
    const tail = findPairedTail(groups, heads, references)
        ?? findHeadedTail(groups, [...heads.filter(h => !labelled.has(h.group)), ...outward].sort((a, b) => a.group - b.group))
        ?? findLinkedRun(groups.length, heads);
    if (tail && tail.start > 0 && isNotesHeading(groups[tail.start - 1].fullText)) tail.start--;
    const bibliography = findBibliography(groups, tail?.start ?? groups.length);
    if (bibliography < 0) return tail;
    return tail ? { ...tail, start: bibliography } : { start: bibliography, evidence: 'bibliography', pairs: 0 };
}

/**
 * The weakest answer, for a section whose entries nothing refers to and no
 * heading announces: a closing run of numbered groups that name their sources.
 * Returns the run's first group, or -1.
 *
 * Numbered lists close many chapters without being references (study
 * questions, steps, theses, contents pages), so the run must count up by one,
 * lie in the last 40% of the section and fill it to the end, ask mostly no
 * questions, and either use the bracketed "[1]" style, which only references
 * do, or name a source in half its entries.
 */
export function findNumberedTail(joined: ReadonlyArray<NoteGroup>): number {
    const groups = asPrinted(joined);
    const labels = groups.map(g => textLabel(g.fullText));
    let start = groups.length;
    while (start > 0 && labels[start - 1] !== null
        && (start === groups.length || Number(labels[start]) === Number(labels[start - 1]) + 1)) start--;
    const run = groups.slice(start);
    if (run.length < 2 || start < groups.length * 0.6) return -1;
    if (share(run, g => /[?？]/.test(g.fullText)) >= 0.5) return -1;
    const bracketed = run.every(g => /^\s*[[［〔]/.test(g.fullText));
    return bracketed || share(run, g => printsSource(g.fullText)) >= MIN_UNLINKED_SOURCES ? start : -1;
}

/** A plain-text symbol label: "* See above", "*1 Smith". Not "* * *", which separates scenes. */
const SYMBOL_LABEL_RE = /^\s*[*†‡§]+\s*\d{0,3}\s*[\p{L}“"‘']/u;

/** Any heading that may introduce notes or sources; wider than the two that decide where they start. */
function announcesSources(fullText: string): boolean {
    const text = headingText(fullText);
    return text !== null
        && (NOTES_HEADING_RE.test(text) || BIBLIOGRAPHY_HEADING_RE.test(text) || LOOSE_SOURCES_HEADING_RE.test(text));
}

const LOOSE_SOURCES_HEADING_RE =
    /^\W*(?:(?:foot|end)?notes?\b|.{0,40}\b(?:bibliograph|references\b|works cited|sources\b|(?:further|suggested|recommended|additional) (?:reading|study|resources)))/i;

/** How many closing groups are read for citations. */
const CLOSING_GROUPS = 3;

/**
 * True when anything in the section could belong to a reference block. False
 * is a firm "no": no unexplained marker, no numbered entries in the closing
 * stretch, no heading that announces sources, and closing paragraphs that cite
 * nothing. Most chapters of a novel or memoir are settled by this.
 */
export function hasNoteTraces(
    joined: ReadonlyArray<NoteGroup>,
    markers: ReadonlyArray<NoteMarker>,
    sectionId: string,
): boolean {
    // A reference linking to another file has its note there, not here.
    const groups = asPrinted(joined);
    if (markers.some(m => m.leading ? !!m.targetHref : !m.targetHref || linksWithinSection(m.targetHref, sectionId))) return true;
    const closingStretch = groups.slice(Math.floor(groups.length * 0.6));
    if (closingStretch.filter(g => textLabel(g.fullText)).length >= 2) return true;
    if (groups.some(g => announcesSources(g.fullText))) return true;
    return groups.slice(-CLOSING_GROUPS).some(g => mayCite(g.fullText) || textLabel(g.fullText) !== null || SYMBOL_LABEL_RE.test(g.fullText));
}
