import React, { useState, useEffect } from 'react';
import { useAudioCommands } from '@app/tts/useAudioCommands';
import type { FlightSnapshot } from '~types/flight-recorder';
import { Button } from '../ui/Button';
import { Badge } from '../ui/Badge';
import { ScrollArea } from '../ui/ScrollArea';
import { Switch } from '../ui/Switch';
import { isWebAudioKeepaliveEnabled, setWebAudioKeepaliveEnabled } from '@lib/tts/keepaliveFlags';
import { formatBytes, formatDateTime, formatTime } from '@kernel/locale/format';
import { useConfirm } from '../ui/ConfirmDialog';
import { useToastStore } from '@store/useToastStore';
import { createLogger } from '@lib/logger';
import {
    Activity, 
    Download, 
    Trash2, 
    Camera, 
    AlertTriangle, 
    CheckCircle2,
    Share2,
    RefreshCw,
    Clock,
    FileJson,
    AudioWaveform
} from 'lucide-react';

const logger = createLogger('DiagnosticsTab');

export const DiagnosticsTab: React.FC = () => {
    // The LIVE ring buffer + stats come over the engine handle: the engine
    // runs in the worker, whose flight recorder is a DIFFERENT module
    // instance than the main thread's — reading the local singleton would
    // show an empty buffer. Persisted snapshots are shared IndexedDB rows,
    // listed through the same command facade.
    const audio = useAudioCommands();
    const confirm = useConfirm();
    const showToast = useToastStore((state) => state.showToast);
    const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
    const [snapshots, setSnapshots] = useState<Omit<FlightSnapshot, 'eventsJSON'>[]>([]);
    const [stats, setStats] = useState<{ eventCount: number; capacity: number; oldestWall: number | null }>(
        { eventCount: 0, capacity: 0, oldestWall: null });
    const [isCapturing, setIsCapturing] = useState(false);
    const [isRefreshing, setIsRefreshing] = useState(false);
    const [webAudioKeepalive, setWebAudioKeepalive] = useState(isWebAudioKeepaliveEnabled);

    const handleWebAudioKeepalive = (enabled: boolean) => {
        setWebAudioKeepaliveEnabled(enabled);
        setWebAudioKeepalive(enabled);
    };

    const loadSnapshots = async () => {
        setIsRefreshing(true);
        try {
            const [list, exported] = await Promise.all([
                audio.listDiagnosticSnapshots(),
                audio.exportDiagnostics(),
            ]);
            setSnapshots(list);
            setStats(exported.stats);
            setLoadState('ready');
        } catch (error) {
            // Also runs from the mount effect: a failed engine read must not
            // leave the Refresh button disabled or escape as an unhandled rejection.
            console.error('Failed to load diagnostics:', error);
            setLoadState('error');
        } finally {
            setIsRefreshing(false);
        }
    };

    useEffect(() => {
         
        loadSnapshots();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const handleManualSnapshot = async () => {
        setIsCapturing(true);
        try {
            await audio.triggerDiagnosticsSnapshot('manual', 'User triggered snapshot');
            showToast('diagnostics.snapshot.captured', 'success');
            await loadSnapshots();
        } catch (error) {
            console.error('Failed to capture diagnostics snapshot:', error);
            showToast('diagnostics.snapshot.captureFailed', 'error');
        } finally {
            setIsCapturing(false);
        }
    };

    const handleDeleteSnapshot = async (id: string) => {
        if (!(await confirm({ titleKey: 'diagnostics.deleteSnapshot.title', bodyKey: 'diagnostics.deleteSnapshot.body', danger: true }))) {
            return;
        }
        try {
            await audio.deleteDiagnosticSnapshot(id);
            await loadSnapshots();
        } catch (error) {
            logger.error('Failed to delete diagnostics snapshot', error);
            showToast('diagnostics.snapshot.deleteFailed', 'error');
        }
    };

    const handleClearAll = async () => {
        if (await confirm({ titleKey: 'diagnostics.deleteSnapshots.title', bodyKey: 'diagnostics.deleteSnapshots.body', danger: true })) {
            try {
                await audio.clearDiagnosticSnapshots();
                await loadSnapshots();
            } catch (error) {
                logger.error('Failed to clear diagnostics snapshots', error);
                showToast('diagnostics.snapshot.deleteFailed', 'error');
            }
        }
    };

    const handleShare = async (id: string) => {
        try {
            await audio.shareDiagnosticSnapshot(id);
        } catch (error) {
            logger.error('Failed to export diagnostics snapshot', error);
            // Dismissing the system share sheet rejects too; that is not a failure.
            if (error instanceof Error && /cancell?ed|abort/i.test(`${error.name} ${error.message}`)) return;
            showToast('diagnostics.snapshot.shareFailed', 'error');
        }
    };

    return (
        <div className="space-y-6 animate-in fade-in slide-in-from-bottom-2 duration-300">
            {/* Experimental: Web Audio keepalive (Android device check) */}
            <div className="flex items-start justify-between gap-4 bg-muted/50 p-4 rounded-xl border border-border">
                <div className="flex items-start gap-3">
                    <div className="p-2 bg-primary/10 rounded-lg text-primary">
                        <AudioWaveform className="w-5 h-5" />
                    </div>
                    <div>
                        <p className="font-semibold text-foreground">
                            Web Audio keepalive (experimental, Android)
                        </p>
                        <p className="text-sm text-muted-foreground">
                            Keeps background reading alive with an inaudible 40 Hz tone played through
                            Web Audio (plus your white noise, if selected) instead of an audio element.
                            Takes effect the next time reading starts. Logs a heartbeat every 10 s.
                        </p>
                    </div>
                </div>
                <Switch
                    id="webaudio-keepalive"
                    checked={webAudioKeepalive}
                    onCheckedChange={handleWebAudioKeepalive}
                    aria-label="Web Audio keepalive"
                />
            </div>

            {/* Header / Buffer Stats */}
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between bg-muted/50 p-4 rounded-xl border border-border">
                <div className="flex items-center gap-3">
                    <div className="p-2 bg-primary/10 rounded-lg text-primary">
                        <Activity className="w-5 h-5" />
                    </div>
                    <div>
                        <h3 className="font-semibold text-foreground">Active Flight Buffer</h3>
                        <p className="text-sm text-muted-foreground">
                            {loadState === 'ready' ? (
                                <>
                                    {stats.eventCount} / {stats.capacity} events tracked
                                    {stats.oldestWall ? ` (since ${formatTime(stats.oldestWall)})` : ''}
                                </>
                            ) : loadState === 'loading' ? 'Reading buffer…' : 'Buffer unavailable'}
                        </p>
                    </div>
                </div>
                <div className="flex gap-2">
                    <Button 
                        variant="outline" 
                        size="sm" 
                        onClick={loadSnapshots}
                        disabled={isRefreshing}
                        className="gap-2"
                    >
                        <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
                        Refresh
                    </Button>
                    <Button 
                        variant="default" 
                        size="sm" 
                        onClick={handleManualSnapshot}
                        disabled={isCapturing}
                        className="gap-2"
                    >
                        {isCapturing
                            ? <RefreshCw className="w-4 h-4 animate-spin" aria-hidden="true" />
                            : <Camera className="w-4 h-4" />}
                        Capture Snapshot
                    </Button>
                </div>
            </div>

            {/* Saved Snapshots */}
            <div className="space-y-4">
                <div className="flex items-center justify-between px-1">
                    <h3 className="font-semibold text-foreground flex items-center gap-2">
                        <Download className="w-4 h-4" />
                        Saved Recordings
                        <Badge variant="secondary" className="ml-2">{snapshots.length}</Badge>
                    </h3>
                    {snapshots.length > 0 && (
                        <Button 
                            variant="ghost" 
                            size="sm" 
                            onClick={handleClearAll}
                            className="text-destructive hover:text-destructive hover:bg-destructive/10"
                        >
                            Clear All
                        </Button>
                    )}
                </div>

                {loadState === 'error' && (
                    <p role="alert" className="text-sm text-destructive px-1">
                        Could not load diagnostics. Press Refresh to try again.
                    </p>
                )}

                {loadState === 'loading' ? (
                    <p role="status" className="text-sm text-muted-foreground text-center py-12">
                        Loading recordings…
                    </p>
                ) : snapshots.length === 0 ? (loadState === 'error' ? null : (
                    <div className="flex flex-col items-center justify-center py-12 px-4 border-2 border-dashed border-border rounded-2xl text-center">
                        <div className="p-3 bg-muted rounded-full mb-4">
                            <Clock className="w-8 h-8 text-muted-foreground" />
                        </div>
                        <h4 className="text-foreground font-medium mb-1">No recordings found</h4>
                        <p className="text-sm text-muted-foreground max-w-xs">
                            Snapshots are automatically created on anomalies or can be triggered manually.
                        </p>
                    </div>
                )) : (
                    <ScrollArea className="h-[400px] pr-4 -mr-4">
                        <div className="space-y-3">
                            {snapshots.map((snap) => (
                                <div 
                                    key={snap.id} 
                                    className="p-4 bg-background border border-border rounded-xl hover:border-primary/50 transition-colors shadow-sm"
                                >
                                    <div className="flex items-start justify-between gap-4">
                                        <div className="flex-1 min-w-0">
                                            <div className="flex items-center gap-2 mb-1">
                                                {snap.trigger.startsWith('anomaly') ? (
                                                    <Badge variant="destructive" className="gap-1 px-1.5 py-0.5">
                                                        <AlertTriangle className="w-3 h-3" />
                                                        ANOMALY
                                                    </Badge>
                                                ) : (
                                                    <Badge variant="outline" className="gap-1 px-1.5 py-0.5 border-primary/20 text-primary">
                                                        <CheckCircle2 className="w-3 h-3" />
                                                        MANUAL
                                                    </Badge>
                                                )}
                                                <span className="text-xs text-muted-foreground font-mono">
                                                    {snap.id.slice(0, 8)}
                                                </span>
                                            </div>
                                            
                                            <h4 id={`snapshot-${snap.id}`} className="font-medium text-foreground break-words">
                                                {snap.note || 'Snapshot Recording'}
                                            </h4>
                                            
                                            <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 text-xs text-muted-foreground">
                                                <div className="flex items-center gap-1.5">
                                                    <Clock className="w-3 h-3" />
                                                    {formatDateTime(snap.createdAt)}
                                                </div>
                                                <div className="flex items-center gap-1.5">
                                                    <FileJson className="w-3 h-3" />
                                                    {snap.eventCount} {snap.eventCount === 1 ? 'event' : 'events'} ({formatBytes(snap.sizeBytes)})
                                                </div>
                                            </div>
                                            
                                            {/* Context Preview */}
                                            <div className="mt-3 p-2 bg-muted/50 rounded text-[10px] font-mono text-muted-foreground grid grid-cols-2 gap-1">
                                                <div className="truncate">BOOK: {snap.context.bookId?.slice(0, 8) || 'none'}</div>
                                                <div>SEC: {snap.context.sectionIndex}</div>
                                                <div>POS: {snap.context.currentIndex}</div>
                                                <div>STATUS: {snap.context.status}</div>
                                            </div>
                                        </div>
                                        
                                        <div className="flex flex-col gap-2 shrink-0">
                                            <Button 
                                                variant="outline" 
                                                size="icon"
                                                onClick={() => handleShare(snap.id)}
                                                title="Share/Export JSON"
                                                aria-label="Share or Export JSON"
                                                aria-describedby={`snapshot-${snap.id}`}
                                                className="w-9 h-9 [@media(hover:none)]:w-11 [@media(hover:none)]:h-11 border-border"
                                            >
                                                <Share2 className="w-4 h-4" />
                                            </Button>
                                            <Button 
                                                variant="ghost" 
                                                size="icon"
                                                onClick={() => handleDeleteSnapshot(snap.id)}
                                                title="Delete"
                                                aria-label="Delete Snapshot"
                                                aria-describedby={`snapshot-${snap.id}`}
                                                className="w-9 h-9 [@media(hover:none)]:w-11 [@media(hover:none)]:h-11 text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                                            >
                                                <Trash2 className="w-4 h-4" />
                                            </Button>
                                        </div>
                                    </div>
                                </div>
                            ))}
                        </div>
                    </ScrollArea>
                )}
            </div>

            {/* Help / Footer */}
            <div className="bg-primary/5 p-4 rounded-xl border border-primary/20">
                <h4 className="text-sm font-semibold text-primary mb-1 flex items-center gap-2">
                    <Activity className="w-4 h-4" />
                    How to use diagnostics
                </h4>
                <p className="text-xs text-primary/80 leading-relaxed">
                    Recording is always active with a memory-bounded ring buffer. If you experience an issue, 
                    capture a snapshot immediately. Use the share button to export the JSON recording for analysis.
                    Snapshots include state transitions, event sequences, and high-resolution timestamps.
                </p>
            </div>
        </div>
    );
};
