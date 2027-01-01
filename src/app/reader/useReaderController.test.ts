/**
 * useReaderController — contract gates over the controller's source.
 *
 * The controller stands up the whole reader stack (engine construction, the
 * session recorder, the worker-backed SearchSession, the GenAI embedding
 * indexer), so the invariants below are asserted the way the kernel-boundary
 * and worker-chunk checks assert theirs: against the tree, not a convention.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SRC = join(__dirname, '..', '..');
const CONTROLLER = readFileSync(join(SRC, 'app', 'reader', 'useReaderController.ts'), 'utf8');
const EPUB_READER = readFileSync(join(SRC, 'hooks', 'useEpubReader.ts'), 'utf8');
const BOOK_TYPES = readFileSync(join(SRC, 'types', 'book.ts'), 'utf8');

/** Every field `BookMetadata` (= Book & BookSource & BookState) carries. */
function bookMetadataFields(): Set<string> {
  const fields = new Set<string>();
  for (const name of ['Book', 'BookSource', 'BookState']) {
    const start = BOOK_TYPES.indexOf(`interface ${name} {`);
    expect(start, `interface ${name} is gone from types/book.ts`).toBeGreaterThan(-1);
    const end = BOOK_TYPES.indexOf('\n}', start);
    for (const m of BOOK_TYPES.slice(start, end).matchAll(/^ {2}(\w+)\??:/gm)) fields.add(m[1]);
  }
  return fields;
}

/**
 * The BookMetadata fields useEpubReader reads off the metadata it is HANDED.
 * `meta` and `next` are the options metadata; `metadata` and `prev` are the
 * state set from it — all four are the same object the controller passes in.
 */
function consumedMetadataFields(): Set<string> {
  const known = bookMetadataFields();
  const consumed = new Set<string>();
  const re = /(?:optionsRef\.current\.metadata|\bmetadata|\bmeta|\bnext|\bprev)\??\.([A-Za-z0-9_$]+)/g;
  for (const m of EPUB_READER.matchAll(re)) {
    if (known.has(m[1])) consumed.add(m[1]);
  }
  return consumed;
}

/** The keys the controller's narrowed `readerMetadata` memo actually writes. */
function narrowedMetadataKeys(): string[] {
  const start = CONTROLLER.indexOf('const readerMetadata = useMemo<BookMetadata | null>(');
  expect(start, 'the readerMetadata memo was renamed — update this gate').toBeGreaterThan(-1);
  const block = CONTROLLER.slice(start, CONTROLLER.indexOf('\n  );', start));
  return [...block.matchAll(/^\s+(\w+):/gm)].map((m) => m[1]);
}

/**
 * perf: the controller hands useEpubReader a NARROWED projection instead of
 * the live `useBook` join, whose identity moves on every progress write. The
 * narrowing is a hand-written object literal over hoisted primitives, and
 * every field useEpubReader consumes is OPTIONAL on BookMetadata — so the
 * narrowed object type-checks with any of them missing and a dropped field is
 * silent. `currentCfi` was dropped: useEpubReader uses it as the last-resort
 * start location (`optionsRef.current.initialLocation || meta?.currentCfi`),
 * which the app only ever reached because the controller also passes
 * `getInitialLocation` — remove that and the resume would land at page one.
 */
describe('regression: the narrowed reader metadata carries every field the engine consumes', () => {
  it('carries currentCfi — useEpubReader’s last-resort start location', () => {
    expect(EPUB_READER).toContain('meta?.currentCfi');
    expect(narrowedMetadataKeys()).toContain('currentCfi');
  });

  it('carries every BookMetadata field useEpubReader reads off the metadata it is handed', () => {
    const provided = new Set(narrowedMetadataKeys());
    const dropped = [...consumedMetadataFields()].filter((field) => !provided.has(field)).sort();

    expect(
      dropped,
      'useEpubReader reads these off the metadata it is handed, but the controller’s ' +
        'readerMetadata memo does not list them — they reach the engine as undefined',
    ).toEqual([]);
  });
});

