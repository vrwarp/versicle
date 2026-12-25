import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDeviceId } from '@lib/device-id';
import { useDeviceStore } from '@store/useDeviceStore';
import { useReadingStateStore } from '@store/useReadingStateStore';
import { SyncStatusPanel } from '../SyncStatusPanel';

type Progress = ReturnType<typeof useReadingStateStore.getState>['progress'];

const setProgress = (book: Record<string, object>) =>
  useReadingStateStore.setState({ progress: { b1: book } as unknown as Progress });

const renderPanel = () => {
  const props = { open: true, onOpenChange: vi.fn(), bookId: 'b1', onJump: vi.fn() };
  render(<SyncStatusPanel {...props} />);
  return props;
};

describe('SyncStatusPanel', () => {
  beforeEach(() => {
    useDeviceStore.setState({ devices: {} });
    useReadingStateStore.setState({ progress: {} });
  });

  it('jumps to another device and closes', () => {
    setProgress({ other: { percentage: 0.42, lastRead: 1_700_000_000_000, currentCfi: 'epubcfi(/6/2!/4)' } });
    const props = renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Jump to 42%, where Unknown device is' }));
    expect(props.onJump).toHaveBeenCalledWith('epubcfi(/6/2!/4)');
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
  });

  describe('regression: only this device has read the book', () => {
    it('explains why there is nothing to jump to', () => {
      setProgress({ [getDeviceId()]: { percentage: 0.1, lastRead: 1_700_000_000_000 } });
      renderPanel();
      expect(screen.getByText('This device')).toBeInTheDocument();
      expect(screen.getByText(/No other device has a reading position/)).toBeInTheDocument();
    });
  });

  describe('regression: a device without a last-read time', () => {
    it('shows no 1970 date', () => {
      setProgress({ other: { percentage: 0.2, currentCfi: 'epubcfi(/6/2!/4)' } });
      renderPanel();
      expect(screen.getByText('20% read')).toBeInTheDocument();
      expect(screen.queryByText(/19(69|70)|\/(69|70)/)).not.toBeInTheDocument();
    });
  });
});
