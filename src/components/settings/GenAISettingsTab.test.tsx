import { Profiler } from 'react';
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { GenAISettingsTab, type GenAISettingsTabProps } from './GenAISettingsTab';
import { RATE_POOL_LABELS } from './ratePoolLabels';
import { DEFAULT_QUOTA_LIMITS } from '@store/useGenAIStore';

// Mock UI components
vi.mock('../ui/Select', () => ({
    Select: ({ children, value, disabled }: { children: React.ReactNode; value: string; onValueChange: (v: string) => void; disabled?: boolean }) => (
        <div data-testid="select" data-value={value} data-disabled={disabled}>{children}</div>
    ),
    SelectTrigger: ({ children, id }: { children: React.ReactNode; id?: string }) => <button id={id}>{children}</button>,
    SelectContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    SelectItem: ({ children, value }: { children: React.ReactNode; value: string }) => (
        <div data-testid={`select-item-${value}`}>{children}</div>
    ),
    SelectValue: () => <span />
}));

vi.mock('../ui/Switch', () => ({
    Switch: ({ id, checked, onCheckedChange }: { id: string; checked: boolean; onCheckedChange: (v: boolean) => void }) => (
        <button
            id={id}
            data-testid={`switch-${id}`}
            data-checked={checked}
            onClick={() => onCheckedChange(!checked)}
        >
            {checked ? 'On' : 'Off'}
        </button>
    )
}));

vi.mock('../ui/Checkbox', () => ({
    Checkbox: ({ id, checked, onCheckedChange }: { id: string; checked: boolean; onCheckedChange: (v: boolean) => void }) => (
        <input
            type="checkbox"
            id={id}
            checked={checked}
            onChange={() => onCheckedChange(!checked)}
        />
    )
}));

