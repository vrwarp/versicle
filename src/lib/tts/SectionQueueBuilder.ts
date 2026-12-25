/**
 * SectionQueueBuilder — the PURE queue builder:
 * `(sentences, settings, options) → {queue, title}`. No ports, no side
 * effects — the HOST (PlaybackController) fetches content, resolves the
 * title, and writes the reader UI; this module only transforms.
 *
 * The empty-section filler is deterministic and keyed by book language
 * (./emptySectionMessages).
 */
import { TextSegmenter } from './TextSegmenter';
import type { SentenceNode } from '~types/tts-content';
import type { TTSQueueItem } from '~types/tts';
import { emptySectionMessage } from './emptySectionMessages';
import { Sanitizer } from './processors/Sanitizer';

export interface QueueBuildSettings {
    /** Merged custom + (when enabled) Bible abbreviations — see AbbreviationMerger. */
    abbreviations: string[];
    alwaysMerge: string[];
    sentenceStarters: string[];
    minSentenceLength: number;
    /** Book language (BCP-47 or bare code) — drives segmentation + filler locale. */
    language: string;
    /** The "Skip URLs & Citations" setting (default off = sentences as stored). */
    sanitize?: boolean;
}

export interface QueueBuildOptions {
    /** Resolved section title (resolveSectionTitle); undefined → `Section N` fallback. */
    sectionTitle?: string;
    /** Zero-based section index (drives the `Section N` fallback). */
    sectionIndex: number;
    prerollEnabled: boolean;
    /** Current playback speed — used for the preroll's reading-time estimate. */
    speed: number;
    /** The section's character count — used for the preroll's word-count estimate. */
    characterCount: number;
}

export interface SectionQueue {
    queue: TTSQueueItem[];
    /** The final display title (input title or the generic fallback). */
    title: string;
}

/** Scene breaks ("* * *") and stray punctuation: an utterance of these is silence, or stalls the voice. */
const NOTHING_TO_SAY = new RegExp(
    // Ornaments a voice would name ("tilde", "black diamond"): rules, geometric shapes, stars,
    // florets. Ticks, crosses and emoji carry meaning and stay.
    String.raw`^(?:[\s\p{P}~∼～]|(?!\p{Emoji})[\u2500-\u25ff\u2605\u2606\u2720-\u2775\u{1f650}-\u{1f67f}])*$`, 'u',
);

/** The arrow back to the text that closes a note ("See Smith, p. 12. ↩"). In "press ↩" it is a key, and stays. */
const RETURN_ARROWS = /(^|[.!?…][\p{Pe}\p{Pf}"']*)(?:\s*↩[\ufe0e\ufe0f]?)+\s*$/u;

/**
 * Builds the playable queue for one section from its prepared sentences.
 * Pure: same inputs → same queue.
 */
export function buildSectionQueue(
    sentences: ReadonlyArray<SentenceNode>,
    settings: QueueBuildSettings,
    options: QueueBuildOptions,
): SectionQueue {
    const title = options.sectionTitle || `Section ${options.sectionIndex + 1}`;
    const queue: TTSQueueItem[] = [];

    // "Skip URLs & Citations", applied at PLAY time as well as at import.
    // Import bakes the setting into the stored sentences, so switching it on
    // later did nothing for books already in the library. Sanitizing is
    // idempotent, so sentences that were cleaned at import pass unchanged.
    // (Switching it OFF still needs a re-import: removed text is not stored.)
    if (settings.sanitize) {
        sentences = sentences.map((s) => {
            const text = Sanitizer.sanitize(s.text);
            return text === s.text ? s : { ...s, text };
        });
    }
    sentences = sentences.map((s) => (s.text.includes('↩') ? { ...s, text: s.text.replace(RETURN_ARROWS, '$1') } : s));
    sentences = sentences.filter((s) => !NOTHING_TO_SAY.test(s.text));

    if (sentences.length > 0) {
        // Dynamic Refinement: merge segments based on current settings.
        const finalSentences = TextSegmenter.refineSegments(
            sentences as SentenceNode[],
            settings.abbreviations,
            settings.alwaysMerge,
            settings.sentenceStarters,
            settings.minSentenceLength,
            settings.language,
        );

        if (options.prerollEnabled) {
            const prerollText = isChinese(settings.language)
                ? generateChinesePreroll(title, options.characterCount, options.speed)
                : generatePreroll(title, Math.round(options.characterCount / 5), options.speed);
            queue.push({
                text: prerollText,
                cfi: null,
                isPreroll: true,
                title,
            });
        }

        finalSentences.forEach((s) => {
            if (s.cfi) {
                queue.push({
                    text: s.text,
                    cfi: s.cfi,
                    sourceIndices: s.sourceIndices,
                    isSkipped: false,
                    title,
                });
            }
        });
    } else {
        // Empty chapter: one deterministic, language-keyed informational item.
        queue.push({
            text: emptySectionMessage(settings.language),
            cfi: null,
            isPreroll: true,
            title,
        });
    }

    return { queue, title };
}

/** A title that already ends its own sentence ("Who Goes There?"), inside a closing quote or not. */
const ENDS_SENTENCE = /[.!?…。！？][\s\p{Pe}\p{Pf}"']*$/u;

/**
 * Generates a spoken preroll message estimating the reading time.
 *
 * @param chapterTitle The title of the chapter.
 * @param wordCount The word count of the chapter.
 * @param speed The playback speed.
 * @returns The formatted string.
 */
export function generatePreroll(chapterTitle: string, wordCount: number, speed: number = 1.0): string {
    const WORDS_PER_MINUTE = 180;
    const adjustedWpm = WORDS_PER_MINUTE * speed;
    const minutes = Math.max(1, Math.round(wordCount / adjustedWpm));
    return `${chapterTitle}${ENDS_SENTENCE.test(chapterTitle) ? '' : '.'} Estimated reading time: ${minutes} minute${minutes === 1 ? '' : 's'}.`;
}

const isChinese = (language: string | undefined): boolean =>
    (language || '').toLowerCase().split(/[-_]/)[0] === 'zh';

/**
 * The Chinese announcement. The English one was spoken by a zh voice in
 * Chinese books, and its estimate divided characters by 5 to get "words" —
 * a Chinese character is roughly a word, so the time came out several times
 * too short. 300 characters a minute matches the remaining-time estimate the
 * audio pill shows for CJK (useSectionDuration).
 */
function generateChinesePreroll(chapterTitle: string, characterCount: number, speed: number = 1.0): string {
    const CHARACTERS_PER_MINUTE = 300;
    const minutes = Math.max(1, Math.round(characterCount / (CHARACTERS_PER_MINUTE * speed)));
    return `${chapterTitle}${ENDS_SENTENCE.test(chapterTitle) ? '' : '。'}預計朗讀時間：${minutes} 分鐘。`;
}
