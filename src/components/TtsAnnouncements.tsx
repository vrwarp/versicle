import type React from 'react';
import { useEffect } from 'react';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';
import { useReaderUIStore } from '@store/useReaderUIStore';
import { announce } from '@kernel/locale/announcer';

/** Debounce window for section-change announcements while playing. */
const SECTION_ANNOUNCE_DEBOUNCE_MS = 1000;

/**
 * TTS playback announcements for screen-reader users: a headless adapter
 * that subscribes to the playback store and announces STATE TRANSITIONS —
 * "Playing — {section}", "Paused", "Stopped" — plus debounced section
 * changes while playing.
 *
 * NEVER per-sentence by construction: the subscription reads only
 * `status` (and the current section title); `currentIndex`/`activeCfi`
 * are deliberately not observed.
 *
 * Mounted once in RootLayout, beside the LiveAnnouncer that renders the
 * regions this writes into.
 */
export const TtsAnnouncements: React.FC = () => {
  useEffect(() => {
    // What the listener was last told. The engine passes through 'loading'
    // before every sentence, so raw status changes would repeat "Playing" on
    // each one; 'loading' is therefore not a state of its own here.
    type Spoken = 'playing' | 'paused' | 'stopped' | 'completed';
    const initial = useTTSPlaybackStore.getState().status;
    let spoken: Spoken = initial === 'loading' ? 'stopped' : initial;
    let lastSection = useReaderUIStore.getState().currentSectionTitle;
    let sectionTimer: ReturnType<typeof setTimeout> | null = null;

    const sectionLabel = () =>
      useReaderUIStore.getState().currentSectionTitle || 'current section';

    const unsubscribeStatus = useTTSPlaybackStore.subscribe(({ status }) => {
      if (status === 'loading' || status === spoken) return;
      const previous = spoken;
      spoken = status;
      // Any pending section announcement is now out of date or a repeat.
      if (sectionTimer) clearTimeout(sectionTimer);

      if (status === 'playing') {
        announce({ key: 'announce.tts.playing', params: { section: sectionLabel() } });
      } else if (status === 'paused') {
        announce('announce.tts.paused');
      } else if (status === 'completed') {
        announce('announce.tts.completed');
      } else if (previous !== 'completed') {
        announce('announce.tts.stopped');
      }
    });

    // Section changes while PLAYING announce (debounced — section flips
    // can ripple during a jump); paused/stopped section changes are the
    // user navigating visually and stay silent.
    const unsubscribeSection = useReaderUIStore.subscribe((state) => {
      const title = state.currentSectionTitle;
      if (title === lastSection) return;
      lastSection = title;
      if (spoken !== 'playing' || !title) return;
      if (sectionTimer) clearTimeout(sectionTimer);
      sectionTimer = setTimeout(() => {
        announce({ key: 'announce.tts.playing', params: { section: title } });
      }, SECTION_ANNOUNCE_DEBOUNCE_MS);
    });

    return () => {
      unsubscribeStatus();
      unsubscribeSection();
      if (sectionTimer) clearTimeout(sectionTimer);
    };
  }, []);

  return null;
};
