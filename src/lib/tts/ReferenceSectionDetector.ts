/**
 * ReferenceSectionDetector — the reference-section ("endnotes tail")
 * detection strategy.
 *
 *  - Strategies: `deterministic` (structure alone, always available) |
 *    GenAI (through the EngineContext GenAI port), which is asked only what
 *    structure leaves open.
 *  - Owns the persisted retry/timeout state machine and the concurrent
 *    promise dedup.
 *  - Telemetry is an INJECTED observer ({@link DetectionTelemetry}); the
 *    default GenAI-log implementation lives in ./detectionTelemetry.
 *  - The input is `{groups, citationMarkers}` — sentences and markers ALWAYS
 *    travel together; there is no markers-less entry point.
 *  - Model calls run ONE AT A TIME across sections (the load path and the
 *    next-section prewarm would otherwise fire two requests in the same
 *    millisecond at a 5-requests-per-minute pool, and the Jul–Sep 2026 export
 *    showed one of each such pair dying without an answer), and sections too
 *    small to hold a reference tail never reach the model at all.
 *  - A section whose structure settles the question is answered locally, with
 *    no model call, in either direction: a note block that answers the
 *    section's own references ({@link findNoteTail}), or a section holding
 *    nothing that could be a reference block ({@link hasNoteTraces}). The
 *    model is left the cases in between, such as a bibliography without a
 *    heading.
 *  - Every model failure reaches the telemetry observer too, with the
 *    section's full marker/group structure, so a section that never gets an
 *    answer is diagnosable offline (the export would otherwise hold only its
 *    prompt); the deterministic shadow result answers that playback meanwhile.
 */
import type { CitationMarker } from '~types/cache';
import type { CfiGroup } from '@kernel/cfi';
import { attributeMarkersToGroups, elementPath, parseCfiRange } from '@kernel/cfi';
import { findNoteTail, findNumberedTail, hasNoteTraces } from './noteTail';
import type { NoteTail } from './noteTail';
import { findTocItem } from '../reader/titleResolver';
import { generateSecureId } from '../crypto';
import { ensureGenAIReady } from './genaiReady';
import type { GenAIPort, ContentAnalysisPort, BookInfoPort, BookContentPort } from './engine/EngineContext';

/** Enumerator patterns for reference entries: "[1] Author", "1. Author", "1 Smith". */
export const REFERENCE_ENUMERATOR_RE = /^\s*(?:\[(\d+)\]|(\d+)[.)]\s|(\d+)\s+[A-Z])/;

/**
 * Sections with this many groups or fewer are answered by the deterministic
 * detector alone. A one-to-five group section cannot carry a body AND a
 * reference tail worth a model call: on the Jul–Sep 2026 export 25 of 286
 * detection requests (22 sections) were spent on such sections, and the
 * validator already skipped its own checks for them.
 */
export const MAX_GROUPS_FOR_DETERMINISTIC_ONLY = 5;

/** The narrow port slice the detector needs (injected; tests pass fakes). */
export interface DetectorPorts {
    genAI: GenAIPort;
    contentAnalysis: ContentAnalysisPort;
    book: Pick<BookInfoPort, 'getMetadata'>;
    content: Pick<BookContentPort, 'getBookStructure'>;
}

/** A trailing run of groups that each open with a linked citation marker. */
export interface LeadingMarkerRun {
    /** Index of the run's first group; the run always reaches the last group. */
    start: number;
    length: number;
}

/** Who decided the boundary — or that nobody did (the model call failed). */
type DetectionSource = 'model' | 'note-tail' | 'no-traces' | 'failure';

/**
 * A model failure as the telemetry records it. Duck-typed off the C10 error
 * contract (code / context.status / retryable) because the error may have
 * been revived across the worker boundary without its subclass.
 */
interface DetectionFailure {
    message: string;
    /** The stable code (GENAI_UNKNOWN, NET_TIMEOUT, NET_RATE_LIMITED, …) when the error carried one. */
    code?: string;
    /** The HTTP status for a GenAI HTTP failure (503 = overloaded, 429 = quota). */
    status?: number;
    retryable?: boolean;
}

