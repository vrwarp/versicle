import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useToastStore } from '@store/useToastStore';

const h = vi.hoisted(() => ({
  currentDownloadedBuild: vi.fn(),
  goBackToInstalledBuild: vi.fn(),
  confirmDialog: vi.fn(),
}));

vi.mock('./agent', () => ({
  currentDownloadedBuild: h.currentDownloadedBuild,
  goBackToInstalledBuild: h.goBackToInstalledBuild,
}));
vi.mock('@components/ui/ConfirmDialog', () => ({ confirmDialog: h.confirmDialog }));

import { DownloadedBuildCard } from './DownloadedBuildCard';

const DOWNLOADED = 'b'.repeat(40);
const goBackButton = () => screen.findByRole('button', { name: 'Go back to the installed version' });

describe('DownloadedBuildCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.currentDownloadedBuild.mockResolvedValue(DOWNLOADED);
    h.goBackToInstalledBuild.mockResolvedValue(true);
    h.confirmDialog.mockResolvedValue(true);
    useToastStore.setState({ toasts: [] });
  });

  it('renders nothing when the app runs the build it was installed with', async () => {
    h.currentDownloadedBuild.mockResolvedValue(null);
    const { container } = render(<DownloadedBuildCard />);
    await waitFor(() => expect(h.currentDownloadedBuild).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing when the running build cannot be read', async () => {
    h.currentDownloadedBuild.mockRejectedValue(new Error('plugin not implemented'));
    const { container } = render(<DownloadedBuildCard />);
    await waitFor(() => expect(h.currentDownloadedBuild).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('says a downloaded build is running and which one', async () => {
    render(<DownloadedBuildCard />);
    expect(await screen.findByRole('heading', { name: 'Downloaded update' })).toBeInTheDocument();
    expect(screen.getByText('bbbbbbb')).toBeInTheDocument();
  });

  it('goes back only after the user confirms the warning', async () => {
    render(<DownloadedBuildCard />);
    fireEvent.click(await goBackButton());

    expect(h.confirmDialog).toHaveBeenCalledWith(
      expect.objectContaining({ titleKey: 'app.updateRevert.title', bodyKey: 'app.updateRevert.body', danger: true }),
    );
    await waitFor(() => expect(h.goBackToInstalledBuild).toHaveBeenCalledTimes(1));
  });

  it('does nothing when the user cancels', async () => {
    h.confirmDialog.mockResolvedValue(false);
    render(<DownloadedBuildCard />);
    fireEvent.click(await goBackButton());

    await waitFor(() => expect(h.confirmDialog).toHaveBeenCalled());
    expect(h.goBackToInstalledBuild).not.toHaveBeenCalled();
  });

  describe('regression: going back shows that it is working', () => {
    it('changes the button while the app is reloading', async () => {
      h.goBackToInstalledBuild.mockReturnValue(new Promise(() => {}));
      render(<DownloadedBuildCard />);
      fireEvent.click(await goBackButton());
      expect(await screen.findByRole('button', { name: 'Going back…' })).toBeDisabled();
    });
  });

  it('says so and stays usable when going back fails', async () => {
    h.goBackToInstalledBuild.mockRejectedValue(new Error('plugin error'));
    render(<DownloadedBuildCard />);
    fireEvent.click(await goBackButton());

    await waitFor(() =>
      expect(useToastStore.getState().toasts.map((toast) => toast.key)).toContain('app.updateRevert.failed'),
    );
    expect(await goBackButton()).toBeEnabled();
  });
});
