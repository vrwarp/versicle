import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, act, screen, fireEvent } from '@testing-library/react';
import { createRef } from 'react';
import { AnnotationLayer } from './AnnotationLayer';
import { useAnnotationStore } from '@store/useAnnotationStore';
import { useReaderUIStore } from '@store/useReaderUIStore';
import type { ReaderEngine } from '@domains/reader/engine/ReaderEngine';
import type { HighlightLayerManager } from '@domains/reader/engine/HighlightLayerManager';
import type { UserAnnotation } from '~types/user-data';

vi.mock('@hooks/useCfiCoordinates', () => ({
  useCfiCoordinates: (_engine: unknown, cfis: string[]) => cfis.map(cfi => ({ cfi, top: 100, left: 50 })),
}));

const CFI = 'epubcfi(/6/4!/4/2,/1:0,/1:5)';
const base: UserAnnotation = {
  id: 'a1', bookId: 'b1', cfiRange: CFI, text: 'hello', type: 'highlight', color: 'yellow', created: 1,
};

/** A highlight layer that records what was attached, like the real manager. */
function fakeHighlights() {
  const attached = new Map<string, { onClick?: (e: Event) => void }>();
  const add = vi.fn((_layer: string, cfi: string, opts: { onClick?: (e: Event) => void }) => {
    attached.set(cfi, opts);
  });
  const manager = {
    add,
    remove: vi.fn((_layer: string, cfi: string) => attached.delete(cfi)),
    has: (_layer: string, cfi: string) => attached.has(cfi),
  } as unknown as HighlightLayerManager;
  return { manager, attached, add };
}

describe('AnnotationLayer', () => {
  beforeEach(() => {
    useAnnotationStore.setState({ annotations: { a1: base }, loadAnnotations: vi.fn() });
  });

  describe('regression: deleting one of two highlights on the same passage keeps the other', () => {
    it('redraws the surviving highlight', () => {
      const { manager, attached, add } = fakeHighlights();
      const twin: UserAnnotation = { ...base, id: 'a2', color: 'yellow' };
      useAnnotationStore.setState({ annotations: { a1: base, a2: twin } });

      render(
        <AnnotationLayer
          bookId="b1"
          engine={{} as ReaderEngine}
          highlights={manager}
          isReady
          containerNode={null}
          viewerRef={createRef<HTMLDivElement>()}
          measureDeps={[]}
        />,
      );
      expect(attached.has(CFI)).toBe(true);
      const drawsBefore = add.mock.calls.length;

      act(() => {
        useAnnotationStore.setState({ annotations: { a2: twin } });
      });

      // The shared drawing was removed with a1 — and put back for a2.
      expect(attached.has(CFI)).toBe(true);
      expect(add.mock.calls.length).toBeGreaterThan(drawsBefore);
    });
  });

  describe('regression: two notes on the same passage are both reachable', () => {
    it('shows one marker per note, apart from each other, each opening its own note', () => {
      const dispatchCompass = vi.fn();
      useReaderUIStore.setState({ dispatchCompass });
      useAnnotationStore.setState({
        annotations: {
          a1: { ...base, type: 'note', note: 'first' },
          a2: { ...base, id: 'a2', type: 'note', note: 'second' },
        },
      });
      const { manager } = fakeHighlights();
      const container = document.createElement('div');
      document.body.appendChild(container);

      render(
        <AnnotationLayer
          bookId="b1"
          engine={{} as ReaderEngine}
          highlights={manager}
          isReady
          containerNode={container}
          viewerRef={createRef<HTMLDivElement>()}
          measureDeps={[]}
        />,
      );

      const first = screen.getByRole('button', { name: 'Note: first' });
      const second = screen.getByRole('button', { name: 'Note: second' });
      expect(first.style.top).not.toBe(second.style.top);

      fireEvent.click(second);
      expect(dispatchCompass).toHaveBeenCalledWith(
        expect.objectContaining({ annotation: expect.objectContaining({ id: 'a2' }) }),
      );
    });
  });

  describe('regression: tapping a highlight opens its CURRENT note', () => {
    it('dispatches the store copy, not the one captured when the highlight was drawn', () => {
      const { manager, attached, add } = fakeHighlights();
      const dispatchCompass = vi.fn();
      useReaderUIStore.setState({ dispatchCompass });

      render(
        <AnnotationLayer
          bookId="b1"
          engine={{} as ReaderEngine}
          highlights={manager}
          isReady
          containerNode={null}
          viewerRef={createRef<HTMLDivElement>()}
          measureDeps={[]}
        />,
      );
      expect(add).toHaveBeenCalledTimes(1);

      // Edit the note: same colour and range, so the highlight is NOT re-drawn
      // and its click handler is the original closure.
      act(() => {
        useAnnotationStore.setState({ annotations: { a1: { ...base, type: 'note', note: 'one' } } });
      });
      expect(add).toHaveBeenCalledTimes(1);

      attached.get(CFI)!.onClick!(new MouseEvent('click'));

      expect(dispatchCompass).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'ANNOTATION_TAPPED',
          annotation: expect.objectContaining({ id: 'a1', note: 'one' }),
        }),
      );
    });
  });
});
