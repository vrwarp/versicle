/**
 * VocabTriageCard suite (jsdom): the real pinyin engine and the real dictionary
 * repository, seeded with a few CC-CEDICT rows in their compiled form.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { dictionary, type DictEntryTuple } from '@data/repos/dictionary';
import { META_IMPORTED_AT } from '@domains/chinese/dictionary/importDictionary';
import { useVocabularyStore } from '@store/useVocabularyStore';
import { VocabTriageCard } from './VocabTriageCard';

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

describe('VocabTriageCard', () => {
  beforeEach(async () => {
    await dictionary.clearAll();
    useVocabularyStore.setState({ knownCharacters: {} });
  });

  // First in the file: the service keeps "ready" for the life of the page.
  it('regression: a failed dictionary import can be retried from the card', async () => {
    // jsdom has no Worker, so the import cannot start: the failure is real.
    render(<VocabTriageCard text="银行" />);
    const retry = await screen.findByRole('button', { name: 'Try again' }, LOADED);
    expect(screen.getByText(/Dictionary unavailable/)).toBeTruthy();
    // The readings are not the dictionary's, and no button opens an empty meaning.
    await waitFor(() => expect(tile('银').textContent).toBe('yín银'), LOADED);
    expect(screen.queryByRole('button', { name: /Show the meaning/ })).toBeNull();

    await seedDictionary();
    fireEvent.click(retry);
    expect(await screen.findByRole('button', { name: 'Show the meaning of 银' }, LOADED)).toBeTruthy();
    expect(screen.queryByText(/Dictionary unavailable/)).toBeNull();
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
    fireEvent.click(await screen.findByRole('button', { name: 'Show the meaning of 银' }, LOADED));
    const details = await screen.findByTestId('vocab-tile-details');
    expect(details.textContent).toContain('[yín]');
    expect(details.textContent).toContain('银行 [yín háng]');
    expect(details.textContent).toContain('CL:家[jiā]');
  });

  it('regression: marking a character known does not open its meaning', async () => {
    await seedDictionary();
    render(<VocabTriageCard text="银行" />);
    await screen.findByRole('button', { name: 'Show the meaning of 银' }, LOADED);
    fireEvent.click(tile('银'));
    expect(tile('银').getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByTestId('vocab-tile-details')).toBeNull();
    // The details button stands beside the toggle, not inside it.
    expect(tile('银').querySelector('button')).toBeNull();
  });
});
