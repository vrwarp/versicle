/**
 * CfiGrouper — grouping text segments into logical blocks by CFI structure,
 * and attributing point markers to those groups. The `{rootCfi; segments;
 * fullText}` group shape is the named {@link CfiGroup}.
 *
 * Kernel admission: structural types only (no ~types import); everything here
 * is CFI math over the sibling kernel modules.
 */
import { cfiContains, getParentCfi } from './contains';
import { generateCfiRange } from './merge';
import { parseCfiRange, stripCfiWrapper } from './parse';
import type { PreprocessedRoot } from './parse';
import { CfiComparator, tryParseCfiPoint } from './epubcfiShim';
import type { ParsedCfiPoint } from './epubcfiShim';

/** One extracted text segment with its location. Structural superset of SentenceNode. */
export interface CfiSegment {
    text: string;
    cfi: string;
    sourceIndices?: number[];
}

/** A logical block of consecutive segments sharing a structural root. */
export interface CfiGroup {
    /** Range CFI spanning the group (first segment start → last segment end). */
    rootCfi: string;
    segments: CfiSegment[];
    /** Concatenated text, capped (≈1000 chars) — enough for content-type detection. */
    fullText: string;
}

/**
 * Groups individual text segments by their common semantic root element using CFI structure.
 * This allows content-type classification of logical blocks (tables, asides) rather than
 * fragmented sentences.
 *
 * Branch membership uses the kernel's canonical {@link cfiContains} (THE separator set).
 */
export function groupSegmentsByRoot(
    segments: ReadonlyArray<CfiSegment>,
    blockRoots: string[] | PreprocessedRoot[] = []
): CfiGroup[] {
    const groups: CfiGroup[] = [];
    let currentGroup: { parentCfi: string; segments: CfiSegment[]; fullText: string } | null = null;

    // Cache the clean parent base for the current group to avoid repeated string ops
    let currentParentBase: string | null = null;

    const finalizeGroup = (group: { segments: CfiSegment[]; fullText: string }) => {
        const first = group.segments[0].cfi;
        const last = group.segments[group.segments.length - 1].cfi;

        // Convert to Range CFI: epubcfi(common,start,end)
        const rootCfi = generateCfiRange(
            parseCfiRange(first)?.fullStart || first,
            parseCfiRange(last)?.fullEnd || last
        );

        groups.push({
            rootCfi,
            segments: group.segments,
            fullText: group.fullText
        });
    };

    for (const s of segments) {
        const fullCfi = s.cfi || '';
        const parentCfi = getParentCfi(fullCfi, blockRoots);

        // Helper to check if the current group already "contains" this new parent
        if (currentGroup && currentParentBase === null) {
            // Initialize cache if missing
            currentParentBase = currentGroup.parentCfi.endsWith(')') ? currentGroup.parentCfi.slice(0, -1) : currentGroup.parentCfi;
        }

        const newParentBase = parentCfi.endsWith(')') ? parentCfi.slice(0, -1) : parentCfi;

        // Check if one path is a prefix of the other (at a canonical step boundary),
        // confirming they belong to the same branch.
        const isDescendant = currentGroup && currentParentBase && cfiContains(currentParentBase, newParentBase);
        const isAncestor = currentGroup && currentParentBase && cfiContains(newParentBase, currentParentBase);

        const isInternalNode = isDescendant || isAncestor;

        if (!currentGroup || !isInternalNode) {
            if (currentGroup) {
                finalizeGroup(currentGroup);
            }
            currentGroup = { parentCfi, segments: [], fullText: '' };
            // Reset cache
            currentParentBase = newParentBase;
        } else if (isAncestor) {
            // If the new sentence is an ancestor of the current group (e.g. a Div containing a P),
            // we expand the group's scope to the ancestor's level. This ensures subsequent
            // descendants of this ancestor are correctly included in the group.
            currentGroup.parentCfi = parentCfi;
            // Update cache
            currentParentBase = newParentBase;
        }

        currentGroup.segments.push(s);
        // Optimization: Only accumulate enough text for detection (200 chars needed, cap at 1000 for safety)
        if (currentGroup.fullText.length < 1000) {
            currentGroup.fullText += s.text + '. ';
        }
    }

    if (currentGroup) {
        finalizeGroup(currentGroup);
    }
    return groups;
}

