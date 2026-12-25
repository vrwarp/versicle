import { render, screen, fireEvent } from '@testing-library/react';
import { DeviceList } from './DeviceList';
import { describe, it, expect, vi } from 'vitest';
import type { DeviceInfo } from '~types/device';

describe('DeviceList', () => {
    const mockOnRename = vi.fn();
    const mockOnDelete = vi.fn();
    const mockOnClone = vi.fn();

    const mockDevices: DeviceInfo[] = [
        {
            id: 'device-1',
            name: 'Current Device',
            platform: 'Desktop',
            browser: 'Chrome',
            model: null,
            userAgent: 'Mozilla/5.0...',
            appVersion: '1.0.0',
            lastActive: Date.now(),
            created: Date.now(),
            profile: {
                theme: 'light',
                fontSize: 16,
                ttsVoiceURI: null,
                ttsRate: 1,
                ttsPitch: 1
            }
        },
        {
            id: 'device-2',
            name: 'Other Device',
            platform: 'Mobile',
            browser: 'Safari',
            model: 'iPhone',
            userAgent: 'Mozilla/5.0...',
            appVersion: '1.0.0',
            lastActive: Date.now() - 3600000,
            created: Date.now(),
            profile: {
                theme: 'dark',
                fontSize: 18,
                ttsVoiceURI: null,
                ttsRate: 1.2,
                ttsPitch: 1
            }
        }
    ];

    it('renders device list correctly', () => {
        render(
            <DeviceList
                devices={mockDevices}
                currentDeviceId="device-1"
                onRename={mockOnRename}
                onDelete={mockOnDelete}
                onClone={mockOnClone}
            />
        );

        expect(screen.getByText('Current Device')).toBeInTheDocument();
        expect(screen.getByText('Other Device')).toBeInTheDocument();
    });

    it('enters edit mode when edit button is clicked', () => {
        render(
            <DeviceList
                devices={mockDevices}
                currentDeviceId="device-1"
                onRename={mockOnRename}
                onDelete={mockOnDelete}
                onClone={mockOnClone}
            />
        );

        // Find the edit button by accessible label (first device)
        const editButtons = screen.getAllByLabelText(/^Rename device/);
        expect(editButtons.length).toBeGreaterThan(0);
        const editButton = editButtons[0];

        // Click it
        fireEvent.click(editButton);

        // Check if input appears with correct accessible label
        const input = screen.getByLabelText('Device name');
        expect(input).toBeInTheDocument();
        expect(input).toHaveValue('Current Device');

        // Check for Save and Cancel buttons by accessible label
        expect(screen.getByLabelText('Save name')).toBeInTheDocument();
        expect(screen.getByLabelText('Cancel editing')).toBeInTheDocument();
    });

    it('displays remove button with accessible label for non-current devices', () => {
        render(
            <DeviceList
                devices={mockDevices}
                currentDeviceId="device-1"
                onRename={mockOnRename}
                onDelete={mockOnDelete}
                onClone={mockOnClone}
            />
        );

        // Remove button should exist for the second device
        const removeButtons = screen.getAllByLabelText(/^Remove device/);
        expect(removeButtons.length).toBeGreaterThan(0);
    });
    describe('regression: rename button hover reveal', () => {
        it('puts the group class on an ancestor of the hover-revealed rename button', () => {
            render(
                <DeviceList
                    devices={mockDevices}
                    currentDeviceId="device-1"
                    onRename={mockOnRename}
                    onDelete={mockOnDelete}
                    onClone={mockOnClone}
                />
            );

            // group-hover:* only works when an ancestor carries `group`.
            const renameButton = screen.getAllByLabelText(/^Rename device/)[0];
            expect(renameButton.className).toContain('group-hover:opacity-100');
            expect(renameButton.closest('.group')).not.toBeNull();
        });
    });

    describe('regression: renaming a device', () => {
        const renderList = (devices = mockDevices) => (
            <DeviceList
                devices={devices}
                currentDeviceId="device-1"
                onRename={mockOnRename}
                onDelete={mockOnDelete}
                onClone={mockOnClone}
            />
        );
        const renameButton = () => screen.getByRole('button', { name: 'Rename device Current Device' });

        it('starts from the current name after a cancelled edit and returns focus', () => {
            render(renderList());
            fireEvent.click(renameButton());
            fireEvent.change(screen.getByLabelText('Device name'), { target: { value: 'Half typed' } });
            fireEvent.click(screen.getByLabelText('Cancel editing'));

            expect(renameButton()).toHaveFocus();
            fireEvent.click(renameButton());
            expect(screen.getByLabelText('Device name')).toHaveValue('Current Device');
        });

        it('ends the edit on Escape, from the field and from its buttons', () => {
            render(renderList());
            for (const label of ['Device name', 'Save name', 'Cancel editing']) {
                fireEvent.click(renameButton());
                const control = screen.getByLabelText(label);
                // The mark that tells the Settings dialog to stay open.
                expect(control.closest('[data-escape-cancels-edit]')).not.toBeNull();
                fireEvent.keyDown(control, { key: 'Escape' });
                expect(screen.queryByLabelText('Device name')).not.toBeInTheDocument();
            }
            expect(mockOnRename).not.toHaveBeenCalled();
        });

        it('does not accept a blank name', () => {
            render(renderList());
            fireEvent.click(renameButton());
            fireEvent.change(screen.getByLabelText('Device name'), { target: { value: '  ' } });
            expect(screen.getByLabelText('Save name')).toBeDisabled();
        });
    });
});
