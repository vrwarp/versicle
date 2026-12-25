import { describe, it, expect } from 'vitest';
import { LexiconCSV, SimpleListCSV, decodeCsvBytes } from './CsvUtils';
import type { LexiconRule } from '~types/user-data';

describe('LexiconCSV', () => {
  describe('parse', () => {
    it('should parse valid CSV with headers', () => {
      const csv = `original,replacement,isRegex
hello,hi,false
"Doctor","Dr.",true`;

      const result = LexiconCSV.parse(csv);
      expect(result).toHaveLength(2);
      expect(result[0]).toEqual({ original: 'hello', replacement: 'hi', isRegex: false, matchType: 'ignore_case', applyBeforeGlobal: false });
      expect(result[1]).toEqual({ original: 'Doctor', replacement: 'Dr.', isRegex: true, matchType: 'regex', applyBeforeGlobal: false });
    });

    it('should handle commas inside quotes', () => {
      const csv = `original,replacement,isRegex
"Hello, World",Hi,false
key,"value, with, commas",true`;

      const result = LexiconCSV.parse(csv);
      expect(result).toHaveLength(2);
      expect(result[0].original).toBe('Hello, World');
      expect(result[1].replacement).toBe('value, with, commas');
    });

    it('should handle escaped quotes', () => {
      const csv = `original,replacement,isRegex
"He said ""hello""",greeting,false`;

      const result = LexiconCSV.parse(csv);
      expect(result[0].original).toBe('He said "hello"');
    });

    it('should handle matchType in third column and boolean variations', () => {
      const csv = `original,replacement,isRegex
a,b,regex
c,d,match_case
e,f,ignore_case
g,h,true
i,j,false
k,l,`; // empty implies false

      const result = LexiconCSV.parse(csv);
      expect(result[0].matchType).toBe('regex');
      expect(result[0].isRegex).toBe(true);

      expect(result[1].matchType).toBe('match_case');
      expect(result[1].isRegex).toBe(false);

      expect(result[2].matchType).toBe('ignore_case');
      expect(result[2].isRegex).toBe(false);

      expect(result[3].matchType).toBe('regex');
      expect(result[3].isRegex).toBe(true);

      expect(result[4].matchType).toBe('ignore_case');
      expect(result[4].isRegex).toBe(false);

      expect(result[5].matchType).toBe('ignore_case');
      expect(result[5].isRegex).toBe(false);
    });

    it('should ignore empty lines', () => {
      const csv = `original,replacement,isRegex
a,b,false

c,d,true`;

      const result = LexiconCSV.parse(csv);
      expect(result).toHaveLength(2);
    });

    it('should return empty array for header only', () => {
        const csv = `original,replacement,isRegex`;
        const result = LexiconCSV.parse(csv);
        expect(result).toEqual([]);
    });

    it('should handle missing isRegex column (default to false)', () => {
        const csv = `original,replacement
a,b`;
        const result = LexiconCSV.parse(csv);
        expect(result[0]).toEqual({ original: 'a', replacement: 'b', isRegex: false, matchType: 'ignore_case', applyBeforeGlobal: false, language: undefined });
    });

    it('should parse an optional language column (5th)', () => {
        const csv = `original,replacement,isRegex,applyBeforeGlobal,language
a,b,ignore_case,false,en
c,d,regex,true,zh
e,f,ignore_case,false,`; // empty language -> undefined (all languages)

        const result = LexiconCSV.parse(csv);
        expect(result[0].language).toBe('en');
        expect(result[1].language).toBe('zh');
        expect(result[2].language).toBeUndefined();
    });

    it('should treat a missing language column as undefined (legacy 4-column)', () => {
        const csv = `original,replacement,isRegex,applyBeforeGlobal
a,b,ignore_case,false`;
        const result = LexiconCSV.parse(csv);
        expect(result[0].language).toBeUndefined();
    });

    it('should handle newlines inside quoted strings', () => {
        const csv = `original,replacement,isRegex
"Line 1
Line 2","Replacement",false`;
        const result = LexiconCSV.parse(csv);
        expect(result).toHaveLength(1);
        expect(result[0].original).toBe("Line 1\nLine 2");
    });

    it('should handle complex regex strings with quotes and commas', () => {
        // Escaping backslashes for JS string literal
        const csv = `original,replacement,isRegex
"(\\w+), (\\w+)","\\2 \\1",true
"Dr\\. ""Who""","The Doctor",false`;
        const result = LexiconCSV.parse(csv);
        expect(result).toHaveLength(2);
        expect(result[0]).toEqual({ original: '(\\w+), (\\w+)', replacement: '\\2 \\1', isRegex: true, matchType: 'regex', applyBeforeGlobal: false });
        expect(result[1]).toEqual({ original: 'Dr\\. "Who"', replacement: 'The Doctor', isRegex: false, matchType: 'ignore_case', applyBeforeGlobal: false });
    });

    it('should handle a suite of complex REGEX strings', () => {
        const suite = [
            // Lookbehind and lookahead
            { original: '(?<=Mr\\.)\\s+Smith', replacement: ' Jones', isRegex: true, matchType: 'regex' },
            // Groups and backreferences
            { original: '(foo)(bar)', replacement: '$2$1', isRegex: true, matchType: 'regex' },
            // Escaped special characters
            { original: '\\d{4}-\\d{2}-\\d{2}', replacement: '[DATE]', isRegex: true, matchType: 'regex' },
            // Quotes inside regex
            { original: 'text with "quotes"', replacement: 'clean text', isRegex: false, matchType: 'ignore_case' },
            // Quotes inside regex (actual regex)
            { original: 'attr="([^"]+)"', replacement: 'value=$1', isRegex: true, matchType: 'regex' },
            // Newlines in pattern
            { original: 'Start\\nEnd', replacement: 'SingleLine', isRegex: true, matchType: 'regex' }
        ];

        const csv = LexiconCSV.generate(suite as LexiconRule[]);
        const parsed = LexiconCSV.parse(csv);

        expect(parsed).toHaveLength(suite.length);
        parsed.forEach((rule, i) => {
            expect(rule.original).toBe(suite[i].original);
            expect(rule.replacement).toBe(suite[i].replacement);
            expect(rule.matchType).toBe(suite[i].matchType);
        });
    });
  });

  describe('generate', () => {
    it('should generate CSV with headers', () => {
      const rules: LexiconRule[] = [
        { id: '1', original: 'hello', replacement: 'hi', isRegex: false, matchType: 'ignore_case', created: 0 },
        { id: '2', original: 'Dr.', replacement: 'Doctor', isRegex: true, matchType: 'regex', created: 0 }
      ];

      const csv = LexiconCSV.generate(rules);
      const lines = csv.split('\n');
      expect(lines[0]).toBe('original,replacement,isRegex,applyBeforeGlobal,language');
      expect(lines[1]).toBe('"hello","hi",ignore_case,false,');
      expect(lines[2]).toBe('"Dr.","Doctor",regex,false,');
    });

    it('should escape quotes in values', () => {
       const rules: LexiconRule[] = [
        { id: '1', original: 'He said "Hello"', replacement: 'Greeting', isRegex: false, matchType: 'ignore_case', created: 0 }
      ];

      const csv = LexiconCSV.generate(rules);
      // Expected: "He said ""Hello""","Greeting",ignore_case,false
      expect(csv).toContain('"He said ""Hello""","Greeting",ignore_case,false');
    });

    it('should handle newlines in generated CSV', () => {
        const rules: LexiconRule[] = [
            { id: '1', original: 'Line 1\nLine 2', replacement: 'R', isRegex: false, matchType: 'ignore_case', created: 0 }
        ];
        const csv = LexiconCSV.generate(rules);
        // A newline inside a field is emitted verbatim within the quoted field
        expect(csv).toContain('"Line 1\nLine 2","R",ignore_case,false');
    });

    it('should emit the per-rule language in the trailing column', () => {
        const rules: LexiconRule[] = [
            { id: '1', original: '你好', replacement: 'ni hao', isRegex: false, matchType: 'ignore_case', language: 'zh', created: 0 }
        ];
        const csv = LexiconCSV.generate(rules);
        expect(csv.split('\n')[1]).toBe('"你好","ni hao",ignore_case,false,zh');
    });

    it('should round-trip the per-rule language through generate + parse', () => {
        const rules: LexiconRule[] = [
            { id: '1', original: 'a', replacement: 'b', isRegex: false, matchType: 'ignore_case', language: 'en', created: 0 },
            { id: '2', original: 'c', replacement: 'd', isRegex: true, matchType: 'regex', created: 0 } // no language
        ];
        const parsed = LexiconCSV.parse(LexiconCSV.generate(rules));
        expect(parsed[0].language).toBe('en');
        expect(parsed[1].language).toBeUndefined();
    });
  });
});

