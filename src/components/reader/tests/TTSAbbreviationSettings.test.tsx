import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { TTSAbbreviationSettings } from '../TTSAbbreviationSettings';
import { useTTSSettingsStore } from '@store/useTTSSettingsStore';
import { ConfirmHost } from '@components/ui/ConfirmDialog';
import { vi } from 'vitest';
import { captureToasts, resetStore } from '@test/harness';
import { useToastStore } from '@store/useToastStore';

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

        // Mock URL.createObjectURL
        global.URL.createObjectURL = vi.fn(() => 'blob:url');
        global.URL.revokeObjectURL = vi.fn();
    });

    it('renders export and import buttons for all sections', () => {
        render(<TTSAbbreviationSettings />);
        expect(screen.getAllByTitle('Download CSV')).toHaveLength(3);
        expect(screen.getAllByTitle('Upload CSV')).toHaveLength(3);
    });

    it('handles download for abbreviations', () => {
        render(<TTSAbbreviationSettings />);

        const clickMock = vi.fn();
        const originalCreateElement = document.createElement.bind(document);

        const createElementSpy = vi.spyOn(document, 'createElement').mockImplementation((tagName: string, options?: ElementCreationOptions) => {
             if (tagName === 'a') {
                 const anchor = originalCreateElement('a');
                 anchor.click = clickMock;
                 return anchor;
             }
             return originalCreateElement(tagName, options);
        });

        const downloadButtons = screen.getAllByTitle('Download CSV');
        fireEvent.click(downloadButtons[0]); // Abbreviations

        expect(createElementSpy).toHaveBeenCalledWith('a');
        expect(clickMock).toHaveBeenCalled();
        expect(global.URL.createObjectURL).toHaveBeenCalled();

        createElementSpy.mockRestore();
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
        const createObjectURL = vi.fn((_blob: Blob) => 'blob:url');
        global.URL.createObjectURL = createObjectURL as typeof URL.createObjectURL;
        global.URL.revokeObjectURL = vi.fn();
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

        render(<TTSAbbreviationSettings />);
        fireEvent.click(screen.getAllByTitle('Download CSV')[0]);

        const bytes = await new Promise<Uint8Array>((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
            reader.readAsArrayBuffer(createObjectURL.mock.calls[0][0]);
        });
        expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
        click.mockRestore();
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