/**
 * The recorder-lifecycle effect, sliced out of the controller source: from
 * the recorder's construction to the effect's dependency array.
 */
function recorderLifecycleEffect(): string {
  const start = CONTROLLER.indexOf('const recorder = new ReadingSessionRecorder({');
  expect(start, 'the recorder lifecycle effect was restructured — update this gate').toBeGreaterThan(
    -1,
  );
  const end = CONTROLLER.indexOf('}, [bookId, coldOpenGuard]);', start);
  expect(end, 'the recorder effect’s dependency array moved — update this gate').toBeGreaterThan(-1);
  return CONTROLLER.slice(start, end);
}

/** The source of the `{` … `}` (or `… ;`) that follows `at`. */
function bodyAt(source: string, at: number): string {
  if (source[at] !== '{') return source.slice(at, source.indexOf(';', at));
  let depth = 0;
  for (let i = at; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(at, i + 1);
  }
  throw new Error('unbalanced handler body');
}

/** Every zero-arg arrow const declared in `block`, by name. */
function arrowConsts(block: string): Map<string, string> {
  const bodies = new Map<string, string>();
  for (const m of block.matchAll(/const (\w+)\s*=\s*\(\)\s*=>\s*/g)) {
    bodies.set(m[1], bodyAt(block, m.index + m[0].length));
  }
  return bodies;
}

/** One handler's body with its local zero-arg callees substituted in place. */
function inlinedHandler(name: string, bodies: Map<string, string>, depth = 0): string {
  const body = bodies.get(name);
  expect(body, `handler ${name} is not declared in the recorder effect`).toBeDefined();
  if (depth >= 4) return body!;
  return body!.replace(/\b(\w+)\(\)/g, (whole, callee: string) =>
    callee !== name && bodies.has(callee) ? inlinedHandler(callee, bodies, depth + 1) : whole,
  );
}

/**
 * durability regression: the recorder merges up to five seconds of
 * relocations into ONE CRDT write, so between windows the user's place exists
 * only in memory and these two events are what make it durable.
 * `recorder.flushPending()` alone does NOT make it durable: it writes the
 * merged commit into the CRDT store, which hands the bytes to y-idb, which
 * holds them for `writeDebounceMs` (200ms, src/store/yjs-provider.ts). y-idb's
 * own unload drain does not cover that write — the binding is constructed
 * during boot, so its listener is registered first and fires BEFORE this
 * handler, snapshotting a queue the merged commit has not been added to yet.
 * A background kill inside that 200ms therefore loses the whole window, which
 * the un-coalesced write-through path could not lose. The handler must end on
 * disk: flushPending() first, then flushYjsPersistence().
 */
describe('regression: backgrounding drains the recorder window all the way to disk', () => {
  it('imports the persistence drain from the store provider', () => {
    expect(CONTROLLER).toMatch(
      /import \{[^}]*\bflushYjsPersistence\b[^}]*\} from '@store\/yjs-provider';/,
    );
  });

  it('flushes the recorder AND then the y-idb queue on every signal that the page may go', () => {
    const effect = recorderLifecycleEffect();
    const bodies = arrowConsts(effect);
    const registered = new Map(
      [
        ...effect.matchAll(
          /(?:document|window)\.addEventListener\(\s*'(visibilitychange|pagehide|beforeunload)'\s*,\s*(\w+)\s*(?:,\s*true\s*)?\)/g,
        ),
      ].map((m) => [m[1], m[2]] as const),
    );

    expect([...registered.keys()].sort()).toEqual([
      'beforeunload',
      'pagehide',
      'visibilitychange',
    ]);

    // y-idb writes its queue in its own beforeunload listener, registered at
    // boot: only a capturing one gets the page turn into that write.
    expect(effect).toMatch(/addEventListener\('beforeunload', \w+, true\)/);
    expect(effect).toMatch(/removeEventListener\('beforeunload', \w+, true\)/);

    for (const [event, handler] of registered) {
      const body = inlinedHandler(handler, bodies);
      const recorderFlush = body.indexOf('recorder.flushPending()');
      const persistenceFlush = body.indexOf('flushYjsPersistence(');

      expect(recorderFlush, `${event} handler never issues the recorder's window`).toBeGreaterThan(
        -1,
      );
      expect(
        persistenceFlush,
        `${event} handler leaves the merged commit behind y-idb's 200ms write debounce — ` +
          'it must force the queue to disk with flushYjsPersistence()',
      ).toBeGreaterThan(-1);
      expect(
        recorderFlush,
        `${event} handler drains y-idb before the recorder window is even written`,
      ).toBeLessThan(persistenceFlush);
    }
  });
});

