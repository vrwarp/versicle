/**
 * ReaderChrome — the reader header + immersive-mode exit button, including
 * the WebKit flushSync navigation workaround (load-bearing — see the inline
 * comment).
 */
import React, { memo, useCallback, useEffect, useRef } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { List, Settings, ArrowLeft, X, Search, Highlighter, Maximize, Minimize, Type, Headphones, Monitor } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useReaderUIStore } from '@store/useReaderUIStore';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';
import { BackButtonPriority } from '@store/useBackNavigationStore';
import { useSidebarState } from '@hooks/useSidebarState';
import { useNavigationGuard } from '@hooks/useNavigationGuard';
import { useShortcut } from '@app/shortcuts/useShortcut';
import { cn } from '@lib/utils';
import { Button } from '../../ui/Button';
import { Popover, PopoverTrigger } from '../../ui/Popover';
import { Sheet, SheetTrigger } from '../../ui/Sheet';
import { UnifiedAudioPanel } from '../UnifiedAudioPanel';
import { VisualSettings } from '../VisualSettings';

/**
 * Prop-less panels held as constant elements, so React skips them when the
 * header re-renders (every page turn): they own their store subscriptions.
 */
const AUDIO_PANEL = <UnifiedAudioPanel />;
const VISUAL_SETTINGS = <VisualSettings />;

export interface ReaderChromeProps {
  /** Header title: section title → book title → 'Reading'. */
  title: string;
  /** Language of a title that comes from the book; absent for our own wording. */
  titleLang?: string;
  /** Shown beside the section title in the header tooltip. */
  bookTitle?: string;
  onOpenSyncPanel: () => void;
}

/** The docked panels, whose header buttons are toggles. */
const isDockedPanel = (sidebar: string) =>
  sidebar === 'toc' || sidebar === 'annotations' || sidebar === 'search';

/**
 * Header icon button: the label doubles as the hover tooltip. On phones nine
 * of these share one row, so they give up width before the row overflows.
 */
const HeaderButton = React.forwardRef<
  HTMLButtonElement,
  React.ComponentProps<typeof Button> & { label: string }
>(({ label, className, ...props }, ref) => (
  <Button
    ref={ref}
    variant="ghost"
    size="icon"
    aria-label={label}
    title={label}
    className={cn('rounded-full text-muted-foreground min-w-0 h-11 w-11 md:h-10 md:w-10', className)}
    {...props}
  />
));
HeaderButton.displayName = 'HeaderButton';

/**
 * Memoized: the shell re-renders on every page turn and saved sentence, and the
 * header changes only with its title or its own subscriptions.
 */
