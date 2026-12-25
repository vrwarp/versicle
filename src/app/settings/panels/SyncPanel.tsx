/**
 * Sync & Cloud settings panel: self-contained wiring for the presentational
 * SyncSettingsTab. Handlers: device rename self-healing, Firebase
 * sign-in/out, config clear.
 */
import React, { useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useSyncStore } from '@store/useSyncStore';
import { useDeviceStore } from '@store/useDeviceStore';
import { usePreferencesStore } from '@store/usePreferencesStore';
import { useTTSSettingsStore } from '@store/useTTSSettingsStore';
import { useToastStore } from '@store/useToastStore';
import { useFirestoreSync } from '@hooks/useFirestoreSync';
import { getDeviceId } from '@lib/device-id';
import { SyncSettingsTab } from '@components/settings';
import { useConfirm } from '@components/ui/ConfirmDialog';
import { createLogger } from '@lib/logger';

const logger = createLogger('SyncPanel');

/** Turns a sign-in failure into what happened and what to do about it. */
function describeSignInError(error: unknown): { text: string; type: 'info' | 'error' } {
  const code = error instanceof Error && 'code' in error ? String(error.code) : '';
  const detail = `${code} ${error instanceof Error ? error.message : ''}`;
  if (/popup-closed-by-user|cancelled-popup-request|cancell?ed/i.test(detail)) {
    return { text: 'Sign-in was cancelled.', type: 'info' };
  }
  if (/popup-blocked/.test(detail)) {
    return { text: 'Your browser blocked the sign-in window. Allow pop-ups for this site and try again.', type: 'error' };
  }
  if (/network-request-failed/.test(detail)) {
    return { text: 'Could not reach Google to sign in. Check your connection and try again.', type: 'error' };
  }
  if (/unauthorized-domain/.test(detail)) {
    return { text: 'Your Firebase project does not allow sign-in from this address. Add it to the authorized domains in the Firebase Console.', type: 'error' };
  }
  if (/api-key|invalid-app|configuration-not-found|operation-not-allowed/.test(detail)) {
    return { text: 'Firebase rejected the sign-in. Check the configuration, and that Google sign-in is turned on in the Firebase Console.', type: 'error' };
  }
  return { text: 'Sign-in failed. Check your connection and Firebase configuration, then try again.', type: 'error' };
}

const SyncPanel: React.FC = () => {
  const showToast = useToastStore((state) => state.showToast);
  // Field-scoped: `lastSyncTime` moves on every flush and must not re-render
  // this panel and its tab.
  const {
    setFirebaseEnabled, firestoreStatus, firebaseAuthStatus, firebaseUserEmail,
    firebaseConfig, setFirebaseConfig
  } = useSyncStore(useShallow((state) => ({
    setFirebaseEnabled: state.setFirebaseEnabled,
    firestoreStatus: state.firestoreStatus,
    firebaseAuthStatus: state.firebaseAuthStatus,
    firebaseUserEmail: state.firebaseUserEmail,
    firebaseConfig: state.firebaseConfig,
    setFirebaseConfig: state.setFirebaseConfig,
  })));
  const { signIn: firebaseSignIn, signOut: firebaseSignOut, isConfigured: isFirebaseAvailable } = useFirestoreSync();
  const [isFirebaseSigningIn, setIsFirebaseSigningIn] = useState(false);

  const currentDeviceId = getDeviceId();
  // Only this device's name: sibling heartbeats rewrite the devices map.
  const currentName = useDeviceStore((state) => state.devices[currentDeviceId]?.name);
  const renameDevice = useDeviceStore((state) => state.renameDevice);
  const confirm = useConfirm();

  const handleClearConfig = async () => {
    if (await confirm({ titleKey: 'syncSettings.clearConfig.title', bodyKey: 'syncSettings.clearConfig.body', confirmKey: 'syncSettings.clearConfig.confirm', danger: true })) {
      setFirebaseConfig({
        apiKey: '',
        authDomain: '',
        projectId: '',
        storageBucket: '',
        messagingSenderId: '',
        appId: '',
        measurementId: ''
      });
      setFirebaseEnabled(false);
    }
  };

  return (
    <SyncSettingsTab
      currentDeviceId={currentDeviceId}
      currentDeviceName={currentName ?? ''}
      onDeviceRename={(name) => {
        if (useDeviceStore.getState().devices[currentDeviceId]) {
          renameDevice(currentDeviceId, name);
        } else {
          // Self-healing: Device not mesh-registered? Register it now with the new name.
          const prefs = usePreferencesStore.getState();
          const tts = useTTSSettingsStore.getState();
          const activeProfile = tts.profiles[tts.activeLanguage];
          const profile = {
            theme: prefs.currentTheme,
            fontSize: prefs.fontSize,
            ttsVoiceURI: activeProfile?.voiceId ?? null,
            ttsRate: activeProfile?.rate ?? 1.0,
            // TTS profiles no longer carry a pitch (nothing applies it); the
            // DeviceProfile field is a fixed value.
            ttsPitch: 1.0
          };
          useDeviceStore.getState().registerCurrentDevice(currentDeviceId, profile, name);
        }
        showToast(`This device is now called "${name}".`, 'success');
      }}
      isFirebaseAvailable={isFirebaseAvailable}
      firebaseAuthStatus={firebaseAuthStatus}
      firestoreStatus={firestoreStatus}
      firebaseUserEmail={firebaseUserEmail}
      isFirebaseSigningIn={isFirebaseSigningIn}
      firebaseConfig={firebaseConfig}
      onFirebaseConfigChange={(updates) => setFirebaseConfig({ ...firebaseConfig, ...updates })}
      onFirebaseSignIn={async () => {
        setIsFirebaseSigningIn(true);
        try {
          await firebaseSignIn();
        } catch (e) {
          logger.error('Firebase sign in failed', e);
          const { text, type } = describeSignInError(e);
          showToast(text, type);
        } finally {
          setIsFirebaseSigningIn(false);
        }
      }}
      onFirebaseSignOut={async () => {
        try {
          await firebaseSignOut();
        } catch (e) {
          logger.error('Firebase sign out failed', e);
          showToast('Could not sign out. Please try again.', 'error');
        }
      }}
      onClearConfig={handleClearConfig}
    />
  );
};

export default SyncPanel;
