import { act } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useReaderUIStore } from './useReaderUIStore';
import type { Annotation } from '~types/user-data';

const bookmark: Annotation = {
  id: 'bookmark-1',
  type: 'audio-bookmark',
  bookId: 'book-1',
  cfiRange: 'epubcfi(/6/4!/4/2)',
  text: 'bookmarked block',
  color: 'yellow',
  created: 0,
};

describe('useReaderUIStore', () => {
  beforeEach(() => {
    act(() => {
      useReaderUIStore.getState().reset();
    });
  });

  // The compass interaction state is ephemeral, device-local UI state. It
  // deliberately lives in this non-synced, non-persisted store: its selection
  // payload carries screen coordinates, which must not sync to other devices
  // (as they would from a Yjs-wrapped store such as useAnnotationStore).
  describe('compass dispatch', () => {
    it('enters annotation mode with the selection payload on TEXT_SELECTED', () => {
      act(() => {
        useReaderUIStore.getState().dispatchCompass({
          type: 'TEXT_SELECTED',
          selection: { x: 100, y: 200, cfiRange: 'cfi', text: 'selected text' },
        });
      });

      expect(useReaderUIStore.getState().compass).toEqual({
        mode: 'annotation',
        selection: { x: 100, y: 200, cfiRange: 'cfi', text: 'selected text' },
      });
    });

    it('tracks the annotation id when opened on an existing annotation', () => {
      act(() => {
        useReaderUIStore.getState().dispatchCompass({
          type: 'ANNOTATION_TAPPED',
          annotation: { ...bookmark, id: 'annotation-1' },
          x: 10,
          y: 20,
        });
      });

      const compass = useReaderUIStore.getState().compass;
      expect(compass.mode).toBe('annotation');
      expect(compass.mode === 'annotation' && compass.selection.annotationId).toBe('annotation-1');
    });

    it('returns to idle on DISMISSED', () => {
      act(() => {
        useReaderUIStore.getState().dispatchCompass({
          type: 'TEXT_SELECTED',
          selection: { x: 100, y: 200, cfiRange: 'cfi', text: 'selected text' },
        });
        useReaderUIStore.getState().dispatchCompass({ type: 'DISMISSED' });
      });

      expect(useReaderUIStore.getState().compass).toEqual({ mode: 'idle' });
    });

    it('ignores TEXT_SELECTED while audio-triage owns the selection', () => {
      act(() => {
        useReaderUIStore.getState().dispatchCompass({
          type: 'AUDIO_BOOKMARK_TAPPED',
          annotation: bookmark,
        });
        // The triage flow programmatically selects the bookmarked block; the
        // debounced selection emit must not morph the pill into the toolbar.
        useReaderUIStore.getState().dispatchCompass({
          type: 'TEXT_SELECTED',
          selection: { x: 0, y: 0, cfiRange: 'cfi', text: 'refined selection' },
        });
      });

      expect(useReaderUIStore.getState().compass).toEqual({
        mode: 'audio-triage',
        annotation: bookmark,
      });
    });

    it('reset() restores the idle interaction state', () => {
      act(() => {
        useReaderUIStore.getState().dispatchCompass({
          type: 'TEXT_SELECTED',
          selection: { x: 100, y: 200, cfiRange: 'cfi', text: 'selected text' },
        });
        useReaderUIStore.getState().reset();
      });

      expect(useReaderUIStore.getState().compass).toEqual({ mode: 'idle' });
    });
  });

  describe('regression: setCurrentSection keeps the sub-section anchor per section', () => {
    it('sets, keeps (same section, no anchor given) and clears (new section) the anchor', () => {
      const store = () => useReaderUIStore.getState();
      act(() => store().setCurrentSection('Chapter 3', 'chap03.html', 'chp12'));
      expect(store().currentSectionAnchor).toBe('chp12');
      // TTS section updates carry no anchor.
      act(() => store().setCurrentSection('Chapter 3', 'chap03.html'));
      expect(store().currentSectionAnchor).toBe('chp12');
      act(() => store().setCurrentSection('Chapter 3', 'chap03.html', null));
      expect(store().currentSectionAnchor).toBeNull();
      act(() => store().setCurrentSection('Chapter 3', 'chap03.html', 'chp13'));
      act(() => store().setCurrentSection('Chapter 4', 'chap04.html'));
      expect(store().currentSectionAnchor).toBeNull();
      act(() => store().setCurrentSection('Chapter 4', 'chap04.html', 'chp25'));
      act(() => store().reset());
      expect(store().currentSectionAnchor).toBeNull();
    });
  });

  describe('regression: a page turn inside the current section notifies nobody', () => {
    it('keeps the state object for a repeated section and notifies for a new one', () => {
      const store = () => useReaderUIStore.getState();
      act(() => store().setCurrentSection('Chapter 3', 'chap03.html', 'chp12'));
      const listener = vi.fn();
      const unsubscribe = useReaderUIStore.subscribe(listener);

      act(() => store().setCurrentSection('Chapter 3', 'chap03.html', 'chp12'));
      act(() => store().setCurrentSection('Chapter 3', 'chap03.html'));
      expect(listener).not.toHaveBeenCalled();

      act(() => store().setCurrentSection('Chapter 3', 'chap03.html', 'chp13'));
      expect(listener).toHaveBeenCalledTimes(1);
      unsubscribe();
    });
  });

  describe('setSectionTitle', () => {
    it('renames the open section and leaves its place alone', () => {
      const store = () => useReaderUIStore.getState();
      act(() => store().setCurrentSection('chap03', 'chap03.html', 'chp12'));
      act(() => store().setSectionTitle('Chapter 3', 'chap03.html'));

      expect(store()).toMatchObject({
        currentSectionTitle: 'Chapter 3',
        currentSectionId: 'chap03.html',
        currentSectionAnchor: 'chp12',
      });
    });

    it('ignores a title that arrives after the reader has moved on', () => {
      const store = () => useReaderUIStore.getState();
      act(() => store().setCurrentSection('Chapter 3', 'chap03.html'));
      act(() => store().setCurrentSection('Chapter 4', 'chap04.html'));
      const before = store();
      act(() => store().setSectionTitle('Chapter Three', 'chap03.html'));

      expect(store()).toBe(before);
    });
  });
});
