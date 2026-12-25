import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { TTSAbbreviationSettings } from '../TTSAbbreviationSettings';
import { useTTSSettingsStore } from '@store/useTTSSettingsStore';
import { ConfirmHost } from '@components/ui/ConfirmDialog';
import { useToastStore } from '@store/useToastStore';
import { exportFile } from '@lib/export';
import { vi } from 'vitest';
import { captureToasts, resetStore } from '@test/harness';

vi.mock('@lib/export', async (importOriginal) => ({
    ...await importOriginal<typeof import('@lib/export')>(),
    exportFile: vi.fn().mockResolvedValue(undefined),
}));

const chipIconRenders = vi.hoisted(() => ({ count: 0 }));

// Mock Lucide icons
vi.mock('lucide-react', () => ({
    X: () => { chipIconRenders.count += 1; return <span data-testid="icon-x" />; },
    Plus: () => <span data-testid="icon-plus" />,
    RotateCcw: () => <span data-testid="icon-rotate-ccw" />,
    Download: () => <span data-testid="icon-download" />,
    Upload: () => <span data-testid="icon-upload" />,
}));

// Mock useTTSSettingsStore
const mockSetCustomAbbreviations = vi.fn();
const mockSetAlwaysMerge = vi.fn();
const mockSetSentenceStarters = vi.fn();

vi.mock('@store/useTTSSettingsStore', () => ({
    getDefaultMinSentenceLength: () => 36,
    useTTSSettingsStore: vi.fn(() => ({
        customAbbreviations: ['Mr.', 'Dr.'],
        setCustomAbbreviations: mockSetCustomAbbreviations,
        alwaysMerge: ['Mr.'],
        setAlwaysMerge: mockSetAlwaysMerge,
        sentenceStarters: ['He'],
        setSentenceStarters: mockSetSentenceStarters
    })),
}));

