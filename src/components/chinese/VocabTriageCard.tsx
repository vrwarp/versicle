/**
 * VocabTriageCard — the vocab-triage pill variant + character tiles.
 *
 * Dictionary data comes from the async DictionaryService (IDB-backed):
 * the import is triggered HERE, on triage open, not on every selection
 * containing a CJK character. Entries and compound hits load in one
 * batched pass per selection; tiles render immediately.
 *
 * The reading ON a tile is not the dictionary's: it comes from the engine that
 * annotates the page (getPinyin), so the tile shows the reading the character
 * has in the selected text (还 hái, not the surname Huán that CC-CEDICT lists
 * first), and it is there even when the dictionary is not. The dictionary
 * supplies the details: every reading, the meaning, the compound.
 *
 * Lives under src/components (not domains/chinese/ui): it reads/writes the
 * vocabulary + readerUI stores, which domains-no-store forbids inside
 * domains/.
 */
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useReaderUIStore } from '@store/useReaderUIStore';
import { useVocabularyStore } from '@store/useVocabularyStore';
import {
  getDictionaryService,
  type DictionaryStatus,
} from '@domains/chinese/dictionary/DictionaryService';
import type { CompoundHit } from '@domains/chinese/dictionary/compoundLookup';
import { definitionToToneMarks, toToneMarks } from '@domains/chinese/dictionary/toneMarks';
import { canonicalizeChar } from '@domains/chinese/vocabulary/canonicalize';
import { HAN_RE, ensurePinyin, getPinyin } from '@domains/chinese';
import { GraduationCap, X, Check } from 'lucide-react';
import { Button } from '../ui/Button';
import { cn } from '@lib/utils';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/Popover';
import { createLogger } from '@lib/logger';

const logger = createLogger('VocabTriageCard');

interface TileDetails {
  /** Every reading the dictionary has, "zhōng / zhòng". */
  readings: string;
  definition: string;
  compound: CompoundHit | null;
}

/**
 * Interactive individual character tile. Memoized: a selection can hold
 * hundreds of characters, and each toggle changes the known state of one.
 */
