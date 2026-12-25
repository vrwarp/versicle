import { afterEach, describe, expect, it, vi } from 'vitest';
import { withLookbehind } from './lookbehind';

describe('withLookbehind', () => {
  it('builds the pattern on first use, and once', () => {
    const build = vi.fn(() => /(?<=第)一/u);
    const pattern = withLookbehind(build, /一/u);
    expect(build).not.toHaveBeenCalled();
    expect(pattern()).toBe(pattern());
    expect(build).toHaveBeenCalledTimes(1);
  });

  it('falls back where the pattern cannot be built', () => {
    const plain = /一/u;
    const pattern = withLookbehind<RegExp>(() => { throw new SyntaxError('invalid group specifier name'); }, plain);
    expect(pattern()).toBe(plain);
  });

  describe('regression: the app must start in a browser without lookbehind', () => {
    afterEach(() => vi.unstubAllGlobals());

    it.each([
      ['the Traditional display', () => import('@domains/chinese/engine/TraditionalConverter')],
      ['the title collation', () => import('@kernel/locale/format')],
      ['the text extraction', () => import('./ingestion/sentence-extraction')],
      ['the title matching', () => import('./entity-resolution')],
    ])('%s loads', async (_name, load) => {
      vi.resetModules();
      const Native = RegExp;
      vi.stubGlobal('RegExp', new Proxy(Native, {
        construct(target, args: [string | RegExp, string?]) {
          if (/\(\?<[=!]/.test(String(args[0]))) throw new SyntaxError('invalid group specifier name');
          return new target(...args);
        },
      }));
      await expect(load()).resolves.toBeDefined();
    });
  });
});
