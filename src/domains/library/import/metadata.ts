/**
 * Metadata validation & sanitization — the sanitize-at-ingest boundary.
 *
 * `lib/ingestion` re-exports these for its remaining consumers; the import
 * direction is strictly lib → domains so the unified extractor never reaches
 * back into `lib/ingestion` (no cycle).
 */
import type { BookMetadata } from '~types/book';
import { sanitizeMetadata } from '@lib/sanitizer';

/**
 * Validates if an object conforms to the BookMetadata interface.
 * Logs warnings for missing required fields.
 */
function validateBookMetadata(data: unknown): data is BookMetadata {
  if (!data || typeof data !== 'object') {
    console.warn('DB Validation: Invalid record (not an object)', data);
    return false;
  }

  const rec = data as Record<string, unknown>;
  const missingFields: string[] = [];

  if (typeof rec.id !== 'string' || rec.id.trim() === '') {
    missingFields.push('id');
  }

  // Ingestion sets default title/author, but we should strictly check they exist as strings
  if (typeof rec.title !== 'string') {
    missingFields.push('title');
  }

  if (typeof rec.author !== 'string') {
    missingFields.push('author');
  }

  if (typeof rec.addedAt !== 'number') {
    missingFields.push('addedAt');
  }

  if (missingFields.length > 0) {
    console.warn(`DB Validation: Record missing required fields: ${missingFields.join(', ')}`, data);
    return false;
  }

  return true;
}

/**
 * Sanitizes a string by stripping HTML, trimming, and enforcing a maximum length.
 * Uses DOMPurify (via sanitizer lib) for robust cleaning.
 *
 * @param input - The string to sanitize.
 * @param maxLength - The maximum allowed length (default: 255).
 * @returns The sanitized string.
 */
export function sanitizeString(input: string, maxLength: number = 255): string {
  if (typeof input !== 'string') return '';

  // Use the robust DOMPurify-based sanitizer
  const text = sanitizeMetadata(input);

  // The cut counts UTF-16 units: one that falls inside a surrogate pair (rare
  // Han, emoji) must not leave half a character behind.
  return text.trim().slice(0, maxLength).replace(/[\uD800-\uDBFF]$/, '');
}

/** A title as stored: sanitized, at most 500 characters. */
export const sanitizeTitle = (title: string): string => sanitizeString(title, 500);

/** An author line as stored: sanitized, at most 255 characters. */
export const sanitizeAuthor = (author: string): string => sanitizeString(author, 255);

export interface SanitizationResult {
  sanitized: BookMetadata;
  wasModified: boolean;
  modifications: string[];
}

/**
 * Checks book metadata for sanitization needs and returns the sanitized version with a report of changes.
 * Returns null if the input is invalid.
 * @param data - The raw data to sanitize.
 * @returns SanitizationResult or null.
 */
export function getSanitizedBookMetadata(data: unknown): SanitizationResult | null {
  if (!validateBookMetadata(data)) return null;

  const modifications: string[] = [];

  const titleSanitized = sanitizeTitle(data.title);
  if (titleSanitized !== data.title) {
    modifications.push(
      `Title sanitized (HTML removed or truncated by ${data.title.length - titleSanitized.length} characters)`,
    );
  }

  const authorSanitized = sanitizeAuthor(data.author);
  if (authorSanitized !== data.author) {
    modifications.push(
      `Author sanitized (HTML removed or truncated by ${data.author.length - authorSanitized.length} characters)`,
    );
  }

  let descriptionSanitized = data.description;
  if (typeof data.description === 'string') {
    descriptionSanitized = sanitizeString(data.description, 2000);
    if (descriptionSanitized !== data.description) {
      modifications.push(
        `Description sanitized (HTML removed or truncated by ${data.description.length - descriptionSanitized.length} characters)`,
      );
    }
  }

  const sanitized: BookMetadata = {
    ...data,
    title: titleSanitized,
    author: authorSanitized,
    description: descriptionSanitized,
  };

  return {
    sanitized,
    wasModified: modifications.length > 0,
    modifications,
  };
}
