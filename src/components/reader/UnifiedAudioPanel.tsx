import { useState, useEffect, useMemo } from 'react';
import { useTTSSettingsStore, selectActiveRate } from '@store/useTTSSettingsStore';
import { isDeviceProviderId } from '@lib/tts/providers/registry';
import { voicesForLanguage } from '@lib/tts/providers/voiceLanguage';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';
import { useToastStore } from '@store/useToastStore';
import { useAudioCommands } from '@app/tts/useAudioCommands';
import { offersPause } from '@lib/tts/engine/TtsEngine';
import { useShallow } from 'zustand/react/shallow';
import { SheetContent, SheetHeader, SheetTitle, SheetDescription } from '../ui/Sheet';
import { Button } from '../ui/Button';
import { Slider } from '../ui/Slider';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/Select';
import { Switch } from '../ui/Switch';
import { Label } from '../ui/Label';
import { TTSQueue } from './TTSQueue';
import { Play, Pause, SkipBack, SkipForward, Mic, RefreshCw } from 'lucide-react';
import { LexiconManager } from './LexiconManager';

/** How long a wait for audio lasts before it shows: most sentences start sooner. */
const BUSY_DELAY_MS = 600;

/**
 * A comprehensive panel for controlling Text-to-Speech playback and settings.
 * Includes playback controls, queue visualization, and configuration options
 * like speed, voice selection, and pronunciation rules.
 *
 * @returns A React component rendering the audio panel.
 */
