import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { LexiconManager } from '../LexiconManager';
import { LexiconService } from '@lib/tts/LexiconService';
import { useReaderUIStore } from '@store/useReaderUIStore';
import { useBookStore } from '@store/useBookStore';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useLexiconStore } from '@store/useLexiconStore';
import { useTTSSettingsStore } from '@store/useTTSSettingsStore';
import { LexiconCSV } from '@lib/tts/CsvUtils';
import { exportFile } from '@lib/export';
import { useToastStore } from '@store/useToastStore';
import type { LexiconRule } from '~types/user-data';

// Mock DB and other dependencies
vi.mock('@lib/tts/LexiconService', () => {
  const mockService = {
    getRules: vi.fn().mockResolvedValue([]),
    saveRule: vi.fn().mockResolvedValue(undefined),
    addRules: vi.fn().mockResolvedValue(undefined),
    deleteRule: vi.fn().mockResolvedValue(undefined),
    deleteRules: vi.fn().mockResolvedValue(undefined),
    reorderRules: vi.fn().mockResolvedValue(undefined),
    applyLexicon: vi.fn((text, _rules) => text),
    applyLexiconWithTrace: vi.fn((text, _rules) => ({ final: `spoken ${text}`, trace: [] })),
    setBibleLexiconPreference: vi.fn().mockResolvedValue(undefined),
    getScriptureProfile: vi.fn().mockResolvedValue(undefined),
  };
  return {
    LexiconService: {
      getInstance: () => mockService,
    },
  };
});

vi.mock('@lib/tts/AudioPlayerService', () => ({
  AudioPlayerService: {
    getInstance: () => ({
      preview: vi.fn(),
      subscribe: vi.fn(),
      setRate: vi.fn(),
      setVoice: vi.fn(),
      setVolume: vi.fn(),
    }),
  },
}));

// Mock UI components
vi.mock('../../ui/Dialog', () => ({
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  Dialog: ({ isOpen, children, footer }: any) => (isOpen ? <div data-testid="lexicon-dialog">{children}{footer}</div> : null),
}));

vi.mock('../../store/useReadingStateStore', () => ({
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  useReadingStateStore: (selector: any) => selector({ }),
}));

vi.mock('../../store/useReaderUIStore', () => ({
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  useReaderUIStore: (selector: any) => selector({ currentBookId: 'book1' }),
}));

const mockConfirm = vi.hoisted(() => vi.fn().mockResolvedValue(true));
vi.mock('../../ui/ConfirmDialog', () => ({ useConfirm: () => mockConfirm }));

const mockPreview = vi.hoisted(() => vi.fn());
vi.mock('@app/tts/useAudioCommands', () => ({ useAudioCommands: () => ({ preview: mockPreview }) }));

// Mock export
vi.mock('@lib/export', async (importOriginal) => ({
  ...await importOriginal<typeof import('@lib/export')>(),
  exportFile: vi.fn(),
}));

