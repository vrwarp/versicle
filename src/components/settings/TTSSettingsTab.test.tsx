import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { TTSSettingsTab, type TTSSettingsTabProps } from './TTSSettingsTab';

// Mock UI components
vi.mock('../ui/Select', () => ({
    Select: ({ children, value }: { children: React.ReactNode; value: string; onValueChange: (v: string) => void }) => (
        <div data-testid="select" data-value={value}>{children}</div>
    ),
    SelectTrigger: ({ children, id }: { children: React.ReactNode; id?: string }) => <button id={id}>{children}</button>,
    SelectContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    SelectItem: ({ children, value }: { children: React.ReactNode; value: string }) => (
        <div data-testid={`select-item-${value}`}>{children}</div>
    ),
    SelectValue: ({ placeholder }: { placeholder?: string }) => <span>{placeholder}</span>
}));

vi.mock('../ui/Slider', () => ({
    Slider: ({ value, onValueChange }: { value: number[]; onValueChange: (v: number[]) => void }) => (
        <input
            type="range"
            data-testid="slider"
            value={value[0]}
            onChange={(e) => onValueChange([Number(e.target.value)])}
        />
    )
}));

describe('TTSSettingsTab', () => {
    const defaultProps: TTSSettingsTabProps = {
        activeLanguage: 'en',
        profiles: { en: { voiceId: 'voice1', rate: 1.0, minSentenceLength: 36 } },
        providerId: 'webspeech',
        onProviderChange: vi.fn(),
        apiKeys: {},
        onApiKeyChange: vi.fn(),
        backgroundAudioMode: 'silence',
        onBackgroundAudioModeChange: vi.fn(),
        whiteNoiseVolume: 0.1,
        onWhiteNoiseVolumeChange: vi.fn(),
        voice: null,
        voices: [],
        onVoiceChange: vi.fn(),
        isVoiceReady: false,
        isDownloading: false,
        downloadProgress: 0,
        downloadStatus: null,
        onDownloadVoice: vi.fn(),
        onDeleteVoice: vi.fn(),

        onMinSentenceLengthChange: vi.fn()
    };

    it('renders provider configuration section', () => {
        render(<TTSSettingsTab {...defaultProps} />);

        expect(screen.getByText('Provider Configuration')).toBeInTheDocument();
        expect(screen.getByText('Active Provider')).toBeInTheDocument();
    });

    it('says that the device voice stands in for a failed provider, and retries on request', () => {
        const onRetryProvider = vi.fn();
        const { rerender } = render(<TTSSettingsTab {...defaultProps} providerId="openai" onRetryProvider={onRetryProvider} />);
        expect(screen.queryByTestId('tts-provider-fallback')).not.toBeInTheDocument();

        rerender(<TTSSettingsTab {...defaultProps} providerId="openai" providerFellBack onRetryProvider={onRetryProvider} />);
        expect(screen.getByTestId('tts-provider-fallback')).toHaveTextContent("OpenAI did not respond, so your device's voice is reading instead.");
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(onRetryProvider).toHaveBeenCalledOnce();
    });

    it('renders background audio section', () => {
        render(<TTSSettingsTab {...defaultProps} />);

        expect(screen.getByText('Background Audio & Keep-Alive')).toBeInTheDocument();
        expect(screen.getByText('Mode')).toBeInTheDocument();
    });

    it('shows white noise volume when mode is noise', () => {
        render(<TTSSettingsTab {...defaultProps} backgroundAudioMode="noise" />);

        expect(screen.getByText('White Noise Volume')).toBeInTheDocument();
        expect(screen.getByText('10%')).toBeInTheDocument();
    });

    it('hides white noise volume when mode is not noise', () => {
        render(<TTSSettingsTab {...defaultProps} backgroundAudioMode="silence" />);

        expect(screen.queryByText('White Noise Volume')).not.toBeInTheDocument();
    });

    it('shows Piper voice selection when provider is piper', () => {
        render(
            <TTSSettingsTab
                {...defaultProps}
                providerId="piper"
                voices={[{ id: 'voice1', name: 'Voice 1', lang: 'en-US', provider: 'piper' }]}
            />
        );

        expect(screen.getByText('Select Voice')).toBeInTheDocument();
    });

    describe('regression: the missing-Mandarin-voice notice', () => {
        it('stays away when the Chinese voice is tagged cmn-CN', () => {
            const zh = { id: 'z', name: 'Z', lang: 'cmn-CN', provider: 'piper' as const };
            render(<TTSSettingsTab {...defaultProps} activeLanguage="zh" providerId="piper" voices={[zh]} />);
            expect(screen.queryByTestId('mandarin-voice-warning')).toBeNull();
            expect(screen.getByTestId('select-item-z')).toBeInTheDocument();
        });
    });

    it('shows voice download status when voice is selected', () => {
        render(
            <TTSSettingsTab
                {...defaultProps}
                providerId="piper"
                voices={[{ id: 'voice1', name: 'Voice 1', lang: 'en-US', provider: 'piper' }]}
                voice={{ id: 'voice1', name: 'Voice 1', lang: 'en-US', provider: 'piper' }}
            />
        );

        expect(screen.getByText('Voice Data')).toBeInTheDocument();
        expect(screen.getByText('Not Downloaded')).toBeInTheDocument();
        expect(screen.getByText('Download Voice Data')).toBeInTheDocument();
    });

    it('shows download progress when downloading', () => {
        render(
            <TTSSettingsTab
                {...defaultProps}
                providerId="piper"
                voices={[{ id: 'voice1', name: 'Voice 1', lang: 'en-US', provider: 'piper' }]}
                voice={{ id: 'voice1', name: 'Voice 1', lang: 'en-US', provider: 'piper' }}
                isDownloading={true}
                downloadProgress={45}
                downloadStatus="Downloading..."
            />
        );

        expect(screen.getByText('Downloading...')).toBeInTheDocument();
        expect(screen.getByText('45%')).toBeInTheDocument();
    });

    it('shows Google API key input when provider is google', () => {
        render(<TTSSettingsTab {...defaultProps} providerId="google" />);

        expect(screen.getByLabelText('Google API Key')).toBeInTheDocument();
    });

    it('shows OpenAI API key input when provider is openai', () => {
        render(<TTSSettingsTab {...defaultProps} providerId="openai" />);

        expect(screen.getByLabelText('OpenAI API Key')).toBeInTheDocument();
    });

    it('shows LemonFox API key input when provider is lemonfox', () => {
        render(<TTSSettingsTab {...defaultProps} providerId="lemonfox" />);

        expect(screen.getByLabelText('LemonFox API Key')).toBeInTheDocument();
    });

    it('renders text processing section', () => {
        render(<TTSSettingsTab {...defaultProps} />);

        expect(screen.getByText('Text Processing')).toBeInTheDocument();
        expect(screen.getByText('Minimum Sentence Length')).toBeInTheDocument();
        expect(screen.getByText('36 chars')).toBeInTheDocument();
    });

    it('calls onDownloadVoice when download button clicked', () => {
        const onDownloadVoice = vi.fn();
        render(
            <TTSSettingsTab
                {...defaultProps}
                providerId="piper"
                voices={[{ id: 'voice1', name: 'Voice 1', lang: 'en-US', provider: 'piper' }]}
                voice={{ id: 'voice1', name: 'Voice 1', lang: 'en-US', provider: 'piper' }}
                onDownloadVoice={onDownloadVoice}
            />
        );

        fireEvent.click(screen.getByText('Download Voice Data'));
        expect(onDownloadVoice).toHaveBeenCalledWith('voice1');
    });

    describe('buffered API-key edits (5a: the keystroke provider-rebuild is dead)', () => {
        it('typing into the key field commits nothing — no provider construction per keystroke', () => {
            const onApiKeyChange = vi.fn();
            render(<TTSSettingsTab {...defaultProps} providerId="google" onApiKeyChange={onApiKeyChange} />);

            const input = screen.getByLabelText('Google API Key');
            fireEvent.change(input, { target: { value: 'n' } });
            fireEvent.change(input, { target: { value: 'ne' } });
            fireEvent.change(input, { target: { value: 'new-key' } });

            expect(onApiKeyChange).not.toHaveBeenCalled();
        });

        it('blur commits the buffered key exactly once', () => {
            const onApiKeyChange = vi.fn();
            render(<TTSSettingsTab {...defaultProps} providerId="google" onApiKeyChange={onApiKeyChange} />);

            const input = screen.getByLabelText('Google API Key');
            fireEvent.change(input, { target: { value: 'new-key' } });
            fireEvent.blur(input);

            expect(onApiKeyChange).toHaveBeenCalledTimes(1);
            expect(onApiKeyChange).toHaveBeenCalledWith('google', 'new-key');
        });

        it('blur without an actual edit commits nothing', () => {
            const onApiKeyChange = vi.fn();
            render(
                <TTSSettingsTab
                    {...defaultProps}
                    providerId="google"
                    apiKeys={{ google: 'existing' }}
                    onApiKeyChange={onApiKeyChange}
                />,
            );

            fireEvent.blur(screen.getByLabelText('Google API Key'));
            expect(onApiKeyChange).not.toHaveBeenCalled();
        });

        it('the explicit "Test Key" button commits the draft and runs the key test', () => {
            const onApiKeyChange = vi.fn();
            const onTestApiKey = vi.fn();
            render(
                <TTSSettingsTab
                    {...defaultProps}
                    providerId="google"
                    onApiKeyChange={onApiKeyChange}
                    onTestApiKey={onTestApiKey}
                />,
            );

            fireEvent.change(screen.getByLabelText('Google API Key'), { target: { value: 'probe-key' } });
            fireEvent.click(screen.getByTestId('tts-google-test-key'));

            expect(onApiKeyChange).toHaveBeenCalledWith('google', 'probe-key');
            expect(onTestApiKey).toHaveBeenCalledWith('google', 'probe-key');
        });
    });

    it('renders the provider choices from the registry (single source of truth)', () => {
        render(<TTSSettingsTab {...defaultProps} />);

        // jsdom is the web platform: the device provider surfaces under its
        // real id ('local' is migration-mapped, never offered).
        expect(screen.getByTestId('select-item-webspeech')).toHaveTextContent('Web Speech (Local)');
        expect(screen.getByTestId('select-item-piper')).toHaveTextContent('Piper (High Quality Local)');
        expect(screen.getByTestId('select-item-google')).toHaveTextContent('Google Cloud TTS');
        expect(screen.getByTestId('select-item-openai')).toHaveTextContent('OpenAI');
        expect(screen.getByTestId('select-item-lemonfox')).toHaveTextContent('LemonFox.ai');
    });

    describe('regression: API key entry', () => {
        it('keeps a typed key when settings close before the field blurs', () => {
            const onApiKeyChange = vi.fn();
            const { unmount } = render(<TTSSettingsTab {...defaultProps} providerId="openai" onApiKeyChange={onApiKeyChange} />);
            fireEvent.change(screen.getByLabelText('OpenAI API Key'), { target: { value: 'typed' } });
            unmount();
            expect(onApiKeyChange).toHaveBeenCalledTimes(1);
            expect(onApiKeyChange).toHaveBeenCalledWith('openai', 'typed');
        });

        it('trims a pasted key and tests it on Enter, once at a time', async () => {
            let finish = () => {};
            const onTestApiKey = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
            render(<TTSSettingsTab {...defaultProps} providerId="google" onTestApiKey={onTestApiKey} />);
            const input = screen.getByLabelText('Google API Key');
            fireEvent.change(input, { target: { value: ' pasted ' } });
            fireEvent.keyDown(input, { key: 'Enter' });

            expect(screen.getByTestId('tts-google-test-key')).toHaveTextContent('Testing…');
            fireEvent.click(screen.getByTestId('tts-google-test-key'));
            expect(onTestApiKey).toHaveBeenCalledTimes(1);
            expect(onTestApiKey).toHaveBeenCalledWith('google', 'pasted');

            await act(async () => finish());
            expect(screen.getByTestId('tts-google-test-key')).toHaveTextContent('Test Key');
        });
    });

    describe('regression: voice data states', () => {
        const voice = { id: 'voice1', name: 'Voice 1', lang: 'en-US', provider: 'piper' as const };

        it('says a download failed, only for the voice that failed', () => {
            const props = { ...defaultProps, providerId: 'piper' as const, voices: [voice], voice, downloadStatus: 'Failed' };
            const { rerender } = render(<TTSSettingsTab {...props} downloadingVoiceId="voice1" />);
            expect(screen.getByRole('alert')).toHaveTextContent('The download did not finish');
            rerender(<TTSSettingsTab {...props} downloadingVoiceId="other" />);
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        });

        it('offers a retry when the voice list cannot load, without blaming a missing Mandarin voice', () => {
            const onReloadVoices = vi.fn();
            render(<TTSSettingsTab {...defaultProps} activeLanguage="zh" providerId="piper" voiceListState="failed" onReloadVoices={onReloadVoices} />);
            fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
            expect(onReloadVoices).toHaveBeenCalled();
            expect(screen.queryByTestId('mandarin-voice-warning')).not.toBeInTheDocument();
        });

        it('reports which voice it is showing', () => {
            const onViewedVoiceChange = vi.fn();
            render(<TTSSettingsTab {...defaultProps} providerId="piper" voices={[voice]} onViewedVoiceChange={onViewedVoiceChange} />);
            expect(onViewedVoiceChange).toHaveBeenLastCalledWith('voice1');
        });
    });
});

