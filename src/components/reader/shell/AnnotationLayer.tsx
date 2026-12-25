/**
 * AnnotationLayer — user annotations on the open book:
 *
 *  - loads the book's annotations from the store,
 *  - diffs them onto the engine's 'annotation' highlight layer (the ONE
 *    epub.js annotations path), including the audio-bookmark
 *    click→display→programmatic-select→compass-morph triage flow,
 *  - renders the note-marker geometry overlay (useCfiCoordinates +
 *    AnnotationMarkerOverlay portal into the engine container).
 */
import React, { memo, useEffect, useMemo, useRef } from 'react';
import { shallow } from 'zustand/shallow';
import { useShallow } from 'zustand/react/shallow';
import type { ReaderEngine } from '@domains/reader/engine/ReaderEngine';
import type { HighlightLayerManager } from '@domains/reader/engine/HighlightLayerManager';
import {
  annotationClassName,
  AUDIO_BOOKMARK_PENDING_CLASS,
} from '@domains/reader/engine/highlightStyles';
import { useAnnotationStore } from '@store/useAnnotationStore';
import type { UserAnnotation } from '~types/user-data';
import { useReaderUIStore } from '@store/useReaderUIStore';
import { useCfiCoordinates } from '@hooks/useCfiCoordinates';
import { createLogger } from '@lib/logger';
import { AnnotationMarkerOverlay } from '../AnnotationMarkerOverlay';

const logger = createLogger('AnnotationLayer');

/**
 * The store's CURRENT copy of a tapped annotation. A highlight's click
 * handler is attached once and only re-attached when its colour or range
 * changes, so the object it closed over goes stale as soon as the note text
 * is edited: tapping then opened the old note, and saving wrote it back over
 * the newer one.
 */
function latestAnnotation(captured: UserAnnotation): UserAnnotation {
  return useAnnotationStore.getState().annotations[captured.id] ?? captured;
}

/**
 * Selects one book's annotations, scanning the library-wide map once per map
 * identity (every store write that touches an annotation replaces the map).
 */
function createBookAnnotationsSelector(bookId: string | undefined) {
  let scanned: Record<string, UserAnnotation> | null = null;
  let list: UserAnnotation[] = [];
  return ({ annotations }: { annotations: Record<string, UserAnnotation> }): UserAnnotation[] => {
    if (annotations !== scanned) {
      scanned = annotations;
      list = Object.values(annotations).filter(a => a.bookId === bookId);
    }
    return list;
  };
}

/**
 * Selects the passages that carry a note marker. The array keeps its identity
 * while the passages are the same: a new one re-measures every marker, which
 * reads layout, and a plain highlight or a recolor moves none of them.
 */
function createNoteCfisSelector(selectAnnotations: ReturnType<typeof createBookAnnotationsSelector>) {
  let source: UserAnnotation[] | null = null;
  let cfis: string[] = [];
  return (state: { annotations: Record<string, UserAnnotation> }): string[] => {
    const list = selectAnnotations(state);
    if (list !== source) {
      source = list;
      const next = list.filter(a => !!a.note).map(a => a.cfiRange);
      if (!shallow(cfis, next)) cfis = next;
    }
    return cfis;
  };
}

export interface AnnotationLayerProps {
  bookId: string | undefined;
  engine: ReaderEngine | null;
  highlights: HighlightLayerManager | null;
  isReady: boolean;
  /** The engine overlay container (marker portal target). */
  containerNode: Element | null;
  /** The viewer element (iframe rect for popover coordinates). */
  viewerRef: React.RefObject<HTMLDivElement | null>;
  /** Re-measure triggers for marker geometry (font size, view mode). */
  measureDeps: unknown[];
}

/** Prop equality with `measureDeps` compared by element: the shell builds that array per render. */
function sameLayerProps(prev: AnnotationLayerProps, next: AnnotationLayerProps): boolean {
  return (
    prev.bookId === next.bookId &&
    prev.engine === next.engine &&
    prev.highlights === next.highlights &&
    prev.isReady === next.isReady &&
    prev.containerNode === next.containerNode &&
    prev.viewerRef === next.viewerRef &&
    prev.measureDeps.length === next.measureDeps.length &&
    prev.measureDeps.every((dep, i) => Object.is(dep, next.measureDeps[i]))
  );
}