describe('LexiconManager', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('regression: CSV import replaces only the rules the view shows', () => {
    it('leaves built-in rules and other languages alone under a language filter', async () => {
      const rule = (id: string, language: string): LexiconRule => ({
        id, original: id, replacement: 'x', created: 0, order: 0, language,
      });
      useLexiconStore.setState({ rules: { 'en-1': rule('en-1', 'en'), 'zh-1': rule('zh-1', 'zh') } });
      const service = LexiconService.getInstance() as unknown as {
        getRules: ReturnType<typeof vi.fn>; deleteRules: ReturnType<typeof vi.fn>; addRules: ReturnType<typeof vi.fn>;
      };
      // What the service's compiled set looks like: user rules of every
      // language plus the shipped Bible rules.
      service.getRules.mockResolvedValue([rule('en-1', 'en'), rule('zh-1', 'zh'), rule('bible-0', 'en')]);

      render(<LexiconManager open={true} onOpenChange={vi.fn()} />);
      const csv = LexiconCSV.generate([rule('new', 'en'), rule('newer', 'en')]);
      fireEvent.change(screen.getByTestId('lexicon-import-input'), {
        target: { files: [new File([csv], 'rules.csv', { type: 'text/csv' })] },
      });

      // One call for the whole file: each store write recompiles the lexicon.
      await waitFor(() => expect(service.addRules).toHaveBeenCalledTimes(1));
      expect(service.addRules).toHaveBeenCalledWith([
        expect.objectContaining({ original: 'new', language: 'en' }),
        expect.objectContaining({ original: 'newer', language: 'en' }),
      ]);
      expect(mockConfirm).toHaveBeenCalledWith(
        expect.objectContaining({ params: { oldRules: '1 rule', newRules: '2 rules' } }),
      );
      expect(service.deleteRules).toHaveBeenCalledWith(['en-1']);
    });
  });

  describe('regression: importing a CSV saved by Excel on Chinese Windows', () => {
    it('reads GBK bytes as Chinese', async () => {
      useLexiconStore.setState({ rules: {} });
      render(<LexiconManager open={true} onOpenChange={vi.fn()} />);
      // "original,replacement\n重庆,x" with 重庆 in GBK
      const gbk = new Uint8Array([...new TextEncoder().encode('original,replacement\n'), 0xd6, 0xd8, 0xc7, 0xec, 0x2c, 0x78]);
      fireEvent.change(screen.getByTestId('lexicon-import-input'), {
        target: { files: [new File([gbk], 'rules.csv', { type: 'text/csv' })] },
      });
      await waitFor(() => expect(vi.mocked(LexiconService.getInstance().addRules))
        .toHaveBeenCalledWith([expect.objectContaining({ original: '重庆', replacement: 'x' })]));
    });
  });

  describe('regression: exported Chinese rules open in Excel', () => {
    it.each([
      ['重庆', true],
      ['Tozer', false],
    ])('%s: byte-order mark %s', async (original, marked) => {
      useLexiconStore.setState({ rules: { r: { id: 'r', original, replacement: 'x', created: 0, order: 0 } } });
      render(<LexiconManager open={true} onOpenChange={vi.fn()} />);
      fireEvent.click(screen.getByTestId('lexicon-export'));
      await waitFor(() => expect(exportFile).toHaveBeenCalled());
      const csv = vi.mocked(exportFile).mock.calls[0][0].data as string;
      expect(csv.startsWith('\uFEFF')).toBe(marked);
      expect(LexiconCSV.parse(csv)[0].original).toBe(original);
      useLexiconStore.setState({ rules: {} });
    });
  });

  describe('regression: a book tagged with a regional Chinese language', () => {
    beforeEach(() => {
      useReaderUIStore.setState({ currentBookId: 'zh-book' });
      useBookStore.setState({
        books: {
          'zh-book': { bookId: 'zh-book', title: '紅樓夢', author: '曹雪芹', addedAt: 0, lastInteraction: 0, tags: [], status: 'reading', language: 'zh-TW' },
        },
      });
      useLexiconStore.setState({
        rules: {
          a: { id: 'a', original: '重慶', replacement: '崇慶', created: 0, order: 0, language: 'zh' },
          b: { id: 'b', original: 'Tozer', replacement: 'x', created: 0, order: 1, language: 'en' },
        },
      });
    });
    afterEach(() => {
      useReaderUIStore.setState({ currentBookId: null });
      useBookStore.setState({ books: {} });
      useLexiconStore.setState({ rules: {} });
    });

    it('opens on the Chinese filter and lists the zh rules', async () => {
      render(<LexiconManager open={true} onOpenChange={vi.fn()} />);
      expect(await screen.findByLabelText('Filter by Language')).toHaveValue('zh');
      expect(screen.getByText('重慶')).toBeInTheDocument();
      expect(screen.queryByText('Tozer')).not.toBeInTheDocument();
    });

    it('previews with the rules of the book language, as playback does', async () => {
      const service = LexiconService.getInstance() as unknown as {
        getRules: ReturnType<typeof vi.fn>; applyLexiconWithTrace: ReturnType<typeof vi.fn>;
      };
      service.applyLexiconWithTrace = vi.fn(() => ({ final: 'x', trace: [] }));
      render(<LexiconManager open={true} onOpenChange={vi.fn()} />);
      fireEvent.click(await screen.findByText('This Book'));
      fireEvent.change(screen.getByPlaceholderText(/Type a sentence/), { target: { value: '太5:3-5' } });
      fireEvent.click(screen.getByTitle(/all/i));
      await waitFor(() => expect(service.getRules).toHaveBeenCalledWith('zh-book', 'zh-TW'));
    });
  });

  describe('regression: a test result must not outlive what it was computed from', () => {
    afterEach(() => {
      useLexiconStore.setState({ rules: {} });
    });

    it('drops the processed text once the test sentence changes, so Play cannot read the old one', async () => {
      Object.assign(LexiconService.getInstance(), {
        applyLexiconWithTrace: vi.fn((text: string) => ({ final: `spoken ${text}`, trace: [] })),
      });
      render(<LexiconManager open={true} onOpenChange={vi.fn()} />);
      const input = screen.getByTestId('lexicon-test-input');
      fireEvent.change(input, { target: { value: 'first' } });
      fireEvent.click(screen.getByTestId('lexicon-test-all-btn'));
      expect(await screen.findByText('spoken first')).toBeInTheDocument();

      fireEvent.change(input, { target: { value: 'second' } });

      expect(screen.queryByText('spoken first')).not.toBeInTheDocument();
      fireEvent.click(screen.getByTestId('lexicon-play-btn'));
      expect(await screen.findByText('spoken second')).toBeInTheDocument();
    });
  });

  describe('regression: a regex that cannot compile must not be saved silently', () => {
    it('keeps the form open and says why the rule cannot be saved', async () => {
      render(<LexiconManager open={true} onOpenChange={vi.fn()} />);
      fireEvent.click(screen.getByTestId('lexicon-add-rule-btn'));
      fireEvent.change(screen.getByTestId('lexicon-input-original'), { target: { value: '(unclosed' } });
      fireEvent.change(screen.getByTestId('lexicon-input-replacement'), { target: { value: 'x' } });
      fireEvent.change(screen.getByTestId('lexicon-match-type-select'), { target: { value: 'regex' } });

      fireEvent.click(screen.getByTestId('lexicon-save-rule-btn'));

      expect(await screen.findByRole('alert')).toHaveTextContent('regular expression is not valid');
      expect(LexiconService.getInstance().saveRule).not.toHaveBeenCalled();
      expect(screen.getByTestId('lexicon-input-original')).toHaveValue('(unclosed');
    });
  });

  describe('regression: editing a rule while the add form is open', () => {
    afterEach(() => {
      useLexiconStore.setState({ rules: {} });
    });

    it('closes the add form instead of showing the rule in two places', () => {
      useLexiconStore.setState({
        rules: { r1: { id: 'r1', original: 'foo', replacement: 'bar', created: 0, order: 0 } },
      });
      render(<LexiconManager open={true} onOpenChange={vi.fn()} />);
      fireEvent.click(screen.getByTestId('lexicon-add-rule-btn'));

      fireEvent.click(screen.getByRole('button', { name: 'Edit rule: foo' }));

      expect(screen.getAllByTestId('lexicon-input-original')).toHaveLength(1);
      expect(screen.getByTestId('lexicon-add-rule-btn')).toBeInTheDocument();
    });
  });

  describe('regression: the language filter of a book that is neither English nor Chinese', () => {
    afterEach(() => {
      useBookStore.setState({ books: {} });
      useReaderUIStore.setState({ currentBookId: null });
    });

    it('names the language the list is filtered by instead of claiming All Languages', () => {
      useReaderUIStore.setState({ currentBookId: 'book1' });
      useBookStore.setState({
        books: { book1: { bookId: 'book1', language: 'fr' } },
      } as unknown as Partial<ReturnType<typeof useBookStore.getState>>);

      render(<LexiconManager open={true} onOpenChange={vi.fn()} />);

      expect(screen.getByLabelText('Filter by Language')).toHaveValue('fr');
    });
  });


  describe('regression: typing does not re-render the saved rule rows', () => {
    afterEach(() => {
      useLexiconStore.setState({ rules: {} });
    });

    it('leaves the rows alone while the test sentence changes', async () => {
      let reads = 0;
      const rule: LexiconRule = {
        id: 'r1', replacement: 'x', created: 0, order: 0,
        get original() { reads += 1; return 'word'; },
      };
      useLexiconStore.setState({ rules: { r1: rule } });

      render(<LexiconManager open={true} onOpenChange={vi.fn()} />);
      await screen.findByTestId('lexicon-rule-original');
      const before = reads;

      fireEvent.change(screen.getByTestId('lexicon-test-input'), { target: { value: 'a word' } });

      expect(screen.getByTestId('lexicon-test-input')).toHaveValue('a word');
      expect(reads).toBe(before);
    });
  });

  describe('regression: an owner re-render does not rebuild a closed manager', () => {
    afterEach(() => {
      useLexiconStore.setState({ rules: {} });
    });

    it('skips the rows when its props are unchanged', () => {
      let reads = 0;
      const rule: LexiconRule = {
        original: 'word', replacement: 'x', created: 0, order: 0,
        get id() { reads += 1; return 'r1'; },
      };
      useLexiconStore.setState({ rules: { r1: rule } });
      const onOpenChange = vi.fn();

      const { rerender } = render(<LexiconManager open={false} onOpenChange={onOpenChange} />);
      const before = reads;
      rerender(<LexiconManager open={false} onOpenChange={onOpenChange} />);

      expect(reads).toBe(before);
    });
  });

  describe('rule editing forms', () => {
    afterEach(() => {
      useLexiconStore.setState({ rules: {} });
    });

    // The saved rule shows its original in monospace; a regex typed in a
    // proportional font is hard to proofread and looks different once saved.
    it('shows the original in monospace while adding a rule, as the saved rule will be', async () => {
      render(<LexiconManager open={true} onOpenChange={vi.fn()} />);
      fireEvent.click(await screen.findByTestId('lexicon-add-rule-btn'));

      expect(screen.getByTestId('lexicon-input-original')).toHaveClass('font-mono');
      // The replacement is spoken text, shown proportional in the list too.
      expect(screen.getByTestId('lexicon-input-replacement')).not.toHaveClass('font-mono');
    });

    it('shows the original in monospace while editing an existing rule', async () => {
      useLexiconStore.setState({
        rules: { r1: { id: 'r1', original: '\\bfoo\\d+', replacement: 'foo', matchType: 'regex', created: 0, order: 0, language: 'en' } },
      });
      render(<LexiconManager open={true} onOpenChange={vi.fn()} />);
      expect(await screen.findByTestId('lexicon-rule-original')).toHaveClass('font-mono');

      fireEvent.click(screen.getByRole('button', { name: 'Edit rule: \\bfoo\\d+' }));

      expect(screen.getByTestId('lexicon-input-original')).toHaveClass('font-mono');
      expect(screen.getByTestId('lexicon-input-original')).toHaveValue('\\bfoo\\d+');
    });
  });

  describe('regression: rule form feedback and focus', () => {
    const service = LexiconService.getInstance();
    const apple: LexiconRule = { id: 'r1', original: 'Apple', replacement: 'A', matchType: 'ignore_case', created: 0, order: 0 };
    const pear: LexiconRule = { id: 'r2', original: 'Pear', replacement: 'P', matchType: 'ignore_case', created: 0, order: 1, language: 'zh' };
    const type = (testId: string, value: string) =>
      fireEvent.change(screen.getByTestId(testId), { target: { value } });
    const importFile = (text: string) =>
      fireEvent.change(screen.getByTestId('lexicon-import-input'), {
        target: { files: [new File([text], 'rules.csv', { type: 'text/csv' })] },
      });

    beforeEach(() => {
      useLexiconStore.setState({ rules: { r1: apple } });
      useToastStore.setState({ toasts: [] });
      mockConfirm.mockResolvedValue(true);
    });
    afterEach(() => {
      useLexiconStore.setState({ rules: {} });
      vi.mocked(service.saveRule).mockResolvedValue(undefined);
    });

    it('says what is missing instead of ignoring Save', () => {
      render(<LexiconManager open={true} onOpenChange={vi.fn()} />);
      fireEvent.click(screen.getByTestId('lexicon-add-rule-btn'));
      type('lexicon-input-original', 'Word');
      fireEvent.click(screen.getByTestId('lexicon-save-rule-btn'));
      expect(screen.getByRole('alert')).toHaveTextContent('Enter what should be read instead.');
      expect(service.saveRule).not.toHaveBeenCalled();
    });

    it('refuses an invalid regular expression', () => {
      render(<LexiconManager open={true} onOpenChange={vi.fn()} />);
      fireEvent.click(screen.getByTestId('lexicon-add-rule-btn'));
      type('lexicon-input-original', '(foo');
      type('lexicon-input-replacement', 'bar');
      type('lexicon-match-type-select', 'regex');
      fireEvent.click(screen.getByTestId('lexicon-save-rule-btn'));
      expect(screen.getByRole('alert')).toHaveTextContent('not valid');
      expect(service.saveRule).not.toHaveBeenCalled();
    });

    it('submits from the fields, drops the space a phone keyboard adds, and returns focus', async () => {
      render(<LexiconManager open={true} onOpenChange={vi.fn()} />);
      fireEvent.click(screen.getByTestId('lexicon-add-rule-btn'));
      type('lexicon-input-original', 'Hello ');
      type('lexicon-input-replacement', 'Hi ');
      fireEvent.submit(screen.getByTestId('lexicon-input-replacement'));
      await waitFor(() => expect(screen.getByTestId('lexicon-add-rule-btn')).toHaveFocus());
      expect(service.saveRule).toHaveBeenCalledWith(expect.objectContaining({ original: 'Hello', replacement: 'Hi' }));
    });

    it('keeps the typed rule and says so when saving fails', async () => {
      vi.mocked(service.saveRule).mockRejectedValueOnce(new Error('boom'));
      vi.spyOn(console, 'error').mockImplementationOnce(() => {});
      render(<LexiconManager open={true} onOpenChange={vi.fn()} />);
      fireEvent.click(screen.getByTestId('lexicon-add-rule-btn'));
      type('lexicon-input-original', 'Hello');
      type('lexicon-input-replacement', 'Hi');
      fireEvent.click(screen.getByTestId('lexicon-save-rule-btn'));
      expect(await screen.findByRole('alert')).toHaveTextContent('could not be saved');
      expect(screen.getByTestId('lexicon-input-replacement')).toHaveValue('Hi');
    });

    it('asks before closing over an unsaved rule', async () => {
      mockConfirm.mockResolvedValue(false);
      const onOpenChange = vi.fn();
      render(<LexiconManager open={true} onOpenChange={onOpenChange} />);
      fireEvent.click(screen.getByTestId('lexicon-add-rule-btn'));
      type('lexicon-input-original', 'Hello');
      fireEvent.click(screen.getByTestId('lexicon-close-btn'));
      await waitFor(() => expect(mockConfirm).toHaveBeenCalledWith(expect.objectContaining({ titleKey: 'lexicon.discard.title' })));
      expect(onOpenChange).not.toHaveBeenCalled();
      expect(screen.getByTestId('lexicon-input-original')).toHaveValue('Hello');
    });

    it('shows one form when a rule is edited while the empty add form is open', () => {
      render(<LexiconManager open={true} onOpenChange={vi.fn()} />);
      fireEvent.click(screen.getByTestId('lexicon-add-rule-btn'));
      fireEvent.click(screen.getByRole('button', { name: 'Edit rule: Apple' }));
      expect(screen.getAllByTestId('lexicon-input-original')).toHaveLength(1);
      expect(screen.getByTestId('lexicon-input-replacement')).toHaveFocus();
    });

    it('deletes only after a confirmation that names the rule', async () => {
      mockConfirm.mockResolvedValueOnce(false);
      render(<LexiconManager open={true} onOpenChange={vi.fn()} />);
      const button = screen.getByRole('button', { name: 'Delete rule: Apple' });
      fireEvent.click(button);
      await waitFor(() => expect(mockConfirm).toHaveBeenCalledWith(
        expect.objectContaining({ params: { original: 'Apple', replacement: 'A' } }),
      ));
      expect(service.deleteRule).not.toHaveBeenCalled();
      fireEvent.click(button);
      await waitFor(() => expect(service.deleteRule).toHaveBeenCalledWith('r1'));
    });

    it('says so when deleting a rule fails', async () => {
      mockConfirm.mockResolvedValueOnce(true);
      vi.mocked(service.deleteRule).mockRejectedValueOnce(new Error('boom'));
      render(<LexiconManager open={true} onOpenChange={vi.fn()} />);
      fireEvent.click(screen.getByRole('button', { name: 'Delete rule: Apple' }));
      await waitFor(() => expect(useToastStore.getState().toasts[0]?.key).toBe('lexicon.change.failed'));
    });

    it('says when the language filter is hiding every rule, and shows them on request', () => {
      useLexiconStore.setState({ rules: { r2: pear } });
      render(<LexiconManager open={true} onOpenChange={vi.fn()} />);
      expect(screen.getByText(/1 rule hidden by the language filter/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Show all languages' }));
      expect(screen.getByText('Pear')).toBeInTheDocument();
    });

    it('drops an old test result when the sentence changes', async () => {
      render(<LexiconManager open={true} onOpenChange={vi.fn()} />);
      expect(screen.getByTestId('lexicon-play-btn')).toBeDisabled();
      type('lexicon-test-input', 'one');
      fireEvent.keyDown(screen.getByTestId('lexicon-test-input'), { key: 'Enter' });
      expect(await screen.findByText('spoken one')).toBeInTheDocument();
      expect(screen.getByText('No rule matched this text.')).toBeInTheDocument();
      type('lexicon-test-input', 'two');
      expect(screen.queryByText('spoken one')).toBeNull();
    });

    it('keeps the current rules when the imported file holds none', async () => {
      render(<LexiconManager open={true} onOpenChange={vi.fn()} />);
      importFile('just a line');
      await waitFor(() => expect(useToastStore.getState().toasts[0]?.key).toBe('lexicon.import.empty'));
      expect(mockConfirm).not.toHaveBeenCalled();
      expect(service.deleteRules).not.toHaveBeenCalled();
    });

    it('reports how many rules were imported and how many were skipped', async () => {
      render(<LexiconManager open={true} onOpenChange={vi.fn()} />);
      importFile('original,replacement,isRegex\ncat,feline,ignore_case\n(bad,x,regex');
      await waitFor(() => expect(useToastStore.getState().toasts[0]?.message).toContain('Imported 1 rule. Skipped 1 rule'));
      expect(service.addRules).toHaveBeenCalledWith([expect.objectContaining({ original: 'cat' })]);
    });
  });

  it('should populate test input when initialTerm is provided', async () => {
    render(
      <LexiconManager
        open={true}
        onOpenChange={vi.fn()}
        initialTerm="Hello"
      />
    );

    // Check if original input is populated
    await waitFor(() => {
      expect(screen.getByTestId('lexicon-input-original')).toHaveValue('Hello');
    });

    // Check if test input is populated
    expect(screen.getByTestId('lexicon-test-input')).toHaveValue('Hello');
  });

  it('should not populate test input when initialTerm is not provided', async () => {
    render(
      <LexiconManager
        open={true}
        onOpenChange={vi.fn()}
      />
    );

    // Wait for rules to load (empty)
    await waitFor(() => {
      expect(screen.getByTestId('lexicon-add-rule-btn')).toBeInTheDocument();
    });

    // Inputs should not be visible unless adding, or if we force adding state
    // By default not adding if no initialTerm.
    expect(screen.queryByTestId('lexicon-input-original')).toBeNull();
    expect(screen.getByTestId('lexicon-test-input')).toHaveValue('');
  });

  it('should render test buttons', async () => {
    render(
      <LexiconManager
        open={true}
        onOpenChange={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('lexicon-test-current-btn')).toBeInTheDocument();
      expect(screen.getByTestId('lexicon-test-all-btn')).toBeInTheDocument();
      expect(screen.getByTestId('lexicon-play-btn')).toBeInTheDocument();
    });
  });

  it('should disable current replacement button when not editing', async () => {
    render(
      <LexiconManager
        open={true}
        onOpenChange={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('lexicon-test-current-btn')).toBeDisabled();
    });
  });

  it('should call exportFile when export button is clicked', async () => {
    const { exportFile } = await import('@lib/export');
    render(
      <LexiconManager
        open={true}
        onOpenChange={vi.fn()}
      />
    );

    const exportBtn = screen.getByTestId('lexicon-export');
    expect(exportBtn).toBeInTheDocument();

    // Simulate click
    exportBtn.click();

    await waitFor(() => {
      expect(exportFile).toHaveBeenCalled();
    });
  });

  it('persists the per-rule language selection on save (regression: language was dropped)', async () => {
    const saveRule = vi.mocked(LexiconService.getInstance().saveRule);

    render(<LexiconManager open={true} onOpenChange={vi.fn()} />);

    fireEvent.click(await screen.findByTestId('lexicon-add-rule-btn'));
    fireEvent.change(screen.getByTestId('lexicon-input-original'), { target: { value: 'ChineseWord' } });
    fireEvent.change(screen.getByTestId('lexicon-input-replacement'), { target: { value: 'Replaced' } });
    fireEvent.change(screen.getByTestId('lexicon-rule-language-select'), { target: { value: 'zh' } });
    fireEvent.click(screen.getByTestId('lexicon-save-rule-btn'));

    await waitFor(() => {
      expect(saveRule).toHaveBeenCalledWith(expect.objectContaining({
        original: 'ChineseWord',
        replacement: 'Replaced',
        language: 'zh',
      }));
    });
  });

  it('shows the "This Book" scope tab only when a book context is active', async () => {
    // With no active book the per-book scope is hidden...
    const { unmount } = render(<LexiconManager open={true} onOpenChange={vi.fn()} />);
    await screen.findByTestId('lexicon-add-rule-btn');
    expect(screen.queryByRole('tab', { name: 'This Book' })).toBeNull();
    unmount();

    // ...and reachable once a book is the active reader context (which the
    // nested /read/:id/settings route preserves while settings is open).
    useReaderUIStore.setState({ currentBookId: 'book1' });
    try {
      render(<LexiconManager open={true} onOpenChange={vi.fn()} />);
      expect(await screen.findByRole('tab', { name: 'This Book' })).toBeInTheDocument();
    } finally {
      useReaderUIStore.setState({ currentBookId: null });
    }
  });

  describe('per-book Bible lexicon state ("This Book" scope)', () => {
    const SCANNED = { version: 1, chars: 400_000 };

    beforeEach(() => {
      useReaderUIStore.setState({ currentBookId: 'book1' });
      useTTSSettingsStore.setState({ isBibleLexiconEnabled: true });
      useLexiconStore.setState({ settings: {} });
    });

    afterEach(() => {
      useReaderUIStore.setState({ currentBookId: null });
      useTTSSettingsStore.setState({ isBibleLexiconEnabled: true });
      useLexiconStore.setState({ settings: {} });
    });

    async function openBookScope(profile: unknown) {
      vi.mocked(LexiconService.getInstance().getScriptureProfile).mockResolvedValue(profile as never);
      render(<LexiconManager open={true} onOpenChange={vi.fn()} />);
      fireEvent.click(await screen.findByRole('tab', { name: 'This Book' }));
      return screen.getByTestId('lexicon-pref-status');
    }

    it('labels the undecided state "Auto" and marks it selected by default', async () => {
      await openBookScope(undefined);
      const auto = screen.getByTestId('lexicon-pref-default');
      expect(auto).toHaveTextContent('Auto');
      expect(auto).toHaveAttribute('aria-pressed', 'true');
    });

    it('shows on the Auto button itself what Auto resolves to for this book', async () => {
      await openBookScope({ ...SCANNED, references: 1240, books: 38 });
      await waitFor(() => expect(screen.getByTestId('lexicon-pref-default')).toHaveTextContent(/^Auto · On$/));
    });

    it('shows "Auto · Off" for a book that does not cite scripture', async () => {
      await openBookScope({ ...SCANNED, references: 0, books: 0 });
      await waitFor(() => expect(screen.getByTestId('lexicon-pref-default')).toHaveTextContent(/^Auto · Off$/));
    });

    it('shows a bare "Auto" while the scan is still running, rather than guessing', async () => {
      vi.mocked(LexiconService.getInstance().getScriptureProfile).mockReturnValue(new Promise(() => {}));
      render(<LexiconManager open={true} onOpenChange={vi.fn()} />);
      fireEvent.click(await screen.findByRole('tab', { name: 'This Book' }));

      expect(screen.getByTestId('lexicon-pref-default')).toHaveTextContent(/^Auto$/);
      expect(screen.getByTestId('lexicon-pref-status')).toHaveTextContent('Auto: checking this book for scripture references…');
    });

    it('keeps showing what Auto would do after an explicit choice overrides it', async () => {
      useLexiconStore.setState({ settings: { book1: { bibleLexiconEnabled: 'off' } } });
      const status = await openBookScope({ ...SCANNED, references: 1240, books: 38 });

      await waitFor(() => expect(screen.getByTestId('lexicon-pref-default')).toHaveTextContent(/^Auto · On$/));
      expect(screen.getByTestId('lexicon-pref-off')).toHaveAttribute('aria-pressed', 'true');
      expect(status).toHaveTextContent(
        'Off for this book. Auto would be on — 1,240 scripture references found in this book.',
      );
    });

    it('explains an automatic "on" with the citations the scan found', async () => {
      const status = await openBookScope({ ...SCANNED, references: 1240, books: 38 });
      await waitFor(() => expect(status).toHaveTextContent('Auto: on — 1,240 scripture references found in this book.'));
    });

    it('explains an automatic "off" for a book that does not cite scripture', async () => {
      const status = await openBookScope({ ...SCANNED, references: 0, books: 0 });
      await waitFor(() => expect(status).toHaveTextContent('Auto: off — no scripture references found in this book.'));
    });

    it('says how few citations there were when they fall short', async () => {
      const status = await openBookScope({ ...SCANNED, references: 1, books: 1 });
      await waitFor(() => expect(status).toHaveTextContent('Auto: off — only 1 scripture reference found in this book.'));
    });

    it('stays on, and says why, when the book could not be scanned', async () => {
      const status = await openBookScope(undefined);
      await waitFor(() => expect(status).toHaveTextContent('Auto: on — this book could not be checked for scripture references.'));
    });

    it('reports the global switch when that is what turns an automatic book off — and still what the scan found', async () => {
      useTTSSettingsStore.setState({ isBibleLexiconEnabled: false });
      const status = await openBookScope({ ...SCANNED, references: 1240, books: 38 });
      await waitFor(() => expect(status).toHaveTextContent(
        'Auto: off — Bible abbreviations are turned off in Settings (1,240 scripture references found in this book).',
      ));
      expect(screen.getByTestId('lexicon-pref-default')).toHaveTextContent(/^Auto · Off$/);
    });

    it('an explicit choice is reported as such, alongside what Auto would have done', async () => {
      useLexiconStore.setState({ settings: { book1: { bibleLexiconEnabled: 'on' } } });
      const status = await openBookScope({ ...SCANNED, references: 0, books: 0 });
      await waitFor(() => expect(status).toHaveTextContent(
        'On for this book. Auto would be off — no scripture references found in this book.',
      ));
      expect(screen.getByTestId('lexicon-pref-on')).toHaveAttribute('aria-pressed', 'true');
    });

    it('does not scan from the Global scope', async () => {
      const getScriptureProfile = vi.mocked(LexiconService.getInstance().getScriptureProfile);
      render(<LexiconManager open={true} onOpenChange={vi.fn()} />);
      await screen.findByRole('tab', { name: 'This Book' });
      expect(getScriptureProfile).not.toHaveBeenCalled();
    });
  });

  describe('regression: reordering under a language filter ties hidden rules', () => {
    it('renumbers the whole scope, leaving the hidden rule in its slot', async () => {
      const rule = (id: string, language: string, order: number): LexiconRule => ({
        id, original: id, replacement: 'x', created: 0, order, language,
      });
      useLexiconStore.setState({
        rules: { a: rule('a', 'en', 0), z: rule('z', 'zh', 1), b: rule('b', 'en', 2) },
      });

      render(<LexiconManager open={true} onOpenChange={vi.fn()} />);
      fireEvent.click(await screen.findByTestId('lexicon-move-up-1'));

      expect(LexiconService.getInstance().reorderRules).toHaveBeenCalledWith([
        { id: 'b', order: 0 },
        { id: 'z', order: 1 },
        { id: 'a', order: 2 },
      ]);
    });
  });

  it('should call exportFile when download sample button is clicked', async () => {
    const { exportFile } = await import('@lib/export');
    render(
      <LexiconManager
        open={true}
        onOpenChange={vi.fn()}
      />
    );

    const sampleBtn = screen.getByTestId('lexicon-download-sample');
    expect(sampleBtn).toBeInTheDocument();

    // Simulate click
    sampleBtn.click();

    await waitFor(() => {
      expect(exportFile).toHaveBeenCalled();
    });
  });
});
