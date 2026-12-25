import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ToastHost } from './ToastHost';
import { useToastStore } from '@store/useToastStore';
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

  describe('regression: empty live regions were hidden, so a first toast could go unannounced', () => {
    it('keeps both regions rendered while there are no toasts', () => {
      render(<ToastHost />);
      expect(screen.getByRole('status').className).not.toContain('empty:hidden');
      expect(screen.getByRole('alert').className).not.toContain('empty:hidden');
    });
  });
});
