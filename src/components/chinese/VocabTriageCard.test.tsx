import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VocabTriageCard } from './VocabTriageCard';
import { KeyboardShortcutHost } from '@app/shortcuts/KeyboardShortcutHost';
import { getDictionaryService } from '@domains/chinese/dictionary/DictionaryService';
import { findCompoundWords } from '@domains/chinese/dictionary/compoundLookup';
import type { DictEntryTuple } from '@data/repos/dictionary';
import { useVocabularyStore } from '@store/useVocabularyStore';
import { useReaderUIStore } from '@store/useReaderUIStore';

describe('VocabTriageCard', () => {
  const service = getDictionaryService();
  const dispatchCompass = vi.fn();

  beforeEach(() => {
    useVocabularyStore.setState({ knownCharacters: {} });
    useReaderUIStore.setState({ dispatchCompass });
    vi.spyOn(service, 'ensureReady').mockResolvedValue(undefined);
    vi.spyOn(service, 'getEntries').mockResolvedValue(new Map([['中', ['zhōng', 'middle']]]));
    vi.spyOn(service, 'getCompounds').mockResolvedValue(new Map());
  });
  afterEach(() => {
    vi.restoreAllMocks();
    dispatchCompass.mockClear();
  });

  describe('regression: the meaning button is separate from the known toggle', () => {
    it('opens the meaning without marking the character, and is not nested in the tile', async () => {
      render(<VocabTriageCard text="中" />);
      const tile = await screen.findByRole('button', { name: /zhōng/ });
      const info = screen.getByRole('button', { name: 'Show meaning of 中' });
      expect(tile).not.toContainElement(info);

      fireEvent.click(info);
      expect(await screen.findByText('middle')).toBeInTheDocument();
      expect(tile).toHaveAttribute('aria-pressed', 'false');

      fireEvent.click(info);
      await waitFor(() => expect(screen.queryByText('middle')).not.toBeInTheDocument());
    });

    it('marks the character without opening the meaning', async () => {
      render(<VocabTriageCard text="中" />);
      const tile = await screen.findByRole('button', { name: /zhōng/ });
      fireEvent.click(tile);
      expect(tile).toHaveAttribute('aria-pressed', 'true');
      expect(screen.queryByText('middle')).not.toBeInTheDocument();
    });
  });

  describe('regression: a failed dictionary can be tried again', () => {
    it('says so, keeps the tiles, and loads on retry', async () => {
      vi.spyOn(service, 'ensureReady').mockRejectedValueOnce(new Error('offline'));
      render(<VocabTriageCard text="中" />);
      const retry = await screen.findByRole('button', { name: 'Try again' });
      expect(screen.getByRole('status')).toHaveTextContent('Couldn’t load meanings');

      fireEvent.click(screen.getByRole('button', { name: 'Show meaning of 中' }));
      expect(await screen.findByText('The dictionary could not be loaded.')).toBeInTheDocument();

      fireEvent.click(retry);
      expect(await screen.findByText('middle')).toBeInTheDocument();
      expect(screen.getByRole('status')).toBeEmptyDOMElement();
    });
  });

  describe('regression: Escape', () => {
    it('closes an open meaning first, then the card', async () => {
      render(<><KeyboardShortcutHost /><VocabTriageCard text="中" /></>);
      const info = await screen.findByRole('button', { name: 'Show meaning of 中' });
      fireEvent.click(info);
      const meaning = await screen.findByRole('dialog', { name: 'Meaning of 中' });
      fireEvent.keyDown(meaning, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(dispatchCompass).not.toHaveBeenCalled();

      fireEvent.keyDown(info, { key: 'Escape' });
      expect(dispatchCompass).toHaveBeenCalledWith({ type: 'DISMISSED' });
    });
  });

  describe('regression: readings and glyphs follow the selected text', () => {
    const entries = new Map<string, DictEntryTuple>();
    beforeEach(() => {
      entries.clear();
      const lookup = async (words: readonly string[]) =>
        new Map(words.flatMap((word) => {
          const entry = entries.get(word);
          return entry ? [[word, entry] as const] : [];
        }));
      vi.spyOn(service, 'getEntries').mockImplementation(lookup);
      vi.spyOn(service, 'getCompounds').mockImplementation((text, indices) => findCompoundWords(text, indices, lookup));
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
      expect(screen.getByRole('button', { name: 'Show meaning of 银' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Show meaning of 行' })).toBeInTheDocument();
    });

    it('regression: Traditional text is tagged zh-Hant for its glyph shapes', () => {
      const { container, rerender } = render(<VocabTriageCard text="銀行" />);
      expect(container.querySelector('[lang="zh-Hant"]')).toHaveTextContent('銀');
      rerender(<VocabTriageCard text="银行" />);
      expect(container.querySelector('[lang="zh-Hant"]')).toBeNull();
      expect(container.querySelector('[lang="zh"]')).toHaveTextContent('银');
    });
  });
});