/** Everything the detector observed for one detection run. */
export interface DetectionObservation {
    bookId: string;
    sectionId: string;
    /**
     * Shared by the request/response/error log entries of this model call
     * (minted for a local answer too, so every record has one).
     */
    correlationId: string;
    groups: CfiGroup[];
    markers: CitationMarker[];
    /** Per-marker group attribution (see attributeMarkersToGroups). */
    markerGroupIndex: number[];
    source: DetectionSource;
    /** The persisted answer: the reference-start root CFI, or undefined (none, or failed). */
    referenceStartCfi: string | undefined;
    /** The answer's group index (-1 = no reference section); null when the model call failed. */
    referenceStartIndex: number | null;
    /**
     * referenceStartIndex / groups.length, or null when -1 or failed. A
     * REVIEW signal in the exported log, not a rejection criterion.
     */
    positionFraction: number | null;
    detShadowCfi: string | null;
    enumeratorCandidateIndex: number;
    /** The note block the section's structure proves, or null. */
    noteTail: NoteTail | null;
    /** The trailing run of linked-leading-marker groups at ANY position, or null. */
    leadingMarkerRun: LeadingMarkerRun | null;
    markerDropoffIndex: number;
    /** null when no deterministic hint was given (nothing to agree with), or no model ran. */
    agreedWithHeuristic: boolean | null;
    /** The model's reasoning, or a one-line account of the local decision. */
    justification: string;
    /** Why the model call failed (source 'failure' only). */
    failure?: DetectionFailure;
}

/** The deterministic signals, computed once per detection and shared by every path. */
interface DeterministicShadow {
    markerGroupIndex: number[];
    noteTail: NoteTail | null;
    enumeratorCandidateIndex: number;
    leadingMarkerRun: LeadingMarkerRun | null;
    markerDropoffIndex: number;
}

/** Injected detection-telemetry observer. */
export interface DetectionTelemetry {
    onDetection(observation: DetectionObservation): void;
}

/** The detector's input: sentences (as groups) and markers, ALWAYS together. */
export interface DetectionInput {
    groups: CfiGroup[];
    citationMarkers: CitationMarker[];
}

const RETRY_DELAY = 5 * 60 * 1000; // 5 minutes
const LOADING_TIMEOUT = 60 * 1000; // 1 minute (in case process died)

export class ReferenceSectionDetector {
    private detectionPromises = new Map<string, Promise<string | undefined | null>>();
    /** The one-at-a-time chain every model call joins (see the header). */
    private modelCallChain: Promise<unknown> = Promise.resolve();

    constructor(
        private readonly ports: DetectorPorts,
        private readonly telemetry?: DetectionTelemetry,
    ) {}

    /**
     * Retrieves the cached reference start CFI or runs detection. Returns the
     * reference-start root CFI, undefined when the section has none, or null
     * when detection is unavailable (disabled, recent error, in flight).
     */
    detect(bookId: string, sectionId: string, input: DetectionInput): Promise<string | undefined | null> {
        // Deduplicate concurrent requests for the same section
        const key = `${bookId}:${sectionId}`;
        const existing = this.detectionPromises.get(key);
        if (existing) return existing;

        const promise = this.detectInternal(bookId, sectionId, input);
        this.detectionPromises.set(key, promise);
        return promise.finally(() => {
            this.detectionPromises.delete(key);
        });
    }

    /**
     * What {@link detect} answers without looking at the section's text: the
     * persisted result, or null while an attempt is in flight or failed a
     * moment ago. Resolves to undefined when only a detection run can tell,
     * which includes a run of this detector still in flight: its caller must
     * join it through {@link detect}, because its answer may not be persisted.
     */
    async recordedAnswer(bookId: string, sectionId: string): Promise<{ startCfi: string | undefined | null } | undefined> {
        const recorded = await this.readRecordedAnswer(bookId, sectionId);
        return this.detectionPromises.has(`${bookId}:${sectionId}`) ? undefined : recorded;
    }

