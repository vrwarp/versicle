import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AnnotationList } from '../AnnotationList';
import { ConfirmHost } from '@components/ui/ConfirmDialog';
import { useAnnotationStore } from '@store/useAnnotationStore';
import { useBookStore } from '@store/useBookStore';
import { usePreferencesStore } from '@store/usePreferencesStore';
import type { UserAnnotation, UserInventoryItem } from '~types/user-data';
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Other tests here replace the store actions with spies.
const realActions = useAnnotationStore.getState();

const trashRender = vi.hoisted(() => vi.fn());

vi.mock('lucide-react', () => ({
  // One trash icon per row: its render count is the row render count.
  Trash2: () => {
    trashRender();
    return <span data-testid="icon-trash" />;
  },
  StickyNote: () => <span data-testid="icon-note" />,
  PenLine: () => <span data-testid="icon-edit" />,
}));

describe('AnnotationList', () => {
  beforeEach(() => {
    useAnnotationStore.setState({ annotations: {} });
    vi.clearAllMocks();
  });

  it('should render empty state', () => {
    render(<AnnotationList onNavigate={vi.fn()} />);
    expect(screen.getByText(/No annotations yet/i)).toBeInTheDocument();
  });

  it('should render annotations', () => {
    const annotations = [
      { id: '1', bookId: 'b1', cfiRange: 'cfi1', text: 'Annotation 1', type: 'highlight', color: 'yellow', created: Date.now() },
      { id: '2', bookId: 'b1', cfiRange: 'cfi2', text: 'Annotation 2', type: 'note', color: 'green', note: 'My Note', created: Date.now() },
    ];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    useAnnotationStore.setState({ annotations: annotations as any });

    render(<AnnotationList onNavigate={vi.fn()} />);

    expect(screen.getByText('Annotation 1')).toBeInTheDocument();
    expect(screen.getByText('Annotation 2')).toBeInTheDocument();
    expect(screen.getByText('My Note')).toBeInTheDocument();
  });

  it('should navigate on click', () => {
    const onNavigateMock = vi.fn();
    const annotations = [
      { id: '1', bookId: 'b1', cfiRange: 'cfi1', text: 'Annotation 1', type: 'highlight', color: 'yellow', created: Date.now() },
    ];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    useAnnotationStore.setState({ annotations: annotations as any });

    render(<AnnotationList onNavigate={onNavigateMock} />);

    fireEvent.click(screen.getByText('Annotation 1'));
    expect(onNavigateMock).toHaveBeenCalledWith('cfi1');
  });

  it('should delete annotation', async () => {
    const deleteAnnotationMock = vi.fn();
    const annotations = [
      { id: '1', bookId: 'b1', cfiRange: 'cfi1', text: 'Annotation 1', type: 'highlight', color: 'yellow', created: Date.now() },
    ];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    useAnnotationStore.setState({ annotations: annotations as any, remove: deleteAnnotationMock });

    // Deletion confirms through the ConfirmDialog.
    render(<><ConfirmHost /><AnnotationList onNavigate={vi.fn()} /></>);

    fireEvent.click(screen.getByTitle('Delete'));
    fireEvent.click(await screen.findByTestId('confirm-dialog-confirm'));
    await waitFor(() => {
      expect(deleteAnnotationMock).toHaveBeenCalledWith('1');
    });
  });

  it('should edit note', () => {
    const updateAnnotationMock = vi.fn();
    const annotations = [
      { id: '1', bookId: 'b1', cfiRange: 'cfi1', text: 'Annotation 1', type: 'highlight', color: 'yellow', created: Date.now() },
    ];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    useAnnotationStore.setState({ annotations: annotations as any, update: updateAnnotationMock });

    render(<AnnotationList onNavigate={vi.fn()} />);

    // Click edit button to show input
    fireEvent.click(screen.getByTitle('Add note'));

    // Find input and type
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'New Note' } });

    // Click save
    fireEvent.click(screen.getByText('Save'));

    expect(updateAnnotationMock).toHaveBeenCalledWith('1', { note: 'New Note' });
  });

  describe('regression: IME composition keys stay inside the note editor', () => {
    it.each([
      ['isComposing', { isComposing: true }],
      ['keyCode 229', { keyCode: 229 }],
    ])('ignores Enter and Escape while composing (%s)', (_label, init) => {
      const update = vi.fn();
      useAnnotationStore.setState({
        annotations: {
          '1': { id: '1', bookId: 'b1', cfiRange: 'cfi1', text: '紅樓夢', type: 'highlight', color: 'yellow', created: 0 },
        },
        update,
      });
      render(<AnnotationList onNavigate={vi.fn()} />);
      fireEvent.click(screen.getByTitle('Add note'));
      const input = screen.getByRole('textbox');
      fireEvent.change(input, { target: { value: 'hao' } });

      fireEvent.keyDown(input, { key: 'Enter', ...init });
      fireEvent.keyDown(input, { key: 'Escape', ...init });
      expect(update).not.toHaveBeenCalled();
      expect(screen.getByRole('textbox')).toHaveValue('hao');

      fireEvent.change(input, { target: { value: '好' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(update).toHaveBeenCalledWith('1', { note: '好' });
    });
  });

  it('regression: the accessible excerpt does not split a rare Han character', () => {
    useAnnotationStore.setState({
      annotations: {
        '1': { id: '1', bookId: 'b1', cfiRange: 'cfi1', text: '字'.repeat(79) + '𠮷野家的牛肉飯', type: 'highlight', color: 'yellow', created: 0 },
      },
    });
    render(<AnnotationList onNavigate={vi.fn()} />);
    expect(screen.getByLabelText(`Go to annotation: ${'字'.repeat(79)}𠮷…`)).toBeInTheDocument();
  });

  it('regression: shows a Simplified highlight in Traditional when Traditional is forced', async () => {
    useBookStore.setState({
      books: { b1: { bookId: 'b1', title: '红楼梦', author: '曹雪芹', language: 'zh' } as UserInventoryItem },
    });
    useAnnotationStore.setState({
      annotations: {
        '1': { id: '1', bookId: 'b1', cfiRange: 'cfi1', text: '满纸荒唐言', type: 'highlight', color: 'yellow', created: 0 },
      },
    });
    usePreferencesStore.setState({ forceTraditionalChinese: true });
    render(<AnnotationList bookId="b1" onNavigate={vi.fn()} />);
    expect(await screen.findByText('滿紙荒唐言')).toBeInTheDocument();
    // Converted text takes Traditional glyph forms.
    expect(screen.getByText('滿紙荒唐言')).toHaveAttribute('lang', 'zh-Hant');
    usePreferencesStore.setState({ forceTraditionalChinese: false });
    useBookStore.setState({ books: {} });
  });

  const seed = (...list: Partial<UserAnnotation>[]) =>
    useAnnotationStore.setState({
      annotations: Object.fromEntries(
        list.map((a, i) => {
          const id = a.id ?? `a${i + 1}`;
          return [id, { id, bookId: 'b1', cfiRange: `cfi${i + 1}`, text: `Passage ${i + 1}`, type: 'highlight', color: 'yellow', created: i, ...a } as UserAnnotation];
        }),
      ),
      update: realActions.update,
      remove: realActions.remove,
    });
  const noteOf = (id: string) => useAnnotationStore.getState().annotations[id]?.note;

  describe('regression: editing a note from the list', () => {
    it('keeps the line breaks of a multi-line note', () => {
      seed({ note: 'line one\nline two' });
      render(<AnnotationList onNavigate={vi.fn()} />);
      fireEvent.click(screen.getByTitle('Edit note'));
      expect(screen.getByRole('textbox', { name: 'Annotation note' })).toHaveValue('line one\nline two');
      fireEvent.click(screen.getByText('Save'));
      expect(noteOf('a1')).toBe('line one\nline two');
    });

    it('does not save while Enter is only picking an input-method candidate', () => {
      seed({});
      render(<AnnotationList onNavigate={vi.fn()} />);
      fireEvent.click(screen.getByTitle('Add note'));
      const input = screen.getByRole('textbox');
      fireEvent.change(input, { target: { value: 'ni hao' } });
      fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
      expect(screen.getByRole('textbox')).toBeInTheDocument();
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
      expect(noteOf('a1')).toBe('ni hao');
    });

    it('keeps the passage in view and returns focus to the note button', () => {
      seed({});
      render(<AnnotationList onNavigate={vi.fn()} />);
      fireEvent.click(screen.getByTitle('Add note'));
      expect(screen.getByText('Passage 1')).toBeInTheDocument();
      fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
      expect(screen.getByTestId('annotation-edit-button')).toHaveFocus();
    });

    it('saves a half-written note when another annotation is opened', () => {
      seed({}, {});
      const onNavigate = vi.fn();
      render(<AnnotationList onNavigate={onNavigate} />);
      fireEvent.click(screen.getAllByTitle('Add note')[0]);
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'half-written' } });
      fireEvent.click(screen.getByText('Passage 2'));
      expect(onNavigate).toHaveBeenCalledWith('cfi2');
      expect(noteOf('a1')).toBe('half-written');
    });

    it('removes the note instead of storing only spaces', () => {
      seed({ note: 'one' });
      render(<AnnotationList onNavigate={vi.fn()} />);
      fireEvent.click(screen.getByTitle('Edit note'));
      fireEvent.change(screen.getByRole('textbox'), { target: { value: '   ' } });
      fireEvent.click(screen.getByTestId('annotation-save-button'));
      expect(noteOf('a1')).toBe('');
      expect(screen.queryByTestId('annotation-note-text')).not.toBeInTheDocument();
    });
  });

  describe('regression: deleting from the list', () => {
    it('names the passage and its note, then moves focus to the next row', async () => {
      seed({ note: 'mine' }, {});
      render(<><ConfirmHost /><AnnotationList onNavigate={vi.fn()} /></>);
      fireEvent.click(screen.getByRole('button', { name: 'Delete annotation: Passage 1' }));
      expect(await screen.findByText(/“Passage 1” will be removed.*along with its note/)).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('confirm-dialog-confirm'));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Go to annotation: Passage 2' })).toHaveFocus());
    });
  });

  describe('regression: audio bookmarks are told apart from highlights', () => {
    it('labels the row', () => {
      seed({ type: 'audio-bookmark', color: '#ff9800' });
      render(<AnnotationList onNavigate={vi.fn()} />);
      expect(screen.getByText(/Audio bookmark ·/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Go to audio bookmark: Passage 1' })).toBeInTheDocument();
    });
  });
});

describe('regression: list rows re-render only when their annotation changes', () => {
  const seed = (n: number) =>
    Object.fromEntries(
      Array.from({ length: n }, (_, i) => [
        `a${i}`,
        { id: `a${i}`, bookId: 'b1', cfiRange: `cfi${i}`, text: `Annotation ${i}`, type: 'highlight' as const, color: 'yellow', created: i },
      ]),
    );

  it('a note keystroke renders one row and a parent render renders none', () => {
    useAnnotationStore.setState({ annotations: seed(20) });
    const { rerender } = render(<AnnotationList onNavigate={() => {}} />);
    fireEvent.click(screen.getAllByTitle('Add note')[3]);

    trashRender.mockClear();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'x' } });
    expect(trashRender.mock.calls.length).toBeLessThanOrEqual(1);

    trashRender.mockClear();
    const onNavigate = vi.fn();
    rerender(<AnnotationList onNavigate={onNavigate} />);
    expect(trashRender).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Annotation 5'));
    expect(onNavigate).toHaveBeenCalledWith('cfi5');
  });
});
