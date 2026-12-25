import React from 'react';
import { Label } from '../ui/Label';
import { Input } from '../ui/Input';
import { PasswordInput } from '../ui/PasswordInput';
import { Switch } from '../ui/Switch';
import { Button } from '../ui/Button';
import { Checkbox } from '../ui/Checkbox';
import { Dialog } from '../ui/Dialog';
import { ScrollArea } from '../ui/ScrollArea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/Select';
import { Download, Search, Edit2, RotateCcw, ChevronDown, ChevronUp } from 'lucide-react';
import type { ContentType } from '~types/content-analysis';
import type { QuotaLimits, LaneUsage } from '@kernel/quota';
import { formatTime, formatNumber } from '@kernel/locale/format';
import { DEFAULT_QUOTA_LIMITS } from '@store/useGenAIStore';
import { RATE_POOL_LABELS } from './ratePoolLabels';

/**
 * Per-lane time-to-exhaustion hints (ms; null when not filling) the panel
 * derives from the live snapshot's window fill rate. Presentational only —
 * every number here is computed by the wiring layer (GenAIPanel useQuotaMeters)
 * and passed in; this tab fabricates nothing.
 */
interface QuotaMeterEtas {
    /** ms until RPM exhaustion at the current minute fill rate (null = idle). */
    rpmMs: number | null;
    rpmPool: string | null;
    /** ms until TPM exhaustion at the current minute fill rate (null = idle). */
    tpmMs: number | null;
    tpmPool: string | null;
    /** ms until RPD exhaustion at the current daily rate (null = idle). */
    rpdMs: number | null;
    rpdPool: string | null;
}

/** Live meter inputs, all derived from `governor.snapshot()` by the panel. */
export interface QuotaMeters {
    fg: {
        rpm: number;
        tpm: number;
        rpd: number;
        limits: {
            rpd: number;
        };
    };
    bg: {
        rpm: number;
        tpm: number;
        rpd: number;
    };
    projectRpd: number;
    activePools: string[];
    etas: QuotaMeterEtas;
}

interface GenAILog {
    id: string;
    timestamp: number;
    type: string;
    method: string;
    payload: unknown;
    bookTitle?: string;
    sectionTitle?: string;
    correlationId?: string;
}

/** Render an ms-ETA as a short human hint, or a dash when not filling. */
function formatEta(ms: number | null): string {
    if (ms === null || !Number.isFinite(ms) || ms <= 0) return '—';
    const minutes = Math.round(ms / 60_000);
    if (minutes < 1) return '< 1 min';
    if (minutes < 60) return `~${minutes} min`;
    const hours = Math.round(minutes / 60);
    return `~${hours} hr`;
}

function formatEtaWithPool(ms: number | null, poolKey: string | null): string {
    if (ms === null || !Number.isFinite(ms) || ms <= 0) return '—';
    const timeStr = formatEta(ms);
    if (poolKey) {
        const label = RATE_POOL_LABELS[poolKey] || poolKey;
        return `${timeStr} (${label})`;
    }
    return timeStr;
}



/**
 * How many log entries the 160px debug box actually renders (newest first).
 * The buffer holds up to `maxLogs` (1000); rendering all of them — each with a
 * stringified prompt/response payload — is work no one can read. The rest are
 * summarized by a line, and Download Logs still exports the whole buffer.
 */
const MAX_RENDERED_LOGS = 50;

/**
 * At or above these figures a limit means "the provider does not meter this"
 * (see the unmetered sentinels in useGenAIStore).
 */
const UNLIMITED_REQUESTS = 999_999;
const UNLIMITED_TOKENS = 999_999_999;

function formatLimit(limit: number, unlimitedFrom: number): string {
    return limit >= unlimitedFrom ? 'No limit' : formatNumber(limit);
}

/** A typed limit as a whole number, or null when it is not one yet. */
function parseWholeNumber(text: string): number | null {
    return /^\d+$/.test(text.trim()) ? Number(text) : null;
}

/**
 * Number box that keeps what is being typed. A value outside min..max (or an
 * empty box) is not passed on while typing; leaving the box settles it on the
 * nearest allowed value, or back on the current one when it was left empty.
 */
const NumberField: React.FC<
    Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'min' | 'max'> & {
        value: number;
        min: number;
        max?: number;
        onValueChange: (value: number) => void;
    }
> = ({ value, min, max = Number.MAX_SAFE_INTEGER, onValueChange, ...props }) => {
    const [draft, setDraft] = React.useState<string | null>(null);
    return (
        <Input
            {...props}
            type="number"
            inputMode="numeric"
            min={min}
            max={max === Number.MAX_SAFE_INTEGER ? undefined : max}
            value={draft ?? value}
            onChange={(e) => {
                setDraft(e.target.value);
                const next = parseWholeNumber(e.target.value);
                if (next !== null && next >= min && next <= max) onValueChange(next);
            }}
            onBlur={() => {
                const typed = draft === null || draft.trim() === '' ? NaN : Math.round(Number(draft));
                if (Number.isFinite(typed)) {
                    const settled = Math.min(max, Math.max(min, typed));
                    if (settled !== value) onValueChange(settled);
                }
                setDraft(null);
            }}
        />
    );
};

