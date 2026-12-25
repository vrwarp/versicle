import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, act, waitFor, screen, fireEvent } from '@testing-library/react';
import { createRef } from 'react';
import { AnnotationLayer } from './AnnotationLayer';
import { useAnnotationStore } from '@store/useAnnotationStore';
import { useReaderUIStore } from '@store/useReaderUIStore';
import { usePreferencesStore } from '@store/usePreferencesStore';
import type { ReaderEngine } from '@domains/reader/engine/ReaderEngine';
import type { HighlightLayerManager } from '@domains/reader/engine/HighlightLayerManager';
import type { UserAnnotation } from '~types/user-data';

/** Called once per AnnotationLayer render, so its call count is the render count. */
const { measureMarkers } = vi.hoisted(() => ({
  measureMarkers: vi.fn((_engine: unknown, cfis: string[]) => cfis.map(cfi => ({ cfi, top: 100, left: 50 }))),
}));
vi.mock('@hooks/useCfiCoordinates', () => ({ useCfiCoordinates: measureMarkers }));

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
    redraw: vi.fn(),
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

  describe('regression: a finger landing on a highlight is not a tap yet', () => {
    const touch = (type: string, x: number, y: number) =>
      Object.assign(new Event(type), { touches: [{ clientX: x, clientY: y }] });

    function drawHighlight() {
      const { manager, attached } = fakeHighlights();
      const dispatchCompass = vi.fn();
      useReaderUIStore.setState({ dispatchCompass });
      const viewer = document.createElement('div');
      const iframe = document.createElement('iframe');
      viewer.appendChild(iframe);
      document.body.appendChild(viewer);
      render(
        <AnnotationLayer
          bookId="b1"
          engine={{} as ReaderEngine}
          highlights={manager}
          isReady
          containerNode={null}
          viewerRef={{ current: viewer }}
          measureDeps={[]}
        />,
      );
      return { onClick: attached.get(CFI)!.onClick!, page: iframe.contentDocument!, dispatchCompass };
    }

    it('does not open the annotation when the finger scrolls away', () => {
      const { onClick, page, dispatchCompass } = drawHighlight();
      onClick(new Event('touchstart'));
      page.dispatchEvent(touch('touchmove', 50, 100));
      page.dispatchEvent(touch('touchmove', 50, 40));
      page.dispatchEvent(touch('touchend', 50, 40));
      expect(dispatchCompass).not.toHaveBeenCalled();
    });

    it('opens it once the finger comes up in place', () => {
      const { onClick, page, dispatchCompass } = drawHighlight();
      onClick(new Event('touchstart'));
      expect(dispatchCompass).not.toHaveBeenCalled();
      page.dispatchEvent(touch('touchmove', 50, 100));
      page.dispatchEvent(touch('touchmove', 51, 102));
      page.dispatchEvent(touch('touchend', 51, 102));
      expect(dispatchCompass).toHaveBeenCalledWith(expect.objectContaining({ type: 'ANNOTATION_TAPPED' }));
    });
  });

  describe('regression: highlights follow the words when the type changes', () => {
    it('redraws them after a per-language size or line-height change', async () => {
      const { manager } = fakeHighlights();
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
      await waitFor(() => expect(manager.redraw).toHaveBeenCalledTimes(1));

      act(() => usePreferencesStore.getState().setFontProfile('en', { lineHeight: 2.2 }));
      await waitFor(() => expect(manager.redraw).toHaveBeenCalledTimes(2));
    });
  });

  describe('regression: a shell re-render with the same inputs skips the layer', () => {
    it('renders again only when a measure trigger changes', () => {
      const { manager } = fakeHighlights();
      const engine = {} as ReaderEngine;
      const viewerRef = createRef<HTMLDivElement>();
      const shell = (fontSize: number) => (
        <AnnotationLayer
          bookId="b1"
          engine={engine}
          highlights={manager}
          isReady
          containerNode={null}
          viewerRef={viewerRef}
          measureDeps={[fontSize, 'paginated']}
        />
      );
      const { rerender } = render(shell(100));
      const afterMount = measureMarkers.mock.calls.length;
      rerender(shell(100));
      rerender(shell(100));
      expect(measureMarkers).toHaveBeenCalledTimes(afterMount);
      rerender(shell(120));
      expect(measureMarkers.mock.calls.length).toBeGreaterThan(afterMount);
    });
  });

  describe('regression: a new highlight does not re-measure the note markers', () => {
    it('hands the measurer the same passages until a noted passage changes', () => {
      const noted: UserAnnotation = { ...base, id: 'n1', cfiRange: 'epubcfi(/6/4!/4/6)', type: 'note', note: 'one' };
      useAnnotationStore.setState({ annotations: { n1: noted } });
      const { manager } = fakeHighlights();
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
      const passages = () => measureMarkers.mock.lastCall![1];
      const before = passages();
      expect(before).toEqual([noted.cfiRange]);

      act(() => useAnnotationStore.setState({ annotations: { n1: { ...noted, color: 'blue' }, a1: base } }));
      expect(passages()).toBe(before);

      act(() => useAnnotationStore.setState({ annotations: { n1: noted, a1: { ...base, note: 'two' } } }));
      expect(passages()).toEqual([noted.cfiRange, CFI]);
    });
  });

  describe('regression: a page turn does not scan the whole annotation library', () => {
    it('reads the library map once however often the reader re-renders', () => {
      let scans = 0;
      const annotations = new Proxy({ a1: base } as Record<string, UserAnnotation>, {
        ownKeys: (target) => {
          scans += 1;
          return Reflect.ownKeys(target);
        },
      });
      useAnnotationStore.setState({ annotations });
      const { manager } = fakeHighlights();
      const viewerRef = createRef<HTMLDivElement>();
      const layer = (fontSize: number) => (
        <AnnotationLayer
          bookId="b1"
          engine={{} as ReaderEngine}
          highlights={manager}
          isReady
          containerNode={null}
          viewerRef={viewerRef}
          measureDeps={[fontSize]}
        />
      );
      const { rerender } = render(layer(1));
      const afterMount = scans;
      expect(afterMount).toBeGreaterThan(0);
      for (let i = 2; i < 6; i++) rerender(layer(i));
      expect(scans).toBe(afterMount);
    });
  });
});
