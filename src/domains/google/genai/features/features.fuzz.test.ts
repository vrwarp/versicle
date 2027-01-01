/**
 * GenAI feature-module fuzz suite: seeded malformed/out-of-contract responses
 * per feature; clamp + membership assertions; "validation failure ⇒ typed
 * error, nothing silently accepted" (GG-5).
 *
 * Includes the named regression for the GG-5 critical: a model returning
 * referenceStartIndex -2 must not classify EVERY group as 'reference' and
 * poison the synced contentAnalysis map.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SeededRandom } from '@test/fuzz-utils';
import { GenAIInvalidResponseError } from '../errors';
import { MockGenAIClient } from '../MockGenAIClient';
import type { GenAIClient, GenAIRequest } from '../contract';
import { TOC_BATCH_SIZE, validateTocTitles, generateTocTitles } from './tocTitles';
import {
  validateReferenceDetection,
  detectReferenceSection,
  buildResponseSchema,
  type ReferenceDetectionNode,
} from './referenceDetection';
import { validateTableAdaptations, generateTableAdaptations } from './tableAdaptation';
import { validateLibraryMappings, mapReadingListToLibrary } from './libraryMapping';

describe('referenceDetection validation', () => {
  const base = { justification: 'because', agreedWithHeuristic: true };
  /** Plain narrative nodes — no heading text, no markers. */
  const mkNodes = (n: number): ReferenceDetectionNode[] =>
    Array.from({ length: n }, (_, i) => ({ id: String(i), sampleText: `Narrative group ${i}.` }));

  it('accepts the full legal range [-1, n-1]', () => {
    for (let i = -1; i < 5; i++) {
      expect(
        validateReferenceDetection({ ...base, referenceStartIndex: i }, mkNodes(5))
          .referenceStartIndex,
      ).toBe(i);
    }
  });

  it('regression (GG-5): -2 and other out-of-range indices throw instead of flagging every group', async () => {
    for (const bad of [-2, -100, 5, 99]) {
      expect(() =>
        validateReferenceDetection({ ...base, referenceStartIndex: bad }, mkNodes(5)),
      ).toThrow(GenAIInvalidResponseError);
    }
    // End-to-end through the feature + mock client: the poisoned response
    // REJECTS — callers mark status:'error', nothing persists.
    const client = new MockGenAIClient({
      response: { ...base, referenceStartIndex: -2 },
      delayMs: 0,
    });
    await expect(
      detectReferenceSection(
        client,
        [
          { id: '0', sampleText: 'a' },
          { id: '1', sampleText: 'b' },
        ],
        { enumeratorCandidate: -1, leadingMarkerCandidate: -1 },
      ),
    ).rejects.toBeInstanceOf(GenAIInvalidResponseError);
  });

  it('early-chapter indices are ACCEPTED: the 40% positional guard is gone', () => {
    // Realistic early-start cases, each a correct answer that a positional
    // guard would wrongly reject:
    //  - "End Notes." heading + six numbered citations (index 0 of 7)
    //  - a chapter whose 158 numbered endnotes start at group 84 of 242 (35%)
    //  - "Further Reading." + a 78-entry bibliography (index 0 of 79)
    //  - "General Index." (index 0 of 878) and "Scripture Index." (0 of 286)
    const endNotes: ReferenceDetectionNode[] = [
      { id: '0', sampleText: 'End Notes.' },
      ...Array.from({ length: 6 }, (_, i) => ({
        id: String(i + 1),
        sampleText: `${i + 1} Author, Title, Publisher, 2001.`,
      })),
    ];
    expect(validateReferenceDetection({ ...base, referenceStartIndex: 0 }, endNotes).referenceStartIndex).toBe(0);
    expect(validateReferenceDetection({ ...base, referenceStartIndex: 84 }, mkNodes(242)).referenceStartIndex).toBe(84);
    expect(validateReferenceDetection({ ...base, referenceStartIndex: 0 }, mkNodes(79)).referenceStartIndex).toBe(0);
    expect(validateReferenceDetection({ ...base, referenceStartIndex: 0 }, mkNodes(878)).referenceStartIndex).toBe(0);
    // An early index like 4 of 29 is the model's call, not rejected.
    expect(validateReferenceDetection({ ...base, referenceStartIndex: 4 }, mkNodes(29)).referenceStartIndex).toBe(4);
  });

  it('agreedWithHeuristic is optional in the response and null when absent', () => {
    const result = validateReferenceDetection(
      { justification: 'no hint given', referenceStartIndex: -1 },
      mkNodes(10),
    );
    expect(result.agreedWithHeuristic).toBeNull();
    expect(
      validateReferenceDetection({ ...base, referenceStartIndex: 2 }, mkNodes(10)).agreedWithHeuristic,
    ).toBe(true);
  });

  it('the response schema requires agreedWithHeuristic only when a hint is present', () => {
    const withHint = buildResponseSchema(true) as { required: string[]; properties: Record<string, unknown> };
    const withoutHint = buildResponseSchema(false) as { required: string[]; properties: Record<string, unknown> };
    expect(withHint.required).toContain('agreedWithHeuristic');
    expect(withHint.properties).toHaveProperty('agreedWithHeuristic');
    expect(withoutHint.required).not.toContain('agreedWithHeuristic');
    expect(withoutHint.properties).not.toHaveProperty('agreedWithHeuristic');
  });

  it('detectReferenceSection reports null agreement when no hint was given, even if the model echoes one', async () => {
    const client = new MockGenAIClient({
      response: { ...base, referenceStartIndex: -1 },
      delayMs: 0,
    });
    const result = await detectReferenceSection(client, mkNodes(3), { enumeratorCandidate: -1, leadingMarkerCandidate: -1 });
    expect(result.agreedWithHeuristic).toBeNull();
    const hinted = await detectReferenceSection(client, mkNodes(3), { enumeratorCandidate: 1, leadingMarkerCandidate: -1 });
    expect(hinted.agreedWithHeuristic).toBe(true);
  });

  it('maps a valid index to reference/main classifications (pinned semantics)', async () => {
    const client = new MockGenAIClient({
      response: { ...base, referenceStartIndex: 1 },
      delayMs: 0,
    });
    const result = await detectReferenceSection(
      client,
      [
        { id: '0', sampleText: 'main text' },
        { id: '1', sampleText: '[1] citation' },
        { id: '2', sampleText: '[2] citation' },
      ],
      { enumeratorCandidate: 1, leadingMarkerCandidate: -1 },
    );
    expect(result.classifications.map((c) => c.type)).toEqual(['main', 'reference', 'reference']);
  });

  it('fuzz: arbitrary malformed shapes never pass validation silently', () => {
    const rng = new SeededRandom(20260612);
    for (let i = 0; i < 200; i++) {
      const candidates: unknown[] = [
        null,
        rng.nextString(8),
        rng.nextInt(-5, 5),
        [],
        { justification: rng.nextInt(0, 9) },
        { referenceStartIndex: rng.nextString(3) },
        { ...base, referenceStartIndex: rng.nextBool() ? 'NaN' : undefined },
      ];
      const raw = candidates[rng.nextInt(0, candidates.length - 1)];
      expect(() => validateReferenceDetection(raw, mkNodes(4))).toThrow(GenAIInvalidResponseError);
    }
  });
});

