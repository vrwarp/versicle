import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * Merges Tailwind CSS classes with clsx for conditional class names.
 *
 * @param inputs - A variable number of class names or conditional class objects.
 * @returns A merged string of class names with conflicting Tailwind classes resolved.
 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Best-effort right-to-left detection from a BCP-47 language code. Used to
 * mirror the paginated page-turn rails — the leading ("next page") edge sits on
 * the LEFT in RTL scripts. Note: a book's OPF page-progression-direction can in
 * principle differ from its language; this is the language heuristic until that
 * spine metadata is surfaced through the engine port.
 */
export function isRtlLanguage(code?: string): boolean {
  if (!code) return false;
  const base = code.toLowerCase().split(/[-_]/)[0];
  return ['ar', 'he', 'iw', 'fa', 'ur', 'ps', 'sd', 'ug', 'yi', 'dv', 'ckb'].includes(base);
}

/**
 * Formats a concise book label for import/replace toasts: prefers the resolved
 * book title from metadata, falling back to the filename stripped of its
 * `.epub` extension so long Drive/device filenames do not clutter the toast.
 */
export function formatToastBookTitle(fallbackFilename: string, bookTitle?: string | null): string {
  const trimmedTitle = bookTitle?.trim();
  if (trimmedTitle) return trimmedTitle;
  const stripped = fallbackFilename.replace(/\.epub$/i, '').trim();
  return stripped || fallbackFilename;
}

/**
 * The words a selection covers, without the ruby printed over them. A DOM
 * range runs through `<rt>` and `<rp>` like any other text, so in a book with
 * printed pinyin it reads 床chuáng前qián, which no dictionary entry or search
 * matches. `plain` is the text as the caller reads it from a range without
 * ruby, and stands when the selection is inside an annotation.
 */
export function textWithoutRuby(range: Range, plain: string): string {
  const covered = range.cloneContents();
  const annotations = covered.querySelectorAll('rt, rp, rtc');
  if (annotations.length === 0) return plain;
  annotations.forEach((annotation) => annotation.remove());
  // The markup around ruby is often indented, one character to a line.
  const text = (covered.textContent ?? '').replace(/(?<=\p{Script=Han})\s*\n\s*(?=\p{Script=Han})/gu, '');
  return text.trim() ? text : plain;
}
