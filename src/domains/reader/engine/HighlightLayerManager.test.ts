/**
 * HighlightLayerManager unit suite: per-layer bookkeeping, idempotent add,
 * layer isolation, the ONE orphan sweep (tts only), and the epub.js call
 * shapes (5-arg vs 6-arg).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Rendition } from 'epubjs';
import EpubAnnotations from 'epubjs/es/annotations';
import { HighlightLayerManager, type AnnotatingRendition } from './HighlightLayerManager';

const makePaneWithOrphans = (count: number) => {
  const pane = document.createElement('div');
  pane.innerHTML = Array.from({ length: count })
    .map(() => '<svg><g class="tts-highlight"></g></svg>')
    .join('');
  return pane;
};

type AddFn = AnnotatingRendition['annotations']['add'];
type RemoveFn = AnnotatingRendition['annotations']['remove'];

describe('HighlightLayerManager', () => {
  let add: ReturnType<typeof vi.fn<AddFn>>;
  let remove: ReturnType<typeof vi.fn<RemoveFn>>;
  let pane: HTMLElement;
  let rendition: AnnotatingRendition;
  let manager: HighlightLayerManager;

  beforeEach(() => {
    add = vi.fn<AddFn>();
    remove = vi.fn<RemoveFn>();
    pane = makePaneWithOrphans(0);
    rendition = {
      annotations: { add, remove },
      views: () => [{ pane: { element: pane } }],
    };
    manager = new HighlightLayerManager(rendition);
  });

  it('adds with the layer default class and the 5-arg form when the layer has no styles', () => {
    const onClick = () => {};
    manager.add('tts', 'cfi-1', { onClick });
    expect(add).toHaveBeenCalledWith('highlight', 'cfi-1', {}, onClick, 'tts-highlight');
    expect(manager.count('tts')).toBe(1);
  });

  it('adds with the registry styles (6-arg form) for the history layer, cb null passthrough', () => {
    manager.add('history', 'cfi-h', { onClick: null });
    expect(add).toHaveBeenCalledWith('highlight', 'cfi-h', {}, null, 'reading-history-highlight', {
      fill: 'gray',
      fillOpacity: '0.1',
      mixBlendMode: 'multiply',
    });
  });

  it('honors per-call className and styles (debug layer)', () => {
    manager.add('debug', 'cfi-d', {
      className: 'temp-table-highlight',
      onClick: null,
      styles: { fill: 'yellow' },
    });
    expect(add).toHaveBeenCalledWith('highlight', 'cfi-d', {}, null, 'temp-table-highlight', {
      fill: 'yellow',
    });
  });

  it('is idempotent per (layer, cfi)', () => {
    manager.add('annotation', 'cfi-a', { className: 'highlight-blue' });
    manager.add('annotation', 'cfi-a', { className: 'highlight-blue' });
    expect(add).toHaveBeenCalledTimes(1);
    expect(manager.count('annotation')).toBe(1);
  });

  it('isolates layers: the same cfi can live on two layers; removing one leaves the other tracked', () => {
    manager.add('annotation', 'cfi-x', {});
    manager.add('tts', 'cfi-x', {});
    expect(manager.count('annotation')).toBe(1);
    expect(manager.count('tts')).toBe(1);

    manager.remove('tts', 'cfi-x');
    expect(manager.count('tts')).toBe(0);
    expect(manager.count('annotation')).toBe(1);
    expect(manager.has('annotation', 'cfi-x')).toBe(true);
  });

  it('sweeps orphaned SVG nodes before adding — ONLY for sweep layers (tts)', () => {
    pane.innerHTML = '<svg><g class="tts-highlight"></g><g class="highlight-yellow"></g></svg>';

    manager.add('annotation', 'cfi-a', {});
    // annotation layer never sweeps
    expect(pane.querySelectorAll('g.tts-highlight').length).toBe(1);

    manager.add('tts', 'cfi-t', {});
    expect(pane.querySelectorAll('g.tts-highlight').length).toBe(0);
    // and it never touches other layers' nodes
    expect(pane.querySelectorAll('g.highlight-yellow').length).toBe(1);
  });

  it('sweeps after remove for sweep layers', () => {
    manager.add('tts', 'cfi-t', {});
    pane.innerHTML = '<svg><g class="tts-highlight"></g></svg>'; // orphan appears later
    manager.remove('tts', 'cfi-t');
    expect(remove).toHaveBeenCalledWith('cfi-t', 'highlight');
    expect(pane.querySelectorAll('g.tts-highlight').length).toBe(0);
  });

  it('clear(layer) removes every tracked cfi of that layer only', () => {
    manager.add('debug', 'cfi-1', { styles: {} });
    manager.add('debug', 'cfi-2', { styles: {} });
    manager.add('annotation', 'cfi-3', {});

    manager.clear('debug');
    expect(remove).toHaveBeenCalledWith('cfi-1', 'highlight');
    expect(remove).toHaveBeenCalledWith('cfi-2', 'highlight');
    expect(manager.count('debug')).toBe(0);
    expect(manager.count('annotation')).toBe(1);
  });

  it('logs-and-swallows epub.js add failures without tracking the cfi', () => {
    add.mockImplementation(() => {
      throw new Error('no view');
    });
    expect(() => manager.add('annotation', 'cfi-err', {})).not.toThrow();
    expect(manager.has('annotation', 'cfi-err')).toBe(false);
    expect(manager.count('annotation')).toBe(0);
  });

  it('logs-and-swallows epub.js remove failures but still drops the bookkeeping', () => {
    manager.add('annotation', 'cfi-a', {});
    remove.mockImplementation(() => {
      throw new Error('detached');
    });
    expect(() => manager.remove('annotation', 'cfi-a')).not.toThrow();
    expect(manager.has('annotation', 'cfi-a')).toBe(false);
  });

  it('tolerates renditions without views() (sweep is a no-op)', () => {
    const bare = new HighlightLayerManager({ annotations: { add, remove } });
    expect(() => bare.add('tts', 'cfi-t', {})).not.toThrow();
    expect(add).toHaveBeenCalled();
  });

  it('detach() drops bookkeeping without DOM/epub.js calls', () => {
    manager.add('annotation', 'cfi-a', {});
    manager.detach();
    expect(manager.count('annotation')).toBe(0);
    expect(remove).not.toHaveBeenCalled();
  });
});

// The REAL epub.js Annotations store over a stub rendition, for the
// regressions below. `mounted` is the manager's views; render() fires epub.js'
// render hook (Annotations.inject) the way a (re)display does, swallowing a
// throw the way epub.js' Hook.trigger does.
interface StubView {
  index: number;
  pane?: undefined; // no marks pane: the orphan sweep skips the view
  highlight(cfi: string): void;
  unhighlight(cfi: string): void;
}

const setup = () => {
  let mounted: StubView[] = [];
  const renderHooks: Array<(view: StubView) => void> = [];
  const drawn: string[] = [];
  const annotations = new EpubAnnotations({
    hooks: {
      render: { register: (hook: (view: StubView) => void) => renderHooks.push(hook) },
      unloaded: { register: () => {} },
    },
    views: () => mounted,
  } as unknown as Rendition);
  const makeView = (): StubView => ({
    index: 1, // the spine position every CFI below points into (/6/4)
    highlight: (cfi) => { drawn.push(cfi); },
    unhighlight: () => {},
  });
  return {
    manager: new HighlightLayerManager({ annotations: annotations as unknown as AnnotatingRendition['annotations'], views: () => mounted }),
    drawn,
    mount: () => { mounted = [makeView()]; },
    tearDown: () => { mounted = []; },
    render: () => {
      const view = makeView();
      mounted = [view];
      for (const hook of renderHooks) {
        try { hook(view); } catch { /* Hook.trigger logs and moves on */ }
      }
    },
  };
};