describe('tocTitles validation', () => {
  const inputIds = new Set(['np-4', 'np-5']);

  it('drops entries echoing ids outside the input set (membership clamp)', () => {
    const result = validateTocTitles(
      [
        { id: 'np-4', title: 'Real' },
        { id: 'hallucinated', title: 'Fake' },
      ],
      inputIds,
    );
    expect(result).toEqual([{ id: 'np-4', title: 'Real' }]);
  });

  it('throws on shape breaches', () => {
    for (const bad of [null, 'x', [{ id: 4, title: 'n' }], [{ title: 'no id' }], { id: 'a' }]) {
      expect(() => validateTocTitles(bad, inputIds)).toThrow(GenAIInvalidResponseError);
    }
  });

  it('returns [] for empty section input without calling the model', async () => {
    const client = new MockGenAIClient({ error: 'should never be called', delayMs: 0 });
    await expect(generateTocTitles(client, [])).resolves.toEqual([]);
  });

  it('fuzz: surviving entries always reference input ids', () => {
    const rng = new SeededRandom(424242);
    for (let i = 0; i < 100; i++) {
      const ids = Array.from({ length: rng.nextInt(1, 6) }, (_, k) => `id-${k}`);
      const inputSet = new Set(ids);
      const raw = Array.from({ length: rng.nextInt(0, 10) }, () => ({
        id: rng.nextBool() ? ids[rng.nextInt(0, ids.length - 1)] : rng.nextString(5),
        title: rng.nextString(12),
      }));
      const result = validateTocTitles(raw, inputSet);
      for (const entry of result) {
        expect(inputSet.has(entry.id)).toBe(true);
      }
    }
  });
});

