import { useState, useCallback } from 'react';
import type { ReaderEngine } from '@domains/reader/engine/ReaderEngine';
import type { NavigationItem } from '~types/book';
import { getGenAIClient } from '@domains/google';
import { bookContent } from '@data/repos/bookContent';
import { bookRepository } from '@app/repositories/BookRepository';
import { useGenAIStore } from '@store/useGenAIStore';
import { useToastStore } from '@store/useToastStore';
import { useLibraryStore } from '@store/useLibraryStore';
import { createLogger } from '@lib/logger';
import { applyTitles, openingExcerpt, planTitleRequests, type TitleRequest } from '@lib/epub/structure/titleRequests';
import { isLowQualityLabel } from '@lib/epub/structure/tocLabels';
import type { TocSectionInput } from '@domains/google/genai/features/tocTitles';

const logger = createLogger('useSmartTOC');

interface UseSmartTOCResult {
  enhanceTOC: () => Promise<void>;
  isEnhancing: boolean;
  progress: { current: number; total: number } | null;
}

export function useSmartTOC(
  engine: ReaderEngine | null,
  bookId: string | undefined,
  originalToc: NavigationItem[],
  setSyntheticToc: (toc: NavigationItem[]) => void
): UseSmartTOCResult {
  const [isEnhancing, setIsEnhancing] = useState(false);
  const [progress, setProgress] = useState<{ current: number; total: number } | null>(null);
  // Scoped selector: a bare useGenAIStore() call would subscribe this hook
  // to the WHOLE GenAI store — including its 500-entry `logs` ring buffer,
  // which the TTS worker bridge and embedding pipeline append to during
  // playback. ReaderSidebars calls this hook unconditionally, so every log
  // line would re-render the sidebars (and the open TOC tree) mid-reading.
  const isAIEnabled = useGenAIStore((state) => state.isEnabled);
  const showToast = useToastStore((state) => state.showToast);

  const enhanceTOC = useCallback(async () => {
    if (!engine || !bookId) {
      showToast('Book not loaded', 'error');
      return;
    }

    if (!isAIEnabled || !getGenAIClient().isConfigured()) {
      showToast('AI features are disabled or not configured. Please check Settings.', 'error');
      return;
    }

    setIsEnhancing(true);
    try {
      const bookMetadata = await bookRepository.getBookMetadata(bookId);
      const bookTitle = bookMetadata?.title || 'Unknown Book';
      const language = bookMetadata?.language;
      // Titles of a book in another language are translated, so every entry
      // is asked for; otherwise only the ones that need a title.
      const translate = !!language && !language.startsWith('en');
      const requests = planTitleRequests(originalToc, translate);
      // Each entry counts twice: read from the book, then named by the model.
      const total = requests.length * 2;
      setProgress({ current: 0, total });

      const { sections, unreadable } = await readSections(engine, requests, bookTitle, (current) =>
        setProgress({ current, total }),
      );
      if (sections.length === 0) {
        throw new Error('No readable content found in sections.');
      }

      // Deep feature import (first-use loading — the feature module's zod
      // schemas must stay out of the static graph).
      const { generateTocTitles } = await import('@domains/google/genai/features/tocTitles');
      let processed = 0;
      const generatedTitles = await generateTocTitles(getGenAIClient(), sections, { bookTitle, language }, (count) => {
        processed = count;
        setProgress({ current: requests.length + count, total });
      });

      const newToc = applyTitles(originalToc, new Map(generatedTitles.map(({ id, title }) => [id, title])));

      await persistStoredToc(bookId, newToc);

      setSyntheticToc(newToc);
      const skipped = [
        unreadable > 0 && `${countEntries(unreadable)} could not be read`,
        processed < sections.length && `${countEntries(sections.length - processed)} got no answer`,
      ].filter(Boolean);
      showToast(
        skipped.length > 0
          ? `Table of Contents enhanced (${skipped.join(', ')}).`
          : 'Table of Contents enhanced successfully!',
        'success',
      );

    } catch (error) {
      logger.error('Failed to enhance TOC:', error);
      showToast('Failed to enhance TOC.', 'error');
    } finally {
      setIsEnhancing(false);
      setProgress(null);
    }
  }, [engine, bookId, originalToc, isAIEnabled, setSyntheticToc, showToast]);

  return { enhanceTOC, isEnhancing, progress };
}

/**
 * Persist a book's stored TOC (static_structure.toc — the reader's
 * "synthetic" TOC) and patch the library's static-metadata cache so open
 * views see it without a reload. Shared by Enhance TOC and the reader's
 * open-time TOC self-heal (useTocController).
 */
export async function persistStoredToc(bookId: string, toc: NavigationItem[]): Promise<void> {
  await bookContent.updateToc(bookId, toc);
  useLibraryStore.setState((state) => {
    if (!state.staticMetadata[bookId]) return state;
    return {
      staticMetadata: {
        ...state.staticMetadata,
        [bookId]: { ...state.staticMetadata[bookId], syntheticToc: toc },
      },
    };
  });
}

const countEntries = (count: number) => `${count} ${count === 1 ? 'entry' : 'entries'}`;

/** Text sent per entry: the heading and the first lines under it. */
const EXCERPT_LENGTH = 500;
/** The first half of a surrogate pair whose second half was cut off. */
const HALF_CHARACTER = /[\uD800-\uDBFF]$/;

/**
 * Read the opening of every requested entry. Entries whose anchors are missing
 * from the page all read its first lines; those lines can name only one of
 * them, so further untitled ones count as unreadable rather than all getting
 * the same title.
 */
async function readSections(
  engine: ReaderEngine,
  requests: readonly TitleRequest[],
  bookTitle: string,
  onProgress: (read: number) => void,
): Promise<{ sections: TocSectionInput[]; unreadable: number }> {
  const excerpts = new Map<string, string>();
  const sent = new Set<string>();
  const sections: TocSectionInput[] = [];
  let unreadable = 0;
  for (const [index, { href, ...entry }] of requests.entries()) {
    if (href === null) {
      sections.push(entry);
    } else {
      let text = excerpts.get(href);
      if (text === undefined) {
        try {
          // Section text via the engine port (no re-unzip), from the entry's own anchor on.
          // The cut counts UTF-16 units and can halve a rare Han character.
          text = openingExcerpt(await engine.loadSectionText(href), bookTitle, EXCERPT_LENGTH).replace(HALF_CHARACTER, '');
        } catch (e) {
          logger.warn(`Failed to process TOC item: ${entry.label}`, e);
          text = '';
        }
        excerpts.set(href, text);
      }
      const repeated = sent.has(text) && isLowQualityLabel(entry.label);
      if (text && !repeated) {
        sections.push({ ...entry, text });
        sent.add(text);
      } else {
        unreadable++;
      }
    }
    onProgress(index + 1);
  }
  return { sections, unreadable };
}
