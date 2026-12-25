/**
 * DiagnosticsTab reads the ENGINE-side flight recorder over the command
 * facade: the live buffer/stats come from the worker through the engine
 * handle, never from the main-thread module singleton (which sees no engine
 * traffic). Per the useAudioCommands contract, component tests mock the
 * facade module itself.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { DiagnosticsTab } from './DiagnosticsTab';
import { useToastStore } from '@store/useToastStore';
import { ConfirmHost } from '../ui/ConfirmDialog';
import { useAudioCommands } from '@app/tts/useAudioCommands';
import { isWebAudioKeepaliveEnabled, setWebAudioKeepaliveEnabled } from '@lib/tts/keepaliveFlags';

vi.mock('@app/tts/useAudioCommands', () => ({
    useAudioCommands: vi.fn(),
}));

function makeCommands() {
    return {
        exportDiagnostics: vi.fn().mockResolvedValue({
            stats: { eventCount: 42, capacity: 2000, oldestWall: 1700000000000 },
            events: [],
        }),
        triggerDiagnosticsSnapshot: vi.fn().mockResolvedValue('snap-1'),
        listDiagnosticSnapshots: vi.fn().mockResolvedValue([
            {
                id: 'snap-1',
                createdAt: 1700000001000,
                trigger: 'anomaly:chapter_advance',
                note: 'Auto-detected premature chapter advance at 40%',
                context: { bookId: 'book-1', sectionIndex: 2, currentIndex: 5, queueLength: 40, status: 'playing' },
                eventCount: 1234,
                timeRange: { first: 1, last: 2 },
                sizeBytes: 2048,
            },
        ]),
        deleteDiagnosticSnapshot: vi.fn().mockResolvedValue(undefined),
        clearDiagnosticSnapshots: vi.fn().mockResolvedValue(undefined),
        shareDiagnosticSnapshot: vi.fn().mockResolvedValue(undefined),
    };
}

describe('DiagnosticsTab (worker data via the engine handle)', () => {
    let commands: ReturnType<typeof makeCommands>;

    beforeEach(() => {
        commands = makeCommands();
        vi.mocked(useAudioCommands).mockReturnValue(commands as never);
    });

    it('toggles the device-local Web Audio keepalive switch', async () => {
        setWebAudioKeepaliveEnabled(false);
        render(<DiagnosticsTab />);
        const toggle = screen.getByRole('switch', { name: 'Web Audio keepalive' });
        expect(toggle.getAttribute('aria-checked')).toBe('false');
        fireEvent.click(toggle);
        expect(isWebAudioKeepaliveEnabled()).toBe(true);
        expect(toggle.getAttribute('aria-checked')).toBe('true');
        fireEvent.click(toggle);
        expect(isWebAudioKeepaliveEnabled()).toBe(false);
        await waitFor(() => expect(commands.exportDiagnostics).toHaveBeenCalled());
    });

    it('renders the ENGINE buffer stats from exportDiagnostics (not a local singleton)', async () => {
        render(<DiagnosticsTab />);

        await waitFor(() => {
            expect(screen.getByText(/42 \/ 2000 events tracked/)).toBeTruthy();
        });
        expect(commands.exportDiagnostics).toHaveBeenCalled();
        expect(commands.listDiagnosticSnapshots).toHaveBeenCalled();
    });

    it('lists persisted snapshots with their anomaly badge', async () => {
        render(<DiagnosticsTab />);

        await waitFor(() => {
            expect(screen.getByText('ANOMALY')).toBeTruthy();
        });
        expect(screen.getByText(/premature chapter advance/)).toBeTruthy();
    });

    it('captures a manual snapshot through the engine handle and refreshes', async () => {
        render(<DiagnosticsTab />);
        await waitFor(() => expect(commands.exportDiagnostics).toHaveBeenCalled());

        fireEvent.click(screen.getByRole('button', { name: /Capture Snapshot/i }));

        await waitFor(() => {
            expect(commands.triggerDiagnosticsSnapshot).toHaveBeenCalledWith('manual', 'User triggered snapshot');
        });
        // Refreshed after capture: export + list called again.
        expect(commands.exportDiagnostics.mock.calls.length).toBeGreaterThan(1);
    });

    it('shares and deletes snapshots through the facade', async () => {
        render(<><DiagnosticsTab /><ConfirmHost /></>);
        await waitFor(() => expect(screen.getByText('ANOMALY')).toBeTruthy());

        fireEvent.click(screen.getByRole('button', { name: /Share or Export JSON/i }));
        await waitFor(() => expect(commands.shareDiagnosticSnapshot).toHaveBeenCalledWith('snap-1'));

        fireEvent.click(screen.getByRole('button', { name: /Delete Snapshot/i }));
        expect(commands.deleteDiagnosticSnapshot).not.toHaveBeenCalled();
        fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
        await waitFor(() => expect(commands.deleteDiagnosticSnapshot).toHaveBeenCalledWith('snap-1'));
    });

    describe('regression: engine failures do not wedge the controls', () => {
        it('re-enables Refresh after a failed load', async () => {
            const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
            commands.exportDiagnostics.mockRejectedValue(new Error('engine gone'));
            render(<DiagnosticsTab />);

            await waitFor(() => expect(errorSpy).toHaveBeenCalled());
            await waitFor(() => {
                expect(screen.getByRole('button', { name: /Refresh/i })).not.toBeDisabled();
            });
            errorSpy.mockRestore();
        });

        it('re-enables Capture Snapshot after a failed capture', async () => {
            const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
            render(<DiagnosticsTab />);
            await waitFor(() => expect(screen.getByText('ANOMALY')).toBeTruthy());

            commands.triggerDiagnosticsSnapshot.mockRejectedValue(new Error('engine gone'));
            fireEvent.click(screen.getByRole('button', { name: /Capture Snapshot/i }));

            await waitFor(() => expect(errorSpy).toHaveBeenCalled());
            await waitFor(() => {
                expect(screen.getByRole('button', { name: /Capture Snapshot/i })).not.toBeDisabled();
            });
            errorSpy.mockRestore();
        });
    });

    describe('regression: failed export', () => {
        it('reports a rejected share instead of leaving it unhandled', async () => {
            const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
            commands.shareDiagnosticSnapshot.mockRejectedValue(new Error('Failed to export file on device'));
            render(<DiagnosticsTab />);
            fireEvent.click(await screen.findByRole('button', { name: 'Share or Export JSON' }));
            await waitFor(() => expect(useToastStore.getState().toasts.map((t) => t.message)).toContain('Could not export the recording. Try again.'));
            errorSpy.mockRestore();
        });
    });

    describe('regression: loading and failure are not shown as an empty list', () => {
        it('says it is loading before the first read returns', () => {
            commands.listDiagnosticSnapshots.mockReturnValue(new Promise(() => {}));
            render(<DiagnosticsTab />);
            expect(screen.getByRole('status')).toHaveTextContent('Loading recordings');
            expect(screen.queryByText('No recordings found')).toBeNull();
        });

        it('shows an error when the read fails', async () => {
            const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
            commands.listDiagnosticSnapshots.mockRejectedValue(new Error('engine gone'));
            render(<DiagnosticsTab />);
            expect(await screen.findByRole('alert')).toHaveTextContent('Could not load diagnostics');
            expect(screen.queryByText('No recordings found')).toBeNull();
            errorSpy.mockRestore();
        });
    });
});