export const UnifiedAudioPanel = () => {
  const {
    rate,
    setRate,
    setVoiceId,
    providerId,
    sanitizationEnabled,
    setSanitizationEnabled,
    prerollEnabled,
    setPrerollEnabled,
    activeLanguage
  } = useTTSSettingsStore(useShallow(state => ({
    rate: selectActiveRate(state),
    setRate: state.setRate,
    setVoiceId: state.setVoiceId,
    providerId: state.providerId,
    sanitizationEnabled: state.sanitizationEnabled,
    setSanitizationEnabled: state.setSanitizationEnabled,
    prerollEnabled: state.prerollEnabled,
    setPrerollEnabled: state.setPrerollEnabled,
    activeLanguage: state.activeLanguage
  })));

  const { status, showPause, engineReady, voice, voices } = useTTSPlaybackStore(useShallow(state => ({
    status: state.status,
    showPause: offersPause(state),
    engineReady: state.engineReady,
    voice: state.voice,
    voices: state.voices
  })));

  // Engine commands come from the TtsController facade (stable identities).
  const { play, pause, seek, loadVoices } = useAudioCommands();

  const [view, setView] = useState<'queue' | 'settings'>('queue');
  const [isLexiconOpen, setIsLexiconOpen] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const [showBusy, setShowBusy] = useState(false);
  const showToast = useToastStore(state => state.showToast);

  const languageVoices = useMemo(() => voicesForLanguage(voices, activeLanguage), [voices, activeLanguage]);

  // Every sentence passes briefly through 'loading', so only a wait the
  // listener would notice is shown.
  const isWaiting = !engineReady || status === 'loading';
  useEffect(() => {
     if (!isWaiting) return;
     const timer = setTimeout(() => setShowBusy(true), BUSY_DELAY_MS);
     return () => {
         clearTimeout(timer);
         setShowBusy(false);
     };
  }, [isWaiting]);

  // Load voices when switching to settings view if empty. A failure shows as
  // the empty-list hint under the voice menu.
  useEffect(() => {
     if (view === 'settings' && voices.length === 0) {
         Promise.resolve(loadVoices()).catch(() => {});
     }
  }, [view, voices.length, loadVoices]);

  // Radix Select renders its items even while closed (it portals them into a
  // fragment), and a voice list runs to hundreds of entries: constant elements
  // keep every tick of a speed-slider drag from re-rendering them all.
  const voiceItems = useMemo(
     () => languageVoices.map(v => (
        <SelectItem key={v.id} value={v.id}>{v.name}</SelectItem>
     )),
     [languageVoices]
  );

  // Helper for voice selection (writes the profile; the TtsController pushes
  // the change to the engine and resolves the playback-store voice object)
  const handleVoiceChange = (voiceId: string) => {
      if (voiceId === 'default') {
          setVoiceId(null);
          return;
      }
      const selected = voices.find(v => v.id === voiceId);
      setVoiceId(selected ? selected.id : null);
  };

  const handleRefreshVoices = async () => {
      setIsRefreshing(true);
      try {
          await loadVoices();
          if (useTTSPlaybackStore.getState().voices.length > 0) {
              showToast('tts.voices.refreshed', 'success');
          }
      } catch {
          showToast('tts.voices.loadFailed', 'error');
      } finally {
          setIsRefreshing(false);
      }
  };

  return (
    <SheetContent side="right" className="w-full sm:w-[400px] flex flex-col p-0 gap-0" data-testid="tts-panel">
       <SheetHeader className="p-4 border-b">
         <SheetTitle>Audio Deck</SheetTitle>
         <SheetDescription className="sr-only">
           Controls for text-to-speech playback and settings.
         </SheetDescription>
       </SheetHeader>

       {/* Stage */}
       <div className="player-stage bg-muted/30 p-4 border-b">
          {/* Main Controls */}
          <div className="flex justify-center items-center gap-6 mb-4">
             <Button data-testid="tts-rewind-button" variant="ghost" size="icon" className="h-11 w-11" onClick={() => seek(-1)} aria-label="Previous sentence" title="Previous sentence">
                <SkipBack className="h-6 w-6" aria-hidden="true" />
             </Button>
             <Button data-testid="tts-play-pause-button" size="icon" className="relative h-12 w-12 rounded-full" disabled={!engineReady} aria-busy={showBusy} onClick={showPause ? pause : play} aria-label={showPause ? "Pause" : "Play"}>
                {showPause ? <Pause className="h-6 w-6" /> : <Play className="h-6 w-6" />}
                {showBusy && (
                   <span data-testid="tts-busy" aria-hidden="true" className="absolute -inset-1.5 rounded-full border-2 border-primary border-t-transparent animate-spin" />
                )}
             </Button>
             <Button data-testid="tts-forward-button" variant="ghost" size="icon" className="h-11 w-11" onClick={() => seek(1)} aria-label="Next sentence" title="Next sentence">
                <SkipForward className="h-6 w-6" aria-hidden="true" />
             </Button>
          </div>

          {/* Quick Toggles */}
          <div className="flex justify-center gap-4 items-center">
             <Button
                variant="outline"
                size="sm"
                className="h-11 sm:h-8 px-3 rounded-full text-xs font-semibold"
                onClick={() => setView('settings')}
                aria-label={`Current speed: ${rate}x. Click to change.`}
             >
                {rate}x
             </Button>
             <Button
                variant="outline"
                size="sm"
                className="h-11 sm:h-8 px-3 rounded-full text-xs font-semibold max-w-[200px]"
                title={voice?.name}
                onClick={() => setView('settings')}
                aria-label={`Current voice: ${voice?.name || 'Default Voice'}. Click to change.`}
             >
                <span className="truncate">{voice?.name || 'Default Voice'}</span>
             </Button>
          </div>
       </div>

       {/* Content */}
       <div className="flex-1 min-h-0 flex flex-col">
         {view === 'queue' ? (
            <TTSQueue />
         ) : (
           <div className="p-6 space-y-8 flex-1 overflow-y-auto">
              <section className="space-y-4">
                 <h3 className="text-sm font-medium text-muted-foreground">Voice & Pace</h3>
                 <div className="space-y-2">
                    <div className="flex items-center justify-between">
                       <Label id="speed-label" htmlFor="speed-slider" className="text-sm font-medium">Speed</Label>
                       <span className="text-sm text-muted-foreground" role="status" aria-live="polite">{rate}x</span>
                    </div>
                    <Slider
                       id="speed-slider"
                       aria-labelledby="speed-label"
                       aria-valuetext={`${rate}x speed`}
                       value={[rate]}
                       min={0.5}
                       max={3.0}
                       step={0.1}
                       onValueChange={(val) => setRate(val[0])}
                    />
                 </div>
                 <div className="space-y-2">
                    <div className="flex items-center justify-between">
                        <Label htmlFor="voice-select" className="text-sm font-medium">Voice</Label>
                        <Button
                             variant="ghost"
                             size="sm"
                             className="h-11 sm:h-8 px-2 text-xs"
                             onClick={handleRefreshVoices}
                             disabled={isRefreshing}
                             title="Refresh Voice List"
                             aria-label="Refresh Voice List"
                        >
                             <RefreshCw className={`h-3 w-3 mr-1 ${isRefreshing ? 'animate-spin' : ''}`} />
                             Refresh
                        </Button>
                    </div>
                    <Select value={voice?.id || 'default'} onValueChange={handleVoiceChange}>
                       <SelectTrigger id="voice-select" aria-label="Select voice"><SelectValue placeholder="Select Voice" /></SelectTrigger>
                       <SelectContent>
                          <SelectItem value="default">Default</SelectItem>
                          {voiceItems}
                       </SelectContent>
                    </Select>
                    {languageVoices.length === 0 && !isRefreshing && (
                       <p className="text-xs text-muted-foreground">
                          {isDeviceProviderId(providerId)
                             ? "This device has no voices for this book's language. Add one in your device's speech settings, then refresh."
                             : "No voices to choose from yet. Check your connection and voice settings, then refresh."}
                       </p>
                    )}
                 </div>
              </section>

              <section className="space-y-4">
                 <h3 className="text-sm font-medium text-muted-foreground">Flow Control</h3>
                 <div className="flex items-center justify-between">
                    <Label htmlFor="skip-urls-switch" className="text-sm font-normal">Skip URLs & Citations</Label>
                    <Switch id="skip-urls-switch" checked={sanitizationEnabled} onCheckedChange={setSanitizationEnabled} />
                 </div>
                 <div className="flex items-center justify-between">
                    <Label htmlFor="announce-chapter-titles-switch" className="text-sm font-normal">Announce Chapter Titles</Label>
                    <Switch id="announce-chapter-titles-switch" checked={prerollEnabled} onCheckedChange={setPrerollEnabled} />
                 </div>
              </section>

              <section className="pt-4 border-t">
                 <Button variant="outline" className="w-full" onClick={() => setIsLexiconOpen(true)}>
                    <Mic className="mr-2 h-4 w-4" />
                    Manage Pronunciation Rules
                 </Button>
              </section>
           </div>
         )}
       </div>

       {/* Footer Toggle */}
       <div className="border-t p-2 grid grid-cols-2 gap-2 bg-background relative z-10">
          <Button
             data-testid="tts-queue-tab-btn"
             variant={view === 'queue' ? 'default' : 'ghost'}
             aria-pressed={view === 'queue'}
             className="h-11 sm:h-9"
             onClick={() => setView('queue')}
             size="sm"
          >
             Up Next
          </Button>
          <Button
             data-testid="tts-settings-tab-btn"
             variant={view === 'settings' ? 'default' : 'ghost'}
             aria-pressed={view === 'settings'}
             className="h-11 sm:h-9"
             onClick={() => setView('settings')}
             size="sm"
          >
             Settings
          </Button>
       </div>

       <LexiconManager open={isLexiconOpen} onOpenChange={setIsLexiconOpen} />
    </SheetContent>
  );
};
