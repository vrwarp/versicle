/**
 * HighlightLayerManager — the ONLY caller of epub.js `annotations.add/remove`.
 *
 * Per-layer `Map<cfi, …>` bookkeeping with idempotent add; the orphaned-SVG
 * DOM sweep is implemented ONCE here, for layers marked `sweepOrphans`
 * (only 'tts' today). The epub.js call shapes are 5-arg when there is no
 * styles object and 6-arg otherwise.
 *
 * Exposed as `engine.highlights` (constructed around the rendition);
 * `count(layer)` feeds the `__versicleTest.reader.highlightCount` E2E handle.
 */
import { createLogger } from '@lib/logger';
import {
  HIGHLIGHT_LAYERS,
  type HighlightLayerId,
} from './highlightStyles';

const logger = createLogger('HighlightLayerManager');

/**
 * Structural slice of the epub.js Rendition the manager drives — the narrow
 * contract it owns (including the undeclared `_annotations*` internals), so
 * the fake engine can supply a stand-in rendition.
 */
export interface AnnotatingRendition {
  annotations: {
    add(
      type: 'highlight',
      cfiRange: string,
      data: object,
      cb: ((e: Event) => void) | null | undefined,
      className: string,
      styles?: Record<string, string>,
    ): void;
    remove(cfiRange: string, type: 'highlight'): void;
    /** epub.js internal store, keyed by `encodeURI(cfiRange + type)`. */
    _annotations?: Record<string, unknown>;
    /** epub.js internal per-section index of those keys (see pruneDanglingIndex). */
    _annotationsBySectionIndex?: Record<string, string[]>;
  };
  views?: () => Array<{ pane?: { element?: Element; render?: () => void } }> | undefined;
}

export interface AddHighlightOptions {
  /** epub.js class; defaults to the layer's registry class. */
  className?: string;
  /**
   * SVG attribute payload for epub.js (6-arg call form). Omitted → the
   * layer's registry default; explicitly `undefined` default → 5-arg form.
   */
  styles?: Record<string, string>;
  /**
   * Click handler attached to the SVG group. `null` is passed through to
   * epub.js verbatim (some call sites pass an explicit null cb).
   */
  onClick?: ((e: Event) => void) | null;
  /** epub.js data bag (rarely used; defaults to {}). */
  data?: object;
}

interface HighlightHandle {
  className: string;
  /** What the layer drew with, so {@link HighlightLayerManager.redrawSharers} repeats it exactly. */
  opts: AddHighlightOptions;
}

export class HighlightLayerManager {
  private readonly layers = new Map<HighlightLayerId, Map<string, HighlightHandle>>();

  constructor(private readonly rendition: AnnotatingRendition) {}

  /**
   * Adds a highlight to a layer. Idempotent per (layer, cfi): re-adding an
   * existing range is a no-op. Sweep layers purge orphaned SVG nodes first.
   */
  add(layer: HighlightLayerId, cfi: string, opts: AddHighlightOptions = {}): void {
    const config = HIGHLIGHT_LAYERS[layer];
    const entries = this.layerMap(layer);
    if (entries.has(cfi)) return;

    if (config.sweepOrphans) {
      this.sweepOrphans(layer);
    }

    const className = opts.className ?? config.defaultClassName;
    const styles = 'styles' in opts ? opts.styles : config.defaultStyles;
    try {
      if (styles !== undefined) {
        this.rendition.annotations.add('highlight', cfi, opts.data ?? {}, opts.onClick, className, styles);
      } else {
        this.rendition.annotations.add('highlight', cfi, opts.data ?? {}, opts.onClick, className);
      }
      entries.set(cfi, { className, opts });
    } catch (e) {
      logger.warn(`Failed to add ${layer} highlight`, e);
    }
  }

  /** Removes a highlight from a layer (sweeping orphans for sweep layers). */
  remove(layer: HighlightLayerId, cfi: string): void {
    const config = HIGHLIGHT_LAYERS[layer];
    const entries = this.layerMap(layer);
    const key = encodeURI(cfi + 'highlight');
    const stored = this.rendition.annotations._annotations?.[key] as { sectionIndex?: number } | undefined;
    try {
      this.rendition.annotations.remove(cfi, 'highlight');
    } catch (e) {
      logger.warn(`Failed to remove ${layer} highlight`, e);
    }
    this.pruneDanglingIndex(key, stored?.sectionIndex);
    entries.delete(cfi);
    if (config.sweepOrphans) {
      this.sweepOrphans(layer);
    }
    this.redrawSharers(cfi);
  }

