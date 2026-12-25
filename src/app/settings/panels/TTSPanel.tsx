/**
 * TTS Engine settings panel: self-contained wiring for the presentational
 * TTSSettingsTab. The provider list itself renders from the ProviderDescriptor
 * registry (@lib/tts/providers/registry) inside TTSSettingsTab — adding a
 * provider does not touch settings code. Handlers: buffered API-key probe,
 * piper voice-readiness.
 */
import React, { useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useTTSSettingsStore } from '@store/useTTSSettingsStore';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';
import { useAudioCommands } from '@app/tts/useAudioCommands';
import { useToastStore } from '@store/useToastStore';
import { asApiKeyVerifiable, resolveDescriptor, type TTSApiKeyProviderId } from '@lib/tts/providers/registry';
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
  const { voice, voices, downloadProgress, downloadStatus, isDownloading, downloadingVoiceId } = useTTSPlaybackStore(useShallow(state => ({
    voice: state.voice,
    voices: state.voices,
    downloadProgress: state.downloadProgress,
    downloadStatus: state.downloadStatus,
    isDownloading: state.isDownloading,
    downloadingVoiceId: state.downloadingVoiceId
  })));

  // Engine commands come from the TtsController facade (stable identities).
  const { downloadVoice, deleteVoice, checkVoiceDownloaded, loadVoices } = useAudioCommands();

  const [isVoiceReady, setIsVoiceReady] = useState(false);
  // The voice whose data card is on screen: the tab can show another language's
  // profile, whose voice is not the active one.
  const [shownVoiceId, setShownVoiceId] = useState<string | null>(null);
  const isShownVoiceDownloading =
    isDownloading && (downloadingVoiceId === null || downloadingVoiceId === shownVoiceId);

  // Voices are otherwise loaded by the reader: opened from the library after a
  // reload, this panel had none to offer.
  useEffect(() => {
    if (useTTSPlaybackStore.getState().voices.length > 0) return;
    loadVoices().catch((e) => logger.warn('Could not load the voice list', e));
  }, [loadVoices]);

  /**
   * Explicit "Test Key" action (API-key edits are buffered): the commit
   * happens on blur; here we build a throwaway provider from the registry
   * with the entered key and probe it (init + voice listing + a request the
   * service authenticates) WITHOUT touching the active provider.
   */
  const handleTestApiKey = async (provider: TTSApiKeyProviderId, key: string) => {
    const descriptor = resolveDescriptor(provider);
    const probe = descriptor.build({ apiKey: key, language: activeLanguage || 'en' });
    try {
      if (!key) {
        showToast(`${descriptor.displayName}: enter an API key first.`, 'error');
        return;
      }
      await probe.init();
      const probeVoices = await probe.getVoices();
      // OpenAI's and LemonFox's voice lists are built in: without a request,
      // any text at all was reported as "key OK".
      await asApiKeyVerifiable(probe)?.verifyApiKey();
      if (probeVoices.length > 0) {
        showToast(`${descriptor.displayName}: key OK (${probeVoices.length} voices available).`, 'success');
      } else {
        showToast(`${descriptor.displayName}: key accepted, but no voices were returned.`, 'info');
      }
    } catch (e) {
      logger.warn('API key test failed', e);
      showToast(`${descriptor.displayName}: key test failed — ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      probe.dispose();
    }
  };

  useEffect(() => {
    let ignore = false;
    if (providerId === 'piper' && shownVoiceId) {
      checkVoiceDownloaded(shownVoiceId).then(isReady => {
        if (!ignore) {
          setIsVoiceReady(isReady);
        }
      });
    } else {
      setIsVoiceReady(false);
    }
    return () => { ignore = true; };
  }, [providerId, shownVoiceId, checkVoiceDownloaded, isDownloading]);

  return (
    <TTSSettingsTab
      activeLanguage={activeLanguage}
      profiles={profiles}
      providerId={providerId}
      onProviderChange={setProviderId}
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
      isVoiceReady={isVoiceReady}
      onShownVoiceChange={setShownVoiceId}
      isDownloading={isShownVoiceDownloading}
      downloadProgress={downloadProgress}
      downloadStatus={downloadStatus}
      onDownloadVoice={downloadVoice}
      onDeleteVoice={(voiceId) => {
        deleteVoice(voiceId).then(() => setIsVoiceReady(false));
      }}
      onMinSentenceLengthChange={setMinSentenceLength}
    />
  );
};

export default TTSPanel;
