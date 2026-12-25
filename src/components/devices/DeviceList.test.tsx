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

    const renderRows = (devices: DeviceInfo[]) => {
        const props = { currentDeviceId: 'device-1', onRename: mockOnRename, onDelete: mockOnDelete, onClone: mockOnClone };
        const view = render(<DeviceList devices={devices} {...props} />);
        return { ...view, update: (next: DeviceInfo[]) => view.rerender(<DeviceList devices={next} {...props} />) };
    };

    describe('regression: last seen is never in the future', () => {
        it('shows "now" for a device whose clock runs ahead', () => {
            renderRows([{ ...mockDevices[1], lastActive: Date.now() + 3 * 3600000 }]);
            expect(screen.getByText('now')).toBeInTheDocument();
        });
    });

    describe('regression: rename draft starts from the current name', () => {
        it('picks up a name that changed after the row mounted and drops cancelled drafts', () => {
            const { update } = renderRows([mockDevices[0]]);
            update([{ ...mockDevices[0], name: 'Synced Name' }]);
            fireEvent.click(screen.getByLabelText(/^Rename device/));
            expect(screen.getByLabelText('Device name')).toHaveValue('Synced Name');
            fireEvent.change(screen.getByLabelText('Device name'), { target: { value: 'draft' } });
            fireEvent.click(screen.getByLabelText('Cancel editing'));
            fireEvent.click(screen.getByLabelText(/^Rename device/));
            expect(screen.getByLabelText('Device name')).toHaveValue('Synced Name');
        });
    });

    describe('regression: renaming does not change the device icon', () => {
        it('derives the icon from the platform, not the name', () => {
            const { container } = renderRows([{ ...mockDevices[0], name: 'Phone stand desktop', platform: 'Windows' }]);
            expect(container.querySelector('.lucide-monitor')).toBeInTheDocument();
            expect(container.querySelector('.lucide-smartphone')).not.toBeInTheDocument();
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

        it('saves on Enter without the same press reopening the edit', () => {
            render(renderList());
            fireEvent.click(renameButton());
            const input = screen.getByLabelText('Device name');
            fireEvent.change(input, { target: { value: 'Kitchen tablet' } });

            // Focus moves to the rename button, so the browser must not act on the key press.
            expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false);
            expect(mockOnRename).toHaveBeenCalledWith('device-1', 'Kitchen tablet');
            mockOnRename.mockClear();
            expect(renameButton()).toHaveFocus();
        });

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
