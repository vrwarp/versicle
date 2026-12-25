/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * AnnotationPill suite — the annotation toolbar's actions plus the
 * note-recall regression block.
 */
import { render, screen, fireEvent, act } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import { AnnotationPill } from './AnnotationPill';
import { useReaderUIStore } from '@store/useReaderUIStore';
import { useBookStore } from '@store/useBookStore';
import type { UserInventoryItem } from '~types/user-data';

vi.mock('@store/useReaderUIStore', () => ({
    useReaderUIStore: vi.fn()
}));

// Compass interaction state (see store/compassMachine.ts) — the pill only
// mounts in annotation mode, so that is the default here.
const annotationMode = (overrides: Record<string, unknown> = {}) => ({
    mode: 'annotation',
    selection: { x: 0, y: 0, cfiRange: '', text: '' },
    ...overrides,
});

const uiState = (overrides: Record<string, unknown> = {}) => ({
    compass: annotationMode(),
    dispatchCompass: vi.fn(),
    currentBookId: 'book-1',
    currentSectionTitle: 'Chapter 1',
    ...overrides,
});

const mockStore = (overrides: Record<string, unknown> = {}) => {
    vi.mocked(useReaderUIStore).mockImplementation(((selector: any) =>
        selector(uiState(overrides))) as any);
};

