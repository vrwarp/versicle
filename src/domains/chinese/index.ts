/**
 * domains/chinese — the self-contained Chinese reading feature module.
 *
 * `registerChineseReading(engine, hooks)` is the ONLY reader-facing entry:
 * the reader core (hooks/useEpubReader, domains/reader) has ZERO imports
 * from this module — the dependency is inverted through the ReaderEngine's
 * content-processor seam (`contentRendered`/`contentDestroyed` events), and
 * the app layer (src/app/reader/useReaderController) registers the feature
 * only for Chinese books.
 *
 * CH-8 interim helper: `getBookBaseLanguage` normalizes BCP-47-ish
 * inventory values ('zh-CN', 'zh_TW', 'ZH') to their base subtag so an
 * exact-match activation check ('zh-CN' ≠ 'zh' → no pinyin) cannot skip
 * them.
 */
import { normalizeLanguageCode } from '@lib/language-utils';
import type { ReaderEngine } from '@domains/reader/engine/ReaderEngine';
import {
  ChineseContentProcessor,
  type ChineseReadingHooks,
} from './engine/ChineseContentProcessor';

export type { ChineseReadingHooks };
export { HAN_RE, ensurePinyin, getPinyin } from './engine/PinyinGeometryEngine';

/** Handle returned by {@link registerChineseReading}. */
export interface ChineseReadingRegistration {
  /** Re-run the content pass (preference / book-language change). */
  refresh(): void;
  /** Unsubscribe from the engine and drop all positions. */
  dispose(): void;
}

/**
 * Wire the Chinese reading pass to a reader engine. Call from the app
 * composition layer, and only when the book's base language is 'zh'.
 */
export function registerChineseReading(
  engine: ReaderEngine,
  hooks: ChineseReadingHooks,
): ChineseReadingRegistration {
  const processor = new ChineseContentProcessor(engine, hooks);
  processor.start();
  return {
    refresh: () => processor.refresh(),
    dispose: () => processor.dispose(),
  };
}

/**
 * Base language subtag of a book's inventory `language` value (CH-8 interim
 * helper), 'en' when absent. The value is normalized again here because an
 * entry synced from an earlier build holds the tag as the book declared it
 * (`zho`, `cmn-Hans`).
 */
export function getBookBaseLanguage(language: string | null | undefined): string {
  return normalizeLanguageCode(language);
}
