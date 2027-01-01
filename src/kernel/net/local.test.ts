/**
 * localFetch guard tests: only same-origin / blob / data URLs are served;
 * anything that would leave the device is rejected before `fetch` runs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localFetch } from './local';

describe('localFetch', () => {
  const fetchMock = vi.fn(async () => new Response('ok'));

  beforeEach(() => {
    fetchMock.mockClear();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    '/books/alice.epub',
    'dict/cedict.json',
    'blob:http://localhost/1234',
    'data:text/plain;base64,AAAA',
    `${location.origin}/dict/cedict.json`,
  ])('serves local URL %s', async (url) => {
    await expect(localFetch(url)).resolves.toBeInstanceOf(Response);
    expect(fetchMock).toHaveBeenCalledWith(url, undefined);
  });

  describe('regression: protocol-relative URLs are cross-origin', () => {
    it.each([
      'https://evil.example/x',
      '//evil.example/x',
      '\\\\evil.example/x',
      '/\\evil.example/x',
      ' //evil.example/x',
      '  https://evil.example/x',
    ])('rejects %s without fetching', async (url) => {
      await expect(localFetch(url)).rejects.toThrow(/localFetch only serves/);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('regression: tabs, newlines and control characters the URL parser drops', () => {
    it.each([
      '/\t/evil.example/x',
      '/\n/evil.example/x',
      '/\r\n\\evil.example/x',
      'ht\ttps://evil.example/x',
      'https\n://evil.example/x',
      '\u0001https://evil.example/x',
      '\u0000 //evil.example/x',
    ])('rejects %j without fetching', async (url) => {
      // What fetch would actually contact — the premise of the test.
      expect(new URL(url, location.href).origin).not.toBe(location.origin);
      await expect(localFetch(url)).rejects.toThrow(/localFetch only serves/);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('still serves a path-relative URL that merely contains a tab', async () => {
      await expect(localFetch('/books/a\tb.epub')).resolves.toBeInstanceOf(Response);
      expect(fetchMock).toHaveBeenCalledWith('/books/a\tb.epub', undefined);
    });
  });
});
