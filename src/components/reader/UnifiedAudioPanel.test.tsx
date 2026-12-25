import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Sheet } from '../ui/Sheet';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';
import { UnifiedAudioPanel } from './UnifiedAudioPanel';

const loadVoices = vi.fn();

vi.mock('@app/tts/useAudioCommands', () => ({
    useAudioCommands: () => ({ play: vi.fn(), pause: vi.fn(), seek: vi.fn(), jumpTo: vi.fn(), loadVoices }),
}));
vi.mock('./LexiconManager', () => ({ LexiconManager: () => null }));

describe('UnifiedAudioPanel', () => {
    describe('regression: voice refresh that fails', () => {
        it('re-enables the Refresh button', async () => {
            loadVoices.mockRejectedValue(new Error('provider unavailable'));
            useTTSPlaybackStore.setState({ voices: [{ id: 'a', name: 'A', lang: 'en-US', provider: 'local' }] });
            render(<Sheet open><UnifiedAudioPanel /></Sheet>);
            fireEvent.click(screen.getByTestId('tts-settings-tab-btn'));
            const refresh = screen.getByRole('button', { name: 'Refresh Voice List' });
            fireEvent.click(refresh);
            expect(refresh).toHaveProperty('disabled', true);
            await waitFor(() => expect(refresh).toHaveProperty('disabled', false));
        });
    });
});
