import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { OpenAIProvider } from './OpenAIProvider';
import { FakeAudioSink } from '../engine/FakeAudioSink';
import type { TTSCache } from '../TTSCache';
import { voicesForLanguage } from './voiceLanguage';
import type { TTSOptions } from './types';

// No module mocks (vi.mock is banned in providers/): these tests only
// exercise init/getVoices/fetchAudioData, which never touch the sink or the cache.

describe('OpenAIProvider', () => {
  let provider: OpenAIProvider;

  beforeEach(() => {
    provider = new OpenAIProvider('test-api-key');
    // Mock global fetch
    global.fetch = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('constructor', () => {
    it('should set api key if provided', () => {
      const p = new OpenAIProvider('key-1');
      // @ts-expect-error - accessing private field for test
      expect(p.apiKey).toBe('key-1');
    });

    it('should not set api key if not provided', () => {
      const p = new OpenAIProvider();
      // @ts-expect-error - accessing private field for test
      expect(p.apiKey).toBeNull();
    });
  });

  describe('setApiKey', () => {
    it('should update api key', () => {
      provider.setApiKey('new-key');
      // @ts-expect-error - accessing private field for test
      expect(provider.apiKey).toBe('new-key');
    });
  });

  describe('init', () => {
    it('should do nothing', async () => {
      await expect(provider.init()).resolves.toBeUndefined();
    });
  });

  describe('getVoices', () => {
    it('should return static list of voices', async () => {
      const voices = await provider.getVoices();
      expect(voices.length).toBeGreaterThan(0);
      expect(voices[0].provider).toBe('openai');
      expect(voices.find(v => v.id === 'alloy')).toBeDefined();
    });
  });

  describe('regression: OpenAI voices are offered for Chinese books', () => {
    it('marks every voice as reading Chinese', async () => {
      const voices = await new OpenAIProvider('k').getVoices();
      expect(voicesForLanguage(voices, 'zh')).toEqual(voices);
    });
  });

  describe('fetchAudioData', () => {
    const options: TTSOptions = { voiceId: 'alloy', speed: 1.0 };

    it('should throw if api key is missing', async () => {
      provider.setApiKey('');
      // @ts-expect-error - forcing null for test
      provider.apiKey = null;
      // @ts-expect-error - protected
      await expect(provider.fetchAudioData('text', options)).rejects.toThrow('OpenAI API Key missing');
    });

    it('should call openai api and return audio', async () => {
      const mockBlob = new Blob(['audio data'], { type: 'audio/mp3' });
      (global.fetch as Mock).mockResolvedValue({
        ok: true,
        blob: () => Promise.resolve(mockBlob),
      });

      // @ts-expect-error - protected
      const result = await provider.fetchAudioData('Hello world', options);

      expect(global.fetch).toHaveBeenCalledWith('https://api.openai.com/v1/audio/speech', expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'Authorization': 'Bearer test-api-key',
          'Content-Type': 'application/json'
        }),
        body: JSON.stringify({
          model: 'tts-1',
          input: 'Hello world',
          voice: 'alloy',
          response_format: 'mp3'
        })
      }));

      expect(result).toEqual({
        audio: mockBlob,
        alignment: undefined
      });
    });

    it('should handle api error', async () => {
      (global.fetch as Mock).mockResolvedValue({
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
      });

      // @ts-expect-error - protected
      await expect(provider.fetchAudioData('text', options)).rejects.toThrow('TTS API Error: 401 Unauthorized');
    });
  });

  describe('regression: speed policy — synthesis always at 1.0', () => {
    it('does not send speed even for a non-1.0 playback speed', async () => {
      const mockBlob = new Blob(['audio data'], { type: 'audio/mp3' });
      (global.fetch as Mock).mockResolvedValue({
        ok: true,
        blob: () => Promise.resolve(mockBlob),
      });

      // @ts-expect-error - protected
      await provider.fetchAudioData('Hello world', { voiceId: 'alloy', speed: 1.5 });

      const body = JSON.parse((global.fetch as Mock).mock.calls[0][1].body);
      expect(body.speed).toBeUndefined();
      expect(JSON.stringify(body)).not.toContain('1.5');
    });
  });

  describe("regression: 'Default' in the voice picker is an empty id", () => {
    it('asks for a voice the service has, and caches it as that voice', async () => {
      (global.fetch as Mock).mockResolvedValue({
        ok: true,
        blob: () => Promise.resolve(new Blob(['audio'], { type: 'audio/mpeg' })),
      });
      const cached: string[] = [];
      const cache = {
        generateKey: (_text: string, voiceId: string) => Promise.resolve(voiceId),
        get: () => Promise.resolve(undefined),
        put: (key: string) => { cached.push(key); return Promise.resolve(); },
      } as unknown as TTSCache;

      await new OpenAIProvider('k', new FakeAudioSink(), cache).play('Hello', { voiceId: '', speed: 1 });

      expect(JSON.parse((global.fetch as Mock).mock.calls[0][1].body).voice).toBe('alloy');
      expect(cached).toEqual(['alloy']);
    });
  });

  describe('regression: verifyApiKey asks the service', () => {
    it('rejects a refused key, although the voice list is built in', async () => {
      (global.fetch as Mock).mockResolvedValue({ ok: false, status: 401, statusText: '' });

      await expect(provider.getVoices()).resolves.not.toHaveLength(0);
      await expect(provider.verifyApiKey()).rejects.toThrow(/^TTS API Error: 401$/);
    });

    it('resolves once the key has synthesized something', async () => {
      (global.fetch as Mock).mockResolvedValue({
        ok: true,
        blob: () => Promise.resolve(new Blob(['audio'], { type: 'audio/mpeg' })),
      });

      await expect(provider.verifyApiKey()).resolves.toBeUndefined();
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });
  });
});
