/**
 * VocabTriageCard — the vocab-triage pill variant + character tiles.
 *
 * Dictionary data comes from the async DictionaryService (IDB-backed):
 * the import is triggered HERE, on triage open, not on every selection
 * containing a CJK character. Entries and compound hits load in one
 * batched pass per selection; tiles render immediately (pinyin fills in
 * when the lookup lands).
 *
 * Lives under src/components (not domains/chinese/ui): it reads/writes the
 * vocabulary + readerUI stores, which domains-no-store forbids inside
 * domains/.
 */
import React, { useState, useEffect, useId, useMemo, useRef } from 'react';
import { useShortcut } from '@app/shortcuts/useShortcut';
import { useReaderUIStore } from '@store/useReaderUIStore';
import { useVocabularyStore } from '@store/useVocabularyStore';
import {
  getDictionaryService,
  type DictionaryProgress,
} from '@domains/chinese/dictionary/DictionaryService';
import type { CompoundHit } from '@domains/chinese/dictionary/compoundLookup';
import { canonicalizeChar, canonicalKnownChars } from '@domains/chinese/vocabulary/canonicalize';
import { HAN_RE } from '@domains/chinese';
import { chineseLang, readingInCompound } from './tileReading';
import { GraduationCap, X, Check } from 'lucide-react';
import { Button } from '../ui/Button';
import { cn } from '@lib/utils';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/Popover';
import { createLogger } from '@lib/logger';

const logger = createLogger('VocabTriageCard');

interface TileData {
  /** The one reading on the tile face: in context when a compound settles it. */
  reading: string;
  /** Every standalone reading, for the details popover. */
  pinyin: string;
  definition: string;
  compound: CompoundHit | null;
}

/**
 * Interactive individual character tile. Memoized: a selection can hold
 * hundreds of characters, and each toggle changes the known state of one.
 */