export interface GenAISettingsTabProps {
    // Core settings
    isEnabled: boolean;
    onEnabledChange: (enabled: boolean) => void;
    apiKey: string;
    onApiKeyChange: (key: string) => void;
    model: string;
    onModelChange: (model: string) => void;
    // Model rotation
    isModelRotationEnabled: boolean;
    onModelRotationChange: (enabled: boolean) => void;
    // Content analysis
    isContentAnalysisEnabled: boolean;
    onContentAnalysisChange: (enabled: boolean) => void;
    contentFilterSkipTypes: ContentType[];
    onContentFilterSkipTypesChange: (types: ContentType[]) => void;
    isDebugModeEnabled: boolean;
    onDebugModeChange: (enabled: boolean) => void;
    onClearContentAnalysis: () => void;
    // Table adaptation
    isTableAdaptationEnabled: boolean;
    onTableAdaptationChange: (enabled: boolean) => void;
    // Logs
    logs: GenAILog[];
    maxLogs: number;
    onMaxLogsChange: (max: number) => void;
    onDownloadLogs: () => void | Promise<void>;
    onClearLogs: () => void;
    // Quota & Usage
    quotaLimitsMap: Record<string, QuotaLimits>;
    getQuotaSnapshot?: (ratePool?: string) => Record<'fg' | 'fgd' | 'bg', LaneUsage>;
    onQuotaLimitsForPoolChange: (ratePool: string, limits: QuotaLimits) => void;
    onResetPoolLimits: (ratePool: string) => void;
    onResetAllPoolLimits: () => void;
    bgThrottlePercent: number;
    onBgThrottlePercentChange: (percent: number) => void;
    fgRpdHeadroom: number;
    onFgRpdHeadroomChange: (headroom: number) => void;
    pauseAllGenAI: boolean;
    onPauseAllGenAIChange: (paused: boolean) => void;
    meters: QuotaMeters;
    // Opt-in: embed the whole library in the background so semantic search can
    // find passages by meaning (default off).
    preEmbedLibrary: boolean;
    onPreEmbedLibraryChange: (enabled: boolean) => void;
    // Opt-in: upload this device's embedding vectors to the user's own cloud so
    // their other devices can reuse them instead of re-spending Gemini quota
    // (default off).
    shareAiCaches: boolean;
    onShareAiCachesChange: (enabled: boolean) => void;
}

