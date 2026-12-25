import type React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import TTSPanel from './TTSPanel';
import { useTTSSettingsStore } from '@store/useTTSSettingsStore';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';
import { useToastStore } from '@store/useToastStore';
import { captureToasts, resetStore, seedStore } from '@test/harness';
import type { TTSVoice } from '@lib/tts/providers/types';

const commands = vi.hoisted(() => ({
    downloadVoice: vi.fn(),
    deleteVoice: vi.fn(),
    checkVoiceDownloaded: vi.fn(),
    loadVoices: vi.fn(),
    retryProvider: vi.fn(),
}));

vi.mock('@app/tts/useAudioCommands', () => ({ useAudioCommands: () => commands }));

// Radix Select cannot be driven in jsdom: render every option as a button.
vi.mock('@components/ui/Select', async () => {
    const React = await import('react');
    const Change = React.createContext<(value: string) => void>(() => {});
    return {
        Select: ({ children, onValueChange }: { children: React.ReactNode; onValueChange: (v: string) => void }) => (
            <Change.Provider value={onValueChange}>{children}</Change.Provider>
        ),
        SelectTrigger: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
        SelectContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
        SelectValue: () => null,
        SelectItem: ({ children, value }: { children: React.ReactNode; value: string }) => {
            const change = React.useContext(Change);
            return <button type="button" data-testid={`option-${value}`} onClick={() => change(value)}>{children}</button>;
        },
    };
});

const english: TTSVoice = { id: 'piper:en', name: 'Amy', lang: 'en_US', provider: 'piper' };
const mandarin: TTSVoice = { id: 'piper:zh', name: 'Huayan', lang: 'zh_CN', provider: 'piper' };

describe('TTSPanel', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        resetStore(useTTSSettingsStore);
        resetStore(useTTSPlaybackStore);
        resetStore(useToastStore);
        seedStore(useTTSSettingsStore, {
            providerId: 'piper',
            activeLanguage: 'en',
            profiles: {
                en: { voiceId: english.id, rate: 1 },
                zh: { voiceId: mandarin.id, rate: 1 },
            },
        });
        seedStore(useTTSPlaybackStore, { voice: english, voices: [english, mandarin] });
        commands.checkVoiceDownloaded.mockImplementation(async (id: string) => id === english.id);
        commands.deleteVoice.mockResolvedValue(undefined);
        commands.downloadVoice.mockResolvedValue(undefined);
    });

    describe('regression: voice data status follows the voice shown', () => {
        it('offers the download for a profile voice that is not the playing one', async () => {
            render(<TTSPanel />);
            await screen.findByRole('button', { name: 'Ready to Use' });

            await act(async () => {
                fireEvent.click(screen.getByTestId('option-zh'));
            });

            expect(screen.getByRole('button', { name: 'Download Voice Data' })).toBeEnabled();
            expect(screen.queryByLabelText('Delete Voice Data')).not.toBeInTheDocument();
        });
    });

    describe('regression: a failed voice deletion is reported', () => {
        it('tells the listener instead of leaving an unhandled rejection', async () => {
            const toasts = captureToasts();
            commands.deleteVoice.mockRejectedValue(new Error('storage busy'));
            render(<TTSPanel />);

            fireEvent.click(await screen.findByLabelText('Delete Voice Data'));
            await act(async () => {
                fireEvent.click(screen.getByTestId('confirm-delete-voice'));
            });

            expect(toasts.messages()).toContainEqual(expect.stringContaining('storage busy'));
        });
    });

    describe('regression: a failed voice download is reported', () => {
        it('tells the listener why the download button came back', async () => {
            const toasts = captureToasts();
            commands.checkVoiceDownloaded.mockResolvedValue(false);
            commands.downloadVoice.mockImplementation(async () => {
                useTTSPlaybackStore.setState({ downloadStatus: 'Failed', lastError: 'network down' });
            });
            render(<TTSPanel />);

            await act(async () => {
                fireEvent.click(await screen.findByRole('button', { name: 'Download Voice Data' }));
            });

            expect(toasts.messages()).toContainEqual(expect.stringContaining('network down'));
        });
    });

    describe('regression: an API key pasted with surrounding spaces', () => {
        it('is stored without them', () => {
            seedStore(useTTSSettingsStore, { providerId: 'google' });
            const { container } = render(<TTSPanel />);
            const field = container.querySelector('#tts-google-key') as HTMLInputElement;

            fireEvent.change(field, { target: { value: '  abc123 ' } });
            fireEvent.blur(field);

            expect(useTTSSettingsStore.getState().apiKeys.google).toBe('abc123');
        });
    });

    describe('regression: Test Key on a provider whose voice list is built in', () => {
        it('asks the service instead of claiming the key is OK', async () => {
            const toasts = captureToasts();
            const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 401 }));
            seedStore(useTTSSettingsStore, {
                providerId: 'openai',
                apiKeys: { google: '', openai: 'not-a-real-key', lemonfox: '' },
            });
            render(<TTSPanel />);

            await act(async () => {
                fireEvent.click(screen.getByTestId('tts-openai-test-key'));
            });

            await vi.waitFor(() => expect(toasts.messages()).toContainEqual(expect.stringContaining('key test failed')));
            fetchMock.mockRestore();
            expect(toasts.messages()).not.toContainEqual(expect.stringContaining('key OK'));
        });
    });
});