describe('AnnotationPill', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockStore();
    });

    it('renders accessible color buttons', () => {
        render(<AnnotationPill />);

        const colors = ['yellow', 'green', 'blue', 'red'];
        colors.forEach(color => {
            const button = screen.getByTestId(`popover-color-${color}`);
            expect(button).toBeInTheDocument();
            expect(button).toHaveAttribute('aria-label', `Highlight ${color}`);
            // Verify focus classes are present
            expect(button).toHaveClass('focus-visible:ring-2');
            expect(button).toHaveClass('focus-visible:ring-ring');
            expect(button).toHaveClass('focus-visible:ring-offset-2');
        });
    });

    it('forwards color actions', () => {
        const onAction = vi.fn();
        render(<AnnotationPill onAction={onAction} />);

        fireEvent.click(screen.getByTestId('popover-color-green'));
        expect(onAction).toHaveBeenCalledWith('color', 'green');
    });

    it('renders the vocab entry only for Han selections', () => {
        mockStore({ compass: annotationMode({ selection: { x: 0, y: 0, cfiRange: '', text: 'plain latin' } }) });
        const { rerender } = render(<AnnotationPill />);
        expect(screen.queryByTestId('popover-vocab-button')).not.toBeInTheDocument();

        mockStore({ compass: annotationMode({ selection: { x: 0, y: 0, cfiRange: '', text: '漢字' } }) });
        rerender(<AnnotationPill />);
        expect(screen.getByTestId('popover-vocab-button')).toBeInTheDocument();
    });

    describe('regression: note recall', () => {
        const annotationWithNote = {
            id: 'note-1',
            cfiRange: 'epubcfi(/6/4[chap1]!/4/2/10/1:0)',
            text: 'RNA encoding them',
            note: 'This is an existing note',
            color: 'yellow',
            type: 'note'
        };

        it('enters editing mode immediately when mounted with a target annotation that has a note', () => {
            mockStore({ compass: annotationMode({ annotation: annotationWithNote }) });

            render(<AnnotationPill />);

            const textarea = screen.queryByPlaceholderText('Add a note...');
            expect(textarea).toBeInTheDocument();
            expect(textarea).toHaveValue('This is an existing note');
        });

        it('does NOT enter editing mode when the target annotation has no note', () => {
            mockStore({
                compass: annotationMode({
                    annotation: { ...annotationWithNote, id: 'highlight-1', note: undefined, type: 'highlight' }
                })
            });

            render(<AnnotationPill />);

            expect(screen.queryByPlaceholderText('Add a note...')).not.toBeInTheDocument();
            expect(screen.getByTestId('popover-color-yellow')).toBeInTheDocument();
        });

        it('repopulates the existing note text when the note button is clicked after cancel', () => {
            mockStore({
                compass: annotationMode({
                    annotation: { ...annotationWithNote, note: 'Original Note Content' }
                })
            });

            render(<AnnotationPill />);

            // In edit mode initially (auto-edit on mount with a note)
            expect(screen.getByPlaceholderText('Add a note...')).toHaveValue('Original Note Content');

            fireEvent.click(screen.getByText('Cancel'));
            expect(screen.queryByPlaceholderText('Add a note...')).not.toBeInTheDocument();

            fireEvent.click(screen.getByTestId('popover-add-note-button'));
            expect(screen.getByPlaceholderText('Add a note...')).toHaveValue('Original Note Content');
        });

        it('updates note text when the target annotation changes while mounted', () => {
            mockStore({
                compass: annotationMode({
                    annotation: { ...annotationWithNote, id: 'note-A', note: 'Note A' }
                })
            });

            const { rerender } = render(<AnnotationPill />);
            expect(screen.getByPlaceholderText('Add a note...')).toHaveValue('Note A');

            mockStore({
                compass: annotationMode({
                    annotation: { ...annotationWithNote, id: 'note-B', note: 'Note B', color: 'green' }
                })
            });
            rerender(<AnnotationPill />);

            expect(screen.getByPlaceholderText('Add a note...')).toHaveValue('Note B');
        });
    });

    describe('regression: vocab triage teaches Mandarin, so it follows the book language', () => {
        it.each([
            ['ja', false],
            ['jpn', false],
            ['ko-KR', false],
            ['zh-TW', true],
            ['zho', true],
            // A mislabelled Chinese book keeps the button.
            ['en', true],
        ])('book language %s: offered = %s', (language, offered) => {
            useBookStore.setState({
                books: { 'book-1': { bookId: 'book-1', title: 't', author: 'a', language } as UserInventoryItem },
            });
            mockStore({ compass: annotationMode({ selection: { x: 0, y: 0, cfiRange: '', text: '東京𠮷' } }) });
            render(<AnnotationPill />);
            expect(screen.queryByTestId('popover-vocab-button') !== null).toBe(offered);
            useBookStore.setState({ books: {} });
        });
    });

    describe('regression: typed notes survive and the editor works from the keyboard', () => {
        const selectPassage = (cfiRange: string) =>
            mockStore({ compass: annotationMode({ selection: { x: 0, y: 0, cfiRange, text: 'quote' } }) });
        const openEditor = () => {
            fireEvent.click(screen.getByTestId('popover-add-note-button'));
            return screen.getByRole('textbox', { name: 'Note' });
        };

        it('offers the unsaved text again after the pill was closed, and forgets it on Cancel', () => {
            selectPassage('cfi-draft');
            const first = render(<AnnotationPill />);
            fireEvent.change(openEditor(), { target: { value: 'half a thought' } });
            first.unmount();

            render(<AnnotationPill />);
            expect(openEditor()).toHaveValue('half a thought');
            fireEvent.click(screen.getByText('Cancel'));
            expect(screen.getByTestId('popover-add-note-button')).toHaveFocus();
            expect(openEditor()).toHaveValue('');
        });

        it('does not offer the draft for another passage', () => {
            selectPassage('cfi-a');
            const first = render(<AnnotationPill />);
            fireEvent.change(openEditor(), { target: { value: 'about A' } });
            first.unmount();

            selectPassage('cfi-b');
            render(<AnnotationPill />);
            expect(openEditor()).toHaveValue('');
        });

        it('does not offer the draft at the same position in another book', () => {
            selectPassage('cfi-same');
            const first = render(<AnnotationPill />);
            fireEvent.change(openEditor(), { target: { value: 'about book one' } });
            first.unmount();

            mockStore({
                currentBookId: 'book-2',
                compass: annotationMode({ selection: { x: 0, y: 0, cfiRange: 'cfi-same', text: 'quote' } }),
            });
            render(<AnnotationPill />);
            expect(openEditor()).toHaveValue('');
        });

        it('cannot save a blank new note; Ctrl+Enter saves a real one', () => {
            selectPassage('cfi-save');
            const onAction = vi.fn();
            render(<AnnotationPill onAction={onAction} />);
            const editor = openEditor();
            expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
            fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true });
            expect(onAction).not.toHaveBeenCalled();

            fireEvent.change(editor, { target: { value: 'done' } });
            fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true });
            expect(onAction).toHaveBeenCalledWith('note', 'done');
        });

        it('Escape closes the editor first, then the toolbar', () => {
            selectPassage('cfi-esc');
            const onAction = vi.fn();
            render(<AnnotationPill onAction={onAction} />);
            fireEvent.keyDown(openEditor(), { key: 'Escape' });
            expect(onAction).not.toHaveBeenCalled();
            fireEvent.keyDown(screen.getByTestId('popover-add-note-button'), { key: 'Escape' });
            expect(onAction).toHaveBeenCalledWith('dismiss');
        });
    });

    describe('regression: the toolbar reports the real state', () => {
        it('marks the current colour of a tapped highlight', () => {
            mockStore({ compass: annotationMode({ annotation: { id: 'h-1', cfiRange: 'c', text: 't', color: 'green', type: 'highlight' } }) });
            render(<AnnotationPill />);
            expect(screen.getByRole('button', { name: 'Highlight green' })).toHaveAttribute('aria-pressed', 'true');
            expect(screen.getByRole('button', { name: 'Highlight yellow' })).toHaveAttribute('aria-pressed', 'false');
        });

        it('shows "Copied" only when the copy worked', async () => {
            const dispatchCompass = vi.fn();
            mockStore({ dispatchCompass });
            const { rerender } = render(<AnnotationPill onAction={() => Promise.resolve(false)} />);
            await act(async () => { fireEvent.click(screen.getByTestId('popover-copy-button')); });
            expect(screen.getByTestId('popover-copy-button')).toHaveAttribute('aria-label', 'Copy text');

            rerender(<AnnotationPill onAction={() => Promise.resolve(true)} />);
            await act(async () => { fireEvent.click(screen.getByTestId('popover-copy-button')); });
            expect(screen.getByTestId('popover-copy-button')).toHaveAttribute('aria-label', 'Copied');
        });

        it('opening the note editor right after a copy is not closed by the copy timer', async () => {
            vi.useFakeTimers();
            try {
                const dispatchCompass = vi.fn();
                mockStore({ dispatchCompass });
                render(<AnnotationPill onAction={() => Promise.resolve(true)} />);
                await act(async () => { fireEvent.click(screen.getByTestId('popover-copy-button')); });
                fireEvent.click(screen.getByTestId('popover-add-note-button'));
                act(() => { vi.advanceTimersByTime(3000); });
                expect(dispatchCompass).not.toHaveBeenCalled();

                fireEvent.click(screen.getByText('Cancel'));
                await act(async () => { fireEvent.click(screen.getByTestId('popover-copy-button')); });
                act(() => { vi.advanceTimersByTime(1000); });
                expect(dispatchCompass).toHaveBeenCalledWith({ type: 'ACTION_COMMITTED' });
            } finally {
                vi.useRealTimers();
            }
        });
    });
});
