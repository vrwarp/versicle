import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import TTSPanel from './TTSPanel';
import { useTTSSettingsStore } from '@store/useTTSSettingsStore';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';
import { resetStore, seedStore } from '@test/harness';
import type { TTSVoice } from '@lib/tts/providers/types';

const commands = vi.hoisted(() => ({
    downloadVoice: vi.fn(),
    deleteVoice: vi.fn(),
    checkVoiceDownloaded: vi.fn(),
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
});