describe('tocTitles batching', () => {
  const sections = Array.from({ length: TOC_BATCH_SIZE * 2 + 5 }, (_, i) => ({ id: `s${i}`, label: `${i}`, text: `Heading ${i}` }));

  /** Answers every entry of a batch, or fails on the batches named in `failing`. */
  class BatchClient implements GenAIClient {
    readonly requests: GenAIRequest<unknown>[] = [];
    constructor(private readonly failing: readonly number[] = []) {}
    isConfigured() {
      return true;
    }
    async generateStructured<T>(request: GenAIRequest<T>): Promise<T> {
      this.requests.push(request);
      if (this.failing.includes(this.requests.length)) throw new Error('quota');
      return request.validate(sections.map(({ id, text }) => ({ id, title: text })));
    }
    async generateText() {
      return '';
    }
  }

  it('splits a long TOC and returns one title per entry', async () => {
    const client = new BatchClient();
    const processed: number[] = [];
    const titles = await generateTocTitles(client, sections, { bookTitle: 'Roads' }, (n) => processed.push(n));
    expect(client.requests).toHaveLength(3);
    expect(processed).toEqual([TOC_BATCH_SIZE, TOC_BATCH_SIZE * 2, sections.length]);
    // The client answers with every id each time; only the batch's own survive.
    expect(titles.map((t) => t.id)).toEqual(sections.map((s) => s.id));
  });

  it('marks every batch as started by the user, for the consent gate', async () => {
    const client = new BatchClient();
    await generateTocTitles(client, sections);
    expect(client.requests.every((r) => r.context?.interactive === true)).toBe(true);
  });

  it('keeps the titles it has when a later batch fails, and stops asking', async () => {
    const client = new BatchClient([2]);
    const titles = await generateTocTitles(client, sections);
    expect(titles).toHaveLength(TOC_BATCH_SIZE);
    expect(client.requests).toHaveLength(2);
  });

  it('rejects when the first batch fails, without asking again', async () => {
    const client = new BatchClient([1]);
    await expect(generateTocTitles(client, sections)).rejects.toThrow('quota');
    expect(client.requests).toHaveLength(1);
  });

  it('sends the current label and its surroundings, and asks for a translation only when needed', async () => {
    const entry = { id: 'a', label: 'Chapter 7', parent: 'The Shore', text: 'The Long Road' };
    const english = new BatchClient();
    await generateTocTitles(english, [entry], { language: 'en-GB' });
    expect(english.requests[0].prompt).toContain(JSON.stringify([entry]));
    expect(english.requests[0].prompt).not.toContain('translate');
    const chinese = new BatchClient();
    await generateTocTitles(chinese, [entry], { language: 'zh' });
    expect(chinese.requests[0].prompt).toContain('translate');
  });
});

