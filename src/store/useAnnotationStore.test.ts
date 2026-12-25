import { renderHook, act } from '@testing-library/react';
import { createAnnotationStore } from './useAnnotationStore';
import { useReaderUIStore } from './useReaderUIStore';
import { getYDoc } from './yjs-provider';

const yDoc = getYDoc();
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { generateSecureId } from '@lib/crypto';

vi.mock('@lib/crypto', () => ({
  generateSecureId: vi.fn(() => 'test-uuid'),
}));

describe('useAnnotationStore', () => {
  const mockDB = {
    getAllFromIndex: vi.fn(),
    add: vi.fn(),
    delete: vi.fn(),
    get: vi.fn(),
    put: vi.fn(),
  };

  let useAnnotationStore: ReturnType<typeof createAnnotationStore>;

  beforeEach(() => {
    // Ensure all DB methods return promises
    mockDB.getAllFromIndex.mockResolvedValue([]);
    mockDB.add.mockResolvedValue(undefined);
    mockDB.delete.mockResolvedValue(undefined);
    mockDB.get.mockResolvedValue(undefined);
    mockDB.put.mockResolvedValue(undefined);

    useAnnotationStore = createAnnotationStore();
    useAnnotationStore.setState({ annotations: {} });

    vi.clearAllMocks();
  });

  it('should load annotations', async () => {
    const { result } = renderHook(() => useAnnotationStore());

    // With Yjs, loadAnnotations is a no-op. We simulate data arrival via Yjs sync (or setState).
    const annotationsMap = {
      '1': { id: '1', bookId: 'book1', cfiRange: 'cfi', text: 'text', type: 'highlight', color: 'yellow', created: 123 }
    };

    // The store defines 'annotations' as Record<string, UserAnnotation>,
    // so the expectation is the map itself.

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    act(() => useAnnotationStore.setState({ annotations: annotationsMap as any }));

    await act(async () => {
      await result.current.loadAnnotations('book1');
    });

    expect(result.current.annotations).toEqual(annotationsMap);
  });

  it('should add annotation', async () => {
    const { result } = renderHook(() => useAnnotationStore());
    const newAnnotation = { bookId: 'book1', cfiRange: 'cfi', text: 'text', type: 'highlight', color: 'yellow' };

    await act(async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await result.current.add(newAnnotation as any);
    });

    const annotations = result.current.annotations;
    const ids = Object.keys(annotations);
    expect(ids).toHaveLength(1);
    expect(annotations[ids[0]]).toMatchObject({
      ...newAnnotation,
      id: expect.any(String),
      created: expect.any(Number)
    });
  });

  it('should preserve created timestamp when adding annotation if provided', async () => {
    const { result } = renderHook(() => useAnnotationStore());
    const existingTimestamp = 9876543210;
    const annotationWithCreated = {
      bookId: 'book1',
      cfiRange: 'cfi',
      text: 'text',
      type: 'highlight',
      color: 'yellow',
      created: existingTimestamp,
    };

    await act(async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await result.current.add(annotationWithCreated as any);
    });

    const annotations = result.current.annotations;
    const ids = Object.keys(annotations);
    expect(ids).toHaveLength(1);
    expect(annotations[ids[0]]).toMatchObject({
      bookId: 'book1',
      cfiRange: 'cfi',
      text: 'text',
      type: 'highlight',
      color: 'yellow',
      id: expect.any(String),
      created: existingTimestamp,
    });
  });

  it('should delete annotation', async () => {
    const { result } = renderHook(() => useAnnotationStore());
    const annotation = { id: 'test-uuid', bookId: 'book1', cfiRange: 'cfi', text: 'text', type: 'highlight', color: 'yellow', created: 123 };

    // Manually set state directly as if loaded from Yjs
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    act(() => useAnnotationStore.setState({ annotations: { 'test-uuid': annotation as any } }));

    await act(async () => {
      await result.current.remove('test-uuid');
    });

    const ids = Object.keys(result.current.annotations);
    expect(ids).toHaveLength(0);
  });

  it('should update annotation', async () => {
    const { result } = renderHook(() => useAnnotationStore());
    const annotation = { id: 'test-uuid', bookId: 'book1', cfiRange: 'cfi', text: 'text', type: 'highlight', color: 'yellow', created: 123 };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    act(() => useAnnotationStore.setState({ annotations: { 'test-uuid': annotation as any } }));

    await act(async () => {
      await result.current.update('test-uuid', { note: 'new note' });
    });

    expect(result.current.annotations['test-uuid'].note).toBe('new note');
  });

  describe('regression: marking a passage twice keeps ONE highlight', () => {
    const passage = { bookId: 'book1', cfiRange: 'epubcfi(/6/4!/4/2,/1:0,/1:9)', text: 'some text' };
    const all = () => Object.values(useAnnotationStore.getState().annotations);

    beforeEach(() => {
      let next = 0;
      vi.mocked(generateSecureId).mockImplementation(() => `id-${++next}`);
    });
    afterEach(() => {
      vi.mocked(generateSecureId).mockImplementation(() => 'test-uuid');
    });

    it('repaints the highlight that is already there', () => {
      const { add } = useAnnotationStore.getState();
      const id = add({ ...passage, type: 'highlight', color: 'yellow' });
      expect(add({ ...passage, type: 'highlight', color: 'blue' })).toBe(id);
      expect(all()).toEqual([expect.objectContaining({ id, color: 'blue', type: 'highlight' })]);
    });

    it('attaches a note to it without changing its colour, and repainting keeps the note', () => {
      const { add } = useAnnotationStore.getState();
      const id = add({ ...passage, type: 'highlight', color: 'green' });
      add({ ...passage, type: 'note', color: 'yellow', note: 'why' });
      expect(all()).toEqual([expect.objectContaining({ id, color: 'green', type: 'note', note: 'why' })]);
      add({ ...passage, type: 'highlight', color: 'red' });
      expect(all()).toEqual([expect.objectContaining({ id, color: 'red', type: 'note', note: 'why' })]);
    });

    it('never overwrites a note with a second one', () => {
      const { add } = useAnnotationStore.getState();
      add({ ...passage, type: 'note', color: 'yellow', note: 'first' });
      add({ ...passage, type: 'note', color: 'yellow', note: 'second' });
      expect(all().map((a) => a.note).sort()).toEqual(['first', 'second']);
    });

    it('leaves audio bookmarks, other books and restored annotations alone', () => {
      const { add } = useAnnotationStore.getState();
      add({ ...passage, type: 'audio-bookmark', color: 'orange' });
      add({ ...passage, type: 'highlight', color: 'yellow' });
      add({ ...passage, type: 'audio-bookmark', color: 'orange' });
      add({ ...passage, bookId: 'book2', type: 'highlight', color: 'yellow' });
      add({ ...passage, type: 'highlight', color: 'red', created: 5 });
      expect(all()).toHaveLength(5);
    });
  });

  describe('regression: popover-desync — popover state is not synced through the CRDT', () => {
    // The yjs() middleware flushes outbound writes in a microtask; yield a macrotask
    // so any (erroneous) pending Y.Doc write would have fired before we assert.
    const flushYjsWrites = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

    it('does not carry compass/popover state or actions on the annotation store', () => {
      const state = useAnnotationStore.getState();
      expect(state).not.toHaveProperty('popover');
      expect(state).not.toHaveProperty('showPopover');
      expect(state).not.toHaveProperty('hidePopover');
      expect(state).not.toHaveProperty('compass');
      expect(state).not.toHaveProperty('dispatchCompass');
    });

    it('compass open/close writes nothing to the Y.Doc and fires no annotations observer', async () => {
      // Let any writes scheduled by beforeEach setState settle first.
      await flushYjsWrites();

      const updateSpy = vi.fn();
      const observerSpy = vi.fn();
      const annotationsMap = yDoc.getMap('annotations');
      yDoc.on('update', updateSpy);
      annotationsMap.observeDeep(observerSpy);

      try {
        act(() => {
          useReaderUIStore.getState().dispatchCompass({
            type: 'TEXT_SELECTED',
            selection: { x: 100, y: 200, cfiRange: 'cfi', text: 'selected text' },
          });
        });
        await flushYjsWrites();

        expect(useReaderUIStore.getState().compass).toEqual({
          mode: 'annotation',
          selection: { x: 100, y: 200, cfiRange: 'cfi', text: 'selected text' },
        });

        act(() => {
          useReaderUIStore.getState().dispatchCompass({ type: 'DISMISSED' });
        });
        await flushYjsWrites();

        expect(useReaderUIStore.getState().compass.mode).toBe('idle');
        expect(updateSpy).not.toHaveBeenCalled();
        expect(observerSpy).not.toHaveBeenCalled();

        // Control: a real annotation write must still reach the Y.Doc,
        // proving the spies are wired to the live document.
        act(() => {
          useAnnotationStore.getState().add({
            bookId: 'book1',
            cfiRange: 'cfi',
            text: 'text',
            type: 'highlight',
            color: 'yellow',
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
          } as any);
        });
        await flushYjsWrites();

        expect(updateSpy).toHaveBeenCalled();
      } finally {
        yDoc.off('update', updateSpy);
        annotationsMap.unobserveDeep(observerSpy);
      }
    });
  });
});
