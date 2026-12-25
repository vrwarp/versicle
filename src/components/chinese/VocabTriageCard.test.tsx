import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VocabTriageCard } from './VocabTriageCard';
import { KeyboardShortcutHost } from '@app/shortcuts/KeyboardShortcutHost';
import { getDictionaryService } from '@domains/chinese/dictionary/DictionaryService';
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
});