describe('tableAdaptation validation', () => {
  const inputCfis = new Set(['epubcfi(/6/2)', 'epubcfi(/6/4)']);

  it('drops hallucinated CFIs, keeps real ones', () => {
    const result = validateTableAdaptations(
      [
        { cfi: 'epubcfi(/6/2)', isTable: true, adaptation: 'The table shows…' },
        { cfi: 'epubcfi(/666/13)', isTable: true, adaptation: 'hallucinated' },
      ],
      inputCfis,
    );
    expect(result).toEqual([{ cfi: 'epubcfi(/6/2)', adaptation: 'The table shows…', isTable: true }]);
  });

  it('a non-table comes back as a skipped entry with an empty adaptation, never a narration', () => {
    const result = validateTableAdaptations(
      [
        { cfi: 'epubcfi(/6/2)', isTable: false, adaptation: 'An illustration featuring Isaac Newton…' },
        { cfi: 'epubcfi(/6/4)', isTable: true, adaptation: 'In the row for 2020…' },
      ],
      inputCfis,
    );
    expect(result).toEqual([
      { cfi: 'epubcfi(/6/2)', adaptation: '', isTable: false },
      { cfi: 'epubcfi(/6/4)', adaptation: 'In the row for 2020…', isTable: true },
    ]);
  });

  it('a missing isTable flag is the legacy behavior (a table); an empty table narration is dropped', () => {
    expect(
      validateTableAdaptations([{ cfi: 'epubcfi(/6/2)', adaptation: 'Legacy shape.' }], inputCfis),
    ).toEqual([{ cfi: 'epubcfi(/6/2)', adaptation: 'Legacy shape.', isTable: true }]);
    expect(
      validateTableAdaptations([{ cfi: 'epubcfi(/6/2)', isTable: true, adaptation: '   ' }], inputCfis),
    ).toEqual([]);
  });

  it('throws on shape breaches', () => {
    for (const bad of [null, {}, [{ cfi: 'x' }], [{ adaptation: 'y' }], 'nope']) {
      expect(() => validateTableAdaptations(bad, inputCfis)).toThrow(GenAIInvalidResponseError);
    }
  });
});

describe('libraryMapping validation', () => {
  const entryIds = new Set(['entry1.epub']);
  const bookIds = new Set(['book1']);

  it('regression: missing mappings array means "no matches" (legacy tolerance)', () => {
    expect(validateLibraryMappings({}, entryIds, bookIds)).toEqual([]);
  });

  it('drops pairs referencing unknown entries OR unknown books (the SmartLinkDialog keeper, generalized)', () => {
    const result = validateLibraryMappings(
      {
        mappings: [
          { readingListFilename: 'entry1.epub', libraryBookId: 'book1' },
          { readingListFilename: 'entry1.epub', libraryBookId: 'hallucinated-book' },
          { readingListFilename: 'hallucinated.epub', libraryBookId: 'book1' },
        ],
      },
      entryIds,
      bookIds,
    );
    expect(result).toEqual([{ readingListFilename: 'entry1.epub', libraryBookId: 'book1' }]);
  });

  it('throws on shape breaches', () => {
    for (const bad of [null, [], { mappings: [{ readingListFilename: 1 }] }, { mappings: 'x' }]) {
      expect(() => validateLibraryMappings(bad, entryIds, bookIds)).toThrow(
        GenAIInvalidResponseError,
      );
    }
  });

  it('regression: end-to-end mapping through the client (ex-GenAIService.test.ts Smart Link)', async () => {
    const client = new MockGenAIClient({
      response: { mappings: [{ readingListFilename: 'entry1.epub', libraryBookId: 'book1' }] },
      delayMs: 0,
    });
    const result = await mapReadingListToLibrary(
      client,
      [{ filename: 'entry1.epub', title: 'Test', author: 'Author' }],
      [{ bookId: 'book1', title: 'Test Book', author: 'Author', sourceFilename: 'other.epub' }],
    );
    expect(result).toEqual([{ readingListFilename: 'entry1.epub', libraryBookId: 'book1' }]);
  });
});

