/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { UnifiedAudioPanel } from '../UnifiedAudioPanel';
import { Sheet } from '../../ui/Sheet';

// Mock stores (one shared selector-fn backs both split stores)
const mockUseTTSStore = vi.fn();

vi.mock('@store/useTTSSettingsStore', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useTTSSettingsStore: (selector: unknown) => mockUseTTSStore(selector),
}));
vi.mock('@store/useTTSPlaybackStore', () => ({
    useTTSPlaybackStore: (selector: unknown) => mockUseTTSStore(selector),
}));

vi.mock('zustand/react/shallow', () => ({
  useShallow: (selector: any) => selector
}));

// Mock the command facade (engine commands come from useAudioCommands, not the store).
vi.mock('@app/tts/useAudioCommands', () => ({
  useAudioCommands: () => ({
    play: vi.fn(),
    pause: vi.fn(),
    seek: vi.fn(),
    loadVoices: vi.fn(),
  }),
}));

// Mock child components that are complex or not relevant
vi.mock('../TTSQueue', () => ({
  TTSQueue: () => <div data-testid="tts-queue-mock">Queue</div>
}));

vi.mock('../LexiconManager', () => ({
  LexiconManager: () => <div data-testid="lexicon-manager-mock">LexiconManager</div>
}));

describe('UnifiedAudioPanel Accessibility', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    // Default mock state for TTS Store
    mockUseTTSStore.mockImplementation((selector: any) => selector({
      isPlaying: false,
      engineReady: true,
      activeLanguage: 'en',
      profiles: { en: { voiceId: null, rate: 1.5, minSentenceLength: 36 } },
      setRate: vi.fn(),
      voice: null,
      setVoiceId: vi.fn(),
      voices: [],
      providerId: 'webspeech',
      sanitizationEnabled: false,
      setSanitizationEnabled: vi.fn(),
      prerollEnabled: false,
      setPrerollEnabled: vi.fn()
    }));
  });

  it('displays playback speed with role="status" and aria-live="polite"', () => {
    // Wrap in Sheet because UnifiedAudioPanel renders SheetContent
    render(
      <Sheet open={true}>
        <UnifiedAudioPanel />
      </Sheet>
    );

    // Switch to settings view
    const settingsButton = screen.getByTestId('tts-settings-tab-btn');
    fireEvent.click(settingsButton);

    // Find all elements with the text "1.5x"
    const elements = screen.getAllByText('1.5x');

    // Find the one with role="status"
    const statusElement = elements.find(el => el.getAttribute('role') === 'status');

    expect(statusElement).toBeTruthy();
    expect(statusElement).toHaveAttribute('aria-live', 'polite');

    // Find the label
    const speedLabel = screen.getByText('Speed');
    expect(speedLabel).toHaveAttribute('for', 'speed-slider');

    // Find the slider (by role, which targets the thumb where ARIA props are applied)
    const slider = screen.getByRole('slider');
    expect(slider).toBeInTheDocument();
    expect(slider).toHaveAttribute('aria-valuetext', '1.5x speed');
    expect(slider).toHaveAttribute('aria-labelledby', 'speed-label');
  });
});

describe('regression: Chinese voices tagged cmn/yue/zho are offered', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  it('lists every Chinese voice for a zh profile', async () => {
    const voice = (id: string, lang: string) => ({ id, name: id, lang, provider: 'webspeech' });
    mockUseTTSStore.mockImplementation((selector: any) => selector({
      isPlaying: false,
      engineReady: true,
      activeLanguage: 'zh',
      profiles: { zh: { voiceId: null, rate: 1, minSentenceLength: 6 } },
      voice: null,
      voices: [voice('Google', 'cmn-CN'), voice('Android', 'zho-CHN'), voice('Sin-ji', 'yue-HK'), voice('Samantha', 'en-US')],
      providerId: 'webspeech',
    }));
    render(
      <Sheet open={true}>
        <UnifiedAudioPanel />
      </Sheet>
    );
    fireEvent.click(screen.getByTestId('tts-settings-tab-btn'));
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Select voice' }), { key: 'Enter' });

    expect(await screen.findByRole('option', { name: 'Google' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Android' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Sin-ji' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Samantha' })).not.toBeInTheDocument();
  });
});

describe('regression: a speed change does not rebuild the voice list', () => {
  it('keeps the voice options when only the rate moves', () => {
    let reads = 0;
    const voices = ['a', 'b', 'c'].map(id =>
      Object.defineProperty({ id, lang: 'en-US' }, 'name', { get: () => { reads++; return `Voice ${id}`; } }));
    const stateAt = (rate: number) => ({
      isPlaying: false,
      engineReady: true,
      activeLanguage: 'en',
      profiles: { en: { voiceId: null, rate, minSentenceLength: 36 } },
      voice: null,
      voices,
      providerId: 'webspeech',
    });
    mockUseTTSStore.mockImplementation((selector: any) => selector(stateAt(1)));
    const { rerender } = render(<Sheet open={true}><UnifiedAudioPanel /></Sheet>);
    fireEvent.click(screen.getByTestId('tts-settings-tab-btn'));
    expect(reads).toBeGreaterThan(0);
    reads = 0;

    mockUseTTSStore.mockImplementation((selector: any) => selector(stateAt(1.1)));
    rerender(<Sheet open={true}><UnifiedAudioPanel /></Sheet>);

    expect(screen.getAllByText('1.1x').length).toBeGreaterThan(0);
    expect(reads).toBe(0);
  });
});