describe('SimpleListCSV', () => {
    describe('parse', () => {
        it('should parse list correctly', () => {
            const csv = `Header
item1
item2`;
            const result = SimpleListCSV.parse(csv, 'Header');
            expect(result).toEqual(['item1', 'item2']);
        });

        it('should handle case-insensitive header', () => {
            const csv = `header
item1`;
            const result = SimpleListCSV.parse(csv, 'Header');
            expect(result).toEqual(['item1']);
        });

        it('should return all lines if header mismatch (treat as no header)', () => {
             const csv = `SomethingElse
item1`;
             // A header that doesn't match is treated as data: parse() shifts
             // the first line only when it matches.
             const result = SimpleListCSV.parse(csv, 'Header');
             expect(result).toEqual(['SomethingElse', 'item1']);
        });

        it('should filter empty lines', () => {
            const csv = `Header
item1

item2`;
            const result = SimpleListCSV.parse(csv, 'Header');
            expect(result).toEqual(['item1', 'item2']);
        });
    });

    describe('generate', () => {
        it('should generate list with header', () => {
            const items = ['a', 'b'];
            const csv = SimpleListCSV.generate(items, 'Header');
            expect(csv).toBe('Header\na\nb');
        });
    });
});

describe('regression: CSV files made by Chinese software', () => {
  const bytes = (...parts: Array<string | number[]>): ArrayBuffer =>
    new Uint8Array(parts.flatMap(p => (typeof p === 'string' ? [...new TextEncoder().encode(p)] : p))).buffer;

  it('folds every spelling of Chinese to zh and other tags to their base code', () => {
    const csv = 'original,replacement,isRegex,applyBeforeGlobal,language\n重庆,崇庆,,,zh-CN\n臺北,台北,,,zho\na,b,,,en-US';
    expect(LexiconCSV.parse(csv).map(r => r.language)).toEqual(['zh', 'zh', 'en']);
  });

  it('reads a file delimited with fullwidth commas', () => {
    expect(LexiconCSV.parse('原文，读音\n重庆，崇庆\n长,短，x').map(r => [r.original, r.replacement]))
      .toEqual([['重庆', '崇庆'], ['长,短', 'x']]);
  });

  it('keeps a fullwidth comma inside an ordinary CSV field', () => {
    expect(LexiconCSV.parse('original,replacement\n你好，世界,x')[0].original).toBe('你好，世界');
  });

  it('decodes GBK, Big5 and UTF-8', () => {
    // 重庆 / 國 in GBK
    expect(decodeCsvBytes(bytes('a,b\n', [0xd6, 0xd8, 0xc7, 0xec], ',x'))).toBe('a,b\n重庆,x');
    expect(decodeCsvBytes(bytes([0x87, 0xf8], ',x'))).toBe('國,x');
    // 中文 in Big5 (A4A4 A4E5) plus 一 (A440), whose trail byte is ASCII
    expect(decodeCsvBytes(bytes([0xa4, 0x40, 0xa4, 0xa4, 0xa4, 0xe5], ',x'))).toBe('一中文,x');
    expect(decodeCsvBytes(bytes('重庆,café'))).toBe('重庆,café');
  });
});

describe('regression: a Windows-1252 CSV is not decoded as Chinese', () => {
    it('keeps the letter after an accented letter or curly apostrophe', () => {
        // "don’t,été" as Windows-1252: every high byte stands alone.
        const bytes = new Uint8Array([0x64, 0x6f, 0x6e, 0x92, 0x74, 0x2c, 0xe9, 0x74, 0xe9, 0x73]);
        expect(decodeCsvBytes(bytes.buffer)).toBe('don\ufffdt,\ufffdt\ufffds');
    });
});

describe('regression: hand-edited language and flag cells', () => {
  it('reads a language tag as its lowercase ISO 639-1 code', () => {
    const csv = 'original,replacement,isRegex,applyBeforeGlobal,language\na,b,ignore_case,false,EN\nc,d,ignore_case,false,zh-CN';

    expect(LexiconCSV.parse(csv).map((r) => r.language)).toEqual(['en', 'zh']);
  });

  it('ignores spaces around the match type and priority cells', () => {
    const [rule] = LexiconCSV.parse('original,replacement,isRegex,applyBeforeGlobal\nA+,b, regex , true ');

    expect(rule).toMatchObject({ matchType: 'regex', isRegex: true, applyBeforeGlobal: true });
  });
});
