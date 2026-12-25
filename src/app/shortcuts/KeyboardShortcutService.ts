/**
 * KeyboardShortcutService — the single keyboard dispatcher. Every window
 * and reader-iframe keydown funnels through one scope-stacked registry, so
 * no listener needs a hand-rolled predicate about another listener's state
 * (the destructive-conflict class where a page turn and a TTS sentence
 * jump both fire on the same arrow key).
 *
 *   'global' < 'reader' < 'tts-active' < 'overlay'   (top-most wins)
 *
 * Dispatch walks scopes top-down and fires the FIRST registration whose
 * key matches and whose `when()` passes — so the TTS sentence-jump owns
 * ArrowLeft/ArrowRight while `tts-active` is live (playing|paused), and
 * the reader page-turn gets them back the instant it is not. One
 * keypress, exactly one action, in every TTS state (the matrix in
 * readerShortcuts.test.tsx pins this).
 *
 * Built-in policies:
 *  - `e.repeat` is ignored (no page-turn/jump spam on held keys);
 *  - keypresses while typing (input/textarea/contenteditable) are ignored;
 *  - Space NEVER fires when a focusable interactive control has focus
 *    (the control keeps its own Space activation);
 *  - Escape resolves the TOP-MOST OPEN OVERLAY first: while a Radix
 *    dialog/sheet/menu/popover is open, Escape is left entirely to it —
 *    `tts-active` may only stop playback when no overlay is open;
 *  - 'reader' keys are inert while a dialog or sheet is open ('tts-active'
 *    audio keys keep working over it);
 *  - DEV-mode collision error on a duplicate `(key, scope)` registration.
 *
 * ONE window keydown listener feeds {@link handleKeyEvent}
 * (KeyboardShortcutHost, mounted by the shell); the reader feature feeds
 * the SAME entry point from the engine's forwarded iframe keydown stream
 * (the C7 ReaderEngine port event — keys work with focus inside the book).
 *
 * The singleton lives in src/app/ (master plan §2 rule 8: only app/
 * constructs singletons). eslint bans `addEventListener('keydown')`
 * outside this directory.
 */
import type { MessageKey } from '@kernel/locale/messages';

export type ShortcutScope = 'global' | 'reader' | 'tts-active' | 'overlay';

/** Top-most first — dispatch order. */
const SCOPE_PRIORITY: readonly ShortcutScope[] = ['overlay', 'tts-active', 'reader', 'global'];

export interface ShortcutRegistration {
  /** Stable id, `<owner>.<action>` (diagnostics + help sheet). */
  id: string;
  /** `KeyboardEvent.key` value (`' '` for Space, `'?'`, `'ArrowLeft'`, …). */
  key: string;
  scope: ShortcutScope;
  /**
   * Activation predicate, evaluated at dispatch. A scope is "active" for
   * a key exactly when a matching registration's `when()` passes — a
   * false predicate lets LOWER scopes take the key.
   */
  when?: () => boolean;
  handler: (event: KeyboardEvent) => void;
  /** Call `event.preventDefault()` before the handler runs (if cancelable). */
  preventDefault?: boolean;
  /** Help-sheet copy (i18n ADR: keys, not prose). Omit to hide from the sheet. */
  descriptionKey?: MessageKey;
}

export type Unregister = () => void;

/**
 * Focused interactive controls own Space themselves; hijacking it (and
 * calling preventDefault) would swallow e.g. a header button's activation.
 */
const INTERACTIVE_TARGET_SELECTOR =
  'button, a[href], select, summary, [role="button"], [role^="menuitem"], [role="option"]';

/** Focused widgets whose own keyboard model uses the arrow keys. */
const ARROW_TARGET_SELECTOR =
  'select, [role="slider"], [role="tablist"], [role="menu"], [role="listbox"], [role="radiogroup"]';

/**
 * An open overlay (Radix dialog/sheet/menu/popover) owns Escape: it
 * dismisses the overlay, and stopping playback at the same time would
 * kill the audio session the user only meant to close a dialog over.
 */
const OPEN_OVERLAY_SELECTOR = [
  '[role="dialog"][data-state="open"]',
  '[role="alertdialog"][data-state="open"]',
  '[data-radix-popper-content-wrapper] [data-state="open"]',
].join(', ');

/**
 * A dialog or sheet (not an anchored popover) covers the reading surface,
 * so 'reader' keys must not act on the page hidden behind it.
 */
function hasOpenDialog(): boolean {
  if (typeof document === 'undefined') return false;
  return Array.from(
    document.querySelectorAll('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]'),
  ).some((element) => !element.closest('[data-radix-popper-content-wrapper]'));
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return (
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    (target as HTMLElement).isContentEditable
  );
}