describe('regression: reading a book in a language other than English or Chinese', () => {
    it('offers that language profile so the selector is not blank', () => {
        render(<TTSSettingsTab
            activeLanguage="fr"
            profiles={{}}
            providerId="webspeech"
            onProviderChange={vi.fn()}
            apiKeys={{}}
            onApiKeyChange={vi.fn()}
            backgroundAudioMode="silence"
            onBackgroundAudioModeChange={vi.fn()}
            whiteNoiseVolume={0.1}
            onWhiteNoiseVolumeChange={vi.fn()}
            voice={null}
            voices={[]}
            onVoiceChange={vi.fn()}
            isVoiceReady={false}
            isDownloading={false}
            downloadProgress={0}
            downloadStatus={null}
            onDownloadVoice={vi.fn()}
            onDeleteVoice={vi.fn()}
            onMinSentenceLengthChange={vi.fn()}
        />);

        expect(screen.getByTestId('select-item-fr')).toHaveTextContent('French');
    });

    it('lists a malformed book language by its code instead of crashing', () => {
        const props = {
            activeLanguage: 'x', profiles: {}, providerId: 'webspeech' as const, apiKeys: {},
            backgroundAudioMode: 'silence' as const, whiteNoiseVolume: 0.1, voice: null, voices: [],
            isVoiceReady: false, isDownloading: false, downloadProgress: 0, downloadStatus: null,
            onProviderChange: vi.fn(), onApiKeyChange: vi.fn(), onBackgroundAudioModeChange: vi.fn(),
            onWhiteNoiseVolumeChange: vi.fn(), onVoiceChange: vi.fn(), onDownloadVoice: vi.fn(),
            onDeleteVoice: vi.fn(), onMinSentenceLengthChange: vi.fn(),
        };
        render(<TTSSettingsTab {...props} />);

        expect(screen.getByTestId('select-item-x')).toHaveTextContent('x');
    });
});