/**
 * A TOC entry whose href epub.js could not resolve made `jumpTo` reject
 * inside a `.catch` that only logged — the click silently did nothing. The
 * engine resolves such hrefs, and anything still unresolvable is told to the
 * reader.
 */
describe('regression: a failed jump is surfaced to the reader, not only logged', () => {
  it('toasts from the jumpTo display() rejection handler', () => {
    const start = CONTROLLER.indexOf('jumpTo: (cfi) => {');
    expect(start, 'commands.jumpTo was renamed — update this gate').toBeGreaterThan(-1);
    const block = CONTROLLER.slice(start, CONTROLLER.indexOf('jumpToEnd: (cfi) => {', start));
    const handler = block.slice(block.indexOf('.catch((e) => {'));
    expect(handler).toContain("logger.error('Failed to jump to location', e)");
    expect(handler).toMatch(/showToast\([^)]*'error'\)/);
  });
});

describe('regression: missing-file redirect and empty-queue Play from here feedback', () => {
  it('redirects Book file not found errors to / with restoreBookId state instead of stranding the user', () => {
    expect(CONTROLLER).toContain("hookError === 'Book file not found'");
    expect(CONTROLLER).toContain("navigate('/', { replace: true, state: { restoreBookId: bookId } })");
  });

  it('informs the reader when handlePlayFromSelection runs before the chapter TTS queue is ready', () => {
    const start = CONTROLLER.indexOf('const handlePlayFromSelection = useCallback(');
    expect(start, 'handlePlayFromSelection was renamed — update this gate').toBeGreaterThan(-1);
    const block = CONTROLLER.slice(start, CONTROLLER.indexOf('const commands = useMemo<ReaderCommands>(', start));
    expect(block).toContain('!queue || queue.length === 0');
    expect(block).toContain("'Preparing audio for this chapter — try again in a moment.'");
  });
});

describe('regression: a consumed ?cfi= deep link does not pin the reader on reload', () => {
  it('drops the cfi param (replace, not push) once a relocation has been recorded', () => {
    const recorded = CONTROLLER.indexOf('if (recorded === false) return;');
    expect(recorded, 'onLocationChange was restructured — update this gate').toBeGreaterThan(-1);
    const afterRecord = CONTROLLER.slice(recorded, CONTROLLER.indexOf('setCurrentSection(title, sectionId, anchor);', recorded));
    expect(afterRecord).toContain('clearCfiDeepLinkRef.current()');

    const clear = CONTROLLER.slice(CONTROLLER.indexOf('clearCfiDeepLinkRef.current = () => {'));
    const body = clear.slice(0, clear.indexOf('};'));
    expect(body).toContain("next.delete('cfi')");
    expect(body).toMatch(/navigate\(\{ search: next\.toString\(\) \}, \{ replace: true \}\)/);
  });
});