/**
 * Attributes each point marker (e.g. a citation marker) to the group it
 * belongs to. Returns a per-marker array of group indices (-1 when no group
 * claims the marker or its CFI does not parse).
 *
 * Three rules, in order:
 *
 * 1. Structure: the group whose own root element contains the marker, the
 *    innermost such root winning. Between groups sharing one root the last one
 *    starting at or before the marker does.
 * 2. Position: the group whose [first segment start, last segment end] window
 *    contains the marker, by CFI comparison. This is what is left for a group
 *    rooted at the document itself.
 * 3. Succession: a marker that opens a block holding no spoken text goes to
 *    the group after it. That is a note whose number stands in a paragraph or
 *    table cell of its own, beside the text it numbers. Any other marker goes
 *    to the only group inside the element around it, as in
 *    `<p><i>A line of verse</i><sup>5</sup></p>`, whose spoken text lies wholly
 *    in the `<i>`.
 *
 * Position cannot come alone, because it loses every marker at the edge of its
 * block: a window covers only the SPOKEN text, and epubjs numbers text nodes
 * by their rank among text nodes rather than among all children. In
 * `<p><a>5</a> Smith, 12.</p>` the only text node is therefore `/1`, which
 * sorts before the `/2` anchor that precedes it on the page, and a marker
 * closing a paragraph (`…the end.<sup>5</sup></p>`) lies past the window for
 * real. A note block would have a hole wherever a note is a single run of
 * text, and most sentence-final references would go uncounted.
 */
export function attributeMarkersToGroups(
    groups: ReadonlyArray<{ segments: ReadonlyArray<{ cfi: string }> }>,
    markers: ReadonlyArray<{ cfi: string; leading?: boolean }>
): number[] {
    if (markers.length === 0) return [];
    const comparer = new CfiComparator();
    // Pre-parse group bounds once.
    //
    // The upper bound MUST be the END of the last segment, not the last segment's range CFI
    // itself. epubjs `compare` against a range CFI uses that range's START offset, so
    // parsing the last segment's range directly collapses the upper bound down to where the
    // last segment *begins*. For a single-segment group (first === last) that makes the
    // [start, end] window a single point, orphaning any marker that isn't exactly at the
    // segment start — e.g. a footnote-head back-reference that sits in a <span> before the
    // spoken text. Convert both ends to explicit point CFIs (first-segment start,
    // last-segment end) via parseCfiRange so the window spans the group's full extent.
    const bounds = groups.map(g => {
        const first = g.segments[0]?.cfi;
        const last = g.segments[g.segments.length - 1]?.cfi;
        if (!first || !last) return null;
        const startPoint = parseCfiRange(first)?.fullStart || first;
        const endPoint = parseCfiRange(last)?.fullEnd || last;
        const start = tryParseCfiPoint(startPoint);
        const end = tryParseCfiPoint(endPoint);
        if (!start || !end) return null;
        return { start, end, spine: elementSteps(startPoint)?.spine, root: groupRootPath(startPoint, endPoint) };
    });
    // Root path → the groups rooted there, so the structural rule is a walk up
    // the marker's own ancestors instead of a scan over every group.
    const groupsByRoot = new Map<string, number[]>();
    bounds.forEach((b, i) => {
        if (!b?.root) return;
        const sharing = groupsByRoot.get(b.root);
        if (sharing) sharing.push(i);
        else groupsByRoot.set(b.root, [i]);
    });
    // Element path → the one group rooted somewhere inside it, or null for several.
    const groupWithin = new Map<string, number | null>();
    bounds.forEach((b, i) => {
        for (const path of b?.root ? enclosingPaths(b.root).slice(1) : []) {
            groupWithin.set(path, groupWithin.has(path) ? null : i);
        }
    });
    const startsAtOrBefore = (index: number, point: ParsedCfiPoint): boolean => {
        const b = bounds[index];
        if (!b) return false;
        try {
            return comparer.compare(b.start, point) <= 0;
        } catch {
            return false;
        }
    };
    const endsAtOrAfter = (end: ParsedCfiPoint, point: ParsedCfiPoint): boolean => {
        try {
            return comparer.compare(point, end) <= 0;
        } catch {
            return false;
        }
    };

    // Groups come in document order, so the last one starting at or before a
    // point is a binary search.
    const located = bounds.flatMap((b, i) => (b ? [{ ...b, index: i }] : []));
    const groupByPosition = (point: ParsedCfiPoint, cfi: string, leading: boolean): number => {
        let low = 0;
        let high = located.length;
        while (low < high) {
            const mid = (low + high) >> 1;
            if (startsAtOrBefore(located[mid].index, point)) low = mid + 1;
            else high = mid;
        }
        const previous = located[low - 1];
        if (previous && endsAtOrAfter(previous.end, point)) return previous.index;
        if (leading) {
            const next = located[low];
            return next && next.spine === elementSteps(cfi)?.spine ? next.index : -1;
        }
        // The CFI starts in the marker's parent or inside the marker itself.
        const path = ancestorPaths(cfi);
        const around = path.slice(0, 1 + MAX_MARKER_DEPTH).find(p => groupWithin.has(p));
        const only = around === undefined ? null : groupWithin.get(around) ?? null;
        if (around === undefined || only === null) return -1;
        // Not when the group's branch of that element comes after the marker's.
        const branch = (inner: string) => parseInt(inner.slice(around.length + 1), 10);
        return branch(bounds[only]?.root ?? '') > branch(path[0]) ? -1 : only;
    };

    return markers.map(mk => {
        const parsed: ParsedCfiPoint | null = tryParseCfiPoint(mk.cfi);
        if (!parsed) return -1;
        for (const path of ancestorPaths(mk.cfi)) {
            const sharing = groupsByRoot.get(path);
            if (!sharing) continue;
            for (let k = sharing.length - 1; k > 0; k--) {
                if (startsAtOrBefore(sharing[k], parsed)) return sharing[k];
            }
            return sharing[0];
        }
        return groupByPosition(parsed, mk.cfi, mk.leading === true);
    });
}