describe('TTSAbbreviationSettings', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        useToastStore.setState({ toasts: [] });
    });

    it('renders export and import buttons for all sections', () => {
        render(<TTSAbbreviationSettings />);
        expect(screen.getAllByTitle('Download CSV')).toHaveLength(3);
        expect(screen.getAllByTitle('Upload CSV')).toHaveLength(3);
    });

    it('handles download for abbreviations', () => {
        render(<TTSAbbreviationSettings />);

        fireEvent.click(screen.getAllByTitle('Download CSV')[0]); // Abbreviations

        expect(exportFile).toHaveBeenCalledWith(expect.objectContaining({
            filename: 'abbreviations.csv',
            data: 'Abbreviation\nMr.\nDr.',
        }));
    });

    it('handles upload for abbreviations', async () => {
        // The import flow confirms through the ConfirmDialog.
        render(<><ConfirmHost /><TTSAbbreviationSettings /></>);

        const file = new File(['Abbreviation\nNew1.\nNew2.'], 'test.csv', { type: 'text/csv' });
        const input = screen.getByTestId('csv-upload-abbreviations');

        // Mock FileReader
        const mockReadFile = vi.fn();

        const MockFileReader = class {
            readAsArrayBuffer = mockReadFile;
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            onload = null as any;
            result = '';
            constructor() {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                (global as any).__mockFileReader = this;
            }
        };

        vi.stubGlobal('FileReader', MockFileReader);

        fireEvent.change(input, { target: { files: [file] } });

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const readerInstance = (global as any).__mockFileReader;
        expect(mockReadFile).toHaveBeenCalledWith(file);

        // Simulate onload (async — it awaits the dialog)
        readerInstance.result = 'Abbreviation\nNew1.\nNew2.';
        readerInstance.onload({ target: { result: new TextEncoder().encode(readerInstance.result).buffer } });

        fireEvent.click(await screen.findByTestId('confirm-dialog-confirm'));
        await waitFor(() => {
            expect(mockSetCustomAbbreviations).toHaveBeenCalledWith(['New1.', 'New2.']);
        });

        vi.unstubAllGlobals();
    });

     it('handles upload for sentence starters without header', async () => {
        render(<><ConfirmHost /><TTSAbbreviationSettings /></>);

        const file = new File(['NewStarter'], 'test.csv', { type: 'text/csv' });
        // Sentence Starters is the 3rd section
        const input = screen.getByTestId('csv-upload-sentence-starters');

        const mockReadFile = vi.fn();

        const MockFileReader = class {
            readAsArrayBuffer = mockReadFile;
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            onload = null as any;
            result = '';
            constructor() {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                (global as any).__mockFileReader = this;
            }
        };

        vi.stubGlobal('FileReader', MockFileReader);

        fireEvent.change(input, { target: { files: [file] } });

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const readerInstance = (global as any).__mockFileReader;

        readerInstance.result = 'NewStarter';
        readerInstance.onload({ target: { result: new TextEncoder().encode(readerInstance.result).buffer } });

        fireEvent.click(await screen.findByTestId('confirm-dialog-confirm'));
        await waitFor(() => {
            expect(mockSetSentenceStarters).toHaveBeenCalledWith(['NewStarter']);
        });

        vi.unstubAllGlobals();
    });

    describe('regression: list edits report their result', () => {
        const upload = (text: string) => fireEvent.change(screen.getByTestId('csv-upload-abbreviations'), {
            target: { files: [new File([text], 'list.csv', { type: 'text/csv' })] },
        });

        it('says that an entry is already in the list and keeps the typed text', () => {
            render(<TTSAbbreviationSettings />);
            const input = screen.getByLabelText('New abbreviations');
            fireEvent.change(input, { target: { value: 'Dr.' } });
            fireEvent.keyDown(input, { key: 'Enter' });
            expect(screen.getByRole('alert')).toHaveTextContent('“Dr.” is already in the list.');
            expect(input).toHaveValue('Dr.');
        });

        it('asks before resetting a customised list', async () => {
            render(<><ConfirmHost /><TTSAbbreviationSettings /></>);
            fireEvent.click(screen.getByRole('button', { name: 'Reset Sentence Starters' }));
            expect(await screen.findByText('Reset the Sentence Starters list?')).toBeInTheDocument();
            expect(mockSetSentenceStarters).not.toHaveBeenCalled();
            fireEvent.click(screen.getByTestId('confirm-dialog-confirm'));
            await waitFor(() => expect(mockSetSentenceStarters).toHaveBeenCalledTimes(1));
        });

        it('does not offer to replace the list with nothing', async () => {
            render(<><ConfirmHost /><TTSAbbreviationSettings /></>);
            upload('far too many words here');
            await waitFor(() => expect(useToastStore.getState().toasts[0]?.key).toBe('abbrev.import.empty'));
            expect(screen.queryByTestId('confirm-dialog')).toBeNull();
        });

        it('imports repeated lines once and confirms the result', async () => {
            render(<><ConfirmHost /><TTSAbbreviationSettings /></>);
            upload('Abbreviation\nCol.\nCol.\none two three');
            fireEvent.click(await screen.findByTestId('confirm-dialog-confirm'));
            await waitFor(() => expect(mockSetCustomAbbreviations).toHaveBeenCalledWith(['Col.']));
            expect(useToastStore.getState().toasts[0]?.message).toBe('The Abbreviations list was replaced with 1 entry.');
        });

        it('stays quiet when the share sheet is closed without choosing', async () => {
            const cancelled = new Error('Share canceled');
            cancelled.name = 'AbortError';
            vi.mocked(exportFile).mockRejectedValueOnce(cancelled);
            render(<TTSAbbreviationSettings />);
            fireEvent.click(screen.getAllByTitle('Download CSV')[0]);
            await Promise.resolve();
            await Promise.resolve();
            expect(useToastStore.getState().toasts).toHaveLength(0);
        });

        it('moves focus to the next entry when one is removed', () => {
            render(<TTSAbbreviationSettings />);
            fireEvent.click(screen.getAllByRole('button', { name: 'Remove Mr.' })[0]);
            expect(screen.getByRole('button', { name: 'Remove Dr.' })).toHaveFocus();
        });
    });

    describe('regression: typing in an add field does not re-render the chips', () => {
        it('keeps the rendered chips while the field changes', () => {
            render(<TTSAbbreviationSettings />);
            const before = chipIconRenders.count;

            fireEvent.change(screen.getByRole('textbox', { name: 'New abbreviations' }), { target: { value: 'St' } });

            expect(screen.getByRole('textbox', { name: 'New abbreviations' })).toHaveValue('St');
            expect(chipIconRenders.count).toBe(before);
        });
    });
});