describe('GenAISettingsTab', () => {
    const defaultProps: GenAISettingsTabProps = {
        isEnabled: false,
        onEnabledChange: vi.fn(),
        apiKey: '',
        onApiKeyChange: vi.fn(),
        model: 'gemini-flash-lite-latest',
        onModelChange: vi.fn(),
        isModelRotationEnabled: false,
        onModelRotationChange: vi.fn(),
        isContentAnalysisEnabled: false,
        onContentAnalysisChange: vi.fn(),
        contentFilterSkipTypes: [],
        onContentFilterSkipTypesChange: vi.fn(),
        isDebugModeEnabled: false,
        onDebugModeChange: vi.fn(),
        onClearContentAnalysis: vi.fn(),
        isTableAdaptationEnabled: false,
        onTableAdaptationChange: vi.fn(),
        logs: [],
        onDownloadLogs: vi.fn(),
        maxLogs: 100,
        onMaxLogsChange: vi.fn(),
        onClearLogs: vi.fn(),
        quotaLimitsMap: { default: { rpm: 100, tpm: 30000, rpd: 1000 } },
        getQuotaSnapshot: vi.fn().mockReturnValue({
            fg: { rpm: 40, tpm: 12000, rpd: 300, limits: { rpm: 100, tpm: 30000, rpd: 1000 } },
            fgd: { rpm: 0, tpm: 0, rpd: 300, limits: { rpm: 100, tpm: 30000, rpd: 1000 } },
            bg: { rpm: 5, tpm: 2000, rpd: 300, limits: { rpm: 100, tpm: 30000, rpd: 1000 } }
        }),
        onQuotaLimitsForPoolChange: vi.fn(),
        onResetPoolLimits: vi.fn(),
        onResetAllPoolLimits: vi.fn(),
        bgThrottlePercent: 50,
        onBgThrottlePercentChange: vi.fn(),
        fgRpdHeadroom: 0,
        onFgRpdHeadroomChange: vi.fn(),
        pauseAllGenAI: false,
        onPauseAllGenAIChange: vi.fn(),
        preEmbedLibrary: false,
        onPreEmbedLibraryChange: vi.fn(),
        shareAiCaches: false,
        onShareAiCachesChange: vi.fn(),
        meters: {
            fg: { rpm: 40, tpm: 12000, rpd: 300, limits: { rpd: 1000 } },
            bg: { rpm: 5, tpm: 2000, rpd: 300 },
            projectRpd: 500,
            activePools: ['gemini-2.5-flash'],
            etas: {
                rpmMs: 90_000,
                rpmPool: 'gemini-2.5-flash',
                tpmMs: 90_000,
                tpmPool: 'gemini-2.5-flash',
                rpdMs: 7_200_000,
                rpdPool: 'gemini-2.5-flash'
            }
        }

    };

    it('renders header and toggle', () => {
        render(<GenAISettingsTab {...defaultProps} />);

        expect(screen.getByText('Generative AI Configuration')).toBeInTheDocument();
        expect(screen.getByText('Enable AI Features')).toBeInTheDocument();
    });

    it('hides configuration when disabled', () => {
        render(<GenAISettingsTab {...defaultProps} isEnabled={false} />);

        expect(screen.queryByLabelText('Gemini API Key')).not.toBeInTheDocument();
    });

    it('shows configuration when enabled', () => {
        render(<GenAISettingsTab {...defaultProps} isEnabled={true} />);

        expect(screen.getByLabelText('Gemini API Key')).toBeInTheDocument();
        expect(screen.getByText('Model')).toBeInTheDocument();
        expect(screen.getByText('Advanced Features')).toBeInTheDocument();
    });

    it('calls onEnabledChange when toggle clicked', () => {
        const onEnabledChange = vi.fn();
        render(<GenAISettingsTab {...defaultProps} onEnabledChange={onEnabledChange} />);

        fireEvent.click(screen.getByTestId('switch-genai-toggle'));
        expect(onEnabledChange).toHaveBeenCalledWith(true);
    });

    it('calls onApiKeyChange when API key input changes', () => {
        const onApiKeyChange = vi.fn();
        render(<GenAISettingsTab {...defaultProps} isEnabled={true} onApiKeyChange={onApiKeyChange} />);

        fireEvent.change(screen.getByLabelText('Gemini API Key'), { target: { value: 'test-key' } });
        expect(onApiKeyChange).toHaveBeenCalledWith('test-key');
    });

    it('shows content filter options when content analysis enabled', () => {
        render(
            <GenAISettingsTab
                {...defaultProps}
                isEnabled={true}
                isContentAnalysisEnabled={true}
            />
        );

        expect(screen.getByText('Skip Content Types')).toBeInTheDocument();
        expect(screen.getByLabelText('reference')).toBeInTheDocument();
    });

    it('calls onContentFilterSkipTypesChange when checkbox toggled', () => {
        const onContentFilterSkipTypesChange = vi.fn();
        render(
            <GenAISettingsTab
                {...defaultProps}
                isEnabled={true}
                isContentAnalysisEnabled={true}
                onContentFilterSkipTypesChange={onContentFilterSkipTypesChange}
            />
        );

        fireEvent.click(screen.getByLabelText('reference'));
        expect(onContentFilterSkipTypesChange).toHaveBeenCalledWith(['reference']);
    });

    it('shows debug logs section when enabled', () => {
        render(<GenAISettingsTab {...defaultProps} isEnabled={true} />);

        expect(screen.getByText('Debug Logs')).toBeInTheDocument();
        expect(screen.getByText('No logs available.')).toBeInTheDocument();
    });

    it('displays logs when present', () => {
        const logs = [
            { id: '1', timestamp: Date.now(), type: 'request', method: 'analyze', payload: { test: 'data' } }
        ];
        render(<GenAISettingsTab {...defaultProps} isEnabled={true} logs={logs} />);

        expect(screen.getByText(/REQUEST - analyze/)).toBeInTheDocument();
    });

    it('calls onDownloadLogs when download button clicked', () => {
        const onDownloadLogs = vi.fn();
        const logs = [{ id: '1', timestamp: Date.now(), type: 'request', method: 'test', payload: {} }];
        render(<GenAISettingsTab {...defaultProps} isEnabled={true} logs={logs} onDownloadLogs={onDownloadLogs} />);

        fireEvent.click(screen.getByText('Download Logs'));
        expect(onDownloadLogs).toHaveBeenCalled();
    });

    it('disables download button when no logs', () => {
        render(<GenAISettingsTab {...defaultProps} isEnabled={true} logs={[]} />);

        expect(screen.getByText('Download Logs').closest('button')).toBeDisabled();
    });

    /**
     * The tab re-renders itself once a second (the tick that refreshes the live
     * governor snapshots read during render). Re-deriving the log rows on every
     * one of those renders would re-`JSON.stringify` the ENTIRE log buffer — up
     * to 1000 full prompt/response payloads per second — into a 160px scroll
     * box, so the rows are derived once per logs change.
     */
    describe('regression: the debug log box does not re-stringify on every tick', () => {
        afterEach(() => {
            vi.useRealTimers();
        });

        const bigLogs = Array.from({ length: 500 }, (_unused, i) => ({
            id: `log-${i}`,
            timestamp: 1_700_000_000_000 + i,
            type: 'request',
            method: 'analyze',
            payload: { marker: true, index: i, prompt: 'x'.repeat(200) },
        }));

        it('stringifies each entry once per logs change, not once per tick', () => {
            vi.useFakeTimers();
            const stringify = vi.spyOn(JSON, 'stringify');
            const payloadCalls = () =>
                stringify.mock.calls.filter(
                    ([value]) => typeof value === 'object' && value !== null && 'marker' in value,
                ).length;

            render(<GenAISettingsTab {...defaultProps} isEnabled={true} logs={bigLogs} />);
            const afterMount = payloadCalls();
            expect(afterMount).toBeGreaterThan(0);

            // Five seconds of the 1 s tick.
            act(() => {
                vi.advanceTimersByTime(5000);
            });

            expect(payloadCalls()).toBe(afterMount);
            stringify.mockRestore();
        });

        it('stringifies only the new payload when an entry is appended', () => {
            const stringify = vi.spyOn(JSON, 'stringify');
            const payloadCalls = () =>
                stringify.mock.calls.filter(
                    ([value]) => typeof value === 'object' && value !== null && 'marker' in value,
                ).length;
            const { rerender } = render(<GenAISettingsTab {...defaultProps} isEnabled={true} logs={bigLogs} />);
            const afterMount = payloadCalls();

            const appended = { ...bigLogs[0], id: 'log-new', payload: { marker: true, index: 500 } };
            rerender(<GenAISettingsTab {...defaultProps} isEnabled={true} logs={[...bigLogs, appended]} />);

            expect(payloadCalls()).toBe(afterMount + 1);
            expect(screen.getByText(/"index":500/)).toBeInTheDocument();
            stringify.mockRestore();
        });

        it('renders the newest entries and says how many it is showing', () => {
            render(<GenAISettingsTab {...defaultProps} isEnabled={true} logs={bigLogs} />);

            // Newest first (the buffer is oldest→newest).
            expect(screen.getByText(/"index":499/)).toBeInTheDocument();
            expect(screen.queryByText(/"index":0,/)).not.toBeInTheDocument();
            expect(screen.getByText(/Showing the latest 50 of 500 entries/)).toBeInTheDocument();
        });
    });

    // ── Quota & Usage (A7, §10.7 meters test at the presentational layer) ──

    it('shows the Quota & Usage section when enabled', () => {
        render(<GenAISettingsTab {...defaultProps} isEnabled={true} />);

        expect(screen.getByText('Quota & Usage')).toBeInTheDocument();
        expect(screen.getByText('Overall AI & TTS Live Status')).toBeInTheDocument();
    });

    it('calls onQuotaLimitsForPoolChange when a pool limit is edited and saved', () => {
        const onQuotaLimitsForPoolChange = vi.fn();
        render(
            <GenAISettingsTab
                {...defaultProps}
                isEnabled={true}
                onQuotaLimitsForPoolChange={onQuotaLimitsForPoolChange}
            />
        );

        // Click Edit for the first pool (default)
        const editButtons = screen.getAllByRole('button', { name: /Edit/i });
        fireEvent.click(editButtons[0]);

        // Edit the RPM value in the dialog
        const rpmInput = screen.getByLabelText('Requests / min') as HTMLInputElement;
        fireEvent.change(rpmInput, { target: { value: '200' } });

        // Save changes
        const saveButton = screen.getByRole('button', { name: 'Save Changes' });
        fireEvent.click(saveButton);

        expect(onQuotaLimitsForPoolChange).toHaveBeenCalledWith('default', { rpm: 200, tpm: 30000, rpd: 1000 });
    });

    it('opens the edit dialog when a pool ROW is tapped (the mobile path — Actions column is hidden there)', () => {
        const onQuotaLimitsForPoolChange = vi.fn();
        render(
            <GenAISettingsTab
                {...defaultProps}
                isEnabled={true}
                onQuotaLimitsForPoolChange={onQuotaLimitsForPoolChange}
            />
        );

        // Tap the row itself (not the Edit button): on narrow screens the
        // Actions column is display-hidden, so the row tap is THE edit path.
        fireEvent.click(screen.getByText('Default / General'));
        expect(screen.getByText('Edit Limits: Default / General')).toBeInTheDocument();

        const saveButton = screen.getByRole('button', { name: 'Save Changes' });
        fireEvent.click(saveButton);
        expect(onQuotaLimitsForPoolChange).toHaveBeenCalledWith('default', { rpm: 100, tpm: 30000, rpd: 1000 });
    });

    it('calls onPauseAllGenAIChange when the pause-all switch is toggled', () => {
        const onPauseAllGenAIChange = vi.fn();
        render(
            <GenAISettingsTab
                {...defaultProps}
                isEnabled={true}
                onPauseAllGenAIChange={onPauseAllGenAIChange}
            />
        );

        fireEvent.click(screen.getByTestId('switch-genai-pause-all'));
        expect(onPauseAllGenAIChange).toHaveBeenCalledWith(true);
    });

    it('shows details of foreground and background usage from the snapshot', () => {
        render(<GenAISettingsTab {...defaultProps} isEnabled={true} />);

        expect(screen.getByText(/Foreground:/)).toBeInTheDocument();
        expect(screen.getByText(/40 RPM, 12,000 TPM, 300 RPD/)).toBeInTheDocument();
        expect(screen.getByText(/Background:/)).toBeInTheDocument();
        expect(screen.getByText(/5 RPM, 2,000 TPM, 300 RPD/)).toBeInTheDocument();
    });


    it("today-spend shows the seeded project-wide RPD total", () => {
        render(<GenAISettingsTab {...defaultProps} isEnabled={true} />);

        expect(screen.getByTestId('genai-project-rpd')).toHaveTextContent('500 requests (all devices, all pools)');
    });

    // ── Semantic Search opt-in + disclosure (E3, §7/§8.4) ──

    it('renders the pre-embed opt-in default-OFF when enabled', () => {
        render(<GenAISettingsTab {...defaultProps} isEnabled={true} />);

        expect(screen.getByText('Semantic Search')).toBeInTheDocument();
        const toggle = screen.getByTestId('switch-genai-preembed');
        expect(toggle).toHaveAttribute('data-checked', 'false');
    });

    it('hides the pre-embed opt-in when AI features are disabled', () => {
        render(<GenAISettingsTab {...defaultProps} isEnabled={false} />);

        expect(screen.queryByTestId('switch-genai-preembed')).not.toBeInTheDocument();
    });

    it('calls onPreEmbedLibraryChange when the opt-in is toggled', () => {
        const onPreEmbedLibraryChange = vi.fn();
        render(
            <GenAISettingsTab
                {...defaultProps}
                isEnabled={true}
                onPreEmbedLibraryChange={onPreEmbedLibraryChange}
            />
        );

        fireEvent.click(screen.getByTestId('switch-genai-preembed'));
        expect(onPreEmbedLibraryChange).toHaveBeenCalledWith(true);
    });

    it('renders the share-AI-caches opt-in default-OFF when enabled', () => {
        render(<GenAISettingsTab {...defaultProps} isEnabled={true} />);

        expect(screen.getByText('Share AI caches across my devices')).toBeInTheDocument();
        const toggle = screen.getByTestId('switch-genai-share-ai-caches');
        expect(toggle).toHaveAttribute('data-checked', 'false');
    });

    it('calls onShareAiCachesChange when the share-AI-caches opt-in is toggled', () => {
        const onShareAiCachesChange = vi.fn();
        render(
            <GenAISettingsTab
                {...defaultProps}
                isEnabled={true}
                onShareAiCachesChange={onShareAiCachesChange}
            />
        );

        fireEvent.click(screen.getByTestId('switch-genai-share-ai-caches'));
        expect(onShareAiCachesChange).toHaveBeenCalledWith(true);
    });

    it('shows the NEW disclosure copy (full-text embedding + query-term egress)', () => {
        render(<GenAISettingsTab {...defaultProps} isEnabled={true} />);

        const disclosure = screen.getByText(/full text/i).closest('p');
        expect(disclosure).toHaveTextContent(/full text/i);
        expect(disclosure).toHaveTextContent(/search query terms/i);
        expect(disclosure).toHaveTextContent(/Google/);
        // Distinct from the TTS excerpt consent (the copy says so explicitly).
        expect(disclosure).toHaveTextContent(/TTS/);
    });

    it('prioritizes pools with active usage above pools with zero usage', () => {
        const getQuotaSnapshotMock = vi.fn().mockImplementation((poolKey?: string) => {
            if (poolKey === 'gemini-1.5-pro') {
                return {
                    fg: { rpm: 1, tpm: 0, rpd: 0, limits: { rpm: 100, tpm: 30000, rpd: 1000 } },
                    fgd: { rpm: 0, tpm: 0, rpd: 0, limits: { rpm: 100, tpm: 30000, rpd: 1000 } },
                    bg: { rpm: 0, tpm: 0, rpd: 0, limits: { rpm: 100, tpm: 30000, rpd: 1000 } }
                };
            }
            return {
                fg: { rpm: 0, tpm: 0, rpd: 0, limits: { rpm: 100, tpm: 30000, rpd: 1000 } },
                fgd: { rpm: 0, tpm: 0, rpd: 0, limits: { rpm: 100, tpm: 30000, rpd: 1000 } },
                bg: { rpm: 0, tpm: 0, rpd: 0, limits: { rpm: 100, tpm: 30000, rpd: 1000 } }
            };
        });

        render(
            <GenAISettingsTab
                {...defaultProps}
                isEnabled={true}
                getQuotaSnapshot={getQuotaSnapshotMock}
            />
        );

        // The pools table should show gemini-1.5-pro at the top because it has active usage.
        // Get all cells or row text to verify.
        const rowElements = screen.getAllByRole('row');
        // The first row is the header, so the first data row is at index 1.
        expect(rowElements[1]).toHaveTextContent('Gemini 1.5 Pro');
    });

    describe('regression: a number field never saves a number the user did not type', () => {
        const openDefaultPool = (onQuotaLimitsForPoolChange = vi.fn()) => {
            render(
                <GenAISettingsTab
                    {...defaultProps}
                    isEnabled={true}
                    onQuotaLimitsForPoolChange={onQuotaLimitsForPoolChange}
                />
            );
            fireEvent.click(screen.getByText('Default / General'));
            return onQuotaLimitsForPoolChange;
        };

        it.each(['', '-5', '2.5', '1e3'])('does not save a pool limit of "%s"', (text) => {
            const onQuotaLimitsForPoolChange = openDefaultPool();

            const rpm = screen.getByLabelText('Requests / min');
            fireEvent.change(rpm, { target: { value: text } });

            expect(rpm).toHaveAttribute('aria-invalid', 'true');
            expect(rpm).toHaveAccessibleDescription(/Enter a whole number/);
            const save = screen.getByRole('button', { name: 'Save Changes' });
            expect(save).toBeDisabled();
            fireEvent.click(save);
            expect(onQuotaLimitsForPoolChange).not.toHaveBeenCalled();
        });

        it('still saves a deliberate limit of 0', () => {
            const onQuotaLimitsForPoolChange = openDefaultPool();

            fireEvent.change(screen.getByLabelText('Requests / day'), { target: { value: '0' } });
            fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

            expect(onQuotaLimitsForPoolChange).toHaveBeenCalledWith('default', { rpm: 100, tpm: 30000, rpd: 0 });
        });

        it.each([
            ['Max GenAI debug logs', 'onMaxLogsChange', ['', '0', '-5', '1001'], '250', 250],
            ['Background Indexing Speed (%)', 'onBgThrottlePercentChange', ['', '-5', '101'], '75', 75],
            ['Daily Requests Kept for Search', 'onFgRpdHeadroomChange', ['', '-5'], '20', 20],
        ] as const)('%s applies only values in range', (label, callback, unusable, usable, applied) => {
            const onChange = vi.fn();
            render(<GenAISettingsTab {...defaultProps} isEnabled={true} {...{ [callback]: onChange }} />);
            const field = screen.getByLabelText(label);

            for (const text of unusable) {
                fireEvent.change(field, { target: { value: text } });
                expect(field).toHaveValue(text === '' ? null : Number(text));
            }
            expect(onChange).not.toHaveBeenCalled();

            fireEvent.change(field, { target: { value: usable } });
            expect(onChange).toHaveBeenCalledExactlyOnceWith(applied);
        });
    });

    describe('regression: embedding the book being read shows in its pool row', () => {
        it('adds the fgd lane to the per-minute usage', () => {
            const limits = { rpm: 100, tpm: 30000, rpd: 1000 };
            render(
                <GenAISettingsTab
                    {...defaultProps}
                    isEnabled={true}
                    getQuotaSnapshot={(poolKey) => {
                        const n = poolKey === 'gemini-embedding-2' ? 1 : 0;
                        return {
                            fg: { rpm: n, tpm: 100 * n, rpd: 14 * n, limits },
                            fgd: { rpm: 12 * n, tpm: 8000 * n, rpd: 14 * n, limits },
                            bg: { rpm: n, tpm: 100 * n, rpd: 14 * n, limits },
                        };
                    }}
                />
            );

            const cells = screen.getByText('gemini-embedding-2').closest('tr')!.querySelectorAll('td');
            expect(cells[1]).toHaveTextContent('14/100');
            expect(cells[2]).toHaveTextContent('8,200/30,000');
            expect(cells[3]).toHaveTextContent('14/1,000');
        });
    });

    it('every rate pool with a default limit is labelled, so none is invisible in settings', () => {
        // The Quota & Usage list iterates RATE_POOL_LABELS, not the defaults
        // table: a pool seeded in DEFAULT_QUOTA_LIMITS but never labelled has a
        // ceiling the user cannot see, inspect or edit.
        const unlabelled = Object.keys(DEFAULT_QUOTA_LIMITS).filter((key) => !RATE_POOL_LABELS[key]);
        expect(unlabelled).toEqual([]);
    });

    describe('regression: number boxes keep what is typed', () => {
        it('can be emptied and retyped without snapping to a default', () => {
            const onMaxLogsChange = vi.fn();
            render(<GenAISettingsTab {...defaultProps} isEnabled={true} onMaxLogsChange={onMaxLogsChange} />);
            const box = screen.getByLabelText('Max GenAI debug logs');

            fireEvent.change(box, { target: { value: '' } });
            expect(box).toHaveValue(null);
            expect(onMaxLogsChange).not.toHaveBeenCalled();

            fireEvent.change(box, { target: { value: '250' } });
            expect(onMaxLogsChange).toHaveBeenLastCalledWith(250);
        });

        it('settles an out-of-range value on the nearest allowed one, and an empty box on the current one', () => {
            const onBgThrottlePercentChange = vi.fn();
            render(
                <GenAISettingsTab {...defaultProps} isEnabled={true} onBgThrottlePercentChange={onBgThrottlePercentChange} />
            );
            const box = screen.getByLabelText('Background Indexing Speed (%)');

            fireEvent.change(box, { target: { value: '500' } });
            expect(onBgThrottlePercentChange).not.toHaveBeenCalled();
            fireEvent.blur(box);
            expect(onBgThrottlePercentChange).toHaveBeenCalledWith(100);

            onBgThrottlePercentChange.mockClear();
            fireEvent.change(box, { target: { value: '' } });
            fireEvent.blur(box);
            expect(onBgThrottlePercentChange).not.toHaveBeenCalled();
            expect(box).toHaveValue(50);
        });

        it('does not save a pool limit from an emptied box, and saves with Enter', () => {
            const onQuotaLimitsForPoolChange = vi.fn();
            render(
                <GenAISettingsTab {...defaultProps} isEnabled={true} onQuotaLimitsForPoolChange={onQuotaLimitsForPoolChange} />
            );
            fireEvent.click(screen.getByText('Default / General'));
            const box = screen.getByLabelText('Requests / min');
            const form = box.closest('form')!;

            fireEvent.change(box, { target: { value: '' } });
            expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
            expect(screen.getByText(/Enter a whole number/)).toBeInTheDocument();
            fireEvent.submit(form);
            expect(onQuotaLimitsForPoolChange).not.toHaveBeenCalled();

            fireEvent.change(box, { target: { value: '7' } });
            fireEvent.submit(form);
            expect(onQuotaLimitsForPoolChange).toHaveBeenCalledWith('default', { rpm: 7, tpm: 30000, rpd: 1000 });
        });
    });

    describe('regression: API key entry', () => {
        it('drops the spaces a copied key often carries', () => {
            const onApiKeyChange = vi.fn();
            render(<GenAISettingsTab {...defaultProps} isEnabled={true} onApiKeyChange={onApiKeyChange} />);
            fireEvent.change(screen.getByLabelText('Gemini API Key'), { target: { value: ' abc ' } });
            expect(onApiKeyChange).toHaveBeenCalledWith('abc');
        });

        it('says where to get a key only while there is none', () => {
            const { rerender } = render(<GenAISettingsTab {...defaultProps} isEnabled={true} />);
            expect(screen.getByRole('link', { name: 'Get one from Google AI Studio' })).toBeInTheDocument();
            rerender(<GenAISettingsTab {...defaultProps} isEnabled={true} apiKey="k" />);
            expect(screen.queryByRole('link', { name: 'Get one from Google AI Studio' })).not.toBeInTheDocument();
        });
    });

    describe('regression: rate pool rows', () => {
        const lane = (rpm: number, rpd: number) => ({ rpm, tpm: 0, rpd, limits: { rpm: 100, tpm: 30000, rpd: 1000 } });

        it('counts indexing of the open book, says when a limit is reached and names each edit button', () => {
            render(
                <GenAISettingsTab
                    {...defaultProps}
                    isEnabled={true}
                    getQuotaSnapshot={(pool) =>
                        pool === 'default'
                            ? { fg: lane(1, 1000), fgd: lane(6, 1000), bg: lane(2, 1000) }
                            : { fg: lane(0, 0), fgd: lane(0, 0), bg: lane(0, 0) }
                    }
                />
            );
            const row = screen.getByText('Default / General').closest('tr')!;
            expect(row).toHaveTextContent('9/100');
            expect(screen.getAllByText('Daily limit reached')).toHaveLength(1);
            expect(screen.getAllByRole('button', { name: 'Edit limits for Default / General' }).length).toBeGreaterThan(0);
        });

        it('offers a way back from a search with no matches', () => {
            render(<GenAISettingsTab {...defaultProps} isEnabled={true} />);
            const box = screen.getByRole('searchbox', { name: 'Search rate limit pools' });
            fireEvent.change(box, { target: { value: 'zzz' } });
            fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
            expect(box).toHaveValue('');
            expect(box).toHaveFocus();
            expect(screen.getByText('Default / General')).toBeInTheDocument();
        });
    });

    it('regression: a pause is announced at the top with a way to resume', () => {
        const onPauseAllGenAIChange = vi.fn();
        render(
            <GenAISettingsTab {...defaultProps} isEnabled={true} pauseAllGenAI={true} onPauseAllGenAIChange={onPauseAllGenAIChange} />
        );
        fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
        expect(onPauseAllGenAIChange).toHaveBeenCalledWith(false);
    });

    it('regression: the details toggles have their own names and report whether they are open', () => {
        render(<GenAISettingsTab {...defaultProps} isEnabled={true} />);
        const toggle = screen.getByRole('button', { name: /Learn more.*sharing AI caches/ });
        expect(toggle).toHaveAttribute('aria-expanded', 'false');
        fireEvent.click(toggle);
        expect(toggle).toHaveAttribute('aria-expanded', 'true');
    });

    it('regression: the log download cannot be started twice', async () => {
        let finish = () => {};
        const onDownloadLogs = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
        const logs = [{ id: '1', timestamp: 0, type: 'request', method: 'test', payload: {} }];
        render(<GenAISettingsTab {...defaultProps} isEnabled={true} logs={logs} onDownloadLogs={onDownloadLogs} />);
        const button = screen.getByRole('button', { name: 'Download GenAI debug logs' });
        fireEvent.click(button);
        expect(button).toBeDisabled();
        await act(async () => finish());
        expect(button).toBeEnabled();
    });

    describe('regression: the quota poll commits only when a shown figure moves', () => {
        it('stays idle on unchanged usage and re-renders when usage changes', () => {
            vi.useFakeTimers();
            let rpm = 1;
            const getQuotaSnapshot = () => ({
                fg: { rpm, tpm: 0, rpd: 0, limits: { rpm: 100, tpm: 30000, rpd: 1000 } },
                fgd: { rpm: 0, tpm: 0, rpd: 0, limits: { rpm: 100, tpm: 30000, rpd: 1000 } },
                bg: { rpm: 0, tpm: 0, rpd: 0, limits: { rpm: 100, tpm: 30000, rpd: 1000 } },
            });
            let commits = 0;
            render(
                <Profiler id="genai-tab" onRender={() => { commits++; }}>
                    <GenAISettingsTab {...defaultProps} isEnabled={true} getQuotaSnapshot={getQuotaSnapshot} />
                </Profiler>,
            );
            const tick = () => act(() => { vi.advanceTimersByTime(1000); });
            tick();
            commits = 0;

            tick();
            tick();
            expect(commits).toBe(0);

            rpm = 7;
            tick();
            expect(commits).toBeGreaterThan(0);
            expect(screen.getAllByText('7').length).toBeGreaterThan(0);
            vi.useRealTimers();
        });
    });
});