/**
 * The path of the innermost element holding both points (unwrapped, no
 * offsets), or null when the group is rooted at the document itself: such a
 * root contains everything and so says nothing about where a marker belongs.
 */
function groupRootPath(startPoint: string, endPoint: string): string | null {
    const a = elementSteps(startPoint);
    const b = elementSteps(endPoint);
    if (!a || !b) return null;
    let shared = 0;
    while (shared < a.steps.length && shared < b.steps.length && a.steps[shared] === b.steps[shared]) shared++;
    if (a.spine !== b.spine || shared < MIN_ROOT_STEPS) return null;
    return `${a.spine}!/${a.steps.slice(0, shared).join('/')}`;
}

/** Every element path that contains the CFI, innermost first. */
function ancestorPaths(cfi: string): string[] {
    const parsed = elementSteps(parseCfiRange(cfi)?.fullStart || cfi);
    return parsed ? enclosingPaths(`${parsed.spine}!/${parsed.steps.join('/')}`) : [];
}

/** The element path itself, then each element around it up to the first usable root. */
function enclosingPaths(path: string): string[] {
    const [spine, inside] = path.split('!/');
    const steps = inside.split('/').filter(Boolean);
    const paths: string[] = [];
    for (let depth = steps.length; depth >= MIN_ROOT_STEPS; depth--) {
        paths.push(`${spine}!/${steps.slice(0, depth).join('/')}`);
    }
    return paths;
}

/** How many elements a marker may be wrapped in (`<sup><a>`) below the parent it shares with the text. */
const MAX_MARKER_DEPTH = 2;

/** The elements around the start of a CFI, outermost first, as steps within their document. */
export function elementPath(cfi: string): string[] {
    return elementSteps(parseCfiRange(cfi)?.fullStart || cfi)?.steps ?? [];
}

/** `/4` is the body; a usable root is something inside it. */
const MIN_ROOT_STEPS = 2;

/** The element steps of a point CFI: `[id]` assertions and the text-node step dropped. */
function elementSteps(point: string): { spine: string; steps: string[] } | null {
    const path = stripCfiWrapper(point).replace(/\[(?:\^.|[^\]^])*\]/g, '');
    const split = path.lastIndexOf('!');
    if (split < 0) return null;
    const steps = path.slice(split + 1).split('/').filter(Boolean).map(step => step.replace(/[:~@].*$/, ''));
    // Text nodes carry odd steps; elements carry even ones.
    while (steps.length > 0 && Number(steps[steps.length - 1]) % 2 === 1) steps.pop();
    return { spine: path.slice(0, split), steps };
}
