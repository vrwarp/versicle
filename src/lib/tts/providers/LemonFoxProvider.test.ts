import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { LemonFoxProvider } from './LemonFoxProvider';
import { OpenAIProvider } from './OpenAIProvider';
import { FakeAudioSink } from '../engine/FakeAudioSink';
import type { TTSCache } from '../TTSCache';
import type { TTSOptions } from './types';

// No module mocks (vi.mock is banned in providers/): these tests only
// exercise init/getVoices/fetchAudioData, which never touch the sink or the cache.

describe('LemonFoxProvider', () => {
  let provider: LemonFoxProvider;

  beforeEach(() => {
    provider = new LemonFoxProvider('test-api-key');
    // Mock global fetch
    global.fetch = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('constructor', () => {
    it('should set api key if provided', () => {
      const p = new LemonFoxProvider('key-1');
      // @ts-expect-error - accessing private field for test
      expect(p.apiKey).toBe('key-1');
    });

    it('should not set api key if not provided', () => {
      const p = new LemonFoxProvider();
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
      expect(voices[0].provider).toBe('lemonfox');
      expect(voices.find(v => v.id === 'heart')).toBeDefined();
    });
  });

  describe('fetchAudioData', () => {
    const options: TTSOptions = { voiceId: 'heart', speed: 1.0 };

    it('should throw if api key is missing', async () => {
      provider.setApiKey('');
      // @ts-expect-error - forcing null for test
      provider.apiKey = null;
      // @ts-expect-error - protected
      await expect(provider.fetchAudioData('text', options)).rejects.toThrow('LemonFox API Key missing');
    });

    it('should call lemonfox api and return audio', async () => {
      const mockBlob = new Blob(['audio data'], { type: 'audio/mp3' });
      (global.fetch as Mock).mockResolvedValue({
        ok: true,
        blob: () => Promise.resolve(mockBlob),
      });

      // @ts-expect-error - protected
      const result = await provider.fetchAudioData('Hello world', options);

      expect(global.fetch).toHaveBeenCalledWith('https://api.lemonfox.ai/v1/audio/speech', expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'Authorization': 'Bearer test-api-key',
          'Content-Type': 'application/json'
        }),
        body: JSON.stringify({
          input: 'Hello world',
          voice: 'heart',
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
        statusText: 'Unauthorized'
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
      await provider.fetchAudioData('Hello world', { voiceId: 'heart', speed: 1.5 });

      const body = JSON.parse((global.fetch as Mock).mock.calls[0][1].body);
      expect(body.speed).toBeUndefined();
      expect(JSON.stringify(body)).not.toContain('1.5');
    });
  });

  describe('regression: a voice id shared with OpenAI does not share its cached audio', () => {
    it('looks "alloy" up under a different key than OpenAI does', async () => {
      const keys: string[] = [];
      const cache = {
        generateKey: (text: string, voiceId: string) => Promise.resolve(`${text}|${voiceId}`),
        get: (key: string) => { keys.push(key); return Promise.resolve({ audio: new ArrayBuffer(4) }); },
      } as unknown as TTSCache;
      const options: TTSOptions = { voiceId: 'alloy', speed: 1 };

      await new OpenAIProvider('k', new FakeAudioSink(), cache).play('Hello', options);
      await new LemonFoxProvider('k', new FakeAudioSink(), cache).play('Hello', options);

      // OpenAI keeps the original key: audio already bought there still hits.
      expect(keys).toEqual(['Hello|alloy', 'Hello|lemonfox:alloy']);
    });
  });
});
