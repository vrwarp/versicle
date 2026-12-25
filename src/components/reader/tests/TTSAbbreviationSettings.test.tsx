import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { TTSAbbreviationSettings } from '../TTSAbbreviationSettings';
import { ConfirmHost } from '@components/ui/ConfirmDialog';
import { vi } from 'vitest';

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
        const mockReadAsText = vi.fn();

        const MockFileReader = class {
            readAsText = mockReadAsText;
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
        expect(mockReadAsText).toHaveBeenCalledWith(file);

        // Simulate onload (async — it awaits the dialog)
        readerInstance.result = 'Abbreviation\nNew1.\nNew2.';
        readerInstance.onload({ target: { result: readerInstance.result } });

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

        const mockReadAsText = vi.fn();

        const MockFileReader = class {
            readAsText = mockReadAsText;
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
        readerInstance.onload({ target: { result: readerInstance.result } });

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
