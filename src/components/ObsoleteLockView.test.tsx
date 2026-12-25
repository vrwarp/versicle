import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ObsoleteLockView } from './ObsoleteLockView';
import { useUIStore } from '@store/useUIStore';

const mocks = vi.hoisted(() => ({
  platform: 'web',
  updateServiceWorkerNow: vi.fn(),
  updateAndroidAppNow: vi.fn(),
}));

vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => mocks.platform } }));
vi.mock('@lib/serviceWorkerUtils', () => ({ updateServiceWorkerNow: mocks.updateServiceWorkerNow }));
vi.mock('@app/update/agent', () => ({ updateAndroidAppNow: mocks.updateAndroidAppNow }));

describe('ObsoleteLockView', () => {
  beforeEach(() => {
    mocks.platform = 'web';
    mocks.updateServiceWorkerNow.mockReset();
    mocks.updateAndroidAppNow.mockReset();
    useUIStore.setState({ obsoleteLock: true });
  });

  it('renders nothing while the app is not locked', () => {
    useUIStore.setState({ obsoleteLock: false });
    const { container } = render(<ObsoleteLockView />);
    expect(container).toBeEmptyDOMElement();
  });

  describe('regression: the lock is usable from the keyboard and over another dialog', () => {
    it('is a modal that takes the focus', () => {
      render(<ObsoleteLockView />);
      const lock = screen.getByRole('alertdialog', { name: 'Update Required' });
      expect(lock).toContainElement(document.activeElement as HTMLElement);
      expect(lock).toHaveStyle({ pointerEvents: 'auto' });
    });
  });

  describe('regression: the lock carries its own working update button', () => {
    it('on the web, switches to the newer service worker instead of plainly reloading', async () => {
      mocks.updateServiceWorkerNow.mockResolvedValue('reloading');
      render(<ObsoleteLockView />);

      fireEvent.click(screen.getByTestId('obsolete-lock-update-button'));

      await waitFor(() => expect(mocks.updateServiceWorkerNow).toHaveBeenCalledTimes(1));
      expect(mocks.updateAndroidAppNow).not.toHaveBeenCalled();
    });

    it('on Android, downloads and switches to the over-the-air build', async () => {
      mocks.platform = 'android';
      mocks.updateAndroidAppNow.mockResolvedValue('reloading');
      render(<ObsoleteLockView />);

      fireEvent.click(screen.getByTestId('obsolete-lock-update-button'));

      await waitFor(() => expect(mocks.updateAndroidAppNow).toHaveBeenCalledTimes(1));
      expect(mocks.updateServiceWorkerNow).not.toHaveBeenCalled();
    });

    it('says so when there is nothing newer yet, and lets the user try again', async () => {
      mocks.updateServiceWorkerNow.mockResolvedValue('none');
      render(<ObsoleteLockView />);

      fireEvent.click(screen.getByTestId('obsolete-lock-update-button'));

      expect(await screen.findByRole('status')).toHaveTextContent(/No newer version is available yet/);
      expect(screen.getByTestId('obsolete-lock-update-button')).not.toBeDisabled();
    });

    it('on Android without over-the-air updates, asks for the new app to be installed', async () => {
      mocks.platform = 'android';
      mocks.updateAndroidAppNow.mockResolvedValue('unavailable');
      render(<ObsoleteLockView />);

      fireEvent.click(screen.getByTestId('obsolete-lock-update-button'));

      expect(await screen.findByRole('status')).toHaveTextContent(/install the latest version/i);
    });
  });

  describe('regression: the app behind the lock is out of reach for the keyboard', () => {
    it('hides the rest of the page and takes the focus', () => {
      const { container, unmount } = render(<ObsoleteLockView />);

      const lock = screen.getByRole('alertdialog');
      expect(container.contains(lock)).toBe(false);
      expect(container).toHaveAttribute('aria-hidden', 'true');
      expect(lock.contains(document.activeElement)).toBe(true);

      unmount();
      expect(container).not.toHaveAttribute('aria-hidden');
    });
  });
});
