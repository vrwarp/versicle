import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import '@testing-library/jest-dom';
import * as Y from 'yjs';
import { DataRecoveryView } from './DataRecoveryView';

// The view reads through the data layer's snapshot primitive; hand it a real
// encoded Y.Doc update.
const { readSnapshotMock } = vi.hoisted(() => ({ readSnapshotMock: vi.fn() }));
vi.mock('@data/snapshot/YjsSnapshotService', () => ({
    readSnapshot: readSnapshotMock,
}));

function encodedState(): Uint8Array {
    const doc = new Y.Doc();
    doc.getMap('library').set('book-1', 'Moby Dick');
    const update = Y.encodeStateAsUpdate(doc);
    doc.destroy();
    return update;
}

describe('DataRecoveryView', () => {
    beforeEach(() => {
        readSnapshotMock.mockReset();
        readSnapshotMock.mockResolvedValue(encodedState());
    });

    it('renders the component with initial state', () => {
        render(<DataRecoveryView />);

        expect(screen.getByText('Raw Data Recovery')).toBeInTheDocument();
        expect(screen.getByText('Load Data')).toBeInTheDocument();
        expect(screen.getByText('Download JSON')).toBeDisabled();
    });

    it('loads data through the snapshot primitive and renders the extracted state', async () => {
        render(<DataRecoveryView />);

        fireEvent.click(screen.getByText('Load Data'));

        await waitFor(() => {
            expect(screen.getByText('Reload Data')).toBeInTheDocument();
        });

        expect(readSnapshotMock).toHaveBeenCalledTimes(1);
        // The decoded doc contents are shown raw.
        expect(screen.getByText(/Moby Dick/)).toBeInTheDocument();
        // Download button should be enabled
        expect(screen.getByText('Download JSON')).not.toBeDisabled();
    });

    it('surfaces an empty database as a read failure, not a silent success', async () => {
        readSnapshotMock.mockResolvedValue(null);
        render(<DataRecoveryView />);

        fireEvent.click(screen.getByText('Load Data'));

        await waitFor(() => {
            expect(screen.getByText('Failed to read database')).toBeInTheDocument();
        });
        expect(screen.getByText('Download JSON')).toBeDisabled();
    });

    describe('regression: single spinner while reading local database snapshot', () => {
        it('spins only the Load Data button and renders status text in the preview pane', async () => {
            readSnapshotMock.mockReturnValue(new Promise(() => {}));
            const { container } = render(<DataRecoveryView />);

            fireEvent.click(screen.getByText('Load Data'));

            await waitFor(() => {
                expect(screen.getByRole('status')).toHaveTextContent('Reading local database...');
            });
            expect(container.querySelectorAll('.animate-spin')).toHaveLength(1);
        });
    });

    describe('regression: the rescue file holds every store', () => {
        it('includes stores whose names the view does not know', async () => {
            const doc = new Y.Doc();
            doc.getMap('library').set('book-1', 'Moby Dick');
            doc.getMap('annotations').set('note-1', 'Call me Ishmael');
            doc.getMap('reading-list').set('moby.epub', 'To read');
            doc.getMap('preferences.device-1').set('currentTheme', 'dark');
            readSnapshotMock.mockResolvedValue(Y.encodeStateAsUpdate(doc));
            doc.destroy();
            const { container } = render(<DataRecoveryView />);

            fireEvent.click(screen.getByText('Load Data'));

            await waitFor(() => expect(screen.getByText('Reload Data')).toBeInTheDocument());
            expect(JSON.parse(container.querySelector('pre')!.textContent!)).toEqual({
                library: { 'book-1': 'Moby Dick' },
                annotations: { 'note-1': 'Call me Ishmael' },
                'reading-list': { 'moby.epub': 'To read' },
                'preferences.device-1': { currentTheme: 'dark' },
            });
        });
    });

    describe('regression: read failures are explained in plain words', () => {
        it('does not show the raw exception', async () => {
            readSnapshotMock.mockRejectedValue(new Error('InvalidStateError: tx aborted'));
            render(<DataRecoveryView />);

            fireEvent.click(screen.getByText('Load Data'));

            expect(await screen.findByRole('alert')).toHaveTextContent('The saved data could not be read');
            expect(screen.queryByText(/InvalidStateError/)).toBeNull();
        });
    });
});
