import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach } from 'vitest';
import { DeviceManager } from './DeviceManager';
import { ConfirmHost } from '../ui/ConfirmDialog';
import { useDeviceStore } from '@store/useDeviceStore';
import { useToastStore } from '@store/useToastStore';
import type { DeviceInfo } from '~types/device';

const phone: DeviceInfo = {
    id: 'phone',
    name: 'My Phone',
    platform: 'Android',
    browser: 'Chrome',
    model: null,
    userAgent: '',
    appVersion: '1.0.0',
    lastActive: Date.now(),
    created: Date.now(),
    profile: { theme: 'dark', fontSize: 120, ttsVoiceURI: 'voice-only-on-phone', ttsRate: 1.5, ttsPitch: 1 },
};

const renderManager = () => render(<><DeviceManager /><ConfirmHost /></>);

describe('DeviceManager', () => {
    beforeEach(() => {
        useDeviceStore.setState({ devices: { phone } });
    });

    describe('regression: device actions name the device and report the result', () => {
        it('names the device being removed and confirms the removal', async () => {
            renderManager();
            fireEvent.click(screen.getByRole('button', { name: 'Remove device My Phone' }));
            expect(await screen.findByText('Remove "My Phone"?')).toBeInTheDocument();
            fireEvent.click(screen.getByRole('button', { name: 'Remove' }));

            await waitFor(() => expect(useDeviceStore.getState().devices.phone).toBeUndefined());
            expect(useToastStore.getState().toasts.at(-1)?.message).toBe('Removed "My Phone".');
            expect(screen.getByText(/No other devices yet/)).toBeInTheDocument();
        });

        it('reports a missing voice as part of one result', async () => {
            renderManager();
            fireEvent.click(screen.getByRole('button', { name: 'Clone Settings from My Phone' }));
            fireEvent.click(await screen.findByTestId('confirm-dialog-confirm'));

            await waitFor(() =>
                expect(useToastStore.getState().toasts.at(-1)?.message).toContain('except its voice'),
            );
        });
    });
});
