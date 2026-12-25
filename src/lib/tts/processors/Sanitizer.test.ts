import { describe, it, expect } from 'vitest';
import { Sanitizer } from './Sanitizer';

describe('Sanitizer', () => {
  it('should remove standalone page numbers', () => {
    expect(Sanitizer.sanitize('Page 12')).toBe('');
    expect(Sanitizer.sanitize('pg 4')).toBe('');
    expect(Sanitizer.sanitize('15')).toBe('');
    expect(Sanitizer.sanitize('  23  ')).toBe('');
    expect(Sanitizer.sanitize('Not a page number')).toBe('Not a page number');
  });

  it('should replace URLs with domains', () => {
    // Basic test
    expect(Sanitizer.sanitize('Visit https://google.com for info')).toBe('Visit google.com for info');

    // Sentence-final period after a path is not part of the URL
    expect(Sanitizer.sanitize('You can find the sermons at https://old.thecrossing.website/sermons.')).toBe('You can find the sermons at old.thecrossing.website.');

    // Multiple URLs
    expect(Sanitizer.sanitize('Links: http://example.org/a and https://test.co.uk/b')).toBe('Links: example.org and test.co.uk');
  });

  it('should remove citations', () => {
    // Numeric
    expect(Sanitizer.sanitize('Here is a claim [1].')).toBe('Here is a claim.');
    expect(Sanitizer.sanitize('Multi citation [1, 2, 3]')).toBe('Multi citation');

    // Author-Year
    expect(Sanitizer.sanitize('According to (Smith, 2020), this is true.')).toBe('According to, this is true.');
    expect(Sanitizer.sanitize('End of sentence (Jones 2021:14).')).toBe('End of sentence.');
  });

  it('should handle visual separators', () => {
    expect(Sanitizer.sanitize('***')).toBe('');
    expect(Sanitizer.sanitize('---')).toBe('');
    expect(Sanitizer.sanitize('  ___  ')).toBe('');
    expect(Sanitizer.sanitize('This is *** not a separator')).toBe('This is *** not a separator');
  });

  it('should clean up extra spaces', () => {
    expect(Sanitizer.sanitize('Text with [1] removed citation')).toBe('Text with removed citation');
    expect(Sanitizer.sanitize('Text  with   multiple spaces')).toBe('Text with multiple spaces');
  });

  it('should handle complex mixed cases', () => {
    // The sanitizer is designed to work primarily on sentence/block level segments.
    // 1. Standalone page number -> empty
    expect(Sanitizer.sanitize('Page 42')).toBe('');

    // 2. Text with artifacts
    const input = 'See https://wikipedia.org for details [1].';
    expect(Sanitizer.sanitize(input)).toBe('See wikipedia.org for details.');
  });

  it('should preserve closing parenthesis when URL is inside parentheses', () => {
    const input = '(See https://example.com/path)';
    // Expect the closing parenthesis to remain
    expect(Sanitizer.sanitize(input)).toBe('(See example.com)');
  });

  it('should handle URLs ending in parentheses by keeping the domain', () => {
    // Valid URL ending in ')'
    // Since parentheses are balanced, the closing ')' is part of the URL and should be replaced.
    const input = 'Check https://en.wikipedia.org/wiki/Earth_(planet).';
    expect(Sanitizer.sanitize(input)).toBe('Check en.wikipedia.org.');
  });

  it('should handle complex parenthesized URLs', () => {
    // Unbalanced closing ')' outside the URL
    expect(Sanitizer.sanitize('(Check https://site.com/foo(bar))')).toBe('(Check site.com)');
  });
});

describe('regression: a URL followed by Chinese text with no space', () => {
  it('keeps the character right after the URL', () => {
    expect(Sanitizer.sanitize('见https://example.com/abc。然后继续')).toBe('见example.com。然后继续');
    expect(Sanitizer.sanitize('访问https://example.com，后面还有')).toBe('访问example.com，后面还有');
    expect(Sanitizer.sanitize('打開https://www.example.com/abc然後點擊')).toBe('打開example.com然後點擊');
    expect(Sanitizer.sanitize('网址（https://example.com/a）在此')).toBe('网址（example.com）在此');
    expect(Sanitizer.sanitize('“https://example.com/a”很有用')).toBe('“example.com”很有用');
  });

  it('does not split a rare Han character into half a surrogate pair', () => {
    expect(Sanitizer.sanitize('见https://example.com/a𠮷野家')).toBe('见example.com𠮷野家');
  });
});