const VocabTile = React.memo<{
  char: string;
  pinyin: string;
  /** Null until (or unless) the dictionary has answered. */
  details: TileDetails | null;
  isKnown: boolean;
  onToggle: (char: string) => void;
}>(({ char, pinyin, details, isKnown, onToggle }) => {
  const [showDetails, setShowDetails] = useState(false);
  const tileRef = useRef<HTMLDivElement>(null);
  // A meaning shown because the mouse passed over is a tooltip: it must not
  // take keyboard focus, and it goes when the mouse does. One opened with the
  // details button stays until it is dismissed.
  const openedByHover = useRef(false);
  const keepFocusOnHover = (event: Event) => {
    if (openedByHover.current) event.preventDefault();
  };

  return (
    <Popover
      open={showDetails && details !== null}
      onOpenChange={(open) => {
        openedByHover.current = false;
        setShowDetails(open);
      }}
    >
      <div
        ref={tileRef}
        className="relative flex flex-col items-center"
        onPointerEnter={(e) => {
          if (e.pointerType !== 'mouse' || showDetails) return;
          openedByHover.current = true;
          setShowDetails(true);
        }}
        onPointerLeave={() => {
          if (openedByHover.current) setShowDetails(false);
        }}
      >
        {/* Main Tile */}
        <button
          onClick={() => onToggle(char)}
          className={cn(
            "relative flex flex-col items-center justify-center w-12 h-14 rounded-xl border transition-all duration-200 select-none",
            isKnown
              ? "bg-primary/10 border-primary text-primary font-medium shadow-sm hover:bg-primary/15"
              : "bg-card border-border text-foreground hover:bg-accent hover:border-accent-foreground/30"
          )}
          style={{ touchAction: 'manipulation' }}
          aria-pressed={isKnown}
        >
          <span className="text-[10px] text-muted-foreground/80 leading-none h-3 select-none font-pinyin">
            {pinyin}
          </span>
          <span className="text-lg font-semibold leading-none mt-1 select-none">
            {char}
          </span>

          {isKnown && (
            <div className="absolute -bottom-1 -right-1 w-3.5 h-3.5 rounded-full bg-primary flex items-center justify-center text-primary-foreground shadow-sm">
              <Check size={8} strokeWidth={3} />
            </div>
          )}
        </button>

        {/* Small [i] for touch and keyboard. A sibling of the tile, not a
            button inside a button. The ::after widens the 16px dot to 24px. */}
        {details && (
          <PopoverTrigger asChild>
            <button
              onClick={(e) => {
                if (!openedByHover.current) return;
                // Already showing because the mouse is here: keep it open.
                e.preventDefault();
                openedByHover.current = false;
              }}
              className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-muted border border-border flex items-center justify-center text-[9px] text-muted-foreground hover:bg-accent hover:text-foreground shadow-sm transition-colors after:absolute after:-inset-1 after:content-['']"
              title="Show meaning"
              aria-label={`Show the meaning of ${char}`}
            >
              i
            </button>
          </PopoverTrigger>
        )}
      </div>
      <PopoverContent
        side="top"
        align="center"
        sideOffset={8}
        aria-label={`Meaning of ${char}`}
        data-testid="vocab-tile-details"
        className="w-48 bg-popover text-popover-foreground border border-border text-xs rounded-lg p-2.5 shadow-xl pointer-events-auto leading-relaxed z-[100]"
        style={{ textShadow: 'none' }}
        onOpenAutoFocus={keepFocusOnHover}
        onCloseAutoFocus={keepFocusOnHover}
        onInteractOutside={(e) => {
          // Marking the character known is not a dismissal of its meaning.
          if (tileRef.current?.contains(e.target as Node)) e.preventDefault();
        }}
      >
        <div className="font-semibold border-b border-border/40 pb-1 mb-1.5 flex items-center justify-between">
          <span className="text-sm">{char}</span>
          {(details?.readings || pinyin) && (
            <span className="text-muted-foreground font-normal">[{details?.readings || pinyin}]</span>
          )}
        </div>
        <p className="text-muted-foreground break-words mb-1.5">{details?.definition || 'No standalone definition'}</p>
        {details?.compound && (
          <div className="border-t border-border/40 pt-1.5 mt-1.5 text-[10px]">
            <span className="font-semibold text-primary">In selection: </span>
            <span className="font-semibold">{details.compound.word}</span> <span className="text-muted-foreground">[{details.compound.pinyin}]</span>
            <p className="text-muted-foreground mt-0.5 break-words">{details.compound.definition}</p>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
});
VocabTile.displayName = 'VocabTile';

/** A compound hit with its readings written with tone marks. */
function displayCompound(hit: CompoundHit | null | undefined): CompoundHit | null {
  if (!hit) return null;
  return {
    word: hit.word,
    pinyin: toToneMarks(hit.pinyin),
    definition: definitionToToneMarks(hit.definition),
  };
}

export const VocabTriageCard: React.FC<{ text: string }> = ({ text }) => {
  // Scoped selectors: re-render only when these slices change, not on
  // every vocabulary store change.
  const knownCharacters = useVocabularyStore(state => state.knownCharacters);
  const toggleKnownCharacter = useVocabularyStore(state => state.toggleKnownCharacter);
  const chars = useMemo(() => Array.from(text), [text]);
  const [readings, setReadings] = useState<string[]>([]);
  const [tiles, setTiles] = useState<Map<number, TileDetails>>(new Map());
  const [dictStatus, setDictStatus] = useState<DictionaryStatus>('empty');
  // Bumped by "Try again": re-runs the import after a failed download.
  const [attempt, setAttempt] = useState(0);

  // The tile readings, from the simplified form like the overlay's.
  useEffect(() => {
    let cancelled = false;
    ensurePinyin().then(
      () => {
        if (!cancelled) setReadings(getPinyin(chars.map(canonicalizeChar).join('')));
      },
      (error) => logger.warn('Pinyin unavailable for triage', error),
    );
    return () => {
      cancelled = true;
    };
  }, [chars]);

  // Dictionary load is gated on TRIAGE OPEN (this mount): import on first
  // use, then one batched entry lookup + per-character compound resolution.
  useEffect(() => {
    let cancelled = false;
    const service = getDictionaryService();
    const unsubscribe = service.subscribe((progress) => {
      if (!cancelled) setDictStatus(progress.status);
    });

    (async () => {
      try {
        await service.ensureReady();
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
        const next = new Map<number, TileDetails>();
        for (const index of hanIndices) {
          const entry = entries.get(chars[index]);
          next.set(index, {
            readings: entry ? toToneMarks(entry[0]) : '',
            definition: entry ? definitionToToneMarks(entry[1]) : '',
            compound: displayCompound(compounds.get(index)),
          });
        }
        if (!cancelled) setTiles(next);
      } catch (error) {
        // Status surface already flipped to 'error' (CH-13: never silent).
        logger.warn('Dictionary unavailable for triage', error);
      }
    })();

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [text, chars, attempt]);

  const close = () => {
    useReaderUIStore.getState().dispatchCompass({ type: 'DISMISSED' });
  };

  return (
    <div
      data-testid="compass-pill-vocab-triage"
      className="relative z-50 flex flex-col justify-between w-full max-w-md mx-auto transition-all duration-300 bg-background/95 backdrop-blur-md border border-border shadow-2xl rounded-2xl p-4 min-h-[160px]"
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-border/40 pb-2 mb-3">
        <div className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
          <GraduationCap size={16} className="text-primary animate-pulse" />
          <span>Manage Pinyin annotations</span>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="w-6 h-6 rounded-full hover:bg-muted"
          onClick={close}
          aria-label="Close"
        >
          <X size={14} />
        </Button>
      </div>

      {/* Subtitle instructions */}
      <p className="text-xs text-muted-foreground mb-3">
        Tap characters to toggle Pinyin. Pinyin will be hidden for checked words.
      </p>
      {dictStatus === 'importing' && (
        <p className="text-[10px] text-muted-foreground mb-2" role="status">
          Preparing dictionary…
        </p>
      )}
      {dictStatus === 'error' && (
        <div className="flex items-center justify-between gap-2 mb-2">
          <p className="text-[10px] text-destructive" role="status">
            Dictionary unavailable — definitions are hidden, toggling still works.
          </p>
          <Button
            variant="outline"
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={() => setAttempt((n) => n + 1)}
          >
            Try again
          </Button>
        </div>
      )}

      {/* Body: Tactile Character Tiles — lang: the tiles render Chinese
          book text + dictionary entries (i18n ADR §3: content language for
          Han-unification glyph selection + SR voice choice) */}
      <div lang="zh" className="flex flex-wrap items-center gap-2 mb-4 justify-center max-h-[300px] overflow-y-auto p-1 custom-scrollbar">
        {chars.map((char, index) => {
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
          const isKnown = !!knownCharacters[canonicalizeChar(char)];
          const details = tiles.get(index) ?? null;
          // The engine answers a character it cannot read with the character
          // itself; then the dictionary's first reading is the best there is.
          const reading = readings[index];
          const pinyin =
            reading && !HAN_RE.test(reading) ? reading : (details?.readings.split(' / ')[0] ?? '');

          return (
            <VocabTile
              key={`${char}-${index}`}
              char={char}
              pinyin={pinyin}
              details={details}
              isKnown={isKnown}
              onToggle={toggleKnownCharacter}
            />
          );
        })}
      </div>

      {/* Footer */}
      <div className="flex justify-end pt-1">
        <Button
          size="sm"
          className="px-4 py-1.5 h-8 text-xs rounded-full font-medium"
          onClick={close}
        >
          Done
        </Button>
      </div>
    </div>
  );
};
