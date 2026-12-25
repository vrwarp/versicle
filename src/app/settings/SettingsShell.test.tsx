/**
 * Settings surface suite: SettingsShell + registry + panels.
 *
 * Absorbs (test-absorption ledger, plan/overhaul/README.md §4 rule 8) the
 * suites of the deleted GlobalSettingsDialog god file:
 *  - GlobalSettingsDialog.predictability.test.tsx →
 *    describe('regression: settings panels are unmount-safe …')
 *  - GlobalSettingsDialog.test.tsx 'regression: wipe-all-data' →
 *    describe('regression: wipe-all-data …')
 *  - GlobalSettingsDialog.test.tsx Piper wiring → describe('TTSPanel …')
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import { SettingsShell } from './SettingsShell';
import { SETTINGS_PANELS, resolveSettingsTab } from './registry';
import TTSPanel from './panels/TTSPanel';
import RecoveryPanel from './panels/RecoveryPanel';
import DataPanel from './panels/DataPanel';
import { ConfirmHost } from '@components/ui/ConfirmDialog';
import { useTTSSettingsStore } from '@store/useTTSSettingsStore';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';
import { CheckpointService } from '@domains/sync/checkpoints/CheckpointService';
import { WipeBlockedError, wipeAllData } from '@data/wipe';
import { useToastStore } from '@store/useToastStore';
import { renderWithStores, storeSeed, makeTTSVoice } from '@test/harness';

// The data wipe must only be reachable through wipeAllData (see the
// absorbed regression below) — never let the real wipe run in jsdom.
vi.mock('@data/wipe', () => ({
  wipeAllData: vi.fn().mockResolvedValue(undefined),
  WipeBlockedError: class extends Error {},
  registerWipeHook: vi.fn(),
}));

// Per the useAudioCommands contract, component tests mock the facade module.
const { audioCommands } = vi.hoisted(() => ({
  audioCommands: {
    loadVoices: vi.fn().mockResolvedValue(undefined),
    downloadVoice: vi.fn(),
    deleteVoice: vi.fn().mockResolvedValue(undefined),
    checkVoiceDownloaded: vi.fn().mockResolvedValue(false),
    exportDiagnostics: vi.fn().mockResolvedValue({
      stats: { eventCount: 0, capacity: 2000, oldestWall: null },
      events: [],
    }),
    triggerDiagnosticsSnapshot: vi.fn().mockResolvedValue('snap-1'),
    listDiagnosticSnapshots: vi.fn().mockResolvedValue([]),
    deleteDiagnosticSnapshot: vi.fn().mockResolvedValue(undefined),
    clearDiagnosticSnapshots: vi.fn().mockResolvedValue(undefined),
    shareDiagnosticSnapshot: vi.fn().mockResolvedValue(undefined),
  },
}));
vi.mock('@app/tts/useAudioCommands', () => ({
  useAudioCommands: () => audioCommands,
}));

function renderShellAt(path: string) {
  const router = createMemoryRouter(
    [
      { path: '/', element: <div data-testid="home" /> },
      { path: '/settings/:tab?', element: <SettingsShell /> },
    ],
    { initialEntries: ['/', path], initialIndex: 1 },
  );
  const view = render(<RouterProvider router={router} />);
  return { router, ...view };
}

// Mirrors the production route tree where settings nests under the reader so
// ReaderShell stays mounted behind the overlay (the parent renders <Outlet/>).
function renderShellNestedAt(path: string) {
  const router = createMemoryRouter(
    [
      { path: '/', element: <div data-testid="home" /> },
      {
        path: '/read/:id',
        element: (
          <div data-testid="reader">
            <Outlet />
          </div>
        ),
        children: [{ path: 'settings/:tab?', element: <SettingsShell /> }],
      },
    ],
    { initialEntries: ['/', path], initialIndex: 1 },
  );
  const view = render(<RouterProvider router={router} />);
  return { router, ...view };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(wipeAllData).mockClear();
});

describe('settings registry', () => {
  it('declares nine ordered panels with unique route ids', () => {
    expect(SETTINGS_PANELS).toHaveLength(9);
    const ids = SETTINGS_PANELS.map((p) => p.id);
    expect(new Set(ids).size).toBe(9);
    const orders = SETTINGS_PANELS.map((p) => p.order);
    expect([...orders].sort((a, b) => a - b)).toEqual(orders);
  });

  it('resolves route params (unknown → general)', () => {
    expect(resolveSettingsTab('diagnostics')).toBe('diagnostics');
    expect(resolveSettingsTab(undefined)).toBe('general');
    expect(resolveSettingsTab('bogus')).toBe('general');
  });
});

describe('SettingsShell', () => {
  it('deep link /settings/diagnostics opens the overlay on Diagnostics with real tablist semantics', async () => {
    renderShellAt('/settings/diagnostics');

    const tablist = await screen.findByRole('tablist', { name: 'Settings sections' });
    expect(tablist).toHaveAttribute('aria-orientation', 'vertical');

    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(9);

    const diagTab = screen.getByRole('tab', { name: 'Diagnostics' });
    expect(diagTab).toHaveAttribute('aria-selected', 'true');

    // The lazy Diagnostics panel mounts (and ONLY the active tabpanel exists).
    await screen.findByText('Active Flight Buffer');
    expect(screen.getAllByRole('tabpanel')).toHaveLength(1);
  });

  it('tab activation navigates to /settings/<id> as a replace (back still closes the overlay)', async () => {
    const { router } = renderShellAt('/settings/diagnostics');

    // Radix Tabs triggers activate on pointer-down (not click).
    fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Dictionary' }));

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/settings/dictionary');
    });
    await screen.findByText('Pronunciation Lexicon');
    // replace-navigation: ONE back gesture leaves the whole overlay.
    expect(router.state.location.key).not.toBe('default');
    await act(async () => {
      await router.navigate(-1);
    });
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/');
    });
  });

  it('an unknown deep-link tab falls back to General', async () => {
    renderShellAt('/settings/not-a-tab');
    const generalTab = await screen.findByRole('tab', { name: 'General' });
    expect(generalTab).toHaveAttribute('aria-selected', 'true');
  });

  it('the close button navigates back to the underlying route', async () => {
    const { router } = renderShellAt('/settings');

    fireEvent.click(await screen.findByTestId('settings-close-button'));

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/');
    });
    expect(screen.getByTestId('home')).toBeInTheDocument();
  });

  // Regression: opening settings from a book must not unmount the reader and
  // drop the "This Book" lexicon scope. Nesting settings under /read/:id keeps
  // the reader mounted; the shell must keep tab hops and close within that base.
  it('nested under the reader: tab activation stays under /read/:id/settings', async () => {
    const { router } = renderShellNestedAt('/read/b1/settings/general');

    // The reader stays mounted behind the overlay.
    expect(screen.getByTestId('reader')).toBeInTheDocument();

    fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Dictionary' }));

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/read/b1/settings/dictionary');
    });
    expect(screen.getByTestId('reader')).toBeInTheDocument();
  });

  it('nested under the reader: cold-close returns to the book, not the library', async () => {
    const { router } = renderShellNestedAt('/read/b1/settings/dictionary');

    fireEvent.click(await screen.findByTestId('settings-close-button'));

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/read/b1');
    });
    expect(screen.getByTestId('reader')).toBeInTheDocument();
  });
});

describe('regression: opening settings starts on the current section', () => {
  it('focuses the active tab, not the close button', async () => {
    renderShellAt('/settings/diagnostics');
    const tab = await screen.findByRole('tab', { name: 'Diagnostics' });
    await waitFor(() => expect(tab).toHaveFocus());
  });
});

describe('regression: Escape in a field being edited closed the whole of Settings', () => {
  it('stays open for that field and still closes on Escape anywhere else', async () => {
    renderShellAt('/settings/general');
    const dialog = await screen.findByRole('dialog');
    const field = document.createElement('input');
    field.setAttribute('data-escape-cancels-edit', '');
    dialog.append(field);

    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    field.remove();

    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});

describe('TTSPanel (absorbed: GlobalSettingsDialog Piper wiring)', () => {
  const piperSeeds = () => [
    storeSeed(useTTSSettingsStore, { providerId: 'piper' as const }),
    storeSeed(useTTSPlaybackStore, {
      voice: makeTTSVoice({ id: 'piper:v1', name: 'Piper Voice 1', provider: 'piper' }),
      voices: [makeTTSVoice({ id: 'piper:v1', name: 'Piper Voice 1', provider: 'piper' })],
    }),
  ];

  it('renders Piper voice-data UI from the stores (download offered when not ready)', async () => {
    renderWithStores(<TTSPanel />, { seeds: piperSeeds() });

    expect(screen.getByText('Voice Data')).toBeInTheDocument();
    await screen.findByText('Not Downloaded');
    expect(screen.getByText('Download Voice Data')).toBeInTheDocument();
  });

  it('shows download progress instead of the download button', async () => {
    renderWithStores(<TTSPanel />, {
      seeds: [
        storeSeed(useTTSSettingsStore, { providerId: 'piper' as const }),
        storeSeed(useTTSPlaybackStore, {
          voice: makeTTSVoice({ id: 'piper:v1', name: 'Piper Voice 1', provider: 'piper' }),
          voices: [makeTTSVoice({ id: 'piper:v1', name: 'Piper Voice 1', provider: 'piper' })],
          isDownloading: true,
          downloadProgress: 45,
          downloadStatus: 'Downloading models...',
        }),
      ],
    });

    expect(await screen.findByText('Downloading models...')).toBeInTheDocument();
    expect(screen.getByText('45%')).toBeInTheDocument();
    expect(screen.queryByText('Download Voice Data')).not.toBeInTheDocument();
  });

  it('triggers the facade download on button click', async () => {
    renderWithStores(<TTSPanel />, { seeds: piperSeeds() });

    fireEvent.click(await screen.findByText('Download Voice Data'));

    expect(audioCommands.downloadVoice).toHaveBeenCalledWith('piper:v1');
  });

  describe('regression: the voice card reported the active voice whatever profile was shown', () => {
    it('checks the voice whose card is on screen', async () => {
      audioCommands.checkVoiceDownloaded.mockImplementation(async (id: string) => id === 'piper:en');
      const english = makeTTSVoice({ id: 'piper:en', name: 'English', lang: 'en-US', provider: 'piper' });
      const chinese = makeTTSVoice({ id: 'piper:zh', name: 'Chinese', lang: 'zh-CN', provider: 'piper' });
      renderWithStores(<TTSPanel />, {
        seeds: [
          storeSeed(useTTSSettingsStore, {
            providerId: 'piper' as const,
            // The profile on screen names another voice than the one speaking.
            activeLanguage: 'zh',
            profiles: { zh: { voiceId: 'piper:zh', rate: 1, minSentenceLength: 36 } },
          }),
          storeSeed(useTTSPlaybackStore, { voice: english, voices: [english, chinese] }),
        ],
      });
      await waitFor(() => expect(audioCommands.checkVoiceDownloaded).toHaveBeenCalledWith('piper:zh'));
      expect(await screen.findByText('Not Downloaded')).toBeInTheDocument();
      audioCommands.checkVoiceDownloaded.mockResolvedValue(false);
    });
  });

  describe('regression: opened from the library, the panel had no voices to offer', () => {
    it('loads the list when there is none, and leaves a loaded one alone', async () => {
      audioCommands.loadVoices.mockReset().mockResolvedValue(undefined);
      const { unmount } = renderWithStores(<TTSPanel />, { seeds: piperSeeds() });
      expect(audioCommands.loadVoices).not.toHaveBeenCalled();
      unmount();

      renderWithStores(<TTSPanel />, { seeds: [storeSeed(useTTSPlaybackStore, { voice: null, voices: [] })] });
      await waitFor(() => expect(audioCommands.loadVoices).toHaveBeenCalledTimes(1));
    });
  });
});

describe('regression: settings panels are unmount-safe (absorbed: GlobalSettingsDialog predictability)', () => {
  // Panels fire async work (piper voice-readiness probe, checkpoint listing)
  // whose resolution after unmount must not throw state updates at dead
  // components; each panel guards with an ignore flag.
  it('TTSPanel: checkVoiceDownloaded resolving after unmount does not throw', async () => {
    let voiceResolver: ((ready: boolean) => void) | undefined;
    audioCommands.checkVoiceDownloaded.mockImplementation(
      () => new Promise<boolean>((r) => { voiceResolver = r; }),
    );

    const { unmount } = renderWithStores(<TTSPanel />, {
      seeds: [
        storeSeed(useTTSSettingsStore, { providerId: 'piper' as const }),
        storeSeed(useTTSPlaybackStore, {
          voice: makeTTSVoice({ id: 'voice1', provider: 'piper' }),
        }),
      ],
    });
    expect(audioCommands.checkVoiceDownloaded).toHaveBeenCalled();

    unmount();

    let errorCaught = false;
    try {
      await act(async () => {
        voiceResolver?.(true);
      });
    } catch {
      errorCaught = true;
    }
    expect(errorCaught).toBe(false);
    audioCommands.checkVoiceDownloaded.mockResolvedValue(false);
  });

  it('RecoveryPanel: listCheckpoints resolving after unmount does not throw', async () => {
    type Checkpoints = Awaited<ReturnType<typeof CheckpointService.listCheckpoints>>;
    let checkpointsResolver: ((list: Checkpoints) => void) | undefined;
    const listSpy = vi
      .spyOn(CheckpointService, 'listCheckpoints')
      .mockImplementation(() => new Promise<Checkpoints>((r) => { checkpointsResolver = r; }));

    const { unmount } = renderWithStores(<RecoveryPanel />);
    expect(listSpy).toHaveBeenCalled();

    unmount();

    let errorCaught = false;
    try {
      await act(async () => {
        checkpointsResolver?.([]);
      });
    } catch {
      errorCaught = true;
    }
    expect(errorCaught).toBe(false);
  });
});

describe('regression: wipe-all-data — Clear All Data must route through wipeAllData (absorbed)', () => {
  // "Clear All Data" must not hand-enumerate IDB stores and call
  // localStorage.clear(), which would silently leave the entire versicle-yjs
  // database (all user data) behind. The data panel must delegate to
  // wipeAllData(). Confirmation flows through the accessible ConfirmDialog —
  // the ConfirmHost is rendered beside the panel exactly as App.tsx mounts
  // it above the router gate.
  const renderDataPanel = () =>
    renderWithStores(
      <MemoryRouter>
        <ConfirmHost />
        <DataPanel />
      </MemoryRouter>,
    );

  it('calls wipeAllData when the user confirms', async () => {
    renderDataPanel();

    fireEvent.click(screen.getByText('Clear All Data'));
    fireEvent.click(await screen.findByTestId('confirm-dialog-confirm'));

    await waitFor(() => {
      expect(wipeAllData).toHaveBeenCalledTimes(1);
    });
  });

  it('does not wipe when the confirmation is declined', async () => {
    renderDataPanel();

    fireEvent.click(screen.getByText('Clear All Data'));
    fireEvent.click(await screen.findByTestId('confirm-dialog-cancel'));

    await waitFor(() => {
      expect(screen.queryByTestId('confirm-dialog')).toBeNull();
    });
    expect(wipeAllData).not.toHaveBeenCalled();
  });

  it('says that another tab is in the way when that is why the wipe is incomplete', async () => {
    vi.mocked(wipeAllData).mockRejectedValueOnce(new WipeBlockedError(['versicle-yjs']));
    renderDataPanel();

    fireEvent.click(screen.getByText('Clear All Data'));
    fireEvent.click(await screen.findByTestId('confirm-dialog-confirm'));

    await waitFor(() => expect(useToastStore.getState().toasts.at(-1)?.message).toMatch(/open in another tab/));
  });
});