// Absorbed from TTSSettingsTab_Accessibility.test.tsx (program rule 1).
describe('regression: TTSSettingsTab accessibility (live-region status text)', () => {
    const defaultProps: TTSSettingsTabProps = {
        activeLanguage: 'en',
        profiles: { en: { voiceId: 'voice1', rate: 1.0, minSentenceLength: 36 } },
        providerId: 'webspeech',
        onProviderChange: vi.fn(),
        apiKeys: {},
        onApiKeyChange: vi.fn(),
        backgroundAudioMode: 'noise', // Enable noise mode to show the slider
        onBackgroundAudioModeChange: vi.fn(),
        whiteNoiseVolume: 0.5,
        onWhiteNoiseVolumeChange: vi.fn(),
        voice: null,
        voices: [],
        onVoiceChange: vi.fn(),
        isVoiceReady: true,
        isDownloading: false,
        downloadProgress: 0,
        downloadStatus: null,
        onDownloadVoice: vi.fn(),
        onDeleteVoice: vi.fn(),

        onMinSentenceLengthChange: vi.fn(),
    };

    it('displays white noise volume with role="status" and aria-live="polite"', () => {
        render(<TTSSettingsTab {...defaultProps} />);

        // Find the percentage text
        const volumeText = screen.getByText('50%');
        expect(volumeText).toHaveAttribute('role', 'status');
        expect(volumeText).toHaveAttribute('aria-live', 'polite');
    });

    it('displays minimum sentence length with role="status" and aria-live="polite"', () => {
        render(<TTSSettingsTab {...defaultProps} />);

        // Find the char count text
        const lengthText = screen.getByText('36 chars');
        expect(lengthText).toHaveAttribute('role', 'status');
        expect(lengthText).toHaveAttribute('aria-live', 'polite');
    });
});
