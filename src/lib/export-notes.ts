import type { UserAnnotation } from '~types/user-data';
import { formatDate, formatDateTime } from '@kernel/locale/format';
import { exportFile } from './export';

/** Markdown blockquote; every line needs the `>` prefix or a multi-line highlight breaks out of the quote. */
const toBlockquote = (text: string): string => `> ${text.replace(/\r?\n/g, '\n> ')}`;

/**
 * Longest title part of an export filename, in UTF-8 bytes. File systems cap a
 * name at 255 BYTES (a Han character is 3 or 4), and the browser still appends
 * a duplicate counter or a partial-download extension to the name.
 */
const MAX_SLUG_BYTES = 200;

/** The longest prefix that fits, cut between code points so no surrogate pair is split. */
const truncateToBytes = (text: string, maxBytes: number): string => {
    const encoder = new TextEncoder();
    let bytes = 0;
    let end = 0;
    for (const char of text) {
        bytes += encoder.encode(char).length;
        if (bytes > maxBytes) break;
        end += char.length;
    }
    return text.slice(0, end);
};

/**
 * `<title>_notes.md`, keeping letters and digits of ANY script: ASCII-only
 * folding named a Chinese book's export `_____notes.md`.
 */
export const notesFilename = (bookTitle: string): string => {
    const slug = bookTitle.replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '').toLowerCase();
    return `${truncateToBytes(slug, MAX_SLUG_BYTES) || 'book'}_notes.md`;
};

export const exportNotesToMarkdown = async (bookTitle: string, annotations: UserAnnotation[]): Promise<void> => {
    let md = `# Notes from ${bookTitle}\n\n`;
    md += `*Exported from Versicle on ${formatDate(Date.now())}*\n\n---\n\n`;

    annotations.forEach(ann => {
        md += `${toBlockquote(ann.text)}\n\n`;
        if (ann.note) {
            md += `**Note:** ${ann.note}\n\n`;
        }
        md += `*${formatDateTime(ann.created)}*\n\n---\n\n`;
    });

    // Through the shared exporter: a browser download on the web, and the
    // write-then-share flow in the native app — where the anchor-download
    // used here before saved nothing.
    await exportFile({
        filename: notesFilename(bookTitle),
        data: new Blob([md], { type: 'text/markdown;charset=utf-8;' }),
        mimeType: 'text/markdown',
    });
};

export const copyAnnotationAsMarkdown = async (ann: UserAnnotation) => {
    let md = toBlockquote(ann.text);
    if (ann.note) md += `\n\n**Note:** ${ann.note}`;
    await navigator.clipboard.writeText(md);
};
