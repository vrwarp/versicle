import { describe, it, expect, vi, afterEach } from 'vitest';
import type { UserAnnotation } from '~types/user-data';
import { copyAnnotationAsMarkdown } from './export-notes';

const annotation = (text: string, note?: string) => ({ text, note }) as UserAnnotation;

describe('copyAnnotationAsMarkdown', () => {
  const writeText = vi.fn().mockResolvedValue(undefined);

  afterEach(() => {
    writeText.mockClear();
    vi.unstubAllGlobals();
  });

  it('quotes a single-line highlight and appends the note', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await copyAnnotationAsMarkdown(annotation('Hello', 'My note'));
    expect(writeText).toHaveBeenCalledWith('> Hello\n\n**Note:** My note');
  });

  it('regression: prefixes every line of a multi-line highlight with ">"', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await copyAnnotationAsMarkdown(annotation('line one\nline two\r\nline three'));
    expect(writeText).toHaveBeenCalledWith('> line one\n> line two\n> line three');
  });
});

describe('regression: notes export filename keeps non-Latin titles', () => {
    it('names the file after the title in any script', async () => {
        const { notesFilename } = await import('./export-notes');
        expect(notesFilename('红楼梦')).toBe('红楼梦_notes.md');
        expect(notesFilename('Jane Eyre: An Autobiography')).toBe('jane_eyre_an_autobiography_notes.md');
        expect(notesFilename('!!!')).toBe('book_notes.md');
    });
});