describe('regression: Enter that commits an IME candidate does not add the entry', () => {
    beforeEach(() => vi.clearAllMocks());

    it('waits for the Enter after composition ends', () => {
        render(<TTSAbbreviationSettings />);
        const input = screen.getByLabelText('New sentence starters');
        fireEvent.change(input, { target: { value: "ta'men" } });

        // Chinese pinyin IMEs use Enter to commit the raw letters.
        fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
        // Safari reports the committing keydown as keyCode 229 only.
        fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
        expect(mockSetSentenceStarters).not.toHaveBeenCalled();

        fireEvent.change(input, { target: { value: '他们' } });
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(mockSetSentenceStarters).toHaveBeenCalledWith(['He', '他们']);
    });
});

describe('regression: exported lists with Chinese entries open correctly in Excel', () => {
    it('starts the CSV with a UTF-8 BOM', async () => {
        vi.mocked(useTTSSettingsStore).mockReturnValueOnce({
            customAbbreviations: ['甲醇'],
            alwaysMerge: [],
            sentenceStarters: [],
        });
        render(<TTSAbbreviationSettings />);
        fireEvent.click(screen.getAllByTitle('Download CSV')[0]);

        expect(vi.mocked(exportFile).mock.lastCall![0].data).toMatch(/^\uFEFF/);
    });
});

const importAbbreviations = (csv: string) => {
    render(<><ConfirmHost /><TTSAbbreviationSettings /></>);
    fireEvent.change(screen.getByTestId('csv-upload-abbreviations'), {
        target: { files: [new File([csv], 'test.csv', { type: 'text/csv' })] },
    });
};

describe('regression: CSV import with repeated rows', () => {
    beforeEach(() => vi.clearAllMocks());

    it('imports each entry once', async () => {
        importAbbreviations('Abbreviation\nNo.\nFig.\nNo.');

        fireEvent.click(await screen.findByTestId('confirm-dialog-confirm'));

        await waitFor(() => {
            expect(mockSetCustomAbbreviations).toHaveBeenCalledWith(['No.', 'Fig.']);
        });
    });
});

describe('regression: CSV import where every row is invalid', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        resetStore(useToastStore);
    });

    it('keeps the current list instead of offering to replace it with nothing', async () => {
        const toasts = captureToasts();
        importAbbreviations('Abbreviation\none two three\nfour five six');

        await waitFor(() => expect(toasts.toasts).toHaveLength(1));

        expect(screen.queryByTestId('confirm-dialog-confirm')).not.toBeInTheDocument();
        expect(mockSetCustomAbbreviations).not.toHaveBeenCalled();
    });
});

describe('regression: re-importing the same CSV file', () => {
    beforeEach(() => vi.clearAllMocks());

    it('clears the file input even when the file yields nothing', () => {
        render(<TTSAbbreviationSettings />);
        const input = screen.getByTestId('csv-upload-abbreviations');
        const setValue = vi.fn();
        // A file input only fires `change` again for the same file once cleared.
        Object.defineProperty(input, 'value', { get: () => '', set: setValue, configurable: true });

        fireEvent.change(input, { target: { files: [new File([''], 'test.csv')] } });

        expect(setValue).toHaveBeenCalledWith('');
    });
});