export const GenAISettingsTab: React.FC<GenAISettingsTabProps> = ({
    isEnabled,
    onEnabledChange,
    apiKey,
    onApiKeyChange,
    model,
    onModelChange,
    isModelRotationEnabled,
    onModelRotationChange,
    isContentAnalysisEnabled,
    onContentAnalysisChange,
    contentFilterSkipTypes,
    onContentFilterSkipTypesChange,
    isDebugModeEnabled,
    onDebugModeChange,
    onClearContentAnalysis,
    isTableAdaptationEnabled,
    onTableAdaptationChange,
    logs,
    maxLogs,
    onMaxLogsChange,
    onDownloadLogs,
    onClearLogs,
    quotaLimitsMap,
    getQuotaSnapshot,
    onQuotaLimitsForPoolChange,
    onResetPoolLimits,
    onResetAllPoolLimits,
    bgThrottlePercent,
    onBgThrottlePercentChange,
    fgRpdHeadroom,
    onFgRpdHeadroomChange,
    pauseAllGenAI,
    onPauseAllGenAIChange,
    meters,
    preEmbedLibrary,
    onPreEmbedLibraryChange,
    shareAiCaches,
    onShareAiCachesChange
}) => {
    const contentTypes: ContentType[] = ['reference'];

    const [isDownloadingLogs, setIsDownloadingLogs] = React.useState(false);
    const handleDownloadLogs = async () => {
        setIsDownloadingLogs(true);
        try {
            await onDownloadLogs();
        } finally {
            setIsDownloadingLogs(false);
        }
    };

    const [searchQuery, setSearchQuery] = React.useState('');
    const [, setTick] = React.useState(0);
    // What the pool table shows: the keys and usage of the last commit.
    const shownUsageRef = React.useRef<{ keys: string[]; signature: string }>({ keys: [], signature: '' });

    // The component re-renders every second (the 1 s tick below, which exists
    // for the live quota snapshots read straight from the governor further
    // down). Deriving the log rows on every render would mean up to maxLogs
    // (1000) JSON.stringify calls per second over full prompt/response
    // payloads, into a 160px scroll box. So the rows are derived (and
    // stringified) ONCE per logs change, newest first, and the tail beyond
    // MAX_RENDERED_LOGS is summarized rather than rendered — Download Logs
    // still exports every entry.
    // Entries are immutable, so an append stringifies only the new payload.
    const [payloadCache] = React.useState(() => new WeakMap<object, string>());
    const logRows = React.useMemo(() => {
        const payloadText = (log: (typeof logs)[number]) => {
            let text = payloadCache.get(log);
            if (text === undefined) {
                text = JSON.stringify(log.payload);
                payloadCache.set(log, text);
            }
            return text;
        };
        const newestFirst = logs.slice().reverse();
        return newestFirst.slice(0, MAX_RENDERED_LOGS).map((log) => ({
            id: log.id,
            time: formatTime(log.timestamp),
            type: log.type.toUpperCase(),
            method: log.method,
            bookTitle: log.bookTitle,
            sectionTitle: log.sectionTitle,
            correlationId: log.correlationId,
            payload: payloadText(log),
        }));
    }, [logs, payloadCache]);
    const [showPreEmbedDetails, setShowPreEmbedDetails] = React.useState(false);
    const [showShareCachesDetails, setShowShareCachesDetails] = React.useState(false);

    // Modal state for editing a specific rate limit pool
    const [editingPoolKey, setEditingPoolKey] = React.useState<string | null>(null);
    const [editRpm, setEditRpm] = React.useState('');
    const [editTpm, setEditTpm] = React.useState('');
    const [editRpd, setEditRpd] = React.useState('');

    const handleStartEdit = (poolKey: string, currentLimits: QuotaLimits) => {
        setEditingPoolKey(poolKey);
        setEditRpm(String(currentLimits.rpm));
        setEditTpm(String(currentLimits.tpm));
        setEditRpd(String(currentLimits.rpd));
    };

    const handleCancelEdit = () => {
        setEditingPoolKey(null);
    };

    const handleResetEditToDefault = () => {
        if (!editingPoolKey) return;
        onResetPoolLimits(editingPoolKey);
        setEditingPoolKey(null);
    };

    // An emptied box must not silently save as 0, which would block the pool.
    const parsedEdit = {
        rpm: parseWholeNumber(editRpm),
        tpm: parseWholeNumber(editTpm),
        rpd: parseWholeNumber(editRpd),
    };
    const isEditValid = parsedEdit.rpm !== null && parsedEdit.tpm !== null && parsedEdit.rpd !== null;

    const handleSaveEdit = (e: React.FormEvent) => {
        e.preventDefault();
        const { rpm, tpm, rpd } = parsedEdit;
        if (!editingPoolKey || rpm === null || tpm === null || rpd === null) return;
        onQuotaLimitsForPoolChange(editingPoolKey, { rpm, tpm, rpd });
        setEditingPoolKey(null);
    };

    // Helper to extract usage and limits for a specific pool key
    const getPoolUsageAndLimits = (poolKey: string) => {
        const limits = quotaLimitsMap[poolKey] ??
                       DEFAULT_QUOTA_LIMITS[poolKey] ??
                       quotaLimitsMap['default'] ??
                       { rpm: 100, tpm: 30000, rpd: 1000 };

        let rpmUsage = 0;
        let tpmUsage = 0;
        let rpdUsage = 0;

        if (getQuotaSnapshot) {
            try {
                const snap = getQuotaSnapshot(poolKey);
                if (snap) {
                    rpmUsage = snap.fg.rpm + snap.fgd.rpm + snap.bg.rpm;
                    tpmUsage = snap.fg.tpm + snap.fgd.tpm + snap.bg.tpm;
                    rpdUsage = snap.fg.rpd;
                }
            } catch (_e) {
                // ignore
            }
        }

        return {
            limits,
            usage: { rpm: rpmUsage, tpm: tpmUsage, rpd: rpdUsage }
        };
    };

    // Filter and sort pools based on search query and usage
    const filteredPools = Object.entries(RATE_POOL_LABELS)
        .filter(([key, label]) => {
            const query = searchQuery.trim().toLowerCase();
            return label.toLowerCase().includes(query) || key.toLowerCase().includes(query);
        })
        .map(([key, label]) => {
            const { limits, usage } = getPoolUsageAndLimits(key);
            const hasUsage = usage.rpm > 0 || usage.tpm > 0 || usage.rpd > 0;
            const reachedLimit =
                usage.rpd > 0 && usage.rpd >= limits.rpd ? 'Daily limit reached'
                : (usage.rpm > 0 && usage.rpm >= limits.rpm) || (usage.tpm > 0 && usage.tpm >= limits.tpm)
                    ? 'Limit for this minute reached'
                    : null;
            return { key, label, limits, usage, hasUsage, reachedLimit };
        })
        .sort((a, b) => {
            if (a.hasUsage && !b.hasUsage) return -1;
            if (!a.hasUsage && b.hasUsage) return 1;
            return 0; // preserve original relative order
        });

    const readUsageSignature = (keys: string[]) =>
        keys.map((key) => {
            const { usage } = getPoolUsageAndLimits(key);
            return `${usage.rpm},${usage.tpm},${usage.rpd}`;
        }).join(';');
    const shownKeys = filteredPools.map((pool) => pool.key);
    const shownSignature = filteredPools
        .map(({ usage }) => `${usage.rpm},${usage.tpm},${usage.rpd}`)
        .join(';');
    React.useLayoutEffect(() => {
        shownUsageRef.current = { keys: shownKeys, signature: shownSignature };
    });

    // Poll the governor's live snapshots once a second, committing only when a
    // figure in the pool table differs from what is on screen. The table is not
    // rendered while AI features are off.
    const readUsageSignatureRef = React.useRef(readUsageSignature);
    React.useLayoutEffect(() => {
        readUsageSignatureRef.current = readUsageSignature;
    });
    React.useEffect(() => {
        if (!isEnabled) return;
        const timer = setInterval(() => {
            const { keys, signature } = shownUsageRef.current;
            if (readUsageSignatureRef.current(keys) !== signature) {
                setTick((t) => t + 1);
            }
        }, 1000);
        return () => clearInterval(timer);
    }, [isEnabled]);

    return (
        <div className="space-y-6">
            <div>
                <h3 className="text-lg font-medium mb-4">Generative AI Configuration</h3>
                <p className="text-sm text-muted-foreground mb-4">
                    Enable advanced features powered by Google Gemini (e.g., smart TOC, pronunciation guides).
                </p>
                <div className="space-y-4">
                    <div className="flex items-center justify-between gap-4">
                        <div className="space-y-0.5">
                            <label htmlFor="genai-toggle" className="text-sm font-medium">Enable AI Features</label>
                            <p id="genai-toggle-hint" className="text-xs text-muted-foreground">
                                Allows the app to send content to the AI provider.
                            </p>
                        </div>
                        <Switch
                            id="genai-toggle"
                            aria-describedby="genai-toggle-hint"
                            checked={isEnabled}
                            onCheckedChange={onEnabledChange}
                        />
                    </div>

                    {isEnabled && (
                        <>
                            {pauseAllGenAI && (
                                <div role="status" className="flex items-center justify-between gap-4 rounded-md border bg-muted p-3 text-sm">
                                    <span>AI requests are paused, so AI features will not run.</span>
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={() => {
                                            onPauseAllGenAIChange(false);
                                            // This notice, and its button, go away: keep the keyboard nearby.
                                            document.getElementById('genai-toggle')?.focus();
                                        }}
                                    >
                                        Resume
                                    </Button>
                                </div>
                            )}
                            <div className="space-y-2">
                                <Label htmlFor="genai-api-key">Gemini API Key</Label>
                                <PasswordInput
                                    id="genai-api-key"
                                    value={apiKey}
                                    // A key never contains spaces; a copied one often ends with one.
                                    onChange={(e) => onApiKeyChange(e.target.value.trim())}
                                    autoComplete="off"
                                    autoCapitalize="none"
                                    autoCorrect="off"
                                    spellCheck={false}
                                    aria-describedby="genai-api-key-hint"
                                    placeholder="Enter your Google Gemini API Key"
                                />
                                <p id="genai-api-key-hint" className="text-xs text-muted-foreground">
                                    {!apiKey && (
                                        <>
                                            AI features need a key.{' '}
                                            <a
                                                href="https://aistudio.google.com/apikey"
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="text-primary underline underline-offset-4"
                                            >
                                                Get one from Google AI Studio
                                            </a>
                                            .{' '}
                                        </>
                                    )}
                                    Your key is stored locally on this device.
                                </p>
                            </div>

                            <div className="flex items-center justify-between gap-4 border-b pb-4">
                                <div className="space-y-0.5">
                                    <label htmlFor="genai-rotation" className="text-sm font-medium">Free Tier Rotation</label>
                                    <p id="genai-rotation-hint" className="text-xs text-muted-foreground max-w-sm">
                                        Pools the free daily allowance of seven models — about 1,100 requests/day — by falling through to the next model as each one runs out. Starts with the newest premium models, then the high-volume lite ones.
                                    </p>
                                </div>
                                <Switch
                                    id="genai-rotation"
                                    aria-describedby="genai-rotation-hint"
                                    checked={isModelRotationEnabled}
                                    onCheckedChange={onModelRotationChange}
                                />
                            </div>

                            <div className="space-y-2">
                                <Label htmlFor="genai-model-select" className="text-sm font-medium">Model</Label>
                                <Select value={model} onValueChange={onModelChange} disabled={isModelRotationEnabled}>
                                    <SelectTrigger id="genai-model-select" aria-label="Select generative AI model"><SelectValue /></SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="gemini-flash-lite-latest">Gemini Flash-Lite Latest (Recommended)</SelectItem>
                                        <SelectItem value="gemini-2.5-flash-lite">Gemini 2.5 Flash-Lite</SelectItem>
                                        <SelectItem value="gemini-2.0-flash">Gemini 2.0 Flash</SelectItem>
                                        <SelectItem value="gemini-1.5-flash">Gemini 1.5 Flash</SelectItem>
                                        <SelectItem value="gemini-1.5-pro">Gemini 1.5 Pro</SelectItem>
                                    </SelectContent>
                                </Select>
                                {isModelRotationEnabled && (
                                    <p className="text-xs text-muted-foreground">
                                        Model selection is handled automatically when rotation is enabled.
                                    </p>
                                )}
                            </div>

                            <div className="pt-4 border-t space-y-4">
                                <h4 className="text-sm font-medium">Advanced Features</h4>
                                <div className="space-y-4">
                                    <div className="flex items-center justify-between gap-4">
                                        <div className="space-y-0.5">
                                            <label htmlFor="genai-content-detection" className="text-sm font-medium">Content Type Detection & Filtering</label>
                                            <p id="genai-content-detection-hint" className="text-xs text-muted-foreground">
                                                Automatically detects and skips non-narrative content.
                                            </p>
                                        </div>
                                        <Switch
                                            id="genai-content-detection"
                                            aria-describedby="genai-content-detection-hint"
                                            checked={isContentAnalysisEnabled}
                                            onCheckedChange={onContentAnalysisChange}
                                        />
                                    </div>

                                    {isContentAnalysisEnabled && (
                                        <div className="space-y-3 pl-4 border-l-2 border-muted">
                                            <h5 className="text-sm font-medium">Skip Content Types</h5>
                                            <div className="grid grid-cols-2 gap-2">
                                                {contentTypes.map((type) => (
                                                    <div key={type} className="flex items-center space-x-2">
                                                        <Checkbox
                                                            id={`skip-${type}`}
                                                            checked={contentFilterSkipTypes.includes(type)}
                                                            onCheckedChange={(checked) => {
                                                                if (checked) {
                                                                    onContentFilterSkipTypesChange([...contentFilterSkipTypes, type]);
                                                                } else {
                                                                    onContentFilterSkipTypesChange(contentFilterSkipTypes.filter(t => t !== type));
                                                                }
                                                            }}
                                                        />
                                                        <label htmlFor={`skip-${type}`} className="flex min-h-11 flex-1 items-center text-sm capitalize">
                                                            {type}
                                                        </label>
                                                    </div>
                                                ))}
                                            </div>

                                            <div className="pt-2">
                                                <Button variant="outline" size="sm" onClick={onClearContentAnalysis} aria-label="Clear content analysis cache">
                                                    Clear Content Analysis Cache
                                                </Button>
                                            </div>
                                        </div>
                                    )}

                                    <div className="flex items-center justify-between gap-4">
                                        <div className="space-y-0.5">
                                            <label htmlFor="genai-table-adaptation" className="text-sm font-medium">Table Teleprompter</label>
                                            <p id="genai-table-adaptation-hint" className="text-xs text-muted-foreground">
                                                Uses GenAI to convert table images into natural speech.
                                            </p>
                                        </div>
                                        <Switch
                                            id="genai-table-adaptation"
                                            aria-describedby="genai-table-adaptation-hint"
                                            checked={isTableAdaptationEnabled}
                                            onCheckedChange={onTableAdaptationChange}
                                        />
                                    </div>

                                    <div className="flex items-center justify-between gap-4">
                                        <div className="space-y-0.5">
                                            <label htmlFor="genai-debug" className="text-sm font-medium">Enable GenAI Debug Panel</label>
                                            <p id="genai-debug-hint" className="text-xs text-muted-foreground">
                                                Shows a debug panel for content analysis and table teleprompter features.
                                            </p>
                                        </div>
                                        <Switch
                                            id="genai-debug"
                                            aria-describedby="genai-debug-hint"
                                            checked={isDebugModeEnabled}
                                            onCheckedChange={onDebugModeChange}
                                        />
                                    </div>
                                </div>
                            </div>

                            <div className="pt-4 border-t space-y-4">
                                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                                    <h4 className="text-sm font-medium">Debug Logs</h4>
                                    <div className="flex flex-wrap items-center gap-2">
                                        <div className="flex items-center space-x-2">
                                            <Label htmlFor="max-logs" className="text-xs whitespace-nowrap">Max Logs:</Label>
                                            <NumberField
                                                id="max-logs"
                                                aria-label="Max GenAI debug logs"
                                                min={1}
                                                max={1000}
                                                className="w-20 text-xs"
                                                value={maxLogs}
                                                onValueChange={onMaxLogsChange}
                                            />
                                        </div>
                                        <Button variant="outline" size="sm" onClick={onClearLogs} disabled={logs.length === 0} aria-label="Clear GenAI debug logs">
                                            Clear Logs
                                        </Button>
                                        <Button variant="outline" size="sm" onClick={() => void handleDownloadLogs()} disabled={logs.length === 0 || isDownloadingLogs} aria-label="Download GenAI debug logs">
                                            <Download className="h-4 w-4 mr-2" aria-hidden="true" />
                                            {isDownloadingLogs ? 'Preparing…' : 'Download Logs'}
                                        </Button>
                                    </div>
                                </div>
                                <div
                                    role="region"
                                    aria-label="Debug log entries"
                                    tabIndex={0}
                                    className="bg-muted p-2 rounded-md h-40 overflow-y-auto break-words font-mono text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                >
                                    {logs.length === 0 ? (
                                        <span className="text-muted-foreground">No logs available.</span>
                                    ) : (
                                        <>
                                            {logRows.map(row => (
                                                <div key={row.id} className="mb-2 border-b last:border-0 pb-2">
                                                    <div className="font-semibold text-primary">
                                                        [{row.time}] {row.type} - {row.method}
                                                    </div>
                                                    {(row.bookTitle || row.sectionTitle || row.correlationId) && (
                                                        <div className="text-muted-foreground mb-1">
                                                            {[
                                                                row.bookTitle && `Book: ${row.bookTitle}`,
                                                                row.sectionTitle && `Section: ${row.sectionTitle}`,
                                                                row.correlationId && `Correlation: ${row.correlationId}`,
                                                            ].filter(Boolean).join(' | ')}
                                                        </div>
                                                    )}
                                                    <div className="whitespace-pre-wrap truncate line-clamp-2">
                                                        {row.payload}
                                                    </div>
                                                </div>
                                            ))}
                                            {logs.length > logRows.length && (
                                                <div className="text-muted-foreground">
                                                    Showing the latest {logRows.length} of {logs.length} entries — Download Logs exports all of them.
                                                </div>
                                            )}
                                        </>
                                    )}
                                </div>
                            </div>

                            <div className="pt-4 border-t space-y-4">
                                <div>
                                    <h4 className="text-sm font-medium">Quota & Usage</h4>
                                    <p className="text-xs text-muted-foreground">
                                        Limits on how many requests and tokens each model may use, and how much has been used so far.
                                    </p>
                                </div>

                                <div className="flex items-center justify-between gap-4 border-b pb-2">
                                    <div className="space-y-0.5">
                                        <Label htmlFor="genai-pause-all" className="text-sm font-medium">Pause All AI Requests</Label>
                                        <p id="genai-pause-all-hint" className="text-xs text-muted-foreground">
                                            Stops every outgoing AI request before it leaves this device.
                                        </p>
                                    </div>
                                    <Switch
                                        id="genai-pause-all"
                                        aria-describedby="genai-pause-all-hint"
                                        checked={pauseAllGenAI}
                                        onCheckedChange={onPauseAllGenAIChange}
                                    />
                                </div>

                                <div className="space-y-4">
                                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                        <div className="relative flex-1 max-w-sm">
                                            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" aria-hidden="true" />
                                            <Input
                                                id="genai-search-pools"
                                                type="search"
                                                aria-label="Search rate limit pools"
                                                placeholder="Search rate limit pools..."
                                                className="pl-9 h-9 text-xs"
                                                value={searchQuery}
                                                onChange={(e) => setSearchQuery(e.target.value)}
                                            />
                                        </div>
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            onClick={onResetAllPoolLimits}
                                            className="text-xs h-9 px-3"
                                        >
                                            Reset All Pools to Defaults
                                        </Button>
                                    </div>

                                    <div className="border rounded-md overflow-hidden">
                                        <ScrollArea className="h-[280px] w-full">
                                            <table className="w-full text-xs text-left border-collapse">
                                                <thead className="sticky top-0 bg-background border-b z-10">
                                                    <tr className="text-muted-foreground">
                                                        <th className="p-2 sm:p-3 font-medium">Pool Name</th>
                                                        <th className="p-2 sm:p-3 font-medium text-right font-semibold">Reqs / min</th>
                                                        <th className="p-2 sm:p-3 font-medium text-right font-semibold">Tokens / min</th>
                                                        <th className="p-2 sm:p-3 font-medium text-right font-semibold">Reqs / day</th>
                                                        {/* Collapsed on narrow screens (the table would overflow with no
                                                            horizontal scroll); rows are tappable there instead. */}
                                                        <th className="hidden sm:table-cell p-3 font-medium text-center">Actions</th>
                                                    </tr>
                                                </thead>
                                                <tbody className="divide-y">
                                                    {filteredPools.map(({ key: poolKey, label, limits, usage, reachedLimit }) => {
                                                        return (
                                                            <tr
                                                                key={poolKey}
                                                                className="hover:bg-muted/50 transition-colors cursor-pointer"
                                                                // The whole row opens the edit dialog — on mobile the
                                                                // Actions column is hidden, so a tap on the row is THE
                                                                // way to edit a pool's limits there.
                                                                onClick={() => handleStartEdit(poolKey, limits)}
                                                            >
                                                                <td className="p-2 sm:p-3">
                                                                    <div className="flex items-start justify-between gap-1">
                                                                        <span>{label}</span>
                                                                        <Button
                                                                            variant="ghost"
                                                                            size="icon"
                                                                            className="sm:hidden -my-2 h-11 w-8 shrink-0"
                                                                            aria-label={`Edit limits for ${label}`}
                                                                        >
                                                                            <Edit2 className="h-3 w-3" aria-hidden="true" />
                                                                        </Button>
                                                                    </div>
                                                                    <div className="text-[10px] text-muted-foreground font-mono break-all">{poolKey}</div>
                                                                    {reachedLimit && (
                                                                        <div className="text-destructive font-medium">{reachedLimit}</div>
                                                                    )}
                                                                </td>
                                                                <td className="p-2 sm:p-3 text-right font-mono">
                                                                    <span className={usage.rpm > 0 ? "text-primary font-semibold" : "text-muted-foreground"}>
                                                                        {formatNumber(usage.rpm)}
                                                                    </span>
                                                                    <span className="text-muted-foreground/60 mx-1">/</span>
                                                                    <span>{formatLimit(limits.rpm, UNLIMITED_REQUESTS)}</span>
                                                                </td>
                                                                <td className="p-2 sm:p-3 text-right font-mono">
                                                                    <span className={usage.tpm > 0 ? "text-primary font-semibold" : "text-muted-foreground"}>
                                                                        {formatNumber(usage.tpm)}
                                                                    </span>
                                                                    <span className="text-muted-foreground/60 mx-1">/</span>
                                                                    <span>{formatLimit(limits.tpm, UNLIMITED_TOKENS)}</span>
                                                                </td>
                                                                <td className="p-2 sm:p-3 text-right font-mono">
                                                                    <span className={usage.rpd > 0 ? "text-primary font-semibold" : "text-muted-foreground"}>
                                                                        {formatNumber(usage.rpd)}
                                                                    </span>
                                                                    <span className="text-muted-foreground/60 mx-1">/</span>
                                                                    <span>{formatLimit(limits.rpd, UNLIMITED_REQUESTS)}</span>
                                                                </td>
                                                                <td className="hidden sm:table-cell p-3 text-center" onClick={(e) => e.stopPropagation()}>
                                                                    <Button
                                                                        variant="ghost"
                                                                        size="sm"
                                                                        className="h-7 px-2 text-xs"
                                                                        aria-label={`Edit limits for ${label}`}
                                                                        onClick={() => handleStartEdit(poolKey, limits)}
                                                                    >
                                                                        <Edit2 className="h-3 w-3 mr-1" aria-hidden="true" />
                                                                        Edit
                                                                    </Button>
                                                                </td>
                                                            </tr>
                                                        );
                                                    })}
                                                    {filteredPools.length === 0 && (
                                                        <tr>
                                                            <td colSpan={5} className="p-8 text-center text-muted-foreground">
                                                                <p className="break-words">No rate limit pools found matching “{searchQuery.trim()}”.</p>
                                                                <Button variant="outline" size="sm" className="mt-3" onClick={() => {
                                                                    setSearchQuery('');
                                                                    document.getElementById('genai-search-pools')?.focus();
                                                                }}>
                                                                    Clear search
                                                                </Button>
                                                            </td>
                                                        </tr>
                                                    )}
                                                </tbody>
                                            </table>
                                        </ScrollArea>
                                    </div>
                                </div>


                                {editingPoolKey && (
                                    <Dialog
                                        isOpen={true}
                                        onClose={handleCancelEdit}
                                        title={`Edit Limits: ${RATE_POOL_LABELS[editingPoolKey] || editingPoolKey}`}
                                        description="Versicle stops sending requests to this pool when a limit is reached."
                                        footer={
                                            <div className="flex flex-col-reverse sm:flex-row justify-between w-full gap-2">
                                                <Button
                                                    variant="outline"
                                                    size="sm"
                                                    onClick={handleResetEditToDefault}
                                                    className="text-xs"
                                                >
                                                    <RotateCcw className="h-3.5 w-3.5 mr-1" aria-hidden="true" />
                                                    Reset to Default
                                                </Button>
                                                <div className="flex gap-2 justify-end">
                                                    <Button variant="outline" size="sm" onClick={handleCancelEdit}>
                                                        Cancel
                                                    </Button>
                                                    <Button size="sm" type="submit" form="edit-quota-form" disabled={!isEditValid}>
                                                        Save Changes
                                                    </Button>
                                                </div>
                                            </div>
                                        }
                                    >
                                        <form id="edit-quota-form" noValidate onSubmit={handleSaveEdit} className="space-y-4 py-2">
                                            <div className="space-y-1">
                                                <Label htmlFor="edit-quota-rpm" className="text-xs">Requests / min</Label>
                                                <Input
                                                    id="edit-quota-rpm"
                                                    type="number"
                                                    inputMode="numeric"
                                                    min={0}
                                                    aria-invalid={parsedEdit.rpm === null}
                                                    aria-describedby="edit-quota-hint"
                                                    value={editRpm}
                                                    onChange={(e) => setEditRpm(e.target.value)}
                                                />
                                            </div>
                                            <div className="space-y-1">
                                                <Label htmlFor="edit-quota-tpm" className="text-xs">Tokens / min</Label>
                                                <Input
                                                    id="edit-quota-tpm"
                                                    type="number"
                                                    inputMode="numeric"
                                                    min={0}
                                                    aria-invalid={parsedEdit.tpm === null}
                                                    aria-describedby="edit-quota-hint"
                                                    value={editTpm}
                                                    onChange={(e) => setEditTpm(e.target.value)}
                                                />
                                            </div>
                                            <div className="space-y-1">
                                                <Label htmlFor="edit-quota-rpd" className="text-xs">Requests / day</Label>
                                                <Input
                                                    id="edit-quota-rpd"
                                                    type="number"
                                                    inputMode="numeric"
                                                    min={0}
                                                    aria-invalid={parsedEdit.rpd === null}
                                                    aria-describedby="edit-quota-hint"
                                                    value={editRpd}
                                                    onChange={(e) => setEditRpd(e.target.value)}
                                                />
                                            </div>
                                            <p
                                                id="edit-quota-hint"
                                                role="status"
                                                className={`text-xs ${isEditValid ? 'text-muted-foreground' : 'text-destructive'}`}
                                            >
                                                {isEditValid
                                                    ? 'Setting any limit to 0 blocks every request in this pool.'
                                                    : 'Enter a whole number, 0 or higher, in every box to save.'}
                                            </p>
                                        </form>
                                    </Dialog>
                                )}

                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    <div className="space-y-1">
                                        <Label htmlFor="genai-bg-throttle" className="text-xs">Background Indexing Speed (%)</Label>
                                        <NumberField
                                            id="genai-bg-throttle"
                                            min={0}
                                            max={100}
                                            value={bgThrottlePercent}
                                            onValueChange={onBgThrottlePercentChange}
                                        />
                                        <p className="text-xs text-muted-foreground">
                                            Higher is faster. Share of the per-minute limit used to prepare <em>other</em> books for semantic search in the background. The book you're reading now is prepared at full speed and isn't affected by this.
                                        </p>
                                    </div>
                                    <div className="space-y-1">
                                        <Label htmlFor="genai-fg-headroom" className="text-xs">Daily Requests Kept for Search</Label>
                                        <NumberField
                                            id="genai-fg-headroom"
                                            min={0}
                                            value={fgRpdHeadroom}
                                            onValueChange={onFgRpdHeadroomChange}
                                        />
                                        <p className="text-xs text-muted-foreground">
                                            Preparing books for semantic search stops when only this many requests are left for the day, so search keeps working.
                                        </p>
                                    </div>
                                </div>

                                <div className="space-y-3 pt-2">
                                    <h5 className="text-sm font-medium">Overall AI & TTS Live Status</h5>
                                    <div className="p-3 border rounded-md bg-muted/30 space-y-2.5 text-xs">
                                        <div className="flex items-center justify-between gap-4">
                                            <span className="font-medium text-muted-foreground">Active Pools</span>
                                            <span className="font-semibold text-primary text-right max-w-[70%] break-words">
                                                {meters.activePools && meters.activePools.length > 0
                                                    ? meters.activePools.map(key => RATE_POOL_LABELS[key] || key).join(', ')
                                                    : 'None'}
                                            </span>
                                        </div>
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 border-t border-muted">
                                            <div className="space-y-1">
                                                <div className="text-muted-foreground text-[10px] uppercase font-semibold tracking-wider">Requests Used Today</div>
                                                <div className="font-mono text-foreground font-semibold" data-testid="genai-project-rpd">
                                                    {formatNumber(meters.projectRpd)} {meters.projectRpd === 1 ? 'request' : 'requests'} <span className="text-[10px] font-normal text-muted-foreground">(all devices, all pools)</span>
                                                </div>
                                            </div>
                                            <div className="space-y-1">
                                                <div className="text-muted-foreground text-[10px] uppercase font-semibold tracking-wider">Time Until a Limit Is Reached</div>
                                                <div className="font-mono text-foreground space-x-2">
                                                    <span>RPM: <span className="font-semibold">{formatEtaWithPool(meters.etas.rpmMs, meters.etas.rpmPool)}</span></span>
                                                    <span className="text-muted-foreground">|</span>
                                                    <span>TPM: <span className="font-semibold">{formatEtaWithPool(meters.etas.tpmMs, meters.etas.tpmPool)}</span></span>
                                                    <span className="text-muted-foreground">|</span>
                                                    <span>RPD: <span className="font-semibold">{formatEtaWithPool(meters.etas.rpdMs, meters.etas.rpdPool)}</span></span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="pt-1 border-t border-muted flex flex-col sm:flex-row sm:items-center justify-between text-[11px] text-muted-foreground gap-1">
                                            <div>
                                                <span className="font-medium">Foreground:</span> {formatNumber(meters.fg.rpm)} RPM, {formatNumber(meters.fg.tpm)} TPM, {formatNumber(meters.fg.rpd)} RPD
                                            </div>
                                            <div className="hidden sm:block text-muted-foreground/45">|</div>
                                            <div>
                                                <span className="font-medium">Background:</span> {formatNumber(meters.bg.rpm)} RPM, {formatNumber(meters.bg.tpm)} TPM, {formatNumber(meters.bg.rpd)} RPD
                                            </div>
                                        </div>
                                        <p className="text-[11px] text-muted-foreground">
                                            RPM is requests per minute, TPM is tokens per minute and RPD is requests per day.
                                        </p>
                                    </div>
                                </div>
                            </div>

                            <div className="pt-4 border-t space-y-4">
                                <div>
                                    <h4 className="text-sm font-medium">Semantic Search</h4>
                                    <p className="text-xs text-muted-foreground">
                                        Pre-embed your library so semantic search can find passages by meaning.
                                    </p>
                                </div>

                                <div className="space-y-2 border-b pb-4">
                                    <div className="flex items-center justify-between gap-4">
                                        <div className="space-y-0.5 max-w-md">
                                            <label htmlFor="genai-preembed" className="text-sm font-medium">
                                                Pre-embed my library for semantic search
                                            </label>
                                            <p id="genai-preembed-hint" className="text-xs text-muted-foreground">
                                                Allows background embedding of books to enable searching passages by meaning.
                                            </p>
                                        </div>
                                        <Switch
                                            id="genai-preembed"
                                            aria-describedby="genai-preembed-hint"
                                            checked={preEmbedLibrary}
                                            onCheckedChange={onPreEmbedLibraryChange}
                                        />
                                    </div>
                                    <div className="pl-0.5">
                                        <button
                                            type="button"
                                            onClick={() => setShowPreEmbedDetails(!showPreEmbedDetails)}
                                            aria-expanded={showPreEmbedDetails}
                                            aria-controls="genai-preembed-details"
                                            className="inline-flex min-h-11 items-center rounded-sm text-xs text-primary/80 hover:text-primary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
                                        >
                                            <span>{showPreEmbedDetails ? 'Show less' : 'Learn more...'}<span className="sr-only"> about preparing my library for semantic search</span></span>
                                            {showPreEmbedDetails ? (
                                                <ChevronUp className="ml-1 h-3.5 w-3.5" aria-hidden="true" />
                                            ) : (
                                                <ChevronDown className="ml-1 h-3.5 w-3.5" aria-hidden="true" />
                                            )}
                                        </button>
                                        <p id="genai-preembed-details" className={`text-xs text-muted-foreground mt-1 bg-muted/30 border border-muted p-3 rounded-md max-w-md ${showPreEmbedDetails ? 'block' : 'hidden'}`}>
                                            When ON, the <strong>full text</strong> of every book on this device
                                            is sent to Google during idle time to build search
                                            embeddings, and your <strong>search query terms</strong> leave the
                                            device to Google whenever you run a semantic search. This is broader
                                            than the per-book TTS consent, which only sends short excerpts to
                                            improve audio narration. Default OFF — nothing is pre-embedded unless
                                            you turn this on.
                                        </p>
                                    </div>
                                </div>

                                <div className="space-y-2">
                                    <div className="flex items-center justify-between gap-4">
                                        <div className="space-y-0.5 max-w-md">
                                            <label htmlFor="genai-share-ai-caches" className="text-sm font-medium">
                                                Share AI caches across my devices
                                            </label>
                                            <p id="genai-share-ai-caches-hint" className="text-xs text-muted-foreground">
                                                Syncs built embeddings to your private cloud to reuse across devices without spending quota.
                                            </p>
                                        </div>
                                        <Switch
                                            id="genai-share-ai-caches"
                                            aria-describedby="genai-share-ai-caches-hint"
                                            checked={shareAiCaches}
                                            onCheckedChange={onShareAiCachesChange}
                                        />
                                    </div>
                                    <div className="pl-0.5">
                                        <button
                                            type="button"
                                            onClick={() => setShowShareCachesDetails(!showShareCachesDetails)}
                                            aria-expanded={showShareCachesDetails}
                                            aria-controls="genai-share-ai-caches-details"
                                            className="inline-flex min-h-11 items-center rounded-sm text-xs text-primary/80 hover:text-primary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
                                        >
                                            <span>{showShareCachesDetails ? 'Show less' : 'Learn more...'}<span className="sr-only"> about sharing AI caches</span></span>
                                            {showShareCachesDetails ? (
                                                <ChevronUp className="ml-1 h-3.5 w-3.5" aria-hidden="true" />
                                            ) : (
                                                <ChevronDown className="ml-1 h-3.5 w-3.5" aria-hidden="true" />
                                            )}
                                        </button>
                                        <p id="genai-share-ai-caches-details" className={`text-xs text-muted-foreground mt-1 bg-muted/30 border border-muted p-3 rounded-md max-w-md ${showShareCachesDetails ? 'block' : 'hidden'}`}>
                                            When on, the search data a device builds for a book (about 251&nbsp;KB per
                                            book, much more than your notes and progress) is uploaded to{' '}
                                            <strong>your own cloud</strong>, so your other devices can use it{' '}
                                            <strong>without spending Gemini requests again</strong>. This needs
                                            cloud sync to be set up. Nothing is shared with anyone else: the data
                                            goes only to your own Firebase project. Off by default, and nothing is
                                            uploaded unless you turn this on.
                                        </p>
                                    </div>
                                </div>
                            </div>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
};