  /**
   * epub.js keys an annotation by `cfi + 'highlight'` alone, so layers on the
   * SAME range share one entry (the last add owns it) and the remove above
   * also erased the mark of any other layer still tracking this range — e.g.
   * the reading-history highlight a pause draws on the sentence the TTS
   * highlight leaves when playback then stops. Redraw those layers' marks.
   */
  private redrawSharers(cfi: string): void {
    for (const [layer, entries] of this.layers) {
      const handle = entries.get(cfi);
      if (!handle) continue;
      entries.delete(cfi);
      this.add(layer, cfi, handle.opts);
    }
  }

  /** Removes every highlight in a layer. */
  clear(layer: HighlightLayerId): void {
    for (const cfi of Array.from(this.layerMap(layer).keys())) {
      this.remove(layer, cfi);
    }
  }

  /** Whether a (layer, cfi) highlight is currently tracked. */
  has(layer: HighlightLayerId, cfi: string): boolean {
    return this.layerMap(layer).has(cfi);
  }

  /** Tracked highlight count for a layer (the E2E test-handle feed). */
  count(layer: HighlightLayerId): number {
    return this.layerMap(layer).size;
  }

  /** Tracked CFIs for a layer (diff-effect bookkeeping). */
  cfis(layer: HighlightLayerId): string[] {
    return Array.from(this.layerMap(layer).keys());
  }

  /**
   * Puts every drawn highlight, of every layer, back on its words. epub.js
   * re-measures a section's highlights only when the section's outer SIZE
   * changes, so a typography change that moves the lines but still fills the
   * same number of pages left them where the words used to be.
   */
  redraw(): void {
    try {
      this.rendition.views?.()?.forEach((view) => view.pane?.render?.());
    } catch (e) {
      logger.warn('Failed to redraw highlights', e);
    }
  }

  /**
   * Manual DOM sweep killing orphaned SVG highlight groups. epub.js
   * occasionally orphans nested SVG annotations if inject() runs multiple
   * times or visibility races occur.
   */
  sweepOrphans(layer: HighlightLayerId): void {
    const config = HIGHLIGHT_LAYERS[layer];
    const sweepClass = config.sweepClassName ?? config.defaultClassName;
    try {
      const views = this.rendition.views?.();
      if (views) {
        views.forEach((view) => {
          if (view.pane && view.pane.element) {
            const orphaned = view.pane.element.querySelectorAll(`g.${sweepClass}`);
            orphaned.forEach((node: Element) => node.remove());
          }
        });
      }
    } catch (e) {
      logger.warn(`Manual DOM cleanup failed (${layer})`, e);
    }
  }

  /**
   * The published epub.js (0.3.93) prunes its per-section index only
   * inside a loop over the MOUNTED views. A remove while none are mounted —
   * a resize tore them down and its re-display has not run (no frames while
   * the page is hidden) — leaves the key listed after the annotation is
   * gone, and the section's next render throws in `inject()` before
   * attaching anything listed after it: the TTS highlight re-added on
   * unlock never draws. Drop a key left behind. Our fork prunes it itself,
   * which makes this a safety net.
   *
   * The key is only ever listed under the annotation's own section, so with
   * `sectionIndex` known the other sections are not searched: this runs for
   * every spoken sentence, over an index that holds every highlight of the book.
   */
  private pruneDanglingIndex(key: string, sectionIndex: number | undefined): void {
    const { _annotations: live, _annotationsBySectionIndex: bySection } = this.rendition.annotations;
    if (!live || !bySection) return;
    if (key in live) return; // still stored (epub.js skipped or aborted the remove)
    const sections = sectionIndex === undefined ? Object.keys(bySection) : [String(sectionIndex)];
    for (const section of sections) {
      const keys = bySection[section];
      if (Array.isArray(keys) && keys.includes(key)) bySection[section] = keys.filter((k) => k !== key);
    }
  }

  /**
   * Drops all bookkeeping WITHOUT touching the DOM — for rendition teardown
   * (epub.js destroys its panes; removing per-cfi would throw).
   */
  detach(): void {
    this.layers.clear();
  }

  private layerMap(layer: HighlightLayerId): Map<string, HighlightHandle> {
    let entries = this.layers.get(layer);
    if (!entries) {
      entries = new Map();
      this.layers.set(layer, entries);
    }
    return entries;
  }
}