/**
 * HINT B carries the detector's linked-note-tail run when that run began too
 * early in the section to be decided locally: the model must say whether the
 * section is all notes or all linked verses.
 */
describe('regression: referenceDetection HINT B (linked note block)', () => {
  const base = { justification: 'because', agreedWithHeuristic: true };
  const mkNodes = (n: number): ReferenceDetectionNode[] =>
    Array.from({ length: n }, (_, i) => ({ id: String(i), sampleText: `Narrative group ${i}.`, ...(i >= 2 ? { leadsWithMarker: true } : {}) }));

  /** A client that records what it was asked, answering with a fixed structured response. */
  function capturingClient(response: unknown) {
    const requests: GenAIRequest<unknown>[] = [];
    const client: GenAIClient = {
      isConfigured: () => true,
      generateText: async () => '',
      generateStructured: async <T,>(request: GenAIRequest<T>) => {
        requests.push(request as GenAIRequest<unknown>);
        return request.validate(response);
      },
    };
    return { client, requests };
  }

  it('renders the run as HINT B and requires the agree/disagree verdict', async () => {
    const { client, requests } = capturingClient({ ...base, referenceStartIndex: 2 });
    const result = await detectReferenceSection(client, mkNodes(10), { enumeratorCandidate: -1, leadingMarkerCandidate: 2 });
    const prompt = String(requests[0].prompt);
    expect(prompt).toContain('HINT B (linked note block): Group 2 begins a run of 8 groups');
    expect(prompt).not.toContain('HINT A');
    expect((requests[0].responseSchema as { required: string[] }).required).toContain('agreedWithHeuristic');
    expect(result.agreedWithHeuristic).toBe(true);
    expect(result.classifications.filter((c) => c.type === 'reference')).toHaveLength(8);
  });

  it('with neither hint the prompt carries no hint section and asks for no verdict', async () => {
    const { client, requests } = capturingClient({ justification: 'none', referenceStartIndex: -1 });
    const result = await detectReferenceSection(client, mkNodes(10), { enumeratorCandidate: -1, leadingMarkerCandidate: -1 });
    expect(String(requests[0].prompt)).not.toContain('HINT');
    expect((requests[0].responseSchema as { required: string[] }).required).not.toContain('agreedWithHeuristic');
    expect(result.agreedWithHeuristic).toBeNull();
  });
});

describe('regression: referenceDetection front-text truncation', () => {
  it('does not append an ellipsis to front text that is exactly at the word cap (trailing space)', async () => {
    const requests: GenAIRequest<unknown>[] = [];
    const client: GenAIClient = {
      isConfigured: () => true,
      generateText: async () => '',
      generateStructured: async <T,>(request: GenAIRequest<T>) => {
        requests.push(request as GenAIRequest<unknown>);
        return request.validate({ justification: 'none', referenceStartIndex: -1 });
      },
    };
    const nodes: ReferenceDetectionNode[] = [
      { id: '0', sampleText: 'one two three four five six seven eight ' },
      { id: '1', sampleText: 'one two three four five six seven eight nine ten' },
    ];
    await detectReferenceSection(client, nodes, { enumeratorCandidate: -1, leadingMarkerCandidate: -1 });
    const prompt = String(requests[0].prompt);
    expect(prompt).toContain('"sampleText":"one two three four five six seven eight"');
    expect(prompt).toContain('"sampleText":"one two three four five six seven eight…"');
  });
});

