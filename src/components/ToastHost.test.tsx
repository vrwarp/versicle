import { describe, it, expect, beforeEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { ToastHost } from './ToastHost';
import { useToastStore } from '@store/useToastStore';
import { useReaderUIStore } from '@store/useReaderUIStore';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';
import { setPostReloadNotice } from '@lib/postReloadNotice';

describe('ToastHost', () => {
  beforeEach(() => {
    sessionStorage.clear();
    useToastStore.setState({ toasts: [] });
  });

  describe('regression: a message left before a recovery reload is shown after it', () => {
    it('shows the pending notice once, as an error', () => {
      setPostReloadNotice('Restore failed (storage full). Your previous library was put back.');

      const first = render(<ToastHost />);
      expect(screen.getByRole('alert').textContent).toContain('Your previous library was put back.');
      first.unmount();

      useToastStore.setState({ toasts: [] });
      render(<ToastHost />);
      expect(screen.getByRole('alert').textContent).toBe('');
    });
  });

  describe('regression: a toast covered the audio pill\'s "Re-center" chip', () => {
    const abovePill = 'bottom-[calc(7.25rem+var(--safe-area-inset-bottom))]';
    // The chip spans 6.25rem–8.5rem from the bottom edge.
    const aboveChip = 'bottom-[calc(9.25rem+var(--safe-area-inset-bottom))]';

    it('stacks above the chip while it is offered, and only then', () => {
      useReaderUIStore.setState({ pillVisible: true, followingAudio: false });
      useTTSPlaybackStore.setState({ status: 'playing', isPlaying: true });
      render(<ToastHost />);
      const host = screen.getByTestId('toast-host');
      expect(host.className).toContain(aboveChip);

      act(() => useReaderUIStore.setState({ followingAudio: true }));
      expect(host.className).toContain(abovePill);

      // Audio stopped: no chip, whatever the follow flag was left at.
      act(() => useReaderUIStore.setState({ followingAudio: false }));
      act(() => useTTSPlaybackStore.setState({ status: 'stopped', isPlaying: false }));
      expect(host.className).toContain(abovePill);

      act(() => useReaderUIStore.setState({ pillVisible: false, followingAudio: true }));
    });
  });

  describe('regression: empty live regions were hidden, so a first toast could go unannounced', () => {
    it('keeps both regions rendered while there are no toasts', () => {
      render(<ToastHost />);
      expect(screen.getByRole('status').className).not.toContain('empty:hidden');
      expect(screen.getByRole('alert').className).not.toContain('empty:hidden');
    });
  });
});