export const ReaderChrome = memo<ReaderChromeProps>(function ReaderChrome({ title, titleLang, bookTitle, onOpenSyncPanel }) {
  const navigate = useNavigate();
  const { id: bookId } = useParams<{ id: string }>();
  const { activeSidebar, setSidebar } = useSidebarState();
  const { immersiveMode, setImmersiveMode } = useReaderUIStore(useShallow(state => ({
    immersiveMode: state.immersiveMode,
    setImmersiveMode: state.setImmersiveMode,
  })));
  const isPlaying = useTTSPlaybackStore(state => state.isPlaying);

  // Switching immersive mode replaces the button that was just pressed. After
  // a keyboard press, focus moves to its counterpart; after a click it does
  // not, so that Space keeps controlling playback.
  const focusCounterpart = useRef(false);
  const immersiveButtonRef = useRef<HTMLButtonElement>(null);
  const switchImmersive = useCallback((enabled: boolean, viaKeyboard: boolean) => {
    focusCounterpart.current = viaKeyboard;
    // The header holds the only close button of an open panel.
    if (enabled) setSidebar('none');
    setImmersiveMode(enabled);
  }, [setSidebar, setImmersiveMode]);
  useEffect(() => {
    if (!focusCounterpart.current) return;
    focusCounterpart.current = false;
    immersiveButtonRef.current?.focus();
  }, [immersiveMode]);

  // Back leaves immersive mode before it leaves the book.
  const exitImmersiveOnBack = useCallback(() => setImmersiveMode(false), [setImmersiveMode]);
  useNavigationGuard(exitImmersiveOnBack, BackButtonPriority.UI_ELEMENT, immersiveMode);

  useShortcut({
    id: 'reader.closePanel',
    key: 'Escape',
    scope: 'reader',
    when: () => immersiveMode || isDockedPanel(activeSidebar),
    descriptionKey: 'shortcuts.reader.closePanel',
    handler: () => {
      if (isDockedPanel(activeSidebar)) setSidebar('none');
      else switchImmersive(false, document.activeElement === immersiveButtonRef.current);
    },
  });

  // Immersive Mode Exit Button
  if (immersiveMode) {
    return (
      <Button
        ref={immersiveButtonRef}
        variant="ghost"
        size="icon"
        data-testid="reader-immersive-exit-button"
        aria-label="Exit Immersive Mode"
        title="Exit Immersive Mode"
        onClick={(e) => switchImmersive(false, e.detail === 0)}
        className="absolute top-4 right-4 z-50 h-11 w-11 rounded-full bg-surface/50 hover:bg-surface shadow-md backdrop-blur-sm transition-colors"
      >
        <Minimize className="w-5 h-5 text-foreground" />
      </Button>
    );
  }

  const panelToggle = (panel: 'toc' | 'annotations' | 'search') => ({
    'aria-expanded': activeSidebar === panel,
    onClick: () => setSidebar(activeSidebar === panel ? 'none' : panel),
    className: activeSidebar === panel ? 'bg-accent text-accent-foreground' : undefined,
  });

  return (
    <header data-testid="reader-header" className="flex items-center justify-between px-1 md:px-8 py-1.5 md:py-2 bg-surface shadow-sm z-10">
      {/* On phones both groups dissolve into the header row, so all nine
          buttons share its width evenly. */}
      <div className="contents md:flex items-center md:gap-2">
        <HeaderButton
          data-testid="reader-back-button"
          label={activeSidebar !== 'none' ? "Close Side Bar" : "Back to Library"}
          onClick={() => {
            if (activeSidebar !== 'none') {
              setSidebar('none');
            } else {
              // flushSync: React Router 7 wraps navigations in startTransition by
              // default; on WebKit that transition can be starved when nothing else
              // re-renders (e.g. TTS idle), so the URL updates but the route never
              // re-renders and the reader→library transition wedges. Force a
              // synchronous navigation so it always completes.
              navigate('/', { flushSync: true });
            }
          }}
        >
          {activeSidebar !== 'none' ? <X className="w-5 h-5" /> : <ArrowLeft className="w-5 h-5" />}
        </HeaderButton>
        <HeaderButton data-testid="reader-toc-button" label="Table of Contents" {...panelToggle('toc')}>
          <List className="w-5 h-5" />
        </HeaderButton>
        <HeaderButton data-testid="reader-annotations-button" label="Annotations" {...panelToggle('annotations')}>
          <Highlighter className="w-5 h-5" />
        </HeaderButton>
        <HeaderButton data-testid="reader-search-button" label="Search" {...panelToggle('search')}>
          <Search className="w-5 h-5" />
        </HeaderButton>
      </div>
      <h1
        lang={titleLang}
        title={bookTitle && bookTitle !== title ? `${title} — ${bookTitle}` : title}
        className="sr-only md:not-sr-only md:px-2 text-sm font-medium md:truncate md:max-w-xs lg:max-w-xl text-foreground"
      >
        {title}
      </h1>
      <div className="contents md:flex items-center md:gap-2">
        <Sheet open={activeSidebar === 'audio-panel'} onOpenChange={(open) => setSidebar(open ? 'audio-panel' : 'none')}>
          <SheetTrigger asChild>
            <HeaderButton
              data-testid="reader-audio-button"
              label="Open Audio Deck"
              className={isPlaying ? "text-primary" : undefined}
            >
              <Headphones className="w-5 h-5" />
            </HeaderButton>
          </SheetTrigger>
          {AUDIO_PANEL}
        </Sheet>
        <HeaderButton
          ref={immersiveButtonRef}
          data-testid="reader-immersive-enter-button"
          label="Enter Immersive Mode"
          onClick={(e) => switchImmersive(true, e.detail === 0)}
        >
          <Maximize className="w-5 h-5" />
        </HeaderButton>
        <Popover open={activeSidebar === 'visual-settings'} onOpenChange={(open) => setSidebar(open ? 'visual-settings' : 'none')}>
          <PopoverTrigger asChild>
            <HeaderButton data-testid="reader-visual-settings-button" label="Visual Settings">
              <Type className="w-5 h-5" />
            </HeaderButton>
          </PopoverTrigger>
          {VISUAL_SETTINGS}
        </Popover>
        <HeaderButton
          data-testid="reader-sync-status-button"
          label="Sync Status"
          aria-haspopup="dialog"
          onClick={onOpenSyncPanel}
        >
          <Monitor className="w-5 h-5" />
        </HeaderButton>
        <HeaderButton
          data-testid="reader-settings-button"
          label="Settings"
          // Settings are URL-addressable. Opening from the reader nests under
          // /read/:id/settings so ReaderShell stays mounted (the book — and the
          // "This Book" lexicon scope — stays live behind the overlay); back
          // returns here. Falls back to the top-level /settings if the book id
          // is somehow absent.
          onClick={() => {
            // Close any open panel first: its Back guard would otherwise stay
            // registered behind the overlay and swallow the Back/Close that
            // should dismiss settings.
            setSidebar('none');
            navigate(bookId ? `/read/${bookId}/settings` : '/settings');
          }}
        >
          <Settings className="w-5 h-5" />
        </HeaderButton>
      </div>
    </header>
  );
});
