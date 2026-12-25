/**
 * From XHTML to spoken words: what a listener hears of one chapter.
 *
 * The chapter goes through the same steps as in the app: the browser's
 * document, sentence extraction, segmentation, queue building with the settings
 * a new install has, the pronunciation rules, the engine and the simulated
 * voice. The result is a transcript to be read the way a listener would.
 */
import { generateEpubCfi } from '@kernel/cfi';
import { extractSentencesFromNode } from '@lib/ingestion/sentence-extraction';
import { DEFAULT_ALWAYS_MERGE, DEFAULT_SENTENCE_STARTERS } from '@lib/tts/TextSegmenter';
import type { TTSSettingsData } from '@lib/tts/engine/EngineContext';
import type { LexiconRule } from '~types/user-data';
import { TtsRig } from './rig';

export interface ListenOptions {
    /** Book language. Default 'en'. */
    readonly language?: string;
    /** Shorter sentences are joined to the next one. Default 0: one utterance per sentence. */
    readonly minSentenceLength?: number;
    /** The "Skip URLs & Citations" setting. Default true, as in a new install. */
    readonly skipUrls?: boolean;
    /** The user's pronunciation rules. */
    readonly rules?: LexiconRule[];
    /** The book's stylesheet. */
    readonly css?: string;
}

const HREF = 'chapter.xhtml';

/** The abbreviations a new install starts with (useTTSSettingsStore). */
const ABBREVIATIONS = ['Mr.', 'Mrs.', 'Ms.', 'Dr.', 'Prof.', 'Gen.', 'Rep.', 'Sen.', 'St.', 'vs.', 'Jr.', 'Sr.', 'e.g.', 'i.e.'];

/** Lay a chapter out in a frame, as the import does: stylesheets only count in a document with a window. */
function openChapter(xhtml: string, css: string): { body: HTMLElement; close: () => void } {
    const parsed = new DOMParser().parseFromString(
        `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><style>${css}</style></head><body>${xhtml}</body></html>`,
        'application/xhtml+xml',
    );
    const broken = parsed.querySelector('parsererror');
    if (broken) throw new Error(`[ttsSim] the chapter is not well-formed XHTML: ${broken.textContent}`);
    const frame = document.body.appendChild(document.createElement('iframe'));
    const doc = frame.contentDocument;
    if (!doc) throw new Error('[ttsSim] the frame has no document');
    doc.replaceChild(doc.importNode(parsed.documentElement, true), doc.documentElement);
    return { body: doc.body, close: () => frame.remove() };
}

/** Everything the listener hears of a chapter, one entry per utterance. */
export async function listenTo(xhtml: string, options: ListenOptions = {}): Promise<string[]> {
    const { language = 'en', minSentenceLength = 0, skipUrls = true } = options;
    const { body, close } = openChapter(xhtml, options.css ?? '');
    const { sentences } = extractSentencesFromNode(body, (range) => generateEpubCfi(range, '/6/2'), {
        locale: language,
        sanitizationEnabled: skipUrls,
        sectionHref: HREF,
    });
    close();

    const settings: Partial<TTSSettingsData> = {
        customAbbreviations: ABBREVIATIONS,
        alwaysMerge: DEFAULT_ALWAYS_MERGE,
        sentenceStarters: DEFAULT_SENTENCE_STARTERS,
        sanitizationEnabled: skipUrls,
        profiles: { [language]: { voiceId: null, rate: 1, pitch: 1, volume: 1, minSentenceLength } },
    };
    const rig = await TtsRig.create({
        books: [{ id: 'book', title: 'The book', language, sections: [{ id: HREF, title: 'Chapter', sentences: sentences.map((s) => s.text) }] }],
        settings,
    });
    try {
        // The sentences with their real positions, not the ones the rig makes up.
        rig.host.ctx.ttsContent[`book/${HREF}`] = { sentences };
        rig.host.ctx.lexiconRules = options.rules ?? [];
        await rig.open('book');
        await rig.loadChapter(0);
        await rig.until('the chapter to end', () => rig.status === 'completed', 3_600_000);
        // The voice rightly differs from the queue wherever a pronunciation rule applies ("J. R. R." is said "J R R").
        const broken = rig.violations.filter((line) => !line.startsWith('what is heard is what is highlighted'));
        if (broken.length > 0) throw new Error(`[ttsSim] broken rules:\n- ${broken.join('\n- ')}\n\n${rig.timeline.tail()}`);
        return rig.heard;
    } finally {
        rig.dispose();
    }
}