    private async readRecordedAnswer(bookId: string, sectionId: string): Promise<{ startCfi: string | undefined | null } | undefined> {
        const persisted = await this.ports.contentAnalysis.getContentAnalysis(bookId, sectionId);

        // If we have stored reference start CFI, return it
        if (persisted?.referenceStartCfi !== undefined) {
            return { startCfi: persisted.referenceStartCfi };
        }

        // RETRY LOGIC: check status and timestamps (the persisted state machine)
        if (persisted?.status === 'success') {
            return { startCfi: undefined };
        }

        if (persisted?.status === 'loading') {
            const elapsed = Date.now() - (persisted.lastAttempt || 0);
            if (elapsed < LOADING_TIMEOUT) {
                // Still loading, skip
                return { startCfi: null };
            }
        }

        if (persisted?.status === 'error') {
            const elapsed = Date.now() - (persisted.lastAttempt || 0);
            if (elapsed < RETRY_DELAY) {
                console.warn(`Skipping analysis for ${bookId}/${sectionId}: Recent error (${Math.round(elapsed / 1000)}s ago)`);
                return { startCfi: null };
            }
        }

        return undefined;
    }

    private async detectInternal(bookId: string, sectionId: string, input: DetectionInput): Promise<string | undefined | null> {
        const { groups, citationMarkers } = input;
        const { contentAnalysis, genAI } = this.ports;

        // 1. Check existing classification in DB
        const recorded = await this.readRecordedAnswer(bookId, sectionId);
        if (recorded) return recorded.startCfi;

        // 2. If not found, detect
        const strategy = genAI.getSettings().referenceDetectionStrategy;

        // The deterministic signals are computed ONCE here: every path below
        // uses them — as the answer, as the model's hints, or as the fallback
        // when the model call fails.
        const shadow = computeDeterministicShadow(groups, citationMarkers, sectionId);

        // Deterministic-only path: the configured strategy, or a section too
        // small to be worth a model call. A note block that answers the text
        // outranks a mere run of numbered entries; either is persisted.
        if (strategy === 'deterministic' || groups.length <= MAX_GROUPS_FOR_DETERMINISTIC_ONLY) {
            const detIndex = shadow.noteTail?.start ?? shadow.enumeratorCandidateIndex;
            const detCfi = shadowCfi(groups, detIndex);
            await contentAnalysis.saveReferenceStartCfi(bookId, sectionId, detCfi ?? undefined);
            return detCfi ?? undefined;
        }

        // Fast paths: the structure settles it, so there is no model call, no
        // quota, no wait, and no dependence on a model that may be answering
        // 503 all day. Both are reported to telemetry like a model answer, so
        // the export shows what was decided and a wrong call is reviewable.
        if (shadow.noteTail || !hasNoteTraces(groups, citationMarkers, sectionId)) {
            const { noteTail } = shadow;
            const referenceStartCfi = noteTail ? groups[noteTail.start]?.rootCfi : undefined;
            this.telemetry?.onDetection({
                bookId, sectionId, correlationId: generateSecureId(), groups, markers: citationMarkers,
                markerGroupIndex: shadow.markerGroupIndex,
                source: noteTail ? 'note-tail' : 'no-traces',
                referenceStartCfi,
                referenceStartIndex: noteTail?.start ?? -1,
                positionFraction: noteTail ? noteTail.start / groups.length : null,
                detShadowCfi: shadowCfi(groups, shadow.enumeratorCandidateIndex),
                noteTail,
                enumeratorCandidateIndex: shadow.enumeratorCandidateIndex,
                leadingMarkerRun: shadow.leadingMarkerRun,
                markerDropoffIndex: shadow.markerDropoffIndex,
                agreedWithHeuristic: null,
                justification: describeLocalAnswer(noteTail),
            });
            await contentAnalysis.saveReferenceStartCfi(bookId, sectionId, referenceStartCfi);
            return referenceStartCfi;
        }

        // Model calls are serialized across sections: join the chain, and keep
        // the chain alive whatever this call's outcome.
        const run = this.modelCallChain.then(
            () => this.detectWithModel(bookId, sectionId, groups, citationMarkers, shadow),
        );
        this.modelCallChain = run.catch(() => undefined);
        return run;
    }

