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
import { chineseScriptOf, type ChineseScript } from './chineseScript';
import { emptySectionMessage } from './emptySectionMessages';
import { SPEECH_UNITS_PER_MINUTE, speechLength } from './speechLength';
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

/**
 * Builds the playable queue for one section from its prepared sentences.
 * Pure: same inputs → same queue.
 */
export function buildSectionQueue(
    sentences: ReadonlyArray<SentenceNode>,
    settings: QueueBuildSettings,
    options: QueueBuildOptions,
): SectionQueue {
    const queue: TTSQueueItem[] = [];
    const givenTitle = options.sectionTitle || `Section ${options.sectionIndex + 1}`;
    const script = chineseScriptOf(settings.language, [givenTitle, ...sentences.map((s) => s.text)]);
    const title = script ? chineseTitle(givenTitle, script) : givenTitle;

    // "Skip URLs & Citations", applied at PLAY time as well as at import.
    // Import bakes the setting into the stored sentences, so switching it on
    // later did nothing for books already in the library. Sanitizing is
    // idempotent, so sentences that were cleaned at import pass unchanged.
    // (Switching it OFF still needs a re-import: removed text is not stored.)
    if (settings.sanitize) {
        sentences = sentences
            .map((s) => {
                const text = Sanitizer.sanitize(s.text);
                return text === s.text ? s : { ...s, text };
            })
            .filter((s) => s.text.trim().length > 0);
    }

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
            const prerollText = script
                ? generateChinesePreroll(title, estimatedSpeechLength(sentences, options.characterCount), options.speed, script)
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
            text: emptySectionMessage(settings.language, title),
            cfi: null,
            isPreroll: true,
            title,
        });
    }

    return { queue, title };
}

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
    return `${chapterTitle}. Estimated reading time: ${minutes} minute${minutes === 1 ? '' : 's'}.`;
}

/**
 * The spoken length of a section of `characterCount` characters that has the
 * same mix of Chinese and Latin text as its sentences.
 */
function estimatedSpeechLength(sentences: ReadonlyArray<SentenceNode>, characterCount: number): number {
    let characters = 0;
    let length = 0;
    for (const { text } of sentences) {
        characters += text.length;
        length += speechLength(text);
    }
    return characters > 0 ? characterCount * (length / characters) : characterCount;
}

/**
 * The stand-in names the app itself gives untitled files (`Section 4` here,
 * `Chapter 4` and `Cover` from the importer and the reader), in the language of the book.
 */
function chineseTitle(title: string, script: ChineseScript): string {
    if (title.trim() === 'Cover') return '封面';
    const [, kind, number] = /^(Section|Chapter) (\d+)$/.exec(title.trim()) ?? [];
    if (!kind) return title;
    if (kind === 'Chapter') return `第${number}章`;
    return script === 'simplified' ? `第${number}节` : `第${number}節`;
}

/**
 * The Chinese announcement. The English one was spoken by a zh voice in
 * Chinese books, and its estimate divided characters by 5 to get "words" —
 * a Chinese character is roughly a word, so the time came out several times
 * too short. `length` is the section's spoken length, the measure behind the
 * remaining time the audio pill shows (useSectionDuration). The wording is in the book's
 * own script, since the queue shows it.
 */
function generateChinesePreroll(chapterTitle: string, length: number, speed: number, script: ChineseScript): string {
    const minutes = Math.max(1, Math.round(length / (SPEECH_UNITS_PER_MINUTE * speed)));
    // A title that ends in its own stop (「他是誰？」) does not take a second one.
    const lead = /[。！？…!?.][」』”’）》]?\s*$/.test(chapterTitle) ? chapterTitle.trimEnd() : `${chapterTitle}。`;
    return script === 'simplified'
        ? `${lead}预计朗读时间：${minutes} 分钟。`
        : `${lead}預計朗讀時間：${minutes} 分鐘。`;
}
