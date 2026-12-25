import { describe, it, expect } from 'vitest';
import { estTtsTokens } from './BaseCloudProvider';

describe('estTtsTokens', () => {
  it('counts four Latin characters as a token', () => {
    expect(estTtsTokens('')).toBe(0);
    expect(estTtsTokens('Hello there.')).toBe(3);
  });

  describe('regression: Chinese text reserved a quarter of the tokens it uses', () => {
    it('counts each Chinese character and fullwidth mark as a token', () => {
      expect(estTtsTokens('我们走吧。')).toBe(5);
      expect(estTtsTokens('𠮷野家')).toBe(3);
      expect(estTtsTokens('他说 hello')).toBe(2 + 2);
    });
  });
});
