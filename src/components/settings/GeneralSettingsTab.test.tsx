import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { GeneralSettingsTab, type GeneralSettingsTabProps } from './GeneralSettingsTab';

// Mock ThemeSelector
vi.mock('../ThemeSelector', () => ({
    ThemeSelector: ({ currentTheme, onThemeChange }: { currentTheme: string; onThemeChange: (t: string) => void }) => (
        <div data-testid="theme-selector">
            <span>Current: {currentTheme}</span>
            <button onClick={() => onThemeChange('dark')}>Change Theme</button>
        </div>
    )
}));

describe('GeneralSettingsTab', () => {
    const defaultProps: GeneralSettingsTabProps = {
        currentTheme: 'light',
        onThemeChange: vi.fn(),
        isImporting: false,
        onBatchImport: vi.fn()
    };

    it('renders appearance section with theme selector', () => {
        render(<GeneralSettingsTab {...defaultProps} />);

        expect(screen.getByText('Appearance')).toBeInTheDocument();
        expect(screen.getByText('Theme')).toBeInTheDocument();
        expect(screen.getByTestId('theme-selector')).toBeInTheDocument();
    });

    it('renders advanced import section', () => {
        render(<GeneralSettingsTab {...defaultProps} />);

        expect(screen.getByText('Advanced Import')).toBeInTheDocument();
        expect(screen.getByText('Import ZIP Archive')).toBeInTheDocument();
        expect(screen.getByText('Import Folder')).toBeInTheDocument();
    });

    it('disables import buttons when importing', () => {
        render(<GeneralSettingsTab {...defaultProps} isImporting={true} />);

        expect(screen.getByText('Import ZIP Archive')).toBeDisabled();
        expect(screen.getByText('Import Folder')).toBeDisabled();
    });

    it('renders import UI when importing', () => {
        // ImportProgressUI owns the progress state, so we can just verify the block is rendered
        render(
            <GeneralSettingsTab
                {...defaultProps}
                isImporting={true}
            />
        );
        // The inner <ImportProgressUI /> would render, but we don't need to test its specific text here
        // Just verify that the UI doesn't crash when isImporting is true
    });

    it('calls onThemeChange when theme is changed', () => {
        const onThemeChange = vi.fn();
        render(<GeneralSettingsTab {...defaultProps} onThemeChange={onThemeChange} />);

        fireEvent.click(screen.getByText('Change Theme'));
        expect(onThemeChange).toHaveBeenCalledWith('dark');
    });

    it('triggers file input when ZIP button clicked', () => {
        render(<GeneralSettingsTab {...defaultProps} />);

        const zipInput = screen.getByTestId('zip-import-input');
        const clickSpy = vi.spyOn(zipInput, 'click');

        fireEvent.click(screen.getByText('Import ZIP Archive'));
        expect(clickSpy).toHaveBeenCalled();
    });

    it('calls onBatchImport when files selected', () => {
        const onBatchImport = vi.fn();
        render(<GeneralSettingsTab {...defaultProps} onBatchImport={onBatchImport} />);

        const zipInput = screen.getByTestId('zip-import-input');
        const file = new File(['content'], 'test.zip', { type: 'application/zip' });

        Object.defineProperty(zipInput, 'files', {
            value: [file]
        });

        fireEvent.change(zipInput);
        expect(onBatchImport).toHaveBeenCalled();
    });

    describe('regression: a folder pick imports only the books in it', () => {
        const pickFolder = (names: string[]) => {
            const onBatchImport = vi.fn();
            render(<GeneralSettingsTab {...defaultProps} onBatchImport={onBatchImport} />);
            const input = screen.getByTestId('folder-import-input');
            Object.defineProperty(input, 'files', { value: names.map((name) => new File(['x'], name)) });
            fireEvent.change(input);
            return (onBatchImport.mock.calls[0][0] as File[]).map((file) => file.name);
        };

        it('leaves out covers, metadata and hidden files', () => {
            expect(pickFolder(['a.epub', 'cover.jpg', 'metadata.opf', '._a.epub', '.DS_Store', 'B.EPUB', 'c.zip']))
                .toEqual(['a.epub', 'B.EPUB', 'c.zip']);
        });

        it('reports a folder without books as an empty pick', () => {
            expect(pickFolder(['notes.txt'])).toEqual([]);
        });
    });
});