const VocabTile = React.memo<{
  char: string;
  reading: string;
  pinyin: string;
  definition: string;
  compound: CompoundHit | null;
  /** Shown in place of a definition when the lookup found none. */
  emptyText: string;
  isKnown: boolean;
  lang: string;
  onToggle: (char: string) => void;
}>(({ char, reading, pinyin, definition, compound, emptyText, isKnown, lang, onToggle }) => {
  // 'hover' closes again when the mouse leaves; 'pinned' (tap, click, Enter)
  // stays until dismissed and takes focus like any other popover.
  const [meaning, setMeaning] = useState<'closed' | 'hover' | 'pinned'>('closed');
  const pinnedRef = useRef(false);
  const tileRef = useRef<HTMLDivElement>(null);

  return (
    <Popover open={meaning !== 'closed'} onOpenChange={(open) => { if (!open) setMeaning('closed'); }}>
      <div
        ref={tileRef}
        className="relative"
        // Touch also fires enter events just before its click, which would
        // open the meaning on every tap — only a real mouse can hover.
        onPointerEnter={(e) => {
          if (e.pointerType !== 'mouse' || meaning !== 'closed' || !(pinyin || definition)) return;
          pinnedRef.current = false;
          setMeaning('hover');
        }}
        onPointerLeave={() => setMeaning((m) => (m === 'hover' ? 'closed' : m))}
      >
        {/* Main Tile */}
        <button
          type="button"
          onClick={() => onToggle(char)}
          className={cn(
            "relative flex flex-col items-center justify-center w-12 h-14 rounded-xl border transition-all duration-200 select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            isKnown
              ? "bg-primary/10 border-primary text-primary font-medium shadow-sm hover:bg-primary/15"
              : "bg-card border-border text-foreground hover:bg-accent hover:border-accent-foreground/30"
          )}
          style={{ touchAction: 'manipulation' }}
          aria-pressed={isKnown}
        >
          <span className="text-[10px] text-muted-foreground leading-none h-3 select-none font-pinyin">
            {reading}
          </span>
          <span className="text-lg font-semibold leading-none mt-1 select-none">
            {char}
          </span>
          {isKnown && (
            <span className="absolute -bottom-1 -right-1 w-3.5 h-3.5 rounded-full bg-primary flex items-center justify-center text-primary-foreground shadow-sm">
              <Check size={8} strokeWidth={3} aria-hidden="true" />
            </span>
          )}
        </button>

        {/* The corner badge is small; its ::before widens the touch target. */}
        <PopoverTrigger
          type="button"
          lang="en"
          onClick={(e) => {
            // Replaces the trigger's own open/close toggle, which would close
            // a meaning that hovering has already opened.
            e.preventDefault();
            pinnedRef.current = true;
            setMeaning((m) => (m === 'pinned' ? 'closed' : 'pinned'));
          }}
          className="absolute -top-1 -right-1 w-5 h-5 rounded-full bg-muted border border-border flex items-center justify-center text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground shadow-sm transition-colors before:content-[''] before:absolute before:-inset-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          title="Show meaning"
          aria-label={`Show meaning of ${char}`}
        >
          i
        </PopoverTrigger>
      </div>
      <PopoverContent
        side="top"
        align="center"
        sideOffset={8}
        aria-label={`Meaning of ${char}`}
        onOpenAutoFocus={(e) => { if (!pinnedRef.current) e.preventDefault(); }}
        onCloseAutoFocus={(e) => { if (!pinnedRef.current) e.preventDefault(); }}
        onInteractOutside={(e) => {
          // Marking the character as known keeps its meaning on screen.
          if (tileRef.current?.contains(e.target as Node)) e.preventDefault();
        }}
        className="w-56 max-h-[min(18rem,var(--radix-popover-content-available-height))] overflow-y-auto bg-popover text-popover-foreground border border-border text-xs rounded-lg p-2.5 shadow-xl pointer-events-auto leading-relaxed z-[100]"
        style={{ textShadow: 'none' }}
      >
        <div className="font-semibold border-b border-border/40 pb-1 mb-1.5 flex items-center justify-between">
          {/* The popover is portalled out of the card's `lang` subtree. */}
          <span lang={lang} className="text-base">{char}</span>
          {pinyin && <span className="text-muted-foreground font-normal">[{pinyin}]</span>}
        </div>
        <p className="text-muted-foreground break-words mb-1.5">{definition || emptyText}</p>
        {compound && (
          <div className="border-t border-border/40 pt-1.5 mt-1.5">
            <span className="font-semibold text-primary">In selection: </span>
            <span lang={lang} className="font-semibold">{compound.word}</span> <span className="text-muted-foreground">[{compound.pinyin}]</span>
            <p className="text-muted-foreground mt-0.5 break-words">{compound.definition}</p>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
});
VocabTile.displayName = 'VocabTile';

export const VocabTriageCard: React.FC<{ text: string }> = ({ text }) => {
  // Scoped selectors: re-render only when these slices change, not on
  // every vocabulary store change.
  const knownCharacters = useVocabularyStore(state => state.knownCharacters);
  const known = useMemo(() => canonicalKnownChars(knownCharacters), [knownCharacters]);
  const toggleKnownCharacter = useVocabularyStore(state => state.toggleKnownCharacter);
  // Kept with the text it was looked up for: tiles are matched by position,
  // so another selection must not borrow them while its own lookup runs.
  const [lookup, setLookup] = useState<{ text: string; tiles: Map<number, TileData> } | null>(null);
  const [progress, setProgress] = useState<DictionaryProgress | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const tiles = lookup?.text === text ? lookup.tiles : null;

  // Dictionary load is gated on TRIAGE OPEN (this mount): import on first
  // use, then one batched entry lookup + per-character compound resolution.
  useEffect(() => {
    let cancelled = false;
    const service = getDictionaryService();
    const unsubscribe = service.subscribe((next) => {
      if (!cancelled) setProgress(next);
    });

    (async () => {
      try {
        await service.ensureReady();
        const chars = Array.from(text);
        const hanIndices: number[] = [];
        for (let index = 0; index < chars.length; index++) {
          if (HAN_RE.test(chars[index])) hanIndices.push(index);
        }
        const hanChars = [...new Set(hanIndices.map((index) => chars[index]))];
        // TWO batched lookups for the whole selection — one for the standalone
        // entries, one for every compound window (no per-character IDB
        // transaction re-splitting the text).
        const entries = await service.getEntries(hanChars);
        const compounds = await service.getCompounds(text, hanIndices);
        const next = new Map<number, TileData>();
        for (const index of hanIndices) {
          const entry = entries.get(chars[index]);
          const compound = compounds.get(index) ?? null;
          next.set(index, {
            reading: (compound && readingInCompound(chars, index, compound))
              ?? (entry ? entry[0].split(' / ')[0] : ''),
            pinyin: entry ? entry[0] : '',
            definition: entry ? entry[1] : '',
            compound,
          });
        }
        if (!cancelled) {
          setLookup({ text, tiles: next });
          setFailed(false);
        }
      } catch (error) {
        // Covers a failed import and a failed lookup in a ready dictionary.
        if (!cancelled) setFailed(true);
        logger.warn('Dictionary unavailable for triage', error);
      }
    })();

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [text, attempt]);

  const titleId = useId();
  const importPercent = progress?.status === 'importing' && progress.total > 0
    ? Math.round((progress.imported / progress.total) * 100)
    : null;
  const emptyText = failed
    ? 'The dictionary could not be loaded.'
    : tiles
      ? 'No standalone definition'
      : 'Loading meaning…';

  const lang = chineseLang(text);

  const close = () => {
    useReaderUIStore.getState().dispatchCompass({ type: 'DISMISSED' });
  };

  // Outranks the reader's own Escape actions (closing a panel, stopping audio).
  useShortcut({
    id: 'vocab.close',
    key: 'Escape',
    scope: 'overlay',
    descriptionKey: 'shortcuts.vocab.close',
    handler: (event) => {
      // An open meaning popover has already used, and prevented, this press.
      if (!event.defaultPrevented) close();
    },
  });

  return (
    <div
      data-testid="compass-pill-vocab-triage"
      role="group"
      aria-labelledby={titleId}
      className="relative z-50 flex flex-col justify-between w-full max-w-md mx-auto transition-all duration-300 bg-background/95 backdrop-blur-md border border-border shadow-2xl rounded-2xl p-4 min-h-[160px]"
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-border/40 pb-2 mb-3">
        <div className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
          <GraduationCap size={16} className="text-primary" aria-hidden="true" />
          <span id={titleId}>Manage Pinyin annotations</span>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="w-11 h-11 -my-2 -mr-2 rounded-full hover:bg-muted"
          onClick={close}
          aria-label="Close"
        >
          <X size={16} aria-hidden="true" />
        </Button>
      </div>

      {/* Subtitle instructions */}
      <p className="text-xs text-muted-foreground mb-2">
        Tap the characters you know. Their Pinyin is hidden everywhere until you tap them again.
      </p>
      {/* Always mounted, one line high: the tiles below do not jump when the
          message goes, and screen readers hear it appear. */}
      <div className="flex flex-wrap items-center gap-x-2 mb-2 min-h-4 text-xs">
        <p role="status" className={failed ? 'text-destructive' : 'text-muted-foreground'}>
          {failed
            ? 'Couldn’t load meanings. You can still mark characters as known.'
            : !tiles && (progress?.status === 'importing' ? 'Preparing dictionary…' : 'Looking up characters…')}
        </p>
        {!failed && importPercent !== null && (
          <span aria-hidden="true" className="text-muted-foreground tabular-nums">{importPercent}%</span>
        )}
        {failed && (
          <Button
            variant="link"
            size="sm"
            className="h-8 px-0 text-xs"
            onClick={() => {
              setFailed(false);
              setAttempt((n) => n + 1);
            }}
          >
            Try again
          </Button>
        )}
      </div>

      {/* Body: Tactile Character Tiles — lang: the tiles render Chinese
          book text + dictionary entries (i18n ADR §3: content language for
          Han-unification glyph selection + SR voice choice) */}
      <div lang={lang} className="flex flex-wrap items-center gap-2 mb-4 justify-center max-h-[min(300px,40vh)] overflow-y-auto p-1.5 custom-scrollbar">
        {Array.from(text).map((char, index) => {
          if (!HAN_RE.test(char)) {
            return (
              <span
                key={`${char}-${index}`}
                className="text-muted-foreground/60 text-lg font-mono px-1 flex items-center justify-center min-w-[20px] h-14 select-none"
              >
                {char}
              </span>
            );
          }

          // isKnown compares the CANONICAL (simplified) form (CH-6 read
          // path, CRDT v7) — the tile shows known-state regardless of the
          // display script; the store action canonicalizes the write.
          const isKnown = known.has(canonicalizeChar(char));
          const tile = tiles?.get(index);

          return (
            <VocabTile
              key={`${char}-${index}`}
              char={char}
              reading={tile?.reading || ''}
              pinyin={tile?.pinyin || ''}
              definition={tile?.definition || ''}
              compound={tile?.compound ?? null}
              emptyText={emptyText}
              isKnown={isKnown}
              lang={lang}
              onToggle={toggleKnownCharacter}
            />
          );
        })}
      </div>

      {/* Footer */}
      <div className="flex justify-end pt-1">
        <Button
          size="sm"
          className="px-5 h-9 [@media(hover:none)]:h-11 rounded-full font-medium"
          onClick={close}
        >
          Done
        </Button>
      </div>
    </div>
  );
};