    private async detectWithModel(
        bookId: string,
        sectionId: string,
        groups: CfiGroup[],
        citationMarkers: CitationMarker[],
        shadow: DeterministicShadow,
    ): Promise<string | undefined | null> {
        const { contentAnalysis, genAI } = this.ports;
        const markers = citationMarkers;
        const { markerGroupIndex, enumeratorCandidateIndex, leadingMarkerRun, markerDropoffIndex } = shadow;
        // The deterministic shadow result doubles as the terminal answer when
        // the model's reply fails validation, and as this playback's answer
        // when the call fails transiently.
        const detShadowCfi = shadowCfi(groups, enumeratorCandidateIndex);
        // One id per model call, stamped on every log entry the client writes
        // for it AND on the telemetry record, so an exported log pairs
        // request, response/error and telemetry without guessing.
        const correlationId = generateSecureId();
        const observe = (
            outcome: Pick<DetectionObservation, 'source' | 'referenceStartCfi' | 'referenceStartIndex' | 'agreedWithHeuristic' | 'justification' | 'failure'>,
        ): void => {
            const index = outcome.referenceStartIndex;
            this.telemetry?.onDetection({
                bookId, sectionId, correlationId, groups, markers, markerGroupIndex,
                positionFraction: index !== null && index >= 0 && groups.length > 0 ? index / groups.length : null,
                detShadowCfi,
                noteTail: shadow.noteTail,
                enumeratorCandidateIndex,
                leadingMarkerRun,
                markerDropoffIndex,
                ...outcome,
            });
        };

        try {
            if (!(await ensureGenAIReady(genAI))) {
                return null;
            }

            // Mark as loading to prevent concurrent attempts from other sources
            contentAnalysis.markAnalysisLoading(bookId, sectionId);

            const leadsWithMarker = new Set<number>();
            markers.forEach((m, mi) => {
                if (m.leading) leadsWithMarker.add(markerGroupIndex[mi]);
            });
            const idToCfiMap = new Map<string, string>();
            const nodesToDetect = groups.map((g, index) => {
                const id = index.toString();
                idToCfiMap.set(id, g.rootCfi);
                return {
                    id,
                    sampleText: g.fullText,
                    // A note/endnote entry opens with its reference anchor. This position-aware
                    // flag is a far stronger signal than a position-independent marker count.
                    leadsWithMarker: leadsWithMarker.has(index),
                };
            });

            const { bookTitle, sectionTitle } = await this.lookupTitles(bookId, sectionId);

            const { classifications: results, justification, agreedWithHeuristic } = await genAI.detectContentTypes(
                nodesToDetect,
                {
                    enumeratorCandidate: enumeratorCandidateIndex,
                    // A linked run that reaches the model did NOT qualify as the
                    // local answer (nothing in the section refers to it, and it
                    // starts too early to be trusted alone): the model decides
                    // whether the section is all notes.
                    leadingMarkerCandidate: leadingMarkerRun ? leadingMarkerRun.start : -1,
                },
                // bookId rides to the egress consent gate.
                { bookId, bookTitle, sectionTitle, correlationId }
            );

            // Find the first result marked as reference. Its id IS the group
            // index (ids were minted from the index above), which stays true
            // even for a partial classification list.
            const referenceResult = results.find(res => res.type === 'reference');
            const referenceStartCfi = referenceResult ? idToCfiMap.get(referenceResult.id) : undefined;
            const parsedId = referenceResult ? Number.parseInt(referenceResult.id, 10) : -1;
            const referenceStartIndex = referenceResult
                ? (Number.isInteger(parsedId) && parsedId >= 0 ? parsedId : results.indexOf(referenceResult))
                : -1;

            observe({ source: 'model', referenceStartCfi, referenceStartIndex, agreedWithHeuristic, justification });

            // Persist detection results (this sets status to 'success')
            await contentAnalysis.saveReferenceStartCfi(bookId, sectionId, referenceStartCfi);
            return referenceStartCfi;
        } catch (e: unknown) {
            console.warn("Content detection failed", e);
            // The failure record carries the section's full structure to the
            // log, so a section that never gets an answer (a 503 streak, a
            // timeout) is diagnosable offline — the export would otherwise
            // hold only its prompt.
            observe({
                source: 'failure',
                referenceStartCfi: undefined,
                referenceStartIndex: null,
                agreedWithHeuristic: null,
                justification: '',
                failure: describeDetectionFailure(e),
            });
            // A validation-rejected model response is not transient: re-sending
            // the identical prompt tends to fail identically, and the 'error'
            // status retry machinery re-attempted it on every revisit past
            // RETRY_DELAY — across sessions and days — without ever converging.
            // Persist the deterministic shadow result as the terminal answer
            // instead. Transient failures (429s, network) keep the retry path.
            // Branch by stable code, not instanceof — the error may have
            // crossed a worker boundary (types/errors.ts contract; the
            // Comlink transfer handler in lib/comlinkAppError.ts is what
            // keeps `code` alive across it).
            if ((e as { code?: string } | null)?.code === 'GENAI_INVALID_RESPONSE') {
                await contentAnalysis.saveReferenceStartCfi(bookId, sectionId, detShadowCfi ?? undefined);
                return detShadowCfi ?? undefined;
            }
            // Mark as error with timestamp
            const message = e instanceof Error ? e.message : String(e);
            contentAnalysis.markAnalysisError(bookId, sectionId, message || 'Unknown error');
            // A transient failure (503, timeout, offline) keeps the model's
            // retry path, but THIS playback gets the deterministic shadow
            // answer when there is one rather than nothing at all.
            return detShadowCfi ?? null;
        }
    }

