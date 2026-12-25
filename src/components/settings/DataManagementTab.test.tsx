import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { DataManagementTab, type DataManagementTabProps } from './DataManagementTab';

describe('DataManagementTab', () => {
    const defaultProps: DataManagementTabProps = {
        readingListCount: 5,
        onViewReadingList: vi.fn(),
        onExportReadingList: vi.fn(),
        onImportReadingList: vi.fn(),
        backupStatus: null,
        onExportFull: vi.fn(),
        onExportLight: vi.fn(),
        onRestoreBackup: vi.fn(),
        isScanning: false,
        orphanScanResult: null,
        onRepairDB: vi.fn(),
        isRegenerating: false,
        regenerationProgress: null,
        regenerationPercent: 0,
        onRegenerateMetadata: vi.fn(),
        onClearAllData: vi.fn(),
        isClearing: false
    };

    it('renders reading list section', () => {
        render(<DataManagementTab {...defaultProps} />);

        expect(screen.getByText('Reading List & Sync')).toBeInTheDocument();
        expect(screen.getByText('5')).toBeInTheDocument();
        expect(screen.getByText('View List')).toBeInTheDocument();
        expect(screen.getByText('Export to CSV')).toBeInTheDocument();
        expect(screen.getByText('Import CSV')).toBeInTheDocument();
    });

    it('renders backup section', () => {
        render(<DataManagementTab {...defaultProps} />);

        expect(screen.getByText('Backup & Restore')).toBeInTheDocument();
        expect(screen.getByText('Full ZIP Export')).toBeInTheDocument();
        expect(screen.getByText('Restore Backup')).toBeInTheDocument();
    });

    it('shows backup status when present', () => {
        render(<DataManagementTab {...defaultProps} backupStatus="Exporting..." />);

        expect(screen.getByText('Exporting...')).toBeInTheDocument();
    });

    it('regression: allows one backup or restore at a time, and no wipe under it', () => {
        const { rerender } = render(<DataManagementTab {...defaultProps} isBackupBusy backupStatus="Restore: 30%" />);
        const names = ['Full ZIP Export', 'Quick JSON Export', 'Restore Backup', 'Clear All Data'];
        for (const name of names) expect(screen.getByRole('button', { name })).toBeDisabled();

        rerender(<DataManagementTab {...defaultProps} backupStatus="Restore failed" />);
        for (const name of names) expect(screen.getByRole('button', { name })).toBeEnabled();
    });

    it('renders maintenance section', () => {
        render(<DataManagementTab {...defaultProps} />);

        expect(screen.getByText('Maintenance')).toBeInTheDocument();
        expect(screen.getByText('Check & Repair Database')).toBeInTheDocument();
        expect(screen.getByText('Regenerate All Metadata')).toBeInTheDocument();
    });

    it('shows scanning state', () => {
        render(<DataManagementTab {...defaultProps} isScanning={true} />);

        expect(screen.getAllByText('Scanning...')[0]).toBeInTheDocument();
    });

    it('shows orphan scan result', () => {
        render(<DataManagementTab {...defaultProps} orphanScanResult="No orphans found." />);

        expect(screen.getByText('No orphans found.')).toBeInTheDocument();
    });

    it('shows regenerating state', () => {
        render(
            <DataManagementTab
                {...defaultProps}
                isRegenerating={true}
                regenerationProgress="Processing book 1 of 5..."
                regenerationPercent={20}
            />
        );

        expect(screen.getAllByText('Regenerating...')[0]).toBeInTheDocument();
        expect(screen.getByText('Processing book 1 of 5...')).toBeInTheDocument();
    });

    it('shows clearing state', () => {
        render(<DataManagementTab {...defaultProps} isClearing={true} />);

        expect(screen.getAllByText('Clearing...')[0]).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /clearing/i })).toBeDisabled();
    });

    it('renders danger zone', () => {
        render(<DataManagementTab {...defaultProps} />);

        expect(screen.getByText('Danger Zone')).toBeInTheDocument();
        expect(screen.getByText('Clear All Data')).toBeInTheDocument();
    });

    it('calls onViewReadingList when View List clicked', () => {
        const onViewReadingList = vi.fn();
        render(<DataManagementTab {...defaultProps} onViewReadingList={onViewReadingList} />);

        fireEvent.click(screen.getByText('View List'));
        expect(onViewReadingList).toHaveBeenCalled();
    });

    it('calls onExportFull when Export Full clicked', () => {
        const onExportFull = vi.fn();
        render(<DataManagementTab {...defaultProps} onExportFull={onExportFull} />);

        fireEvent.click(screen.getByText('Full ZIP Export'));
        expect(onExportFull).toHaveBeenCalled();
    });

    it('calls onRepairDB when repair clicked', () => {
        const onRepairDB = vi.fn();
        render(<DataManagementTab {...defaultProps} onRepairDB={onRepairDB} />);

        fireEvent.click(screen.getByText('Check & Repair Database'));
        expect(onRepairDB).toHaveBeenCalled();
    });

    it('calls onClearAllData when Clear All Data clicked', () => {
        const onClearAllData = vi.fn();
        render(<DataManagementTab {...defaultProps} onClearAllData={onClearAllData} />);

        fireEvent.click(screen.getByText('Clear All Data'));
        expect(onClearAllData).toHaveBeenCalled();
    });

    it('triggers file input when Import CSV clicked', () => {
        render(<DataManagementTab {...defaultProps} />);

        const input = screen.getByTestId('reading-list-csv-input');
        const clickSpy = vi.spyOn(input, 'click');

        fireEvent.click(screen.getByText('Import CSV'));
        expect(clickSpy).toHaveBeenCalled();
    });

    it('calls onImportReadingList when CSV file selected', () => {
        const onImportReadingList = vi.fn();
        render(<DataManagementTab {...defaultProps} onImportReadingList={onImportReadingList} />);

        const input = screen.getByTestId('reading-list-csv-input');
        const file = new File(['content'], 'list.csv', { type: 'text/csv' });

        Object.defineProperty(input, 'files', { value: [file] });
        fireEvent.change(input);

        expect(onImportReadingList).toHaveBeenCalledWith(file);
    });

    describe('regression: metadata regeneration uses progress bar without button spinner', () => {
        it('renders zero spinners alongside the determinate regeneration progress bar', () => {
            const { container } = render(
                <DataManagementTab
                    {...defaultProps}
                    isRegenerating={true}
                    regenerationProgress="Processing book 2 of 5..."
                    regenerationPercent={40}
                />,
            );

            expect(screen.getByRole('progressbar', { name: 'Regeneration progress' })).toBeInTheDocument();
            expect(container.querySelectorAll('.animate-spin')).toHaveLength(0);
        });
    });

    describe('regression: one backup job at a time, with a visible outcome', () => {
        it('holds the export and restore buttons while one is running', () => {
            const { container } = render(
                <DataManagementTab {...defaultProps} isBackupBusy backupStatus="Backup: 40% - Archiving..." />,
            );
            for (const name of ['Full ZIP Export', 'Quick JSON Export', 'Restore Backup']) {
                expect(screen.getByRole('button', { name })).toBeDisabled();
            }
            expect(container.querySelectorAll('.animate-spin')).toHaveLength(1);
        });

        it('stops animating when done and marks a failure', () => {
            const { container, rerender } = render(
                <DataManagementTab {...defaultProps} backupStatus="Full backup complete." />,
            );
            expect(screen.getByText('Full backup complete.')).not.toHaveClass('text-destructive');
            expect(container.querySelector('.animate-spin, .animate-pulse')).toBeNull();

            rerender(<DataManagementTab {...defaultProps} backupStatus="Export failed." backupFailed />);
            expect(screen.getByText('Export failed.')).toHaveClass('text-destructive');
            expect(screen.getByText('Export failed.').closest('[role="status"]')).not.toBeNull();
        });
    });
});
