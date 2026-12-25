import type React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { useTTSSettingsStore } from '@store/useTTSSettingsStore';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';
import type { TTSVoice } from '@lib/tts/providers/types';
import TTSPanel from './TTSPanel';

const RYAN: TTSVoice = { id: 'piper:en_US-ryan-high', name: 'ryan', lang: 'en_US', provider: 'piper' };
const HUAYAN: TTSVoice = { id: 'piper:zh_CN-huayan-medium', name: 'huayan', lang: 'zh_CN', provider: 'piper' };

const commands = vi.hoisted(() => ({
  downloadVoice: vi.fn(),
  deleteVoice: vi.fn(),
  checkVoiceDownloaded: vi.fn(),
}));
vi.mock('@app/tts/useAudioCommands', () => ({ useAudioCommands: () => commands }));

// Radix Select needs pointer APIs jsdom lacks; options become plain buttons.
vi.mock('@components/ui/Select', async () => {
  const { createContext, useContext } = await import('react');
  type Children = { children?: React.ReactNode };
  const Change = createContext<(value: string) => void>(() => {});
  return {
    Select: ({ children, onValueChange }: Children & { onValueChange: (value: string) => void }) => (
      <Change.Provider value={onValueChange}>{children}</Change.Provider>
    ),
    SelectTrigger: () => null,
    SelectValue: () => null,
    SelectContent: ({ children }: Children) => <div>{children}</div>,
    SelectItem: function Item({ children, value }: Children & { value: string }) {
      const change = useContext(Change);
      return <button onClick={() => change(value)}>{children}</button>;
    },
  };
});

describe('TTSPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    commands.checkVoiceDownloaded.mockImplementation(async (id: string) => id === RYAN.id);
    useTTSSettingsStore.setState({
      activeLanguage: 'en',
      providerId: 'piper',
      profiles: {
        en: { voiceId: RYAN.id, rate: 1, minSentenceLength: 36 },
        zh: { voiceId: HUAYAN.id, rate: 1, minSentenceLength: 6 },
      },
    });
    useTTSPlaybackStore.setState({ voice: RYAN, voices: [RYAN, HUAYAN], isDownloading: false });
  });

  describe('regression: Chinese voice data is offered while an English book is open', () => {
    it('shows the download state of the profile on screen, not of the speaking voice', async () => {
      render(<TTSPanel />);
      await waitFor(() => expect(screen.getByText('Ready to Use')).toBeInTheDocument());

      fireEvent.click(screen.getByText('Chinese (Mandarin)'));

      const download = await screen.findByText('Download Voice Data');
      fireEvent.click(download);
      expect(commands.downloadVoice).toHaveBeenCalledWith(HUAYAN.id);
    });
  });
});
