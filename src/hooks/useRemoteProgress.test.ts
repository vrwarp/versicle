import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { getDeviceId } from '@lib/device-id';
import { useDeviceStore } from '@store/useDeviceStore';
import { useReadingStateStore } from '@store/useReadingStateStore';
import type { UserProgress } from '~types/user-data';
import type { DeviceInfo } from '~types/device';
import { useRemoteProgress } from './useRemoteProgress';

const progress = (percentage: number, lastRead: number): UserProgress => ({
  bookId: 'book',
  percentage,
  lastRead,
  currentCfi: `cfi-${percentage}`,
  completedRanges: [],
});

const setDevice = (name: string) =>
  useDeviceStore.setState({ devices: { tablet: { id: 'tablet', name, platform: 'Android' } as DeviceInfo } });

describe('useRemoteProgress', () => {
  const initial = { progress: useReadingStateStore.getState().progress, devices: useDeviceStore.getState().devices };

  beforeEach(() => setDevice('Tablet'));

  afterEach(() => {
    useReadingStateStore.setState({ progress: initial.progress });
    useDeviceStore.setState({ devices: initial.devices });
  });

  it('reports a device that is further along, under its current name', () => {
    useReadingStateStore.setState({
      progress: { book: { [getDeviceId()]: progress(0.2, 1), tablet: progress(0.6, 2) } },
    });
    const { result } = renderHook(() => useRemoteProgress('book'));
    expect(result.current).toMatchObject({ deviceId: 'tablet', deviceName: 'Tablet', percentage: 0.6 });

    act(() => setDevice('Kitchen tablet'));
    expect(result.current?.deviceName).toBe('Kitchen tablet');
  });

  describe('regression: heartbeats do not re-render a book read on this device alone', () => {
    it('ignores device records until another device has progress', () => {
      useReadingStateStore.setState({ progress: { book: { [getDeviceId()]: progress(0.2, 1) } } });
      let renders = 0;
      const { result } = renderHook(() => {
        renders++;
        return useRemoteProgress('book');
      });
      act(() => setDevice('Tablet, seen again'));
      expect(renders).toBe(1);

      act(() =>
        useReadingStateStore.setState({
          progress: { book: { [getDeviceId()]: progress(0.2, 1), tablet: progress(0.6, 2) } },
        }),
      );
      expect(result.current?.deviceName).toBe('Tablet, seen again');
    });
  });
});
