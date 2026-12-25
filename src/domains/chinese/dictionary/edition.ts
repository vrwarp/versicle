import lock from '../../../../scripts/cedict.lock.json';

/** `COMPILER_VERSION` of scripts/compile-dict.cjs; the DictionaryService suite holds them equal. */
export const DICTIONARY_COMPILER_VERSION = 3;

/** Which compiled dictionary this build ships. An imported one that differs is replaced. */
export const DICTIONARY_EDITION = `${lock.releaseDate}-${DICTIONARY_COMPILER_VERSION}`;
