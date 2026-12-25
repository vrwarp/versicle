/**
 * Whether a keydown belongs to an IME composition (pinyin, zhuyin, ...):
 * Enter then picks a candidate and Escape drops the composition, so neither
 * may submit, clear or dismiss anything. Safari delivers the committing
 * Enter after `compositionend` with `isComposing` false, keyCode 229.
 */
export function isImeComposing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}