describe('regression: Play from here works when audio is on another chapter', () => {
  it('loads the displayed chapter and jumps once its queue arrives, instead of doing nothing', () => {
    const start = CONTROLLER.indexOf('const handlePlayFromSelection = useCallback(');
    const block = CONTROLLER.slice(start, CONTROLLER.indexOf('const commands = useMemo<ReaderCommands>(', start));
    const fallback = block.slice(block.indexOf('if (bestIndex !== -1) {'));
    expect(fallback).toContain('useTTSPlaybackStore.subscribe(');
    expect(fallback).toContain('audio.loadSectionBySectionId(currentSectionId, false');
    // The displayed section comes from the reader, not the UI store the audio
    // engine also writes as it auto-advances.
    expect(fallback).toContain('currentEngine.resolveSection(shown.sectionHref)');
    expect(fallback).toContain('indexForSelection(state.queue)');
    // The wait is bounded: the subscription is always torn down.
    expect(fallback).toContain('setTimeout(stopWaiting, PLAY_FROM_HERE_QUEUE_WAIT_MS)');
  });
});

describe('regression: external links in a book open from the app', () => {
  it('recognizes http(s) links, including from a child of the anchor', async () => {
    const { externalLinkHref } = await import('./useReaderController');
    document.body.innerHTML =
      '<a id="ext" href="https://www.gutenberg.org/"><i id="inner">Gutenberg</i></a>' +
      '<a id="internal" href="chapter2.xhtml#x">next</a><p id="plain">text</p>';
    expect(externalLinkHref(document.getElementById('inner'))).toBe('https://www.gutenberg.org/');
    expect(externalLinkHref(document.getElementById('ext'))).toBe('https://www.gutenberg.org/');
    expect(externalLinkHref(document.getElementById('internal'))).toBeNull();
    expect(externalLinkHref(document.getElementById('plain'))).toBeNull();
    expect(externalLinkHref(null)).toBeNull();
  });

  it('is wired into the reader click handler before the tap-away dismissal', () => {
    const start = CONTROLLER.indexOf('onClick: (e: MouseEvent) => {');
    const block = CONTROLLER.slice(start, CONTROLLER.indexOf('onError:', start));
    expect(block).toContain("window.open(externalHref, '_blank', 'noopener,noreferrer')");
    expect(block.indexOf('window.open(')).toBeLessThan(block.indexOf('OUTSIDE_TAP'));
  });
});

describe('regression: a zh_TW or zho book reads at the Chinese font profile', () => {
  it('looks both dimensions up by the normalized base language', () => {
    const lookups = [...CONTROLLER.matchAll(/(?:fontSize|lineHeight): \(fontProfiles\[(.+?)\] \|\| \{\}\)/g)].map((m) => m[1]);
    expect(lookups).toEqual(['getBookBaseLanguage(bookLanguage)', 'getBookBaseLanguage(bookLanguage)']);
  });
});

describe('regression: selecting text in a book with printed pinyin', () => {
  it('reads both the selection and its refinement without the ruby', () => {
    expect(CONTROLLER).toContain('textWithoutRuby(range, range.toString())');
    expect(CONTROLLER).toContain('textWithoutRuby(range, selection.toString())');
  });
});

describe('regression: a search deep link keeps the chapter path as the spine writes it', () => {
  it('does not decode the location parameter a second time', () => {
    expect(CONTROLLER).not.toContain('decodeURIComponent(locationOverride)');
    const href = 'Text/%E7%AC%AC50%25.xhtml';
    const params = new URLSearchParams(`?location=${encodeURIComponent(href)}`);
    expect(params.get('location')).toBe(href);
  });
});

describe('regression: a ?cfi= deep link into an element whose id holds a percent sign', () => {
  it('does not decode the cfi parameter a second time', () => {
    // The writers encode once (LibraryView, GlobalNotesView) and URLSearchParams
    // decodes once. A second decode threw URIError during render for this CFI.
    expect(CONTROLLER).not.toContain('decodeURIComponent(cfiOverride)');
    const cfi = 'epubcfi(/6/4[ch1]!/4/2[50%]/1:3)';
    const params = new URLSearchParams(`?cfi=${encodeURIComponent(cfi)}`);
    expect(params.get('cfi')).toBe(cfi);
    expect(() => decodeURIComponent(cfi)).toThrow(URIError);
  });
});
