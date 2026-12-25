/**
 * Reader + TTS shortcut registrants — the production registrations on the
 * KeyboardShortcutService. Ownership is expressed as scope stacking
 * ('tts-active' over 'reader'), not as each listener peeking at the
 * other's state.
 *
 *  - {@link useReaderPageTurnShortcuts}: ArrowLeft/ArrowRight page turns
 *    (scope 'reader'); wheel/touch navigation lives in useReaderNavigation.
 *  - {@link useTtsPlaybackShortcuts}: sentence jumps + Space play/pause +
 *    Escape stop (scope 'tts-active', live while playing|paused).
 *  - {@link useReaderEngineKeyBridge}: the ONE iframe bridge — forwards
 *    the engine's iframe keydown stream (C7 port event) into the service,
 *    so every policy and scope applies identically with focus inside the
 *    book text.
 */
import { useEffect } from 'react';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';
import type { ReaderEngine } from '@domains/reader/engine/ReaderEngine';
import { keyboardShortcutService } from './KeyboardShortcutService';
import { useShortcut } from './useShortcut';

export interface ReaderPageTurnHandlers {
  handlePrev: () => void;
  handleNext: () => void;
  /**
   * Reading direction. In a right-to-left book the page progression is
   * mirrored, so ArrowLeft is "next" — the same way the on-screen edge
   * buttons (PageTurnRails) already behave.
   */
  direction?: 'ltr' | 'rtl';
}

/** ArrowLeft/ArrowRight page turns — scope 'reader'. */
export function useReaderPageTurnShortcuts({ handlePrev, handleNext, direction = 'ltr' }: ReaderPageTurnHandlers): void {
  const isRtl = direction === 'rtl';
  useShortcut({
    id: 'reader.prevPage',
    key: 'ArrowLeft',
    scope: 'reader',
    preventDefault: true,
    // The help sheet must say what the key does in this book.
    descriptionKey: isRtl ? 'shortcuts.reader.nextPage' : 'shortcuts.reader.prevPage',
    handler: () => (isRtl ? handleNext() : handlePrev()),
  });
  useShortcut({
    id: 'reader.nextPage',
    key: 'ArrowRight',
    scope: 'reader',
    preventDefault: true,
    descriptionKey: isRtl ? 'shortcuts.reader.prevPage' : 'shortcuts.reader.nextPage',
    handler: () => (isRtl ? handlePrev() : handleNext()),
  });
}

export interface TtsPlaybackHandlers {
  play: () => void;
  pause: () => void;
  stop: () => void;
  jumpTo: (index: number) => void;
}

/** The 'tts-active' scope is live exactly while playing|paused. */
function ttsOwnsKeys(): boolean {
  const status = useTTSPlaybackStore.getState().status;
  return status === 'playing' || status === 'paused';
}

/**
 * The next queue item in `direction` that playback would actually speak, or
 * -1. Items content skipping has masked (`isSkipped`: tables, footnotes, …)
 * are stepped over — jumping straight onto one played exactly what the
 * setting says to leave out.
 */
function nearestSpokenIndex(
  queue: ReadonlyArray<{ isSkipped?: boolean }>,
  from: number,
  direction: 1 | -1,
): number {
  for (let i = from + direction; i >= 0 && i < queue.length; i += direction) {
    if (!queue[i].isSkipped) return i;
  }
  return -1;
}

/**
 * TTS playback keys — scope 'tts-active'. While playing|paused these win
 * the arrows from the reader scope (sentence jumps, not page turns);
 * in every other status the `when()` predicate stands down and the keys
 * fall through to 'reader'.
 */
export function useTtsPlaybackShortcuts({ play, pause, stop, jumpTo }: TtsPlaybackHandlers): void {
  useShortcut({
    id: 'tts.prevSentence',
    key: 'ArrowLeft',
    scope: 'tts-active',
    when: ttsOwnsKeys,
    descriptionKey: 'shortcuts.tts.prevSentence',
    handler: () => {
      const { currentIndex, queue } = useTTSPlaybackStore.getState();
      const target = nearestSpokenIndex(queue, currentIndex, -1);
      if (target !== -1) jumpTo(target);
    },
  });
  useShortcut({
    id: 'tts.nextSentence',
    key: 'ArrowRight',
    scope: 'tts-active',
    when: ttsOwnsKeys,
    descriptionKey: 'shortcuts.tts.nextSentence',
    handler: () => {
      const { currentIndex, queue } = useTTSPlaybackStore.getState();
      const target = nearestSpokenIndex(queue, currentIndex, 1);
      if (target !== -1) jumpTo(target);
    },
  });
  useShortcut({
    id: 'tts.playPause',
    key: ' ',
    scope: 'tts-active',
    when: ttsOwnsKeys,
    preventDefault: true,
    descriptionKey: 'shortcuts.tts.playPause',
    handler: () => {
      const { status } = useTTSPlaybackStore.getState();
      if (status === 'playing') pause();
      else play();
    },
  });
  useShortcut({
    id: 'tts.stop',
    key: 'Escape',
    scope: 'tts-active',
    when: ttsOwnsKeys,
    preventDefault: true,
    descriptionKey: 'shortcuts.tts.stop',
    handler: () => stop(),
  });
}

/**
 * Forward the engine's iframe keydown stream into the service — keys
 * pressed with focus inside the book text behave exactly like window
 * keys (one bridge, registered by the reader feature).
 */
export function useReaderEngineKeyBridge(engine: ReaderEngine | null): void {
  useEffect(() => {
    if (!engine) return;
    return engine.subscribe((event) => {
      if (event.type === 'keydown') {
        keyboardShortcutService.handleKeyEvent(event.event);
      }
    });
  }, [engine]);
}
