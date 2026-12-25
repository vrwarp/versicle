/**
 * TTS Engine settings panel: self-contained wiring for the presentational
 * TTSSettingsTab. The provider list itself renders from the ProviderDescriptor
 * registry (@lib/tts/providers/registry) inside TTSSettingsTab — adding a
 * provider does not touch settings code. Handlers: buffered API-key probe,
 * piper voice-readiness.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useTTSSettingsStore } from '@store/useTTSSettingsStore';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';
import { useAudioCommands } from '@app/tts/useAudioCommands';
import { useToastStore } from '@store/useToastStore';
import { resolveDescriptor, type TTSApiKeyProviderId } from '@lib/tts/providers/registry';
import { TTSSettingsTab } from '@components/settings';
import { createLogger } from '@lib/logger';

const logger = createLogger('TTSPanel');

const TTSPanel: React.FC = () => {
  const showToast = useToastStore((state) => state.showToast);

  const {
    profiles,
    providerId, setProviderId,
    apiKeys, setApiKey,
    backgroundAudioMode, setBackgroundAudioMode,
    whiteNoiseVolume, setWhiteNoiseVolume,
    setVoiceId,
    activeLanguage,
    setMinSentenceLength
  } = useTTSSettingsStore(useShallow(state => ({
    // Optimization: Use shallow selector to avoid re-renders on unrelated settings churn
    activeLanguage: state.activeLanguage,
    profiles: state.profiles,
    providerId: state.providerId,
    setProviderId: state.setProviderId,
    apiKeys: state.apiKeys,
    setApiKey: state.setApiKey,
    backgroundAudioMode: state.backgroundAudioMode,
    setBackgroundAudioMode: state.setBackgroundAudioMode,
    whiteNoiseVolume: state.whiteNoiseVolume,
    setWhiteNoiseVolume: state.setWhiteNoiseVolume,
    setVoiceId: state.setVoiceId,
    setMinSentenceLength: state.setMinSentenceLength
  })));

  // Runtime engine state (voice list, resolved voice, download progress) lives
  // in the ephemeral playback store.
  const { voice, voices, downloadProgress, downloadStatus, downloadingVoiceId, isDownloading, providerFellBack } = useTTSPlaybackStore(useShallow(state => ({
    voice: state.voice,
    voices: state.voices,
    downloadProgress: state.downloadProgress,
    downloadStatus: state.downloadStatus,
    downloadingVoiceId: state.downloadingVoiceId,
    isDownloading: state.isDownloading,
    providerFellBack: state.providerFellBack
  })));

  // Engine commands come from the TtsController facade (stable identities).
  const { downloadVoice, deleteVoice, checkVoiceDownloaded, loadVoices, retryProvider } = useAudioCommands();

  // The language chosen in the tab can differ from the active one, so the
  // download state must describe the voice on screen, not the active voice.
  const [viewedVoiceId, setViewedVoiceId] = useState<string | null>(null);
  const checkedVoiceId = providerId === 'piper' ? viewedVoiceId ?? voice?.id ?? null : null;
  const [readiness, setReadiness] = useState<{ id: string; ready: boolean } | null>(null);
  const isVoiceReady = readiness !== null && readiness.id === checkedVoiceId && readiness.ready;

  const [voiceListState, setVoiceListState] = useState<'idle' | 'loading' | 'failed'>('idle');
  const fetchVoices = useCallback(async () => {
    setVoiceListState('loading');
    try {
      await loadVoices();
    } catch (e) {
      logger.warn('Could not load the voice list', e);
    }
    // An unreachable catalog resolves with no voices rather than rejecting.
    setVoiceListState(useTTSPlaybackStore.getState().voices.length > 0 ? 'idle' : 'failed');
  }, [loadVoices]);

  // Voices are otherwise loaded by opening a book, so settings opened from the
  // library would offer an empty voice menu.
  const needsVoiceList = providerId === 'piper' && voices.length === 0 && !voice;
  useEffect(() => {
    if (!needsVoiceList) return;
    const timer = setTimeout(() => void fetchVoices(), 0);
    return () => clearTimeout(timer);
  }, [needsVoiceList, fetchVoices]);

  /**
   * Explicit "Test Key" action (API-key edits are buffered): the commit
   * happens on blur; here we build a throwaway provider from the registry
   * with the entered key and probe it (init + voice listing) WITHOUT
   * touching the active provider.
   */
  const handleTestApiKey = async (provider: TTSApiKeyProviderId, key: string) => {
    const descriptor = resolveDescriptor(provider);
    const probe = descriptor.build({ apiKey: key, language: activeLanguage || 'en' });
    const params = { provider: descriptor.displayName };
    try {
      if (!key) {
        showToast({ key: 'tts.key.missing', params }, 'error');
        return;
      }
      await probe.init();
      const probeVoices = await probe.getVoices();
      if (provider !== 'google') {
        // Only Google lists voices over the network; the others return a
        // built-in list, which says nothing about the key.
        showToast({ key: 'tts.key.unverified', params }, 'info');
      } else if (probeVoices.length > 0) {
        showToast(`${descriptor.displayName}: key OK (${probeVoices.length} voices available).`, 'success');
      } else {
        showToast(`${descriptor.displayName}: key accepted, but no voices were returned.`, 'info');
      }
    } catch (e) {
      logger.warn('API key test failed', e);
      showToast({ key: navigator.onLine === false ? 'tts.key.offline' : 'tts.key.failed', params }, 'error');
    } finally {
      probe.dispose();
    }
  };

  useEffect(() => {
    let ignore = false;
    if (checkedVoiceId) {
      checkVoiceDownloaded(checkedVoiceId).catch(() => false).then(ready => {
        if (!ignore) {
          setReadiness({ id: checkedVoiceId, ready });
        }
      });
    }
    return () => { ignore = true; };
  }, [checkedVoiceId, checkVoiceDownloaded, isDownloading]);

  const handleDeleteVoice = async (voiceId: string) => {
    try {
      await deleteVoice(voiceId);
      setReadiness({ id: voiceId, ready: false });
      showToast('tts.voices.deleted', 'success');
    } catch (e) {
      logger.warn('Voice delete failed', e);
      showToast('tts.voices.deleteFailed', 'error');
    }
  };

  return (
    <TTSSettingsTab
      activeLanguage={activeLanguage}
      profiles={profiles}
      providerId={providerId}
      onProviderChange={setProviderId}
      providerFellBack={providerFellBack}
      onRetryProvider={() => void retryProvider()}
      apiKeys={apiKeys}
      onApiKeyChange={setApiKey}
      onTestApiKey={handleTestApiKey}
      backgroundAudioMode={backgroundAudioMode}
      onBackgroundAudioModeChange={setBackgroundAudioMode}
      whiteNoiseVolume={whiteNoiseVolume}
      onWhiteNoiseVolumeChange={setWhiteNoiseVolume}
      voice={voice}
      voices={voices}
      onVoiceChange={(v, lang) => setVoiceId(v?.id ?? null, lang)}
      onViewedVoiceChange={setViewedVoiceId}
      voiceListState={voiceListState}
      onReloadVoices={fetchVoices}
      isVoiceReady={isVoiceReady}
      isCheckingVoice={checkedVoiceId !== null && readiness?.id !== checkedVoiceId}
      downloadingVoiceId={downloadingVoiceId}
      isDownloading={isDownloading}
      downloadProgress={downloadProgress}
      downloadStatus={downloadStatus}
      onDownloadVoice={downloadVoice}
      onDeleteVoice={handleDeleteVoice}
      onMinSentenceLengthChange={setMinSentenceLength}
    />
  );
};

export default TTSPanel;