describe('regression: TTS highlight never draws after a remove with no views mounted (Android unlock)', () => {
  const BEFORE_SLEEP = 'epubcfi(/6/4!/4/2/1:0)';
  const ON_UNLOCK = 'epubcfi(/6/4!/4/8/1:0)';

  it('draws the highlight re-added on unlock when its section renders again', () => {
    const reader = setup();
    reader.mount();
    reader.manager.add('tts', BEFORE_SLEEP);

    // A resize tears the views down; with no frames while the page is
    // hidden, its re-display cannot mount new ones.
    reader.tearDown();
    reader.manager.remove('tts', BEFORE_SLEEP); // TTS advanced while hidden
    reader.manager.add('tts', ON_UNLOCK); // the unlock reconciliation

    reader.drawn.length = 0;
    reader.render(); // the queued re-display lands

    expect(reader.drawn).toEqual([ON_UNLOCK]);
  });
});

describe('regression: stopping TTS erased the reading-history highlight on the sentence it left', () => {
  // A pause records the spoken sentence as lastPlayedCfi and the history layer
  // draws it while the TTS highlight still sits on that same sentence. epub.js
  // keys both by `cfi + 'highlight'`, so without redrawSharers the stop's TTS
  // remove would delete the history mark too, while the history layer still
  // believed it was drawn
  // (surfaced by the E2E suite under parallel load).
  const SPOKEN = 'epubcfi(/6/4!/4/2/1:0)';

  it('keeps drawing the history mark after the TTS mark on the same range is removed', () => {
    const reader = setup();
    reader.mount();
    reader.manager.add('tts', SPOKEN); // the sentence being read
    reader.manager.add('history', SPOKEN, { onClick: null }); // the pause records it
    reader.manager.remove('tts', SPOKEN); // stop clears the TTS highlight

    reader.drawn.length = 0;
    reader.render(); // the section's next display (e.g. turning back to the page)

    expect(reader.drawn).toEqual([SPOKEN]);
    expect(reader.manager.count('history')).toBe(1);
    expect(reader.manager.count('tts')).toBe(0);
  });
});