/**
 * Memoized: the shell re-renders on every page turn (book progress is part of
 * the metadata it holds), and none of that reaches this layer.
 */
export const AnnotationLayer = memo<AnnotationLayerProps>(function AnnotationLayer({
  bookId,
  engine,
  highlights,
  isReady,
  containerNode,
  viewerRef,
  measureDeps,
}) {
  const loadAnnotations = useAnnotationStore(state => state.loadAnnotations);
  const dispatchCompass = useReaderUIStore(state => state.dispatchCompass);

  // Re-renders only when an annotation of THIS book changes. The selector is
  // memoized per book, so a render or a store write that leaves the library's
  // annotation map alone does not scan it.
  const selectBookAnnotations = useMemo(() => createBookAnnotationsSelector(bookId), [bookId]);
  const annotationList = useAnnotationStore(useShallow(selectBookAnnotations));

  // Load Annotations from DB
  useEffect(() => {
    if (bookId) {
      loadAnnotations(bookId);
    }
  }, [bookId, loadAnnotations]);

  // Apply Annotations to the engine's highlight layer.
  // Map of annotation ID -> the rendered highlight handle (the CFI it was
  // drawn at and the epub.js class it used). The class is tracked so a color
  // change on an existing annotation re-renders the highlight: epub.js has no
  // "recolor" — the only way to change a highlight's color is remove + re-add,
  // and without this the diff below would see the id already present and skip
  // it, leaving the old color on screen.
  const addedAnnotations = useRef<Map<string, { cfi: string; className: string }>>(new Map());

  // Clear tracked annotations if the engine changes (e.g. re-initialization)
  useEffect(() => {
    addedAnnotations.current.clear();
  }, [engine]);

  useEffect(() => {
    if (engine && highlights && isReady) {
      const currentIds = new Set(annotationList.map(a => a.id));

      // 1. Remove deleted annotations (Highlights only - markers are in the React overlay)
      addedAnnotations.current.forEach((handle, id) => {
        if (!currentIds.has(id)) {
          highlights.remove('annotation', handle.cfi);
          addedAnnotations.current.delete(id);
        }
      });

      // 1b. The highlight layer holds ONE drawing per passage. When two
      // annotations share a passage, removing one (above, or the recolor
      // path below) takes the shared drawing with it — while the other is
      // still marked as drawn here and would stay invisible until the book
      // was reopened. Forget any annotation whose drawing is gone, so step 2
      // draws it again.
      addedAnnotations.current.forEach((handle, id) => {
        if (!highlights.has('annotation', handle.cfi)) addedAnnotations.current.delete(id);
      });

      // 2. Add new annotations (and re-draw any whose color or range changed)
      annotationList.forEach(annotation => {
        const className = annotation.type === 'audio-bookmark'
          ? AUDIO_BOOKMARK_PENDING_CLASS
          : annotationClassName(annotation.color);

        // epub.js cannot recolor a highlight in place — if the class (color)
        // or the CFI changed, drop the stale SVG so it is re-added below.
        const existing = addedAnnotations.current.get(annotation.id);
        if (existing && (existing.className !== className || existing.cfi !== annotation.cfiRange)) {
          highlights.remove('annotation', existing.cfi);
          addedAnnotations.current.delete(annotation.id);
        }

        // Add Highlight/Underline if missing
        if (!addedAnnotations.current.has(annotation.id)) {
          if (annotation.type === 'audio-bookmark') {
            highlights.add('annotation', annotation.cfiRange, {
              className: AUDIO_BOOKMARK_PENDING_CLASS,
              onClick: (e: Event) => {
                e.preventDefault();
                e.stopPropagation();
                // 1. Programmatically select the block (engine selection utility)
                engine.display(annotation.cfiRange).catch((err: unknown) => {
                  logger.warn('Audio-bookmark display failed', err);
                });

                setTimeout(() => {
                  engine.selectRange(annotation.cfiRange);

                  // 2. Morph the compass into triage mode. Dispatched
                  // synchronously after selectRange so the machine is already
                  // in audio-triage (which ignores TEXT_SELECTED) when the
                  // debounced selection emit lands.
                  useReaderUIStore.getState().dispatchCompass({
                    type: 'AUDIO_BOOKMARK_TAPPED',
                    annotation: latestAnnotation(annotation),
                  });
                }, 50);
              },
            });
          }
          else {
            highlights.add('annotation', annotation.cfiRange, {
              className,
              onClick: (e: Event) => {
                const me = e as MouseEvent;
                // Handle click on highlight to show actions (delete/edit)
                const iframe = viewerRef.current?.querySelector('iframe');
                let x = me.clientX;
                let y = me.clientY;

                if (iframe) {
                  const iframeRect = iframe.getBoundingClientRect();
                  x += iframeRect.left;
                  y += iframeRect.top;
                }
                // One atomic transition into annotation mode, carrying the
                // tapped annotation as the payload.
                useReaderUIStore.getState().dispatchCompass({
                  type: 'ANNOTATION_TAPPED',
                  annotation: latestAnnotation(annotation),
                  x,
                  y,
                });
              },
            });
          }
          // The manager logs-and-swallows epub.js failures; only track ids
          // whose highlight actually attached.
          if (highlights.has('annotation', annotation.cfiRange)) {
            addedAnnotations.current.set(annotation.id, { cfi: annotation.cfiRange, className });
          }
        }
      });

      // (E2E observes the rendered highlights via
      // `__versicleTest.reader.highlightCount('annotation')`, backed by the
      // engine's HighlightLayerManager.)
    }
  }, [annotationList, isReady, engine, highlights, bookId, viewerRef]);

  // --- Note markers (geometry overlay) ---

  // Filter annotations that have notes for overlay rendering
  const noteAnnotations = useMemo(() =>
    annotationList.filter(a => !!a.note),
    [annotationList]
  );

  const selectNoteCfis = useMemo(() => createNoteCfisSelector(selectBookAnnotations), [selectBookAnnotations]);
  const noteCfis = useAnnotationStore(selectNoteCfis);

  // Calculate coordinates for note markers (engine geometry primitive)
  const markerCoords = useCfiCoordinates(engine, noteCfis, measureDeps);

  // Merge coordinates with annotation metadata
  const markers = useMemo(() => {
    // Several notes can sit on one passage. Each is measured separately but at
    // the same point, so hand them out in store order and fan the markers out —
    // otherwise only the first note could ever be opened from the page.
    const byCfi = new Map<string, UserAnnotation[]>();
    for (const annotation of noteAnnotations) {
      const sameCfi = byCfi.get(annotation.cfiRange);
      if (sameCfi) sameCfi.push(annotation);
      else byCfi.set(annotation.cfiRange, [annotation]);
    }
    const seen = new Map<string, number>();
    return markerCoords.flatMap(coord => {
      const nth = seen.get(coord.cfi) ?? 0;
      seen.set(coord.cfi, nth + 1);
      const annotation = byCfi.get(coord.cfi)?.[nth];
      if (!annotation) return []; // deleted since the last measurement
      return [{
        id: annotation.id,
        cfi: coord.cfi,
        top: coord.top + nth * 20,
        left: coord.left,
        note: annotation.note || '',
        text: annotation.text
      }];
    });
  }, [markerCoords, noteAnnotations]);

  return (
    <AnnotationMarkerOverlay
      markers={markers}
      onMarkerClick={(x, y, _cfi, _text, id) => {
        // Same transition as tapping the highlight itself: annotation mode
        // with the tapped annotation as the payload.
        const annotation = annotationList.find(a => a.id === id);
        if (annotation) {
          dispatchCompass({ type: 'ANNOTATION_TAPPED', annotation, x, y });
        }
      }}
      containerNode={containerNode}
    />
  );
}, sameLayerProps);