    private async lookupTitles(bookId: string, sectionId: string): Promise<{ bookTitle: string; sectionTitle: string }> {
        const bookMetadata = await this.ports.book.getMetadata(bookId);
        const bookTitle = bookMetadata?.title || 'Unknown Book';
        const structure = await this.ports.content.getBookStructure(bookId);
        const tocEntry = structure?.toc ? findTocItem(structure.toc, sectionId) : null;
        return { bookTitle, sectionTitle: tocEntry?.label || 'Unknown Section' };
    }
}

/**
 * Finds the trailing run of groups that each OPEN with a linked citation
 * marker, wherever it starts. When {@link findNoteTail} could not use it, it is
 * offered to the model as a hint: the section is either all notes or a passage
 * whose every entry carries a linked number, such as scripture. Returns null
 * when the last group does not open with a linked marker.
 */
export function findLeadingMarkerRun(
    groups: ReadonlyArray<unknown>,
    markers: ReadonlyArray<Pick<CitationMarker, 'leading' | 'targetHref'>>,
    markerGroupIndex: ReadonlyArray<number>,
): LeadingMarkerRun | null {
    const n = groups.length;
    const opensWithLink = new Array<boolean>(n).fill(false);
    markers.forEach((mk, mi) => {
        const gi = markerGroupIndex[mi];
        if (gi >= 0 && gi < n && mk.leading && mk.targetHref) opensWithLink[gi] = true;
    });
    let start = n;
    while (start > 0 && opensWithLink[start - 1]) start--;
    return start < n ? { start, length: n - start } : null;
}

/** The one-line account of a local decision, in place of a model's reasoning. */
function describeLocalAnswer(noteTail: NoteTail | null): string {
    if (!noteTail) return 'Nothing in the section could belong to a reference block.';
    switch (noteTail.evidence) {
        case 'paired':
            return `Note block from group ${noteTail.start}: its entries answer ${noteTail.pairs} references made above it.`;
        case 'heading':
            return `Note block from group ${noteTail.start}: a notes heading followed by numbered entries to the end.`;
        case 'linked-run':
            return `Note block from group ${noteTail.start}: every group to the end opens with a marker that links back.`;
        case 'bibliography':
            return `Bibliography from group ${noteTail.start}: its heading is followed by source entries to the end.`;
    }
}

function computeDeterministicShadow(groups: CfiGroup[], markers: CitationMarker[], sectionId: string): DeterministicShadow {
    const markerGroupIndex = attributeMarkersToGroups(groups, markers);
    return {
        markerGroupIndex,
        noteTail: findNoteTail(groups, markers, markerGroupIndex, sectionId),
        enumeratorCandidateIndex: findNumberedTail(groups),
        leadingMarkerRun: findLeadingMarkerRun(groups, markers, markerGroupIndex),
        markerDropoffIndex: computeMarkerDropoffIndex(groups, markers, markerGroupIndex),
    };
}

