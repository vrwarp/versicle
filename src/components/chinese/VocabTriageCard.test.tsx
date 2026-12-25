import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VocabTriageCard } from './VocabTriageCard';
import { dictionary, type DictEntryTuple } from '@data/repos/dictionary';
import { META_IMPORTED_AT } from '@domains/chinese/dictionary/importDictionary';
import { KeyboardShortcutHost } from '@app/shortcuts/KeyboardShortcutHost';
import { getDictionaryService } from '@domains/chinese/dictionary/DictionaryService';
import { useVocabularyStore } from '@store/useVocabularyStore';
import { useReaderUIStore } from '@store/useReaderUIStore';

const ROWS: [string, DictEntryTuple][] = [
  ['还', ['Huan2 / hai2 / huan2', 'surname Huan | still; yet | to pay back']],
  ['银', ['yin2', 'silver']],
  ['行', ['hang2 / heng2 / xing2', 'row; line | to walk; to go']],
  ['银行', ['yin2 hang2', 'bank; CL:家[jia1]']],
];

/** The card really reads IndexedDB and really loads lazy chunks: allow for a busy machine. */
const LOADED = { timeout: 5000 };

async function seedDictionary() {
  await dictionary.bulkPutEntries(ROWS);
  await dictionary.setMeta(META_IMPORTED_AT, 1);
}

function tile(char: string, nth = 0): HTMLElement {
  const tiles = screen
    .getAllByRole('button')
    .filter((button) => button.hasAttribute('aria-pressed') && button.textContent?.includes(char));
  return tiles[nth];
}

/** The real pinyin engine and the real dictionary repository, seeded with a few CC-CEDICT rows. */
describe('VocabTriageCard on the real dictionary', () => {
  beforeEach(async () => {
    await dictionary.clearAll();
    useVocabularyStore.setState({ knownCharacters: {} });
  });

  // First in the file: the service keeps "ready" for the life of the page.
  it('regression: a failed dictionary import can be retried from the card', async () => {
    // jsdom has no Worker, so the import cannot start: the failure is real.
    render(<VocabTriageCard text="银行" />);
    const retry = await screen.findByRole('button', { name: 'Try again' }, LOADED);
    expect(screen.getByText(/Couldn’t load meanings/)).toBeTruthy();
    // The readings are not the dictionary's.
    await waitFor(() => expect(tile('银').textContent).toBe('yín银'), LOADED);

    await seedDictionary();
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByText(/Looking up|Couldn’t load/)).toBeNull(), LOADED);
    fireEvent.click(screen.getByRole('button', { name: 'Show meaning of 银' }));
    expect((await screen.findByTestId('vocab-tile-details')).textContent).toContain('silver');
  });

  it('regression: tiles show the reading in context, not the first one in the dictionary', async () => {
    await seedDictionary();
    render(<VocabTriageCard text="还在步行去银行" />);
    await waitFor(() => expect(tile('还').textContent).toBe('hái还'), LOADED);
    expect(tile('行', 0).textContent).toBe('xíng行');
    expect(tile('行', 1).textContent).toBe('háng行');
  });

  it('regression: readings in the details carry tone marks, not CC-CEDICT numbers', async () => {
    await seedDictionary();
    render(<VocabTriageCard text="银行" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show meaning of 银' }, LOADED));
    const details = await screen.findByTestId('vocab-tile-details');
    await waitFor(() => expect(details.textContent).toContain('silver'), LOADED);
    expect(details.textContent).toContain('[yín]');
    expect(details.textContent).toContain('银行 [yín háng]');
    expect(details.textContent).toContain('CL:家[jiā]');
  });

  it('regression: marking a character known does not open its meaning', async () => {
    await seedDictionary();
    render(<VocabTriageCard text="银行" />);
    await screen.findByRole('button', { name: 'Show meaning of 银' }, LOADED);
    fireEvent.click(tile('银'));
    expect(tile('银').getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByTestId('vocab-tile-details')).toBeNull();
    // The details button stands beside the toggle, not inside it.
    expect(tile('银').querySelector('button')).toBeNull();
  });
});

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