describe('regression: tableAdaptation image read failure', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('rejects with the read error and does not throw from the loadend handler', async () => {
    const readError = new Error('read failed');
    let loadendThrew: unknown;
    class FailingReader {
      result: string | null = null;
      error: Error | null = null;
      onerror: ((e: unknown) => void) | null = null;
      onloadend: (() => void) | null = null;
      readAsDataURL(): void {
        this.error = readError;
        // Spec order: error, then loadend (with result === null).
        this.onerror?.(readError);
        try {
          this.onloadend?.();
        } catch (e) {
          loadendThrew = e;
        }
      }
    }
    vi.stubGlobal('FileReader', FailingReader);
    const client = new MockGenAIClient({ response: [], delayMs: 0 });
    await expect(
      generateTableAdaptations(client, [{ rootCfi: 'c1', imageBlob: new Blob(['x']) }]),
    ).rejects.toBe(readError);
    expect(loadendThrew).toBeUndefined();
  });
});

describe('regression: ids with fullwidth characters echoed in ASCII', () => {
  const books = new Set(['book1']);
  const mapping = (readingListFilename: string) => ({ mappings: [{ readingListFilename, libraryBookId: 'book1' }] });

  it('links a reading-list file whose fullwidth brackets the model rewrote', () => {
    const entries = new Set(['三体（全集）.epub', '活着.epub']);
    expect(validateLibraryMappings(mapping('三体(全集).epub'), entries, books)).toEqual([
      { readingListFilename: '三体（全集）.epub', libraryBookId: 'book1' },
    ]);
  });

  it('drops an echo that could name two files, and one that names none', () => {
    const entries = new Set(['三体（全集）.epub', '三体（全集).epub']);
    expect(validateLibraryMappings(mapping('三体(全集).epub'), entries, books)).toEqual([]);
    expect(validateLibraryMappings(mapping('三體.epub'), entries, books)).toEqual([]);
  });

  it('keeps the title of a section whose id has fullwidth digits', () => {
    expect(validateTocTitles([{ id: '第12章', title: '海岸' }], new Set(['第１２章']))).toEqual([
      { id: '第１２章', title: '海岸' },
    ]);
  });
});

describe('regression: prompts about Chinese text', () => {
  /** The prompt `ask` sends, whatever it is answered. */
  async function promptOf(ask: (client: GenAIClient) => Promise<unknown>, answer: unknown): Promise<string> {
    let sent = '';
    await ask({
      isConfigured: () => true,
      generateText: async () => '',
      generateStructured: async <T,>(request: GenAIRequest<T>) => {
        sent = String(request.prompt);
        return request.validate(answer);
      },
    });
    return sent;
  }
  const tocPrompt = (text: string, language?: string) =>
    promptOf((client) => generateTocTitles(client, [{ id: 'a', label: '7', text }], { language }), []);

  it('asks for titles in Chinese when a Chinese book is tagged English or not tagged', async () => {
    for (const language of [undefined, 'en']) {
      const prompt = await tocPrompt('当探险队踏入这片荒芜的土地时', language);
      expect(prompt).toContain('in the language of its section');
      expect(prompt).toContain('at most 12 characters');
    }
    expect(await tocPrompt('When the expedition arrived', 'en')).not.toContain('Chinese');
  });

  it('asks a translation to keep the original in the characters of the book', async () => {
    expect(await tocPrompt('被遗忘的废墟', 'zh-CN')).toContain('Simplified stays Simplified');
    expect(await tocPrompt('Les ruines', 'fr')).not.toContain('Simplified');
  });

  it('tells the library mapping that Simplified and Traditional name one book', async () => {
    const prompt = (title: string, author: string) =>
      promptOf(
        (client) =>
          mapReadingListToLibrary(client, [{ filename: 'a.epub', title, author }], [{ bookId: 'b', title, author }]),
        { mappings: [] },
      );
    expect(await prompt('三体', '刘慈欣')).toContain('三体 = 三體');
    expect(await prompt('Dune', 'Frank Herbert')).not.toContain('Chinese');
  });
});

