import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { VisualSettings } from '../VisualSettings';
import { usePreferencesStore } from '@store/usePreferencesStore';
import { useReaderUIStore } from '@store/useReaderUIStore';
import { useBookStore } from '@store/useBookStore';

// Mock zustand store
vi.mock('@store/usePreferencesStore', () => ({
  usePreferencesStore: vi.fn(),
}));
vi.mock('@store/useReaderUIStore', () => ({
  useReaderUIStore: vi.fn(),
}));
vi.mock('@store/useBookStore', () => ({
  useBookStore: Object.assign(vi.fn(), {
    getState: vi.fn(),
    subscribe: vi.fn(),
  }),
}));

// Mock zustand shallow
vi.mock('zustand/react/shallow', () => ({
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  useShallow: (selector: any) => selector,
}));

// Mock Popover components since they depend on Radix Context
vi.mock('../../ui/Popover', () => ({
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  PopoverContent: ({ children, className }: any) => <div className={className} data-testid="popover-content">{children}</div>,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  PopoverClose: ({ children }: any) => <div data-testid="close-button">{children}</div>,
}));

// Mock Tabs since they depend on Radix Context
vi.mock('../../ui/Tabs', () => ({
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  Tabs: ({ value, onValueChange, children }: any) => (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    <div data-testid="tabs" data-value={value} onClick={(e: any) => {
      if (e.target.dataset.value && e.target.dataset.value !== value) {
        onValueChange(e.target.dataset.value);
      }
    }}>
      {children}
    </div>
  ),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  TabsList: ({ children }: any) => <div>{children}</div>,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  TabsTrigger: ({ value, children }: any) => (
    <button data-value={value} type="button">
      {children}
    </button>
  ),
  TabsContent: () => null,
}));

describe('VisualSettings', () => {
  const mockSetTheme = vi.fn();
  const mockSetFontSize = vi.fn();
  const mockSetFontFamily = vi.fn();
  const mockSetReaderViewMode = vi.fn();
  const mockSetLineHeight = vi.fn();
  const mockSetShouldForceFont = vi.fn();
  const mockSetFontProfile = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (usePreferencesStore as any).mockImplementation((selector: any) => selector({
      currentTheme: 'light',
      setTheme: mockSetTheme,
      fontSize: 100,
      setFontSize: mockSetFontSize,
      fontFamily: 'serif',
      setFontFamily: mockSetFontFamily,
      lineHeight: 1.5,
      setLineHeight: mockSetLineHeight,
      shouldForceFont: false,
      setShouldForceFont: mockSetShouldForceFont,
      readerViewMode: 'paginated',
      setReaderViewMode: mockSetReaderViewMode,
      fontProfiles: {
        en: { fontSize: 100, lineHeight: 1.5 },
      },
      setFontProfile: mockSetFontProfile,
      forceTraditionalChinese: false,
      showPinyin: false,
      pinyinSize: 100,
      setForceTraditionalChinese: vi.fn(),
      setShowPinyin: vi.fn(),
      setPinyinSize: vi.fn(),
    }));

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (useReaderUIStore as any).mockImplementation((selector: any) => selector({
      currentBookId: 'test-book',
    }));

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (useBookStore as any).mockImplementation((selector: any) => selector({
      books: {
        'test-book': { id: 'test-book', language: 'en' },
      },
    }));
  });

  it('renders theme selector', () => {
    render(<VisualSettings />);
    expect(screen.getByText('Ambience')).toBeInTheDocument();
    expect(screen.getByText('Light')).toBeInTheDocument();
    expect(screen.getByText('Sepia')).toBeInTheDocument();
    expect(screen.getByText('Dark')).toBeInTheDocument();
  });

  it('changes theme on click', () => {
    render(<VisualSettings />);
    fireEvent.click(screen.getByText('Dark'));
    expect(mockSetTheme).toHaveBeenCalledWith('dark');
  });

  it('renders font size controls', () => {
    render(<VisualSettings />);
    expect(screen.getByLabelText('Decrease font size')).toBeInTheDocument();
    expect(screen.getByLabelText('Increase font size')).toBeInTheDocument();
  });

  it('changes font size', () => {
    render(<VisualSettings />);
    fireEvent.click(screen.getByLabelText('Increase font size'));
    expect(mockSetFontProfile).toHaveBeenCalledWith('en', { fontSize: 110 });
  });

  describe('regression: the language select is not blank for other languages', () => {
    it("shows a French book's own language", () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (useBookStore as any).mockImplementation((selector: any) => selector({
        books: { 'test-book': { id: 'test-book', language: 'fr' } },
      }));

      render(<VisualSettings />);

      expect(screen.getByTestId('book-language-select')).toHaveTextContent('French (fr)');
    });
  });

  describe('regression: a Chinese book stored under a longer tag', () => {
    it.each(['zh-CN', 'zh-TW', 'zh_HK', 'zh-Hant', 'zho', 'ZH'])('offers the Chinese controls for %s', (language) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (useBookStore as any).mockImplementation((selector: any) => selector({
        books: { 'test-book': { id: 'test-book', language } },
      }));

      render(<VisualSettings />);

      expect(screen.getByTestId('show-pinyin-switch')).toBeInTheDocument();
      expect(screen.getByTestId('force-traditional-switch')).toBeInTheDocument();
    });

    it.each(['zh-CN', 'zh_TW', 'zho'])('saves the font size of a %s book under the profile the reader uses', (language) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (useBookStore as any).mockImplementation((selector: any) => selector({
        books: { 'test-book': { id: 'test-book', language } },
      }));

      render(<VisualSettings />);
      fireEvent.click(screen.getByLabelText('Increase font size'));

      expect(mockSetFontProfile).toHaveBeenCalledWith('zh', { fontSize: 110 });
    });
  });

  it('renders layout options', () => {
    render(<VisualSettings />);
    expect(screen.getByText('Paginated')).toBeInTheDocument();
    expect(screen.getByText('Scrolled')).toBeInTheDocument();
  });

  it('changes layout mode', () => {
    render(<VisualSettings />);
    fireEvent.click(screen.getByText('Scrolled'));
    expect(mockSetReaderViewMode).toHaveBeenCalledWith('scrolled');
  });

  describe('regression: controls had no name and limits gave no sign', () => {
    it('names the language select', () => {
      render(<VisualSettings />);
      expect(screen.getByLabelText('Book Language')).toBe(screen.getByTestId('book-language-select'));
    });

    it('explains what Force Theme does', () => {
      render(<VisualSettings />);
      expect(screen.getByLabelText('Force Theme')).toHaveAccessibleDescription(/even when the book sets its own/);
    });

    it('marks only the buttons that are at their limit', () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const base = (usePreferencesStore as any).getMockImplementation();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (usePreferencesStore as any).mockImplementation((selector: any) => base((state: any) =>
        selector({ ...state, fontProfiles: { en: { fontSize: 200, lineHeight: 1 } } })));
      render(<VisualSettings />);
      expect(screen.getByLabelText('Increase font size')).toHaveAttribute('aria-disabled', 'true');
      expect(screen.getByLabelText('Decrease font size')).toHaveAttribute('aria-disabled', 'false');
      expect(screen.getByLabelText('Decrease line height')).toHaveAttribute('aria-disabled', 'true');
    });
  });
});