/** A deterministic candidate mapped back to its group's rootCfi (null when none). */
function shadowCfi(groups: ReadonlyArray<CfiGroup>, index: number): string | null {
    return index >= 0 ? groups[index]?.rootCfi ?? null : null;
}

/** The log-safe account of a failed model call (see {@link DetectionFailure}). */
function describeDetectionFailure(e: unknown): DetectionFailure {
    const failure: DetectionFailure = { message: e instanceof Error ? e.message : String(e) };
    if (typeof e !== 'object' || e === null) return failure;
    const { code, retryable, status, context } = e as {
        code?: unknown; retryable?: unknown; status?: unknown; context?: { status?: unknown };
    };
    if (typeof code === 'string') failure.code = code;
    if (typeof retryable === 'boolean') failure.retryable = retryable;
    const httpStatus = typeof status === 'number' ? status : context?.status;
    if (typeof httpStatus === 'number') failure.status = httpStatus;
    return failure;
}

/**
 * Finds the highest group index where superscript citation markers are still dense.
 * Signals the last body group before an endnote block (markers drop off past this index).
 * Returns -1 if total superscript markers < 3 or no dense window found.
 */
export function computeMarkerDropoffIndex(
    groups: ReadonlyArray<{ segments: ReadonlyArray<{ cfi: string }> }>,
    markers: ReadonlyArray<CitationMarker>,
    markerGroupIndex: ReadonlyArray<number>
): number {
    const totalSuper = markers.filter(m => m.super).length;
    if (totalSuper < 3) return -1;

    const n = groups.length;
    const groupSuperCounts = new Array(n).fill(0);
    markers.forEach((mk, mi) => {
        const gi = markerGroupIndex[mi];
        if (gi >= 0 && gi < n && mk.super) groupSuperCounts[gi]++;
    });

    for (let i = n - 1; i >= 0; i--) {
        if (groupSuperCounts[i] === 0) continue;
        let windowCount = 0;
        for (let j = Math.max(0, i - 4); j <= i; j++) windowCount += groupSuperCounts[j];
        if (windowCount >= 2) return i;
    }
    return -1;
}

/** True when one of two elements, given by their steps, is the other or inside it. Both are in the body. */
function isSamePlace(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
    const depth = Math.min(a.length, b.length);
    return depth > 1 && a.slice(0, depth).every((step, i) => step === b[i]);
}

/**
 * Maps a detected reference-start root CFI to the raw sentence indices of the
 * reference tail (that group and everything after it). Pure — the skip-mask
 * currency is `sourceIndices` (raw extraction indices).
 *
 * The stored CFI spells out where the group's SPOKEN text began, so it changes
 * when a book is extracted again and the note's number is no longer read out.
 * A CFI that names no group is therefore traced to the group now standing in
 * the same place, rather than letting the stored answer lapse. Where that
 * group ENDS must not have changed, unless the stored one was the number
 * alone, which is a marker now: when the file was replaced by another edition,
 * the same place may hold a paragraph of the chapter.
 */
export function collectReferenceTailIndices(
    groups: ReadonlyArray<CfiGroup>,
    referenceStartCfi: string | undefined | null,
    markers: ReadonlyArray<CitationMarker>,
): Set<number> {
    const indicesToSkip = new Set<number>();
    if (!referenceStartCfi) return indicesToSkip;

    let start = groups.findIndex(g => g.rootCfi === referenceStartCfi);
    if (start < 0) {
        [start] = attributeMarkersToGroups(groups, [{ cfi: referenceStartCfi, leading: true }]);
        const end = parseCfiRange(referenceStartCfi)?.fullEnd;
        if (start < 0 || !end) return indicesToSkip;
        const isNumber = (m: CitationMarker) => m.leading && isSamePlace(elementPath(m.cfi), elementPath(referenceStartCfi));
        if (parseCfiRange(groups[start].rootCfi)?.fullEnd !== end && !markers.some(isNumber)) return indicesToSkip;
    }

    for (const g of groups.slice(start)) {
        for (const segment of g.segments) {
            segment.sourceIndices?.forEach(idx => indicesToSkip.add(idx));
        }
    }
    return indicesToSkip;
}
