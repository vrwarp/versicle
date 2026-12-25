import { render, screen, act } from '@testing-library/react';
import { Profiler } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ResumeBadge } from './ResumeBadge';
import { useReadingStateStore } from '@store/useReadingStateStore';
import { useDeviceStore } from '@store/useDeviceStore';
import type { DeviceInfo } from '~types/device';

// Mock getDeviceId to simulate current device
vi.mock('@lib/device-id', () => ({
  getDeviceId: () => 'device-1',
}));

vi.mock('@store/useReadingStateStore', () => ({
  useReadingStateStore: vi.fn(),
}));

const device = (id: string, name: string): DeviceInfo =>
  ({
    id,
    name,
    platform: 'macOS',
    browser: 'Chrome',
    model: null,
    userAgent: 'test',
    appVersion: '1.0.0',
    created: 1000,
    lastActive: 1000,
    profile: {
      theme: 'light',
      fontSize: 16,
      ttsVoiceURI: null,
      ttsRate: 1,
      ttsPitch: 1,
    },
  }) as DeviceInfo;

const ALL_PROGRESS = {
  'device-1': { percentage: 0.1, currentCfi: '/1', lastRead: 100 },
  'device-2': { percentage: 0.8, currentCfi: '/2', lastRead: 200 },
};

describe('ResumeBadge Performance', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useDeviceStore.setState({
      devices: {
        'device-2': device('device-2', 'Other Device'),
        'device-3': device('device-3', 'Unrelated Device'),
      },
    });
  });

  it('renders from passed allProgress prop without calling useReadingStateStore internally', () => {
    render(<ResumeBadge bookId="book-1" allProgress={ALL_PROGRESS} onResumeClick={vi.fn()} />);

    // Remote device-2 has more progress, so badge should appear

    expect(screen.getByText(/80%/)).toBeInTheDocument();
    expect(screen.getByTestId('resume-badge')).toHaveAttribute(
      'title',
      'Continue from Other Device at 80%',
    );

    // Verify useReadingStateStore was NOT called, confirming it relies on the prop
    expect(useReadingStateStore).not.toHaveBeenCalled();
  });

  /**
   * The badge renders exactly two fields of ONE device, so only those are
   * subscribed. Subscribing to the WHOLE `devices` map would re-render one
   * badge per mounted book card on every device write — including the rolling
   * embed-spend publisher, which fires per embedding request.
   */
  describe('regression: an unrelated device write does not re-render the badge', () => {
    const renderCounted = () => {
      let renders = 0;
      render(
        <Profiler
          id="resume-badge"
          onRender={() => {
            renders++;
          }}
        >
          <ResumeBadge bookId="book-1" allProgress={ALL_PROGRESS} onResumeClick={vi.fn()} />
        </Profiler>,
      );
      expect(renders).toBe(1);
      return {
        reset: () => {
          renders = 0;
        },
        count: () => renders,
      };
    };

    const patchDevice = (id: string, patch: Partial<DeviceInfo>) => {
      act(() => {
        useDeviceStore.setState((state) => ({
          devices: { ...state.devices, [id]: { ...state.devices[id], ...patch } },
        }));
      });
    };

    it('ignores another device being renamed, touched, or publishing embed spend', () => {
      const probe = renderCounted();
      probe.reset();

      patchDevice('device-3', { name: 'Renamed Sibling' });
      patchDevice('device-3', { lastActive: 999_999 });
      patchDevice('device-3', { embedSpend: { day: '2026-06-13', rpd: 120 } });

      expect(probe.count()).toBe(0);
    });

    it('ignores fields of the resolved device that it does not render', () => {
      const probe = renderCounted();
      probe.reset();

      patchDevice('device-2', { lastActive: 999_999 });
      patchDevice('device-2', { embedSpend: { day: '2026-06-13', rpd: 120 } });

      expect(probe.count()).toBe(0);
    });

    it('still re-renders when the resolved device renames', () => {
      const probe = renderCounted();
      probe.reset();

      patchDevice('device-2', { name: 'MacBook Air' });

      expect(probe.count()).toBe(1);
      expect(screen.getByTestId('resume-badge')).toHaveAttribute(
        'title',
        'Continue from MacBook Air at 80%',
      );
    });
  });
});

describe('regression: a book not read on this device announces the place it will open at', () => {
  const REMOTES = {
    'device-2': { percentage: 0.75, currentCfi: '/2', lastRead: 100 },
    'device-3': { percentage: 0.4, currentCfi: '/3', lastRead: 200 },
  };

  it('is the most recent device, not an older one that got further', () => {
    render(<ResumeBadge bookId="book-1" allProgress={REMOTES} onResumeClick={vi.fn()} />);
    expect(screen.getByTestId('resume-badge')).toHaveTextContent('40%');
  });

  it('is the furthest device that is ahead once the book has been read here', () => {
    const own = { percentage: 0.1, currentCfi: '/1', lastRead: 50 };
    render(<ResumeBadge bookId="book-1" allProgress={{ ...REMOTES, 'device-1': own }} onResumeClick={vi.fn()} />);
    expect(screen.getByTestId('resume-badge')).toHaveTextContent('75%');
  });

  it('is no device behind the percentage a reading-list import left here without a CFI', () => {
    const own = { percentage: 0.9, currentCfi: '', lastRead: 50 };
    render(<ResumeBadge bookId="book-1" allProgress={{ ...REMOTES, 'device-1': own }} onResumeClick={vi.fn()} />);
    expect(screen.queryByTestId('resume-badge')).not.toBeInTheDocument();
  });
});
