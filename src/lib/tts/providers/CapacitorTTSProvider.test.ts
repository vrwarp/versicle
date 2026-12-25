import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CapacitorTTSProvider } from './CapacitorTTSProvider';
import { resolveDescriptor } from './registry';
import { TextToSpeech } from '@capacitor-community/text-to-speech';

// Mock the module
vi.mock('@capacitor-community/text-to-speech', () => ({
  TextToSpeech: {
    getSupportedVoices: vi.fn(),
    speak: vi.fn(),
    stop: vi.fn().mockResolvedValue(undefined),
    addListener: vi.fn().mockResolvedValue({ remove: vi.fn() }),
  }
}));

describe('CapacitorTTSProvider', () => {
  let provider: CapacitorTTSProvider;

  beforeEach(() => {
    vi.clearAllMocks();
    provider = new CapacitorTTSProvider();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should have id "local"', () => {
    expect(provider.id).toBe('local');
  });

  it('should support .on() method', () => {
    expect(typeof provider.on).toBe('function');
  });

  describe('regression: the chosen voice is actually sent, and Default follows the book', () => {
    const twoEnglishVoices = () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (TextToSpeech.getSupportedVoices as any).mockResolvedValue({
        voices: [
          { voiceURI: 'en-a', name: 'English A', lang: 'en-US' },
          { voiceURI: 'en-b', name: 'English B', lang: 'en-US' },
        ],
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (TextToSpeech.speak as any).mockResolvedValue(undefined);
    };

    it('sends the voice by its position, so two voices of one language differ', async () => {
      twoEnglishVoices();
      await provider.init();
      await provider.getVoices();

      await provider.play('hello', { voiceId: 'en-b', speed: 1 });
      expect(TextToSpeech.speak).toHaveBeenLastCalledWith(expect.objectContaining({ lang: 'en-US', voice: 1 }));

      await provider.preload('next', { voiceId: 'en-a', speed: 1 });
      expect(TextToSpeech.speak).toHaveBeenLastCalledWith(expect.objectContaining({ voice: 0, queueStrategy: 1 }));
    });

    it('with no voice chosen, speaks in the book language instead of en-US', async () => {
      twoEnglishVoices();
      await provider.init();
      provider.setLocale('zh');

      await provider.play('你好', { voiceId: '', speed: 1 });

      const options = vi.mocked(TextToSpeech.speak).mock.calls.at(-1)![0];
      expect(options.lang).toBe('zh');
      expect('voice' in options).toBe(false);
    });
  });

  describe('regression: a provider built while a Chinese book is open knows its language', () => {
    it('speaks Chinese by default without waiting for a language change', async () => {
      const built = resolveDescriptor('capacitor').build({ language: 'zh' });
      await built.play('你好', { voiceId: '', speed: 1 });
      expect(TextToSpeech.speak).toHaveBeenLastCalledWith(expect.objectContaining({ text: '你好', lang: 'zh' }));
      built.dispose();
    });
  });

  describe('regression: a voice load costs one voice-list read and one listener', () => {
    const voices = [{ voiceURI: 'v1', name: 'Voice 1', lang: 'en-US', default: false, localService: true }];

    beforeEach(() => {
      vi.mocked(TextToSpeech.getSupportedVoices).mockResolvedValue({ voices });
    });

    it('reads the native list once per init + getVoices, and afresh the next time', async () => {
      await provider.init();
      expect(await provider.getVoices()).toHaveLength(1);
      expect(TextToSpeech.getSupportedVoices).toHaveBeenCalledTimes(1);

      vi.mocked(TextToSpeech.getSupportedVoices).mockResolvedValue({
        voices: [...voices, { ...voices[0], voiceURI: 'v2' }],
      });
      expect(await provider.getVoices()).toHaveLength(2);
      await provider.init();
      expect(await provider.getVoices()).toHaveLength(2);
      expect(TextToSpeech.getSupportedVoices).toHaveBeenCalledTimes(3);
    });

    it('adds one native listener across overlapping and repeated inits', async () => {
      await Promise.all([provider.init(), provider.init()]);
      await provider.init();
      expect(TextToSpeech.addListener).toHaveBeenCalledTimes(1);
    });

    it('removes a listener that arrives after dispose()', async () => {
      const remove = vi.fn().mockResolvedValue(undefined);
      let arrive: (handle: { remove: () => Promise<void> }) => void = () => {};
      vi.mocked(TextToSpeech.addListener).mockReturnValueOnce(new Promise((resolve) => { arrive = resolve; }));
      const init = provider.init();
      await vi.waitFor(() => expect(TextToSpeech.addListener).toHaveBeenCalled());
      provider.dispose();
      arrive({ remove });
      await init;
      expect(remove).toHaveBeenCalledTimes(1);
    });
  });

  it('should use queueStrategy 0 (Flush) for play without preload', async () => {
    // Setup voices
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (TextToSpeech.getSupportedVoices as any).mockResolvedValue({
      voices: [{ voiceURI: 'voice1', name: 'Voice 1', lang: 'en-US' }]
    });
    // Setup speak success
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (TextToSpeech.speak as any).mockResolvedValue(undefined);

    await provider.init();

    await provider.play('hello', { voiceId: 'voice1', speed: 1.0 });

    expect(TextToSpeech.speak).toHaveBeenCalledWith(expect.objectContaining({
      text: 'hello',
      lang: 'en-US',
      rate: 1.0,
      queueStrategy: 0 // Assert interruption strategy
    }));
  });

  describe('regression: speed policy — local rate is playback-time', () => {
    it('should pass a non-1.0 speed straight through as the live speech rate', async () => {
      // Local providers have no synthesized artifact (and no audio cache), so
      // options.speed legitimately reaches the native engine at speak time.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (TextToSpeech.getSupportedVoices as any).mockResolvedValue({
        voices: [{ voiceURI: 'voice1', name: 'Voice 1', lang: 'en-US' }]
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (TextToSpeech.speak as any).mockResolvedValue(undefined);

      await provider.init();
      await provider.play('hello', { voiceId: 'voice1', speed: 1.5 });

      expect(TextToSpeech.speak).toHaveBeenCalledWith(expect.objectContaining({
        text: 'hello',
        rate: 1.5,
      }));
    });
  });

  it('should use queueStrategy 1 (Add) for preload', async () => {
     // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (TextToSpeech.getSupportedVoices as any).mockResolvedValue({
      voices: [{ voiceURI: 'voice1', name: 'Voice 1', lang: 'en-US' }]
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (TextToSpeech.speak as any).mockResolvedValue(undefined);

    await provider.init();
    await provider.preload('next sentence', { voiceId: 'voice1', speed: 1.0 });

    expect(TextToSpeech.speak).toHaveBeenCalledWith(expect.objectContaining({
        text: 'next sentence',
        queueStrategy: 1
    }));
  });

  it('should perform Smart Handoff when eligible', async () => {
     // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (TextToSpeech.getSupportedVoices as any).mockResolvedValue({
      voices: [{ voiceURI: 'voice1', name: 'Voice 1', lang: 'en-US' }]
    });

    let resolveSentence1: () => void;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (TextToSpeech.speak as any).mockImplementation((options: any) => {
        if (options.text === 'Sentence 1') {
            return new Promise<void>(r => resolveSentence1 = r);
        }
        if (options.text === 'Sentence 2') {
             return Promise.resolve(); // Resolves immediately for test simplicity
        }
        return Promise.resolve();
    });

    await provider.init();
    const eventSpy = vi.fn();
    provider.on(eventSpy);

    // 1. Play Sentence 1
    await provider.play('Sentence 1', { voiceId: 'voice1', speed: 1.0 });

    // 2. Preload Sentence 2
    await provider.preload('Sentence 2', { voiceId: 'voice1', speed: 1.0 });

    // Check that preload called speak with Add
    expect(TextToSpeech.speak).toHaveBeenLastCalledWith(expect.objectContaining({
        text: 'Sentence 2',
        queueStrategy: 1
    }));

    // 3. Finish Sentence 1
    resolveSentence1!();
    await new Promise(r => setTimeout(r, 0)); // Allow promise chain to settle

    // Assert Sentence 1 finished naturally (end event)
    expect(eventSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'end' }));

    // Reset spy to track Sentence 2 events clearly
    eventSpy.mockClear();

    // 4. Play Sentence 2
    // Clear speak mock to ensure it's NOT called again
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (TextToSpeech.speak as any).mockClear();

    await provider.play('Sentence 2', { voiceId: 'voice1', speed: 1.0 });

    // Assert: NO new speak call
    expect(TextToSpeech.speak).not.toHaveBeenCalled();

    // Assert: Immediate start event
    expect(eventSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'start' }));

    // Wait for the preloaded promise to resolve
    await new Promise(r => setTimeout(r, 0));
    expect(eventSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'end' }));
  });

  it('should fallback to Flush if content does not match preload', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (TextToSpeech.getSupportedVoices as any).mockResolvedValue({
      voices: [{ voiceURI: 'voice1', name: 'Voice 1', lang: 'en-US' }]
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (TextToSpeech.speak as any).mockResolvedValue(undefined);

    await provider.init();

    // 1. Play Sentence 1 (Finish it so natural flow is true)
    await provider.play('Sentence 1', { voiceId: 'voice1', speed: 1.0 });
    await new Promise(r => setTimeout(r, 0)); // finish it

    // 2. Preload Sentence 2
    await provider.preload('Sentence 2', { voiceId: 'voice1', speed: 1.0 });

    // 3. Play DIFFERENT sentence (Seek/Jump)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (TextToSpeech.speak as any).mockClear();

    await provider.play('Sentence 3', { voiceId: 'voice1', speed: 1.0 });

    // Assert: Stop called, Speak called with Flush
    expect(TextToSpeech.stop).toHaveBeenCalled();
    expect(TextToSpeech.speak).toHaveBeenCalledWith(expect.objectContaining({
        text: 'Sentence 3',
        queueStrategy: 0
    }));
  });

  it('should fallback to Flush if previous sentence interrupted (not natural flow)', async () => {
     // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (TextToSpeech.getSupportedVoices as any).mockResolvedValue({
      voices: [{ voiceURI: 'voice1', name: 'Voice 1', lang: 'en-US' }]
    });

    // Mock speak to NOT resolve immediately (simulating playing)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (TextToSpeech.speak as any).mockReturnValue(new Promise(() => {}));

    await provider.init();

    // 1. Play Sentence 1 (It stays playing)
    await provider.play('Sentence 1', { voiceId: 'voice1', speed: 1.0 });

    // 2. Preload Sentence 2
    await provider.preload('Sentence 2', { voiceId: 'voice1', speed: 1.0 });

    // 3. Play Sentence 2 (User skipped Sentence 1)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (TextToSpeech.speak as any).mockClear();

    await provider.play('Sentence 2', { voiceId: 'voice1', speed: 1.0 });

    // Assert: Stop called (to kill S1 and the queued S2), then Speak S2 with Flush
    expect(TextToSpeech.stop).toHaveBeenCalled();
    expect(TextToSpeech.speak).toHaveBeenCalledWith(expect.objectContaining({
        text: 'Sentence 2',
        queueStrategy: 0
    }));
  });

  it('should emit end event asynchronously when speak promise resolves', async () => {
    // Setup voices
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (TextToSpeech.getSupportedVoices as any).mockResolvedValue({
      voices: [{ voiceURI: 'voice1', name: 'Voice 1', lang: 'en-US' }]
    });

    // Setup speak to resolve later
    let resolveSpeak: ((value: void | PromiseLike<void>) => void) | undefined;

    // Use mockImplementation to create a fresh promise on call
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (TextToSpeech.speak as any).mockImplementation(() => {
        return new Promise<void>(resolve => {
            resolveSpeak = resolve;
        });
    });

    await provider.init();

    const callback = vi.fn();
    provider.on(callback);

    // Call play - returns immediately (resolves on start)
    const playPromise = provider.play('hello', { voiceId: 'voice1', speed: 1.0 });

    await playPromise;

    expect(TextToSpeech.speak).toHaveBeenCalled();

    expect(callback).toHaveBeenCalledWith({ type: 'start' });
    expect(callback).not.toHaveBeenCalledWith({ type: 'end' });

    // Resolve speak
    resolveSpeak!();

    // Wait for promise chain
    await new Promise(r => setTimeout(r, 0));

    expect(callback).toHaveBeenCalledWith({ type: 'end' });
  });

  it('should emit error event if speak fails asynchronously', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
     (TextToSpeech.getSupportedVoices as any).mockResolvedValue({
      voices: [{ voiceURI: 'voice1', name: 'Voice 1', lang: 'en-US' }]
    });
    const error = new Error('Speak failed');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (TextToSpeech.speak as any).mockRejectedValue(error);

    await provider.init();

    const callback = vi.fn();
    provider.on(callback);

    await provider.play('hello', { voiceId: 'voice1', speed: 1.0 });

    // Wait for promise chain
    await new Promise(r => setTimeout(r, 0));

    expect(callback).toHaveBeenCalledWith(expect.objectContaining({
        type: 'start'
    }));

    expect(callback).toHaveBeenCalledWith(expect.objectContaining({
        type: 'error',
        error: error
    }));
  });

  it('should ignore callback if stopped before speak finishes', async () => {
    // Mock speak to hang until stopped
    let resolveSpeak: (() => void) | null = null;

    // Use mockImplementation so promise is created when speak is called
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (TextToSpeech.speak as any).mockImplementation(() => {
        return new Promise<void>(resolve => {
            resolveSpeak = resolve;
        });
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (TextToSpeech.stop as any).mockImplementation(async () => {
        if (resolveSpeak) resolveSpeak();
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (TextToSpeech.getSupportedVoices as any).mockResolvedValue({
      voices: [{ voiceURI: 'voice1', name: 'Voice 1', lang: 'en-US' }]
    });

    await provider.init();

    const callback = vi.fn();
    provider.on(callback);

    await provider.play('hello', { voiceId: 'voice1', speed: 1.0 });

    expect(TextToSpeech.speak).toHaveBeenCalled();

    // Stop
    provider.stop();

    expect(TextToSpeech.stop).toHaveBeenCalled();

    // Even if speak resolves (due to stop), end should not be emitted because ID changed
    await new Promise(r => setTimeout(r, 0));

    expect(callback).toHaveBeenCalledWith({ type: 'start' });
    expect(callback).not.toHaveBeenCalledWith({ type: 'end' });
  });

  it('should ignore stray events from previous utterance (race condition)', async () => {
    let onRangeStartCallback: (info: { start: number; end: number; word: string }) => void;

    // Capture the listener
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (TextToSpeech.addListener as any).mockImplementation((event: string, callback: any) => {
      if (event === 'onRangeStart') {
        onRangeStartCallback = callback;
      }
      return Promise.resolve({ remove: vi.fn() });
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (TextToSpeech.speak as any).mockResolvedValue(undefined);

    await provider.init();
    const eventSpy = vi.fn();
    provider.on(eventSpy);

    // 1. Play Chapter 1 (Long)
    await provider.play('A long chapter one text...', { voiceId: 'v1', speed: 1 });

    // 2. Play Chapter 2 (Short)
    await provider.play('Short', { voiceId: 'v1', speed: 1 });

    // 3. Simulate stray event from Chapter 1 (index 10, which is > length of "Short")
    if (onRangeStartCallback!) {
      onRangeStartCallback({ start: 10, end: 15, word: 'chapter' });
    }

    // 4. Assert that no boundary event was emitted for index 10
    expect(eventSpy).not.toHaveBeenCalledWith(expect.objectContaining({
      type: 'boundary',
      charIndex: 10
    }));
  });

  it('should hold a single live listener across inits to prevent leaks', async () => {
     const removeSpy = vi.fn();
     // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (TextToSpeech.addListener as any).mockResolvedValue({ remove: removeSpy });

    await provider.init();

    // Call init again
    await provider.init();

    const added = vi.mocked(TextToSpeech.addListener).mock.calls.length;
    expect(added - removeSpy.mock.calls.length).toBe(1);
  });

  describe('regression: nothing is spoken after a stop', () => {
    const OPTIONS = { voiceId: '', speed: 1 };
    let releaseNativeStop: () => void;

    beforeEach(() => {
      vi.mocked(TextToSpeech.speak).mockReset().mockReturnValue(new Promise(() => {}));
      vi.mocked(TextToSpeech.stop).mockReset().mockResolvedValue(undefined);
      vi.mocked(TextToSpeech.stop).mockImplementationOnce(
        () => new Promise<void>(resolve => { releaseNativeStop = resolve; }));
    });

    it.each(['stop', 'pause', 'dispose'] as const)('%s() while play() waits for the native stop wins', async (halt) => {
      const events = vi.fn();
      provider.on(events);

      const outcome = expect(provider.play('hello', OPTIONS)).rejects.toMatchObject({ name: 'AbortError' });
      provider[halt]();
      releaseNativeStop();
      await outcome;

      expect(TextToSpeech.speak).not.toHaveBeenCalled();
      expect(events).not.toHaveBeenCalled();
    });

    it('a newer play() wins over one still waiting for the native stop', async () => {
      const outcome = expect(provider.play('old', OPTIONS)).rejects.toMatchObject({ name: 'AbortError' });
      await provider.play('new', OPTIONS);
      releaseNativeStop();
      await outcome;

      expect(vi.mocked(TextToSpeech.speak).mock.calls.map(([o]) => o.text)).toEqual(['new']);
    });

    it.each(['stop', 'pause', 'dispose'] as const)('a preload arriving after %s() is not queued', async (halt) => {
      const playing = provider.play('hello', OPTIONS);
      releaseNativeStop();
      await playing;
      provider[halt]();
      vi.mocked(TextToSpeech.speak).mockClear();

      await provider.preload('next', OPTIONS);

      expect(TextToSpeech.speak).not.toHaveBeenCalled();
    });
  });

  describe('regression: a queued sentence that fails or goes stale is not adopted', () => {
    const settle = () => new Promise(r => setTimeout(r, 0));
    let finishFirst: () => void;

    beforeEach(async () => {
      vi.mocked(TextToSpeech.stop).mockReset().mockResolvedValue(undefined);
      vi.mocked(TextToSpeech.getSupportedVoices).mockResolvedValue({
        voices: ['a', 'b'].map(id => ({
          voiceURI: id, name: id, lang: 'en-US', default: false, localService: true,
        })),
      });
      vi.mocked(TextToSpeech.speak).mockReset().mockReturnValue(new Promise(() => {}))
        .mockImplementationOnce(() => new Promise<void>(resolve => { finishFirst = resolve; }));
      await provider.init();
      await provider.play('First.', { voiceId: 'a', speed: 1 });
    });

    it('speaks the sentence afresh when queueing it was refused', async () => {
      const events: string[] = [];
      provider.on(e => events.push(e.type));
      vi.mocked(TextToSpeech.speak).mockRejectedValueOnce(new Error('Failed to read text.'));
      await provider.preload('Second.', { voiceId: 'a', speed: 1 });

      finishFirst();
      await settle();
      await provider.play('Second.', { voiceId: 'a', speed: 1 });
      await settle();

      expect(TextToSpeech.speak).toHaveBeenLastCalledWith(
        expect.objectContaining({ text: 'Second.', queueStrategy: 0 }));
      expect(events).toEqual(['end', 'start']);
    });

    it.each([
      ['speed', { voiceId: 'a', speed: 2 }, null, { rate: 2 }],
      ['voice', { voiceId: 'b', speed: 1 }, null, { voice: 1 }],
      ['book language', { voiceId: '', speed: 1 }, 'fr', { lang: 'fr' }],
    ] as const)('speaks the sentence afresh when the %s changed since it was queued', async (_what, options, locale, spoken) => {
      const queuedWith = locale ? options : { voiceId: 'a', speed: 1 };
      await provider.preload('Second.', queuedWith);
      finishFirst();
      await settle();
      if (locale) provider.setLocale(locale);

      await provider.play('Second.', options);

      expect(TextToSpeech.speak).toHaveBeenLastCalledWith(
        expect.objectContaining({ text: 'Second.', queueStrategy: 0, ...spoken }));
    });
  });

  describe('regression: at most one native range listener stays registered', () => {
    let live: number;

    beforeEach(() => {
      live = 0;
      vi.mocked(TextToSpeech.addListener).mockReset().mockImplementation(async () => {
        live++;
        return { remove: async () => { live--; } };
      });
    });

    it('when init() runs twice at once', async () => {
      await Promise.all([provider.init(), provider.init()]);
      expect(live).toBe(1);

      provider.dispose();
      expect(live).toBe(0);
    });

    it('when dispose() lands while init() is still running', async () => {
      const initialized = provider.init();
      provider.dispose();
      await initialized;

      expect(live).toBe(0);
    });
  });

  describe('regression: a sentence longer than the native engine accepts', () => {
    // android.speech.tts.TextToSpeech.getMaxSpeechInputLength()
    const NATIVE_LIMIT = 4000;
    const OPTIONS = { voiceId: '', speed: 1 };
    const settle = () => new Promise(r => setTimeout(r, 0));
    const long = 'yes I said yes '.repeat(600).trim();
    const spokenPieces = () => vi.mocked(TextToSpeech.speak).mock.calls.map(([o]) => o);
    let finish: (() => void)[];

    beforeEach(() => {
      finish = [];
      vi.mocked(TextToSpeech.stop).mockReset().mockResolvedValue(undefined);
      vi.mocked(TextToSpeech.speak).mockReset().mockImplementation(({ text }) =>
        text.length > NATIVE_LIMIT
          ? Promise.reject(new Error('Failed to read text.'))
          : new Promise<void>(resolve => { finish.push(resolve); }));
    });

    it('is spoken whole, in pieces cut between words, and ends once', async () => {
      const events: string[] = [];
      provider.on(e => events.push(e.type));

      await provider.play(long, OPTIONS);
      await settle();

      const pieces = spokenPieces();
      expect(pieces.length).toBeGreaterThan(1);
      expect(pieces.map(p => p.text).join('')).toBe(long);
      expect(pieces.slice(1).every(p => p.text.startsWith(' ') || p.text.startsWith('yes') || /^(I|said) /.test(p.text))).toBe(true);
      expect(pieces.map(p => p.queueStrategy)).toEqual([0, ...pieces.slice(1).map(() => 1)]);
      expect(events).toEqual(['start']);

      finish.slice(0, -1).forEach(f => f());
      await settle();
      expect(events).toEqual(['start']);

      finish.at(-1)!();
      await settle();
      expect(events).toEqual(['start', 'end']);
    });

    it('never cuts a character in half when there is no space to cut at', async () => {
      const emoji = 'a' + '\u{20BB7}'.repeat(3000);
      await provider.play(emoji, OPTIONS);

      const texts = spokenPieces().map(p => p.text);
      expect(texts.join('')).toBe(emoji);
      expect(texts.every(t => t.length <= NATIVE_LIMIT && !/^[\uDC00-\uDFFF]/.test(t))).toBe(true);
    });

    it('is queued ahead in pieces and handed over gaplessly', async () => {
      await provider.play('Short.', OPTIONS);
      await provider.preload(long, OPTIONS);
      finish[0]();
      await settle();
      const queued = spokenPieces().length;

      await provider.play(long, OPTIONS);

      expect(queued).toBeGreaterThan(2);
      expect(spokenPieces()).toHaveLength(queued);
    });
  });

  describe('regression: a failed sentence silences what was queued behind it', () => {
    const OPTIONS = { voiceId: '', speed: 1 };
    const settle = () => new Promise(r => setTimeout(r, 0));

    it('drops the queued sentence, and refuses new ones until the next play()', async () => {
      let fail!: (e: Error) => void;
      vi.mocked(TextToSpeech.stop).mockReset().mockResolvedValue(undefined);
      vi.mocked(TextToSpeech.speak).mockReset().mockReturnValue(new Promise(() => {}))
        .mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { fail = reject; }));
      const events: string[] = [];
      provider.on(e => events.push(e.type));

      await provider.play('First.', OPTIONS);
      await provider.preload('Second.', OPTIONS);
      vi.mocked(TextToSpeech.stop).mockClear();
      vi.mocked(TextToSpeech.speak).mockClear();

      fail(new Error('Failed to read text.'));
      await settle();
      expect(events).toEqual(['start', 'error']);
      expect(TextToSpeech.stop).toHaveBeenCalledTimes(1);

      await provider.preload('Second.', OPTIONS);
      expect(TextToSpeech.speak).not.toHaveBeenCalled();

      await provider.play('Second.', OPTIONS);
      expect(TextToSpeech.speak).toHaveBeenLastCalledWith(
        expect.objectContaining({ text: 'Second.', queueStrategy: 0 }));
    });
  });
});
