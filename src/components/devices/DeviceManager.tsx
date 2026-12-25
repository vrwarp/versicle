
import { useDeviceStore } from '@store/useDeviceStore';
import { getDeviceId } from '@lib/device-id';
import { DeviceList } from './DeviceList';
import type { DeviceProfile } from '~types/device';
import { usePreferencesStore } from '@store/usePreferencesStore';
import { useTTSSettingsStore } from '@store/useTTSSettingsStore';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';
import { useToastStore } from '@store/useToastStore';
import { useConfirm } from '../ui/ConfirmDialog';

export const DeviceManager = () => {
    const { devices, renameDevice, deleteDevice } = useDeviceStore();
    const currentDeviceId = getDeviceId();
    const deviceList = Object.values(devices);
    const showToast = useToastStore(state => state.showToast);
    const confirm = useConfirm();

    const handleClone = async (profile: DeviceProfile, name: string) => {
        if (!(await confirm({ titleKey: 'devices.applySettings.title', bodyKey: 'devices.applySettings.body', params: { name }, confirmKey: 'common.continue' }))) return;

        // Apply Theme
        usePreferencesStore.setState({
            currentTheme: profile.theme,
            fontSize: profile.fontSize
        });

        // Apply TTS: write the active profile (the TtsController pushes the
        // changes to the engine). The profile's pitch is not applied: the TTS
        // settings store has no pitch setting.
        const settings = useTTSSettingsStore.getState();
        settings.setRate(profile.ttsRate);

        // Try to find matching voice in the loaded runtime list
        let isVoiceMissing = false;
        if (profile.ttsVoiceURI) {
            const voices = useTTSPlaybackStore.getState().voices;
            const matchingVoice = voices.find(v => v.id === profile.ttsVoiceURI || v.name === profile.ttsVoiceURI);
            if (matchingVoice) {
                settings.setVoiceId(matchingVoice.id);
            } else {
                isVoiceMissing = true;
            }
        }

        showToast(
            isVoiceMissing
                ? `Now using settings from "${name}", except its voice, which is not available on this device.`
                : `Now using settings from "${name}".`,
            isVoiceMissing ? 'info' : 'success',
        );
    };

    const handleDelete = async (id: string) => {
        const name = devices[id]?.name ?? '';
        if (await confirm({
            titleKey: 'devices.remove.title',
            bodyKey: 'devices.remove.body',
            params: { name },
            confirmKey: 'devices.remove.confirm',
            danger: true,
        })) {
            deleteDevice(id);
            showToast(`Removed "${name}".`, 'success');
        }
    };

    return (
        <div className="space-y-6">
            <div>
                <h3 className="text-lg font-medium mb-2">Your devices</h3>
                <p className="text-sm text-muted-foreground mb-4">
                    Devices on the same workspace share reading progress and library updates.
                </p>
            </div>

            {!deviceList.some((device) => device.id !== currentDeviceId) && (
                <p className="text-sm text-muted-foreground">
                    No other devices yet. Turn on sync here and on another device, under Sync &amp; Cloud, and it will appear in this list.
                </p>
            )}

            <DeviceList
                devices={deviceList}
                currentDeviceId={currentDeviceId}
                onRename={renameDevice}
                onDelete={handleDelete}
                onClone={handleClone}
            />
        </div>
    );
};
