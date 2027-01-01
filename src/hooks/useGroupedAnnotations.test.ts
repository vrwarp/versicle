import { beforeEach, describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useAnnotationStore } from '@store/useAnnotationStore';
import { useBookStore } from '@store/useBookStore';
import { makeInventoryItem } from '@test/harness';
import type { UserAnnotation } from '~types/user-data';
import { useGroupedAnnotations } from './useGroupedAnnotations';

const note = (id: string, bookId: string, text: string, created: number): UserAnnotation => ({
  id,
  bookId,
  text,
  created,
  cfiRange: `epubcfi(/6/2!/4/${created})`,
  type: 'highlight',
  color: 'yellow',
});

const found = (query: string) =>
  renderHook(() => useGroupedAnnotations(query)).result.current.map((g) => [g.bookId, g.annotations.map((a) => a.id)]);

describe('useGroupedAnnotations', () => {
  beforeEach(() => {
    useBookStore.setState({
      books: {
        whale: makeInventoryItem({ bookId: 'whale', title: 'Moby Dick', author: 'Herman Melville' }),
        renamed: makeInventoryItem({ bookId: 'renamed', title: 'file_0042', author: '', customTitle: 'Emma', customAuthor: 'Jane Austen' }),
      },
    });
    useAnnotationStore.setState({
      annotations: {
        a1: note('a1', 'whale', 'Call me Ishmael', 1),
        a2: note('a2', 'whale', 'the great flood-gates', 2),
        a3: note('a3', 'renamed', 'handsome, clever, and rich', 3),
      },
    });
  });

  it('groups by book, most recent book first', () => {
    expect(found('')).toEqual([['renamed', ['a3']], ['whale', ['a1', 'a2']]]);
  });

  it('matches the text of a highlight', () => {
    expect(found('ishmael')).toEqual([['whale', ['a1']]]);
  });

  it('finds every note of a book by its title or author', () => {
    expect(found('moby')).toEqual([['whale', ['a1', 'a2']]]);
    expect(found('MELVILLE')).toEqual([['whale', ['a1', 'a2']]]);
  });

  it('searches the title and author the reader sees, not the ones they replaced', () => {
    expect(found('austen')).toEqual([['renamed', ['a3']]]);
    expect(found('file_0042')).toEqual([]);
  });

  it('returns nothing when neither the book nor the note matches', () => {
    expect(found('dracula')).toEqual([]);
  });

  describe('regression: book title and author are folded like the query', () => {
    beforeEach(() => {
      useBookStore.setState({
        books: {
          mis: makeInventoryItem({ bookId: 'mis', title: 'Les Mis\u00e9rables', author: 'Victor Hugo' }),
          tale: makeInventoryItem({ bookId: 'tale', title: 'The Handmaid\u2019s Tale', author: 'Margaret Atwood' }),
        },
      });
      useAnnotationStore.setState({
        annotations: {
          m1: note('m1', 'mis', 'To love another person', 1),
          t1: note('t1', 'tale', 'Nolite te bastardes', 2),
        },
      });
    });

    it('finds a book by its accented title, typed with or without the accent', () => {
      expect(found('Les Mis\u00e9rables')).toEqual([['mis', ['m1']]]);
      expect(found('miserables')).toEqual([['mis', ['m1']]]);
    });

    it('finds a book whose title has a curly apostrophe', () => {
      expect(found("handmaid's")).toEqual([['tale', ['t1']]]);
      expect(found('Handmaid\u2019s Tale')).toEqual([['tale', ['t1']]]);
    });
  });
});
