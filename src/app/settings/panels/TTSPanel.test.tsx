import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import TTSPanel from './TTSPanel';
import { useTTSSettingsStore } from '@store/useTTSSettingsStore';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';
import { useToastStore } from '@store/useToastStore';
import { renderWithStores, storeSeed, makeTTSVoice } from '@test/harness';

const commands = vi.hoisted(() => ({
  downloadVoice: vi.fn(),
  deleteVoice: vi.fn(),
  checkVoiceDownloaded: vi.fn(),
  loadVoices: vi.fn(),
}));
vi.mock('@app/tts/useAudioCommands', () => ({ useAudioCommands: () => commands }));

const voice = makeTTSVoice({ id: 'piper:v1', name: 'Voice 1', provider: 'piper' });
const toastKeys = () => useToastStore.getState().toasts.map((t) => t.key);

describe('TTSPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    commands.checkVoiceDownloaded.mockResolvedValue(true);
    commands.loadVoices.mockResolvedValue(undefined);
    useToastStore.setState({ toasts: [] });
  });

  it('does not call an unchecked OpenAI key valid', async () => {
    renderWithStores(<TTSPanel />, {
      seeds: [storeSeed(useTTSSettingsStore, { providerId: 'openai' as const })],
    });
    fireEvent.change(screen.getByLabelText('OpenAI API Key'), { target: { value: 'nonsense' } });
    fireEvent.click(screen.getByTestId('tts-openai-test-key'));
    await waitFor(() => expect(toastKeys()).toEqual(['tts.key.unverified']));
  });

  it('loads the voice list when no book has been opened, and offers a retry when that fails', async () => {
    renderWithStores(<TTSPanel />, {
      seeds: [
        storeSeed(useTTSSettingsStore, { providerId: 'piper' as const }),
        storeSeed(useTTSPlaybackStore, { voice: null, voices: [] }),
      ],
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(commands.loadVoices).toHaveBeenCalledTimes(2));
  });

  it.each([
    ['tts.voices.deleted', () => commands.deleteVoice.mockResolvedValue(undefined)],
    ['tts.voices.deleteFailed', () => commands.deleteVoice.mockRejectedValue(new Error('locked'))],
  ])('reports the outcome of deleting voice data: %s', async (key, arrange) => {
    arrange();
    renderWithStores(<TTSPanel />, {
      seeds: [
        storeSeed(useTTSSettingsStore, { providerId: 'piper' as const }),
        storeSeed(useTTSPlaybackStore, { voice, voices: [voice] }),
      ],
    });
    fireEvent.click(await screen.findByLabelText('Delete Voice Data'));
    fireEvent.click(await screen.findByTestId('confirm-delete-voice'));
    await waitFor(() => expect(toastKeys()).toEqual([key]));
  });
});