function matchesKey(registration: ShortcutRegistration, event: KeyboardEvent): boolean {
  if (registration.key === ' ') {
    return event.key === ' ' || event.code === 'Space';
  }
  return event.key === registration.key;
}

type RegistryListener = () => void;

export class KeyboardShortcutService {
  private registrations: ShortcutRegistration[] = [];
  private listeners = new Set<RegistryListener>();
  /** Cached snapshot — useSyncExternalStore needs referential stability. */
  private snapshot: readonly ShortcutRegistration[] = [];

  /**
   * Register a shortcut. Returns the unregister function. DEV-mode
   * collision error on duplicate `(key, scope)` — two owners of the same
   * key in the same scope is exactly the bug class this service exists
   * to make impossible.
   */
  register(registration: ShortcutRegistration): Unregister {
    const collision = this.registrations.find(
      (r) => r.key === registration.key && r.scope === registration.scope,
    );
    if (collision) {
      const message =
        `KeyboardShortcutService: duplicate registration for key "${registration.key}" ` +
        `in scope "${registration.scope}" (existing: ${collision.id}, new: ${registration.id})`;
      if (import.meta.env.DEV) {
        throw new Error(message);
      }
      // Production: refuse the duplicate loudly but keep running.
      console.error(message);
      return () => {};
    }

    this.registrations.push(registration);
    this.notify();
    return () => {
      const index = this.registrations.indexOf(registration);
      if (index >= 0) {
        this.registrations.splice(index, 1);
        this.notify();
      }
    };
  }

  /**
   * THE dispatch entry point — fed by the shell's single window listener
   * and by the reader engine's forwarded iframe keydown stream.
   */
  handleKeyEvent(event: KeyboardEvent): void {
    // Held keys never spam actions.
    if (event.repeat) return;

    // Typing wins over every shortcut (Search/Notes inputs, note editor).
    if (isTypingTarget(event.target)) return;

    // Ctrl/Alt/Meta chords belong to the browser and OS (Alt+Left is Back,
    // Ctrl+F is find): no shortcut here is a chord. Shift is left alone for
    // shifted characters ('?'), except on the arrows, where it extends a
    // text selection.
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.shiftKey && event.key.startsWith('Arrow')) return;

    // Arrows stay with a focused control that steps on them (the font-size
    // slider, tabs, menus, radio groups, selects) instead of turning the page.
    if (
      event.key.startsWith('Arrow') &&
      event.target instanceof Element &&
      event.target.closest(ARROW_TARGET_SELECTOR)
    ) {
      return;
    }

    // Space stays with a focused interactive control.
    if (
      (event.key === ' ' || event.code === 'Space') &&
      event.target instanceof Element &&
      event.target.closest(INTERACTIVE_TARGET_SELECTOR)
    ) {
      return;
    }

    // Escape resolves the TOP-MOST overlay before any scope below
    // 'overlay' may see it (the overlay closes itself — Radix owns that).
    // Radix dismisses from a document capture listener, so by the time the
    // event gets here the overlay may already be gone from the DOM; the
    // preventDefault() it leaves behind is what says the key was used up.
    if (event.key === 'Escape' && typeof document !== 'undefined') {
      if (event.defaultPrevented || document.querySelector(OPEN_OVERLAY_SELECTOR)) {
        // overlay-scope registrations are optional, so the result is unused.
        this.dispatchIn('overlay', event);
        return;
      }
    }

    for (const scope of SCOPE_PRIORITY) {
      if (scope === 'reader' && hasOpenDialog()) continue;
      if (this.dispatchIn(scope, event)) return;
    }
  }

  private dispatchIn(scope: ShortcutScope, event: KeyboardEvent): boolean {
    for (const registration of this.registrations) {
      if (registration.scope !== scope) continue;
      if (!matchesKey(registration, event)) continue;
      if (registration.when && !registration.when()) continue;

      if (registration.preventDefault && event.cancelable) {
        event.preventDefault();
      }
      registration.handler(event);
      return true;
    }
    return false;
  }

  /** Snapshot for the help sheet (stable array identity between changes). */
  getRegistrations(): readonly ShortcutRegistration[] {
    return this.snapshot;
  }

  /** Subscribe to registration changes (help sheet re-render). */
  subscribe(listener: RegistryListener): Unregister {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    this.snapshot = this.registrations.slice();
    for (const listener of this.listeners) listener();
  }
}

/** The app-level singleton (rule 8: app/ constructs singletons). */
export const keyboardShortcutService = new KeyboardShortcutService();
