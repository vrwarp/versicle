import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { NavigationItem } from '~types/book';
import { bookRepository } from '@app/repositories/BookRepository';
import { bookContent } from '@data/repos/bookContent';
import { getGenAIClient, setGenAIClient } from '@domains/google';
import type { GenAIClient, GenAIRequest } from '@domains/google/genai/contract';
import { FakeReaderEngine } from '@domains/reader/engine/FakeReaderEngine';
import { useGenAIStore } from '@store/useGenAIStore';
import { useToastStore } from '@store/useToastStore';
import { useSmartTOC } from './useSmartTOC';

interface Section {
  id: string;
  label: string;
  text?: string;
}

/** A model that answers each section through `title`, recording what it was sent. */
class FakeModel implements GenAIClient {
  readonly batches: Section[][] = [];
  configured = true;
  constructor(private readonly title: (section: Section, batch: number) => string | undefined) {}
  isConfigured() {
    return this.configured;
  }
  async generateStructured<T>(request: GenAIRequest<T>): Promise<T> {
    const prompt = String(request.prompt);
    const sections = JSON.parse(prompt.slice(prompt.indexOf('Sections:\n') + 10)) as Section[];
    this.batches.push(sections);
    return request.validate(
      sections.flatMap((s) => {
        const title = this.title(s, this.batches.length);
        return title === undefined ? [] : [{ id: s.id, title }];
      }),
    );
  }
  async generateText() {
    return '';
  }
}

const row = (id: string, label: string, subitems?: NavigationItem[]): NavigationItem => ({
  id,
  href: `${id}.xhtml`,
  label,
  ...(subitems ? { subitems } : {}),
});

describe('useSmartTOC', () => {
  const originalClient = getGenAIClient();
  let saved: NavigationItem[] | undefined;
  let toasts: [string, string | undefined][];
  let metadata: Record<string, unknown>;

  beforeEach(() => {
    saved = undefined;
    toasts = [];
    metadata = { title: 'The Book of Roads', language: 'en' };
    vi.spyOn(bookRepository, 'getBookMetadata').mockImplementation(async () => metadata as never);
    vi.spyOn(bookContent, 'updateToc').mockImplementation(async (_id, toc) => {
      saved = toc;
    });
    useGenAIStore.setState({ isEnabled: true });
    useToastStore.setState({ showToast: (message, type) => void toasts.push([String(message), type]) });
  });

  afterEach(() => {
    setGenAIClient(originalClient);
    vi.restoreAllMocks();
  });

  async function enhance(toc: NavigationItem[], model: FakeModel, texts: Record<string, string> = {}) {
    setGenAIClient(model);
    const pages = new Set(toc.flatMap((i) => [i, ...(i.subitems ?? [])]).map((i) => i.href.split('#')[0]));
    const engine = new FakeReaderEngine({
      sections: [...pages].map((href) => ({ href, label: '', text: texts[href] ?? `Text of ${href}` })),
    });
    const shown: NavigationItem[][] = [];
    const { result } = renderHook(() => useSmartTOC(engine, 'book', toc, (t) => void shown.push(t)));
    await act(() => result.current.enhanceTOC());
    expect(result.current).toMatchObject({ isEnhancing: false, progress: null });
    return shown.at(-1);
  }

  it('asks only for the entries without a title and keeps the publisher’s own', async () => {
    const model = new FakeModel((s) => (s.id === 'b' ? 'The Mill' : 'Overwritten'));
    const shown = await enhance([row('a', 'The Shore'), row('b', 'Chapter 2')], model);
    expect(model.batches.map((b) => b.map((s) => s.id))).toEqual([['b']]);
    expect(shown?.map((i) => i.label)).toEqual(['The Shore', 'Chapter 2: The Mill']);
    expect(saved).toEqual(shown);
    expect(toasts).toEqual([['Table of Contents enhanced successfully!', 'success']]);
  });

  it('offers every entry when none lacks a title', async () => {
    const model = new FakeModel((s) => (s.id === 'a' ? 'The Far Shore' : undefined));
    const shown = await enhance([row('a', 'The Shore'), row('b', 'The Mill')], model);
    expect(shown?.map((i) => i.label)).toEqual(['The Far Shore', 'The Mill']);
  });

  it('sends every entry of a book in another language, to be translated', async () => {
    metadata.language = 'zh';
    const model = new FakeModel((s) => `${s.label}!`);
    await enhance([row('a', '海岸'), row('b', '磨坊')], model);
    expect(model.batches[0].map((s) => s.label)).toEqual(['海岸', '磨坊']);
  });

  it('keeps the titles received before a batch failed, and says how many are missing', async () => {
    const model = new FakeModel((s, batch) => {
      if (batch > 1) throw new Error('quota');
      return `Name ${s.label}`;
    });
    const toc = Array.from({ length: 45 }, (_, i) => row(`c${i}`, `${i + 1}`));
    const shown = await enhance(toc, model);
    expect(shown?.[0].label).toBe('1. Name 1');
    expect(shown?.[44].label).toBe('45');
    expect(toasts).toEqual([['Table of Contents enhanced (5 entries got no answer).', 'success']]);
  });

  it('counts the entries whose page has no text', async () => {
    const shown = await enhance([row('a', '1'), row('b', '2')], new FakeModel(() => 'Salt'), { 'b.xhtml': ' ' });
    expect(shown?.map((i) => i.label)).toEqual(['1. Salt', '2']);
    expect(toasts).toEqual([['Table of Contents enhanced (1 entry could not be read).', 'success']]);
  });

  it('does not give one title to every chapter whose anchor is missing from the page', async () => {
    const toc = [1, 2, 3].map((n) => ({ id: `c${n}`, href: `book.xhtml#gone${n}`, label: `Chapter ${n}` }));
    const model = new FakeModel(() => 'Salt');
    const shown = await enhance(toc, model, { 'book.xhtml': 'Salt\nIt was late.' });
    expect(shown?.map((i) => i.label)).toEqual(['Chapter 1: Salt', 'Chapter 2', 'Chapter 3']);
    expect(toasts).toEqual([['Table of Contents enhanced (2 entries could not be read).', 'success']]);
  });

  it('changes nothing when the model fails', async () => {
    const shown = await enhance([row('a', '1')], new FakeModel(() => { throw new Error('offline'); }));
    expect(shown).toBeUndefined();
    expect(saved).toBeUndefined();
    expect(toasts).toEqual([['Failed to enhance TOC.', 'error']]);
  });

  it('asks nothing while AI features are off or have no key', async () => {
    const model = new FakeModel(() => 'x');
    model.configured = false;
    await enhance([row('a', '1')], model);
    useGenAIStore.setState({ isEnabled: false });
    model.configured = true;
    await enhance([row('a', '1')], model);
    expect(model.batches).toEqual([]);
    expect(toasts.map(([, type]) => type)).toEqual(['error', 'error']);
  });

  describe('regression: a rare Han character at the end of the excerpt', () => {
    it('is left out whole instead of being cut in half', async () => {
      metadata = { title: '方言', language: 'zh' };
      const model = new FakeModel((s) => s.label);
      await enhance([row('a', '第一章')], model, { 'a.xhtml': `海${'𠮷'.repeat(400)}` });
      expect(model.batches[0][0].text).toBe(`海${'𠮷'.repeat(249)}`);
    });
  });
});
