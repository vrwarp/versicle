import { render, screen, within, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { VocabTriageCard } from './VocabTriageCard';
import { useVocabularyStore } from '@store/useVocabularyStore';
import type { DictEntryTuple } from '@data/repos/dictionary';
import { findCompoundWords } from '@domains/chinese/dictionary/compoundLookup';

const { entries } = vi.hoisted(() => ({ entries: new Map<string, DictEntryTuple>() }));

vi.mock('@domains/chinese/dictionary/DictionaryService', () => {
  const lookup = async (words: readonly string[]) =>
    new Map(words.flatMap((word) => {
      const entry = entries.get(word);
      return entry ? [[word, entry] as const] : [];
    }));
  return {
    getDictionaryService: () => ({
      subscribe: () => () => {},
      ensureReady: async () => {},
      getEntries: lookup,
      getCompounds: (text: string, indices: readonly number[]) =>
        findCompoundWords(text, indices, lookup),
    }),
  };
});

describe('VocabTriageCard', () => {
  beforeEach(() => {
    entries.clear();
    useVocabularyStore.setState({ knownCharacters: {} });
  });

  const tile = (char: string) =>
    screen.getAllByRole('button').find((b) => b.hasAttribute('aria-pressed') && b.textContent?.includes(char))!;

  it('regression: a polyphonic character shows the reading of its word', async () => {
    entries.set('银', ['yín', 'silver']);
    entries.set('行', ['xíng / háng', 'to walk | row; profession']);
    entries.set('银行', ['yín háng', 'bank']);
    render(<VocabTriageCard text="银行" />);
    // The overlay in the book reads háng above the same glyph.
    await waitFor(() => expect(within(tile('行')).getByText('háng')).toBeInTheDocument());
    expect(within(tile('行')).queryByText('xíng')).toBeNull();
  });

  it('keeps the first standalone reading when no compound settles it', async () => {
    entries.set('行', ['xíng / háng', 'to walk | row; profession']);
    render(<VocabTriageCard text="行" />);
    await waitFor(() => expect(within(tile('行')).getByText('xíng')).toBeInTheDocument());
  });

  it('regression: no button is nested in another, and each details button names its character', () => {
    const { container } = render(<VocabTriageCard text="银行" />);
    expect(container.querySelector('button button')).toBeNull();
    expect(screen.getByRole('button', { name: 'Show details for 银' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show details for 行' })).toBeInTheDocument();
  });

  it('regression: Traditional text is tagged zh-Hant for its glyph shapes', () => {
    const { container, rerender } = render(<VocabTriageCard text="銀行" />);
    expect(container.querySelector('[lang="zh-Hant"]')).toHaveTextContent('銀');
    rerender(<VocabTriageCard text="银行" />);
    expect(container.querySelector('[lang="zh-Hant"]')).toBeNull();
    expect(container.querySelector('[lang="zh"]')).toHaveTextContent('银');
  });
});
