import { describe, it, expect, vi, afterEach } from 'vitest';
import type { UserAnnotation } from '~types/user-data';
import { copyAnnotationAsMarkdown, exportNotesToMarkdown } from './export-notes';

const mockExportFile = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('./export', () => ({ exportFile: mockExportFile }));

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

describe('regression: notes export goes through the shared exporter (native app saves nothing otherwise)', () => {
    it('hands the markdown to exportFile instead of clicking a download link', async () => {
        await exportNotesToMarkdown('红楼梦', [{ text: 'Quote', note: 'Mine', created: 0 } as UserAnnotation]);

        expect(mockExportFile).toHaveBeenCalledTimes(1);
        const { filename, data, mimeType } = mockExportFile.mock.calls[0][0];
        expect(filename).toBe('红楼梦_notes.md');
        expect(mimeType).toBe('text/markdown');
        expect(await (data as Blob).text()).toContain('> Quote\n\n**Note:** Mine');
    });
});

describe('regression: book text cannot turn into Markdown markup', () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const copied = async (text: string, note?: string): Promise<string> => {
        vi.stubGlobal('navigator', { clipboard: { writeText } });
        await copyAnnotationAsMarkdown(annotation(text, note));
        return writeText.mock.lastCall![0] as string;
    };

    afterEach(() => {
        writeText.mockClear();
        vi.unstubAllGlobals();
    });

    it('escapes tags, emphasis, code, links and entities', async () => {
        expect(await copied('List<String> *ptr = `x`; see [1](a) &lt;b&gt; C:\\dir'))
            .toBe('> List\\<String> \\*ptr = \\`x\\`; see \\[1\\](a) \\&lt;b\\&gt; C:\\\\dir');
    });

    it('escapes an underscore only where it could open or close emphasis', async () => {
        expect(await copied('_stress_ and snake_case_name')).toBe('> \\_stress\\_ and snake_case_name');
    });

    it('keeps a line that looks like a heading, list, quote or rule as text', async () => {
        expect(await copied('# One\n1. Two\n- Three\n> Four\n---\n#hash 3.5 -x a & b'))
            .toBe('> \\# One\n> 1\\. Two\n> \\- Three\n> \\> Four\n> \\---\n> #hash 3.5 -x a & b');
    });

    it('drops the source indentation, which would render as a code block', async () => {
        expect(await copied('First paragraph.\n\n        Second paragraph.\n    '))
            .toBe('> First paragraph.\n> \n> Second paragraph.');
    });

    it('leaves Markdown the user typed in the note alone', async () => {
        expect(await copied('Hello', '**bold** <b>')).toBe('> Hello\n\n**Note:** **bold** <b>');
    });

    it('escapes the title in the exported heading', async () => {
        mockExportFile.mockClear();
        await exportNotesToMarkdown('Using std::vector<int> *fast*', [annotation('Quote')].map(a => ({ ...a, created: 0 })));
        const { data } = mockExportFile.mock.calls[0][0];
        expect(await (data as Blob).text()).toContain('# Notes from Using std::vector\\<int> \\*fast\\*\n');
    });
});

describe('regression: a long Chinese title still gives a valid export filename', () => {
    it('keeps the name within 255 bytes without splitting a surrogate pair', async () => {
        const { notesFilename } = await import('./export-notes');
        for (const title of ['紅'.repeat(120), 'a' + '𠮷'.repeat(120)]) {
            const name = notesFilename(title);
            expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(255);
            expect(name).not.toMatch(/\p{Surrogate}/u);
            expect(name.endsWith('_notes.md')).toBe(true);
        }
    });
});