describe('regression: reference detection samples Chinese text by characters', () => {
  const sampled = async (texts: string[]): Promise<string[]> => {
    let prompt = '';
    const client = {
      generateStructured: async (request: GenAIRequest<unknown>) => {
        prompt = String(request.prompt);
        return request.validate({ justification: '', referenceStartIndex: -1 });
      },
    } as unknown as GenAIClient;
    await detectReferenceSection(
      client,
      texts.map((sampleText, i) => ({ id: String(i), sampleText })),
      { enumeratorCandidate: -1, leadingMarkerCandidate: -1 },
    );
    const groups = JSON.parse(prompt.slice(prompt.lastIndexOf('Groups:') + 'Groups:'.length)) as { sampleText: string }[];
    return groups.map((g) => g.sampleText);
  };

  it('shortens a body paragraph that has no spaces', async () => {
    const paragraph = '他慢慢地走过那条长长的街道，'.repeat(200);
    const [body] = await sampled([paragraph, '参考文献']);
    expect(body).toBe(`${paragraph.slice(0, 24)}…`);
  });

  it('keeps the author and title of a tail entry whose only space follows its number', async () => {
    const entry = `[1] ${'鲁迅：《中国小说史略》，北京：人民文学出版社。'.repeat(10)}`;
    const [, , tail] = await sampled(['正文', '正文', entry]);
    expect(tail).toBe(`${entry.slice(0, 120)}…`);
  });

  it('does not cut a rare character in half', async () => {
    const [body] = await sampled(['一' + '𠮷'.repeat(100), '注释']);
    expect(body).toBe('一' + '𠮷'.repeat(23) + '…');
  });

  it('still samples an English paragraph by words when it names something in Chinese', async () => {
    const [body] = await sampled(['Laozi (老子) wrote that the way which can be told is not eternal', 'Notes']);
    expect(body).toBe('Laozi (老子) wrote that the way which can…');
  });

  it('cuts an English tail entry between words though it names something in Chinese', async () => {
    const entry = `[1] Laozi (老子), ${'translated commentary '.repeat(10)}`;
    const [, , tail] = await sampled(['Body', 'Body', entry]);
    expect(tail).toMatch(/(translated|commentary)…$/);
  });

  it('samples English by words, as before', async () => {
    const [body] = await sampled(['one two three four five six seven eight nine ten', 'Notes']);
    expect(body).toBe('one two three four five six seven eight…');
  });
});

describe('regression: a Chinese table is narrated in Chinese', () => {
  it('asks for the language and script of the table', async () => {
    let prompt = '';
    const client = {
      generateStructured: async (request: GenAIRequest<unknown>) => {
        prompt = JSON.stringify(request.prompt);
        return request.validate([]);
      },
    } as unknown as GenAIClient;
    await generateTableAdaptations(client, [{ rootCfi: 'epubcfi(/6/2!/4/2)', imageBlob: new Blob(['x'], { type: 'image/webp' }) }]);
    expect(prompt).toMatch(/in the language of the table/);
    expect(prompt).toMatch(/Simplified or Traditional/);
  });
});

describe('regression: each table image follows its own CFI label', () => {
  it('puts the CFI the instruction says comes "before each image" before that image', async () => {
    let parts: { text?: string; inlineData?: { data: string } }[] = [];
    const client = {
      generateStructured: async (request: GenAIRequest<unknown>) => {
        const prompt = request.prompt as { contents: { parts: typeof parts }[] };
        parts = prompt.contents[0].parts;
        return request.validate([]);
      },
    } as unknown as GenAIClient;
    await generateTableAdaptations(client, [
      { rootCfi: 'cfi-a', imageBlob: new Blob(['aaa'], { type: 'image/webp' }) },
      { rootCfi: 'cfi-b', imageBlob: new Blob(['bbbbbb'], { type: 'image/webp' }) },
    ]);
    expect(parts[parts.length - 1].text).toMatch(/identifier provided before each image/);
    const images = parts.flatMap((part, i) => (part.inlineData ? [i] : []));
    expect(images).toHaveLength(2);
    // Label-after-image left image 2 preceded by image 1's CFI.
    expect(parts[images[0] - 1]?.text).toBe('Table Image CFI: cfi-a');
    expect(parts[images[1] - 1]?.text).toBe('Table Image CFI: cfi-b');
  });
});
