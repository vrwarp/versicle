import { usePreferencesStore } from "@store/usePreferencesStore"
import { useBookStore } from "@store/useBookStore"
import { useReaderUIStore } from "@store/useReaderUIStore"
import { useShallow } from 'zustand/react/shallow';
import { PopoverContent, PopoverClose } from "../ui/Popover"
import { Button } from "../ui/Button"
import { Slider } from "../ui/Slider"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/Select"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/Tabs"
import { Label } from "../ui/Label"
import { Switch } from "../ui/Switch"
import { normalizeLanguageCode } from "@lib/language-utils"
import { X, Minus, Plus } from "lucide-react"
import { ThemeSelector } from "../ThemeSelector";

/**
 * Visual settings popover content.
 * Controls theme, font size, font family, line height, view mode (paginated/scrolled), and forced styling.
 *
 * @returns The VisualSettings component.
 */
/** "French" for `fr`; the tag itself when the runtime cannot name it. */
function languageLabel(tag: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(tag) ?? tag;
  } catch {
    return tag;
  }
}

export const VisualSettings = () => {
  const {
    currentTheme, setTheme,
    fontSize,
    fontFamily, setFontFamily,
    lineHeight,
    shouldForceFont, setShouldForceFont,
    readerViewMode, setReaderViewMode,
    forceTraditionalChinese, setForceTraditionalChinese,
    showPinyin, setShowPinyin,
    pinyinSize, setPinyinSize,
    fontProfiles, setFontProfile
  } = usePreferencesStore(useShallow(state => ({
    currentTheme: state.currentTheme,
    setTheme: state.setTheme,
    fontSize: state.fontSize,
    fontFamily: state.fontFamily,
    setFontFamily: state.setFontFamily,
    lineHeight: state.lineHeight,
    shouldForceFont: state.shouldForceFont,
    setShouldForceFont: state.setShouldForceFont,
    readerViewMode: state.readerViewMode || 'paginated',
    setReaderViewMode: state.setReaderViewMode,
    forceTraditionalChinese: state.forceTraditionalChinese,
    setForceTraditionalChinese: state.setForceTraditionalChinese,
    showPinyin: state.showPinyin,
    setShowPinyin: state.setShowPinyin,
    pinyinSize: state.pinyinSize,
    setPinyinSize: state.setPinyinSize,
    fontProfiles: state.fontProfiles || {},
    setFontProfile: state.setFontProfile
  })));

  const activeBookId = useReaderUIStore(state => state.currentBookId);
  const currentBook = useBookStore(state => activeBookId ? state.books[activeBookId] : undefined);
  const updateBook = useBookStore(state => state.updateBook);
  const bookLang = currentBook?.language || 'en';
  // A synced or Drive-sourced book holds its tag as declared (`zh-TW`, `zho`).
  // The reader looks its font profile up by the base language, so that is also
  // the key to write.
  const baseLang = normalizeLanguageCode(bookLang);

  // State derived from current language profile
  const profile = fontProfiles[baseLang] || fontProfiles[bookLang] || { fontSize: fontSize, lineHeight: lineHeight };
  const currentFontSize = profile.fontSize;
  const currentLineHeight = profile.lineHeight;

  const handleLanguageChange = (val: string) => {
    if (activeBookId) {
      updateBook(activeBookId, { language: val });
    }
  };

  return (
    <PopoverContent aria-label="Visual settings" className="w-80 p-5 relative" onOpenAutoFocus={(e) => e.preventDefault()}>
      <PopoverClose className="absolute right-2 top-2 rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none data-[state=open]:bg-accent data-[state=open]:text-muted-foreground" asChild>
        <Button variant="ghost" size="icon" className="h-6 w-6 pointer-coarse:h-11 pointer-coarse:w-11" data-testid="visual-settings-close-button" aria-label="Close visual settings">
          <X className="h-4 w-4" />
          <span className="sr-only">Close</span>
        </Button>
      </PopoverClose>


      {/* Book Language Override */}
      <div className="mb-6 space-y-3">
        <Label htmlFor="book-language" className="text-sm font-medium">Book Language</Label>
        <Select value={bookLang} onValueChange={handleLanguageChange}>
          <SelectTrigger id="book-language" data-testid="book-language-select">
            <SelectValue placeholder="Language" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="en">English (en)</SelectItem>
            <SelectItem value="zh">Chinese (zh)</SelectItem>
            {/* The book's own language when it is neither of the two above —
                without a matching item the trigger rendered blank for a
                French or Spanish book. */}
            {bookLang !== 'en' && bookLang !== 'zh' && (
              <SelectItem value={bookLang}>{languageLabel(bookLang)} ({bookLang})</SelectItem>
            )}
          </SelectContent>
        </Select>
      </div>

      {baseLang === 'zh' && (
        <div className="mb-6 space-y-4 rounded-md bg-accent/50 p-3">
          <Label className="block text-sm font-medium text-foreground">Chinese Reading</Label>

          <div className="flex items-center justify-between">
            <Label htmlFor="force-traditional" className="text-sm cursor-pointer">Force Traditional Characters</Label>
            <Switch
              id="force-traditional"
              checked={forceTraditionalChinese}
              onCheckedChange={setForceTraditionalChinese}
              data-testid="force-traditional-switch"
            />
          </div>

          <div className="flex items-center justify-between">
            <Label htmlFor="show-pinyin" className="text-sm cursor-pointer">Show Pinyin</Label>
            <Switch
              id="show-pinyin"
              checked={showPinyin}
              onCheckedChange={setShowPinyin}
              data-testid="show-pinyin-switch"
            />
          </div>

          {showPinyin && (
            <div className="space-y-3 pt-1">
              <div className="flex items-center justify-between">
                <Label className="text-sm text-muted-foreground">Pinyin Size</Label>
                <span className="text-xs text-muted-foreground w-12 text-right">{pinyinSize}%</span>
              </div>
              <div className="flex items-center gap-2">
                <Button variant="outline" size="icon" className="h-6 w-6 rounded-full pointer-coarse:h-11 pointer-coarse:w-11 aria-disabled:opacity-40 aria-disabled:cursor-not-allowed" onClick={() => setPinyinSize(Math.max(50, pinyinSize - 10))} aria-label="Decrease pinyin size" aria-disabled={pinyinSize <= 50}>
                  <Minus className="h-3 w-3" />
                </Button>
                <Slider
                  min={50}
                  max={150}
                  step={10}
                  value={[pinyinSize]}
                  onValueChange={([val]) => setPinyinSize(val)}
                  aria-label="Pinyin size percentage"
                  aria-valuetext={`${pinyinSize}%`}
                  className="flex-1"
                />
                <Button variant="outline" size="icon" className="h-6 w-6 rounded-full pointer-coarse:h-11 pointer-coarse:w-11 aria-disabled:opacity-40 aria-disabled:cursor-not-allowed" onClick={() => setPinyinSize(Math.min(150, pinyinSize + 10))} aria-label="Increase pinyin size" aria-disabled={pinyinSize >= 150}>
                  <Plus className="h-3 w-3" />
                </Button>
              </div>
            </div>
          )}
          
          <div className="border-t border-border/40 pt-2 mt-2 text-[10px] text-muted-foreground leading-normal">
            Dictionary data provided by{' '}
            <a 
              href="https://cc-cedict.org/" 
              target="_blank" 
              rel="noopener noreferrer" 
              className="underline hover:text-foreground transition-colors"
            >
              CC-CEDICT
            </a>{' '}
            via{' '}
            <a 
              href="https://www.mdbg.net/chinese/dictionary?page=cc-cedict" 
              target="_blank" 
              rel="noopener noreferrer" 
              className="underline hover:text-foreground transition-colors"
            >
              MDBG
            </a>{' '}
            under{' '}
            <a 
              href="https://creativecommons.org/licenses/by-sa/4.0/" 
              target="_blank" 
              rel="noopener noreferrer" 
              className="underline hover:text-foreground transition-colors"
            >
              CC BY-SA 4.0
            </a>.
          </div>
        </div>
      )}

      {/* 1. The "Ambience" Row (Themes) */}
      <div className="mb-6">
        <Label className="mb-3 block text-sm font-medium">Ambience</Label>
        <ThemeSelector currentTheme={currentTheme} onThemeChange={setTheme} />
      </div>

      {/* 2. The "Legibility" Row (Size & Font) */}
      <div className="mb-6 space-y-4">
        <div className="flex items-center justify-between">
          <Label className="text-sm font-medium">Legibility</Label>
          <span className="text-xs text-muted-foreground font-mono" role="status" aria-live="polite">{currentFontSize}%</span>
        </div>

        {/* Font Size Slider Row */}
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" onClick={() => setFontProfile(baseLang, { fontSize: Math.max(50, currentFontSize - 10) })} className="h-8 w-8 p-0 pointer-coarse:h-11 pointer-coarse:w-11 aria-disabled:opacity-40 aria-disabled:cursor-not-allowed" aria-label="Decrease font size" aria-disabled={currentFontSize <= 50}>
            <span className="text-xs font-medium">A</span>
          </Button>
          <Slider
            value={[currentFontSize]}
            min={50}
            max={200}
            step={10}
            onValueChange={([val]) => setFontProfile(baseLang, { fontSize: val })}
            className="flex-1"
            aria-label="Font size percentage"
            aria-valuetext={`${currentFontSize}%`}
          />
          <Button variant="ghost" size="sm" onClick={() => setFontProfile(baseLang, { fontSize: Math.min(200, currentFontSize + 10) })} className="h-8 w-8 p-0 pointer-coarse:h-11 pointer-coarse:w-11 aria-disabled:opacity-40 aria-disabled:cursor-not-allowed" aria-label="Increase font size" aria-disabled={currentFontSize >= 200}>
            <span className="text-xl font-medium">A</span>
          </Button>
        </div>

        {/* Font Family Select */}
        <Select value={fontFamily} onValueChange={setFontFamily}>
          <SelectTrigger className="w-full" aria-label="Select Font Family">
            <SelectValue placeholder="Font Family" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="serif">Serif</SelectItem>
            <SelectItem value="sans-serif">Sans-Serif</SelectItem>
            <SelectItem value="monospace">Monospace</SelectItem>
          </SelectContent>
        </Select>

        {/* Force Theme Switch */}
        <div className="flex items-center justify-between">
          <div className="min-w-0 pr-3">
            <Label htmlFor="force-font-switch" className="text-sm font-normal">Force Theme</Label>
            <p id="force-font-description" className="mt-1 text-xs text-muted-foreground">
              Use your font, line height and colors even when the book sets its own.
            </p>
          </div>
          <Switch
            id="force-font-switch"
            aria-describedby="force-font-description"
            checked={shouldForceFont}
            onCheckedChange={setShouldForceFont}
          />
        </div>
      </div>

      {/* 3. The "Format" Row (Layout) */}
      <div className="space-y-4">
        <Label className="block text-sm font-medium">Layout</Label>
        <Tabs value={readerViewMode} onValueChange={(val) => setReaderViewMode(val as 'paginated' | 'scrolled')} className="w-full">
          <TabsList className="grid w-full grid-cols-2 pointer-coarse:h-12" aria-label="Layout mode">
            <TabsTrigger value="paginated" className="pointer-coarse:h-10">Paginated</TabsTrigger>
            <TabsTrigger value="scrolled" className="pointer-coarse:h-10">Scrolled</TabsTrigger>
          </TabsList>
          {/* Empty panels: without them each tab's aria-controls points nowhere.
              Not a Tab stop, there is nothing in them to reach. */}
          <TabsContent value="paginated" className="mt-0" tabIndex={-1} />
          <TabsContent value="scrolled" className="mt-0" tabIndex={-1} />
        </Tabs>

        <div className="flex items-center justify-between pt-1">
          <span className="text-sm text-muted-foreground">Line Height</span>
          <div className="flex items-center gap-3 bg-secondary/50 rounded-md p-1">
            <Button variant="ghost" size="icon" className="h-6 w-6 pointer-coarse:h-11 pointer-coarse:w-11 aria-disabled:opacity-40 aria-disabled:cursor-not-allowed" onClick={() => setFontProfile(baseLang, { lineHeight: Math.max(1, parseFloat((currentLineHeight - 0.1).toFixed(1))) })} aria-label="Decrease line height" aria-disabled={currentLineHeight <= 1}>
              <Minus className="h-3 w-3" />
            </Button>
            <span className="w-8 text-center text-sm font-medium tabular-nums" role="status" aria-live="polite">{currentLineHeight.toFixed(1)}</span>
            <Button variant="ghost" size="icon" className="h-6 w-6 pointer-coarse:h-11 pointer-coarse:w-11 aria-disabled:opacity-40 aria-disabled:cursor-not-allowed" onClick={() => setFontProfile(baseLang, { lineHeight: Math.min(3, parseFloat((currentLineHeight + 0.1).toFixed(1))) })} aria-label="Increase line height" aria-disabled={currentLineHeight >= 3}>
              <Plus className="h-3 w-3" />
            </Button>
          </div>
        </div>
      </div>
    </PopoverContent>
  );
}