describe('regression: highlights stayed where the words were before a typography change', () => {
  it('redraw() re-measures the pane of every view that has one', () => {
    const render = vi.fn();
    const manager = new HighlightLayerManager({
      annotations: { add: vi.fn(), remove: vi.fn() },
      views: () => [{ pane: { render } }, {}, { pane: { render } }],
    });
    manager.redraw();
    expect(render).toHaveBeenCalledTimes(2);
  });

  it('is harmless while no view is mounted, or while one is being torn down', () => {
    const annotations = { add: vi.fn(), remove: vi.fn() };
    expect(() => new HighlightLayerManager({ annotations, views: () => undefined }).redraw()).not.toThrow();
    const render = () => {
      throw new Error('detached');
    };
    expect(() => new HighlightLayerManager({ annotations, views: () => [{ pane: { render } }] }).redraw()).not.toThrow();
  });
});

describe('regression: every remove searched the highlights of the whole book', () => {
  it('looks only at the section the annotation belongs to', () => {
    const cfiIn = (section: number) => `epubcfi(/6/${(section + 1) * 2}!/4/2,/1:0,/1:9)`;
    const read = new Set<string>();
    const live: Record<string, { sectionIndex: number }> = {};
    const bySection = new Proxy<Record<string, string[]>>({}, {
      get: (target, key) => {
        read.add(String(key));
        return Reflect.get(target, key) as unknown;
      },
    });
    const manager = new HighlightLayerManager({
      annotations: {
        _annotations: live,
        _annotationsBySectionIndex: bySection,
        add: (_type, cfi) => {
          const key = encodeURI(cfi + 'highlight');
          const sectionIndex = Number(/\/6\/(\d+)/.exec(cfi)?.[1]) / 2 - 1;
          live[key] = { sectionIndex };
          bySection[sectionIndex] = [key];
        },
        // No views mounted: epub.js drops the annotation and leaves its key listed.
        remove: (cfi) => {
          delete live[encodeURI(cfi + 'highlight')];
        },
      },
    });
    for (let section = 0; section < 50; section++) manager.add('annotation', cfiIn(section));
    read.clear();

    manager.remove('annotation', cfiIn(7));

    expect([...read]).toEqual(['7']);
    expect(bySection[7]).toEqual([]);
    expect(bySection[8]).toHaveLength(1);
  });
});
