import { beforeEach, describe, expect, it } from 'vitest';
import { useVocabularyStore } from './useVocabularyStore';

const known = () => useVocabularyStore.getState().knownCharacters;

describe('useVocabularyStore', () => {
  beforeEach(() => useVocabularyStore.setState({ knownCharacters: {} }));

  it('stores one entry for a character whichever script it is marked in', () => {
    useVocabularyStore.getState().markAsKnown('書');
    useVocabularyStore.getState().markAsKnown('书');
    expect(Object.keys(known())).toEqual(['书']);
  });

  describe('regression: a mark stored under the key of an earlier table', () => {
    // 裡 was once keyed as 裏, and is now keyed as 里.
    beforeEach(() => useVocabularyStore.setState({ knownCharacters: { 裏: 1, 书: 2 } }));

    it('is switched off by one toggle', () => {
      useVocabularyStore.getState().toggleKnownCharacter('里');
      expect(known()).toEqual({ 书: 2 });
    });

    it('does not survive being marked again and then unmarked', () => {
      useVocabularyStore.getState().markAsKnown('裡');
      useVocabularyStore.getState().markAsUnknown('裡');
      expect(known()).toEqual({ 书: 2 });
    });
  });
});
