import { describe, it, expect, vi, beforeEach } from 'vitest';
import { compareTitles } from '@kernel/locale/format';
import { collationRanks } from './libraryOrder';

// The real collation, counted.
vi.mock('@kernel/locale/format', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@kernel/locale/format')>();
  return { ...actual, compareTitles: vi.fn(actual.compareTitles) };
});

const TITLES = ['Book 10', 'book 2', 'Émile', 'emile', '', 'Zoo', 'BOOK 2', 'apple', 'Émile'];
const shelf = (titles: string[]) => titles.map((title, id) => ({ id, title }));

const byRank = (books: ReturnType<typeof shelf>) => {
  const ranks = collationRanks(books, 'title');
  return [...books].sort((a, b) => (ranks.get(a.title) ?? 0) - (ranks.get(b.title) ?? 0));
};
const byCollator = (books: ReturnType<typeof shelf>) =>
  [...books].sort((a, b) => compareTitles(a.title, b.title));

describe('collationRanks', () => {
  beforeEach(() => {
    vi.mocked(compareTitles).mockClear();
  });

  it('orders exactly as the collator does, ties included', () => {
    const books = shelf(TITLES);
    expect(byRank(books)).toEqual(byCollator(books));
    expect(byRank([...books].reverse())).toEqual(byCollator([...books].reverse()));
  });

  it('orders exactly as the collator does after titles come and go', () => {
    byRank(shelf(TITLES));
    const changed = shelf(['Middle', ...TITLES.slice(3), 'Aardvark', 'book 9']);
    expect(byRank(changed)).toEqual(byCollator(changed));
  });

  it('collates nothing while the strings are known, whatever the order or subset', () => {
    const books = shelf(TITLES);
    byRank(books);
    vi.mocked(compareTitles).mockClear();

    byRank([...books].reverse());
    byRank(books.slice(2, 5));
    expect(compareTitles).not.toHaveBeenCalled();
  });

  it('merges one new title in about one comparison per title, not a full sort', () => {
    const many = Array.from({ length: 1000 }, (_, i) => `Title ${(i * 7919) % 1000}`);
    byRank(shelf(many));
    vi.mocked(compareTitles).mockClear();

    byRank(shelf([...many, 'Title 500 and a half']));
    expect(vi.mocked(compareTitles).mock.calls.length).toBeLessThan(3000);
  });

  it('ranks titles and authors apart', () => {
    const books = [{ title: 'A', author: 'Z' }, { title: 'B', author: 'Y' }];
    const authors = collationRanks(books, 'author');
    expect((authors.get('Y') ?? 0) < (authors.get('Z') ?? 0)).toBe(true);
    const titles = collationRanks(books, 'title');
    expect((titles.get('A') ?? 0) < (titles.get('B') ?? 0)).toBe(true);
  });
});
