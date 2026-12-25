import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { WebSpeechProvider } from './WebSpeechProvider';
import { isPlaybackInterruption } from './types';

describe('WebSpeechProvider', () => {
  let provider: WebSpeechProvider;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let mockSynth: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let mockUtterance: any;

  beforeEach(() => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
    const listeners: Record<string, Function[]> = {};

    mockSynth = {
      getVoices: vi.fn().mockReturnValue([]),
      speak: vi.fn(),
      cancel: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      paused: false,
      speaking: false,
      // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
      addEventListener: vi.fn((event: string, callback: Function) => {
         if (!listeners[event]) listeners[event] = [];
         listeners[event].push(callback);
      }),
      // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
      removeEventListener: vi.fn((event: string, callback: Function) => {
         if (listeners[event]) {
             listeners[event] = listeners[event].filter(cb => cb !== callback);
         }
      }),
      // Helper to trigger events
      dispatchEvent: (event: string) => {
          if (listeners[event]) {
              listeners[event].forEach(cb => cb());
          }
      }
    };

    mockUtterance = {
        voice: null,
        rate: 1,
        onstart: null,
        onend: null,
        onerror: null,
        onboundary: null
    };

    global.window.speechSynthesis = mockSynth;

    // Mock SpeechSynthesisUtterance constructor using a regular function so it can be new-ed
    global.SpeechSynthesisUtterance = vi.fn(function() {
        return mockUtterance;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any;

    provider = new WebSpeechProvider();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('init', () => {
    it('should resolve immediately if voices are already loaded', async () => {
      mockSynth.getVoices.mockReturnValue([{ name: 'Voice 1', lang: 'en-US' }]);
      await provider.init();
      expect(mockSynth.getVoices).toHaveBeenCalled();
    });

    it('should resolve on timeout if voices never load', async () => {
      vi.useFakeTimers();
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const initPromise = provider.init();
      vi.runAllTimers();
      await initPromise;
      expect(console.warn).toHaveBeenCalledWith('WebSpeechProvider: Voice loading timed out or no voices available.');
      vi.useRealTimers();
    });

    it('should wait for onvoiceschanged if voices are not loaded', async () => {
       mockSynth.getVoices.mockReturnValueOnce([]).mockReturnValueOnce([{ name: 'Voice 1' }]);

       const initPromise = provider.init();

       // simulate voices changed using dispatchEvent helper
       mockSynth.dispatchEvent('voiceschanged');

       await initPromise;
       expect(mockSynth.getVoices).toHaveBeenCalled();
       expect(mockSynth.addEventListener).toHaveBeenCalledWith('voiceschanged', expect.any(Function));
       expect(mockSynth.removeEventListener).toHaveBeenCalledWith('voiceschanged', expect.any(Function));
    });
  });

  describe('regression: voiceschanged listeners pile up', () => {
      const countCalls = (fn: { mock: { calls: unknown[][] } }) => fn.mock.calls.length;

      it('detaches the listener when voice loading times out', async () => {
          vi.useFakeTimers();
          vi.spyOn(console, 'warn').mockImplementation(() => {});
          try {
              const init = provider.init();
              await vi.advanceTimersByTimeAsync(1000);
              await init;
              expect(countCalls(mockSynth.addEventListener)).toBe(1);
              expect(countCalls(mockSynth.removeEventListener)).toBe(1);
          } finally {
              vi.useRealTimers();
          }
      });

      it('shares one wait between concurrent init() calls', async () => {
          const both = Promise.all([provider.init(), provider.init()]);
          expect(countCalls(mockSynth.addEventListener)).toBe(1);
          mockSynth.dispatchEvent('voiceschanged');
          await both;
      });
  });


  describe('regression: a device with no voices does not collect listeners', () => {
    it('detaches the voiceschanged listener when the wait times out', async () => {
      vi.useFakeTimers();
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      for (let i = 0; i < 3; i++) {
        const init = provider.init();
        await vi.runAllTimersAsync();
        await init;
      }
      vi.useRealTimers();
      expect(mockSynth.addEventListener).toHaveBeenCalledTimes(3);
      expect(mockSynth.removeEventListener).toHaveBeenCalledTimes(3);
    });

    it('waits for voices once, not before every sentence, and still finds late ones', async () => {
      vi.useFakeTimers();
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      mockSynth.speak.mockImplementation(() => mockUtterance.onstart());

      const first = provider.play('one', { voiceId: 'Late', speed: 1 });
      await vi.runAllTimersAsync();
      await first;
      // Speaking keeps a watchdog timer; a sentence that ends leaves none.
      mockSynth.speak.mockImplementation(() => { mockUtterance.onstart(); mockUtterance.onend(); });

      // No timer is advanced here: a second wait would never settle.
      await provider.play('two', { voiceId: 'Late', speed: 1 });
      expect(vi.getTimerCount()).toBe(0);
      expect(mockUtterance.voice).toBeNull();

      const late = { name: 'Late', lang: 'en-US' };
      mockSynth.getVoices.mockReturnValue([late]);
      await provider.play('three', { voiceId: 'Late', speed: 1 });
      expect(mockUtterance.voice).toBe(late);
      vi.useRealTimers();
    });

    it('restores onvoiceschanged where addEventListener is missing', async () => {
      vi.useFakeTimers();
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const original = vi.fn();
      mockSynth.addEventListener = undefined;
      mockSynth.onvoiceschanged = original;
      const init = provider.init();
      await vi.runAllTimersAsync();
      await init;
      vi.useRealTimers();
      expect(mockSynth.onvoiceschanged).toBe(original);
    });
  });

  describe('getVoices', () => {
      it('should return formatted voices', async () => {
          const rawVoices = [{ name: 'Voice 1', lang: 'en-US' }];
          mockSynth.getVoices.mockReturnValue(rawVoices);

          const voices = await provider.getVoices();
          expect(voices).toEqual([{
              id: 'Voice 1',
              name: 'Voice 1',
              lang: 'en-US',
              provider: 'local'
          }]);
      });
  });

  describe('play', () => {
      it('should speak and emit events', async () => {
          const rawVoices = [{ name: 'Voice 1', lang: 'en-US' }];
          mockSynth.getVoices.mockReturnValue(rawVoices);
          await provider.init();

          const callback = vi.fn();
          provider.on(callback);

          const playPromise = provider.play('test text', { voiceId: 'Voice 1', speed: 1.5 });

          // Verify setup before resolution
          expect(mockSynth.cancel).toHaveBeenCalled();
          expect(global.SpeechSynthesisUtterance).toHaveBeenCalledWith('test text');
          expect(mockUtterance.voice).toBe(rawVoices[0]);
          expect(mockUtterance.rate).toBe(1.5);
          expect(mockSynth.speak).toHaveBeenCalledWith(mockUtterance);

          // Trigger onstart to resolve promise
          if (mockUtterance.onstart) mockUtterance.onstart();

          await expect(playPromise).resolves.toBeUndefined();
          expect(callback).toHaveBeenCalledWith({ type: 'start' });

          // Test events
          if (mockUtterance.onend) mockUtterance.onend();
          expect(callback).toHaveBeenCalledWith({ type: 'end' });
      });

      it('rejects a failure to start through the promise ONLY (single-shot, 5a-PR2)', async () => {
          const rawVoices = [{ name: 'Voice 1', lang: 'en-US' }];
          mockSynth.getVoices.mockReturnValue(rawVoices);
          await provider.init();

          const callback = vi.fn();
          provider.on(callback);

          const playPromise = provider.play('text', { voiceId: 'Voice 1', speed: 1.0 });

          const errorEvent = { error: 'some error' };
          if (mockUtterance.onerror) mockUtterance.onerror(errorEvent);

          // The rejection is the one and only signal for a start failure — a
          // double-signal would make the engine's fallback fire twice.
          await expect(playPromise).rejects.toThrow('SpeechSynthesisError: some error');
          expect(callback).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
      });

      it('emits mid-playback failures (after start) as an error event', async () => {
          const rawVoices = [{ name: 'Voice 1', lang: 'en-US' }];
          mockSynth.getVoices.mockReturnValue(rawVoices);
          await provider.init();

          const callback = vi.fn();
          provider.on(callback);

          const playPromise = provider.play('text', { voiceId: 'Voice 1', speed: 1.0 });
          if (mockUtterance.onstart) mockUtterance.onstart();
          await playPromise;

          const errorEvent = { error: 'audio-hardware', type: 'error' };
          if (mockUtterance.onerror) mockUtterance.onerror(errorEvent);

          expect(callback).toHaveBeenCalledWith({
              type: 'error',
              error: {
                  error: 'audio-hardware',
                  message: 'SpeechSynthesisError: audio-hardware',
                  type: 'error',
              },
          });
      });
  });

  describe('regression: a Chinese book is not spoken in the page language', () => {
      const voices = [{ name: 'Samantha', lang: 'en-US' }, { name: 'Sinji', lang: 'zh-HK' }, { name: 'Chinese China', lang: 'zh_CN' }];

      const speak = async (voiceId: string, text = '你好') => {
          await provider.init();
          const started = provider.play(text, { voiceId, speed: 1 });
          mockUtterance.onstart();
          await started;
      };

      it('uses a Mandarin voice when none is chosen', async () => {
          mockSynth.getVoices.mockReturnValue(voices);
          provider.setLocale('zh');
          await speak('');
          expect(mockUtterance.voice).toBe(voices[2]);
          expect(mockUtterance.lang).toBe('zh-CN');
      });

      it('sends the language of the chosen voice', async () => {
          mockSynth.getVoices.mockReturnValue(voices);
          await speak('Sinji');
          expect(mockUtterance.lang).toBe('zh-HK');
      });

      it('leaves the voice to the browser for an English book', async () => {
          mockSynth.getVoices.mockReturnValue(voices);
          provider.setLocale('en');
          await speak('', 'Hello');
          expect(mockUtterance.voice).toBeNull();
          expect(mockUtterance.lang).toBeUndefined();
      });
  });

  describe('regression: Chrome cuts long Chinese sentences off after 15 seconds', () => {
      const text = `${'山'.repeat(40)}，${'水'.repeat(40)}。`;
      const playWith = async (localService: boolean) => {
          const spoken: { text: string; onstart?: () => void; onend?: () => void; onerror?: (e: { error: string }) => void }[] = [];
          vi.mocked(global.SpeechSynthesisUtterance).mockImplementation(function (chunk?: string) {
              const utterance = { text: chunk ?? '' };
              spoken.push(utterance);
              return utterance as unknown as SpeechSynthesisUtterance;
          });
          mockSynth.getVoices.mockReturnValue([{ name: 'Google 普通话', lang: 'zh-CN', localService }]);
          await provider.init();
          const started = provider.play(text, { voiceId: 'Google 普通话', speed: 1 });
          spoken[0].onstart?.();
          await started;
          return spoken;
      };

      it('queues a network voice in short chunks and ends once', async () => {
          const events = vi.fn();
          provider.on(events);
          const spoken = await playWith(false);
          expect(spoken.map((u) => u.text)).toEqual([`${'山'.repeat(40)}，`, `${'水'.repeat(40)}。`]);

          spoken[0].onend?.();
          spoken[1].onstart?.();
          expect(events.mock.calls).toEqual([[{ type: 'start' }]]);
          spoken[1].onend?.();
          expect(events).toHaveBeenLastCalledWith({ type: 'end' });
      });

      it('drops the queued chunks after a failure and reports it once', async () => {
          const events = vi.fn();
          provider.on(events);
          const spoken = await playWith(false);
          mockSynth.cancel.mockClear();
          spoken[0].onerror?.({ error: 'network' });
          spoken[1].onerror?.({ error: 'canceled' });
          expect(mockSynth.cancel).toHaveBeenCalledOnce();
          expect(events.mock.calls.filter(([e]) => e.type === 'error')).toHaveLength(1);
      });

      it('speaks a local voice in one piece', async () => {
          expect((await playWith(true)).map((u) => u.text)).toEqual([text]);
      });
  });

  describe('regression: playEarcon on a suspended context', () => {
      it('resumes once and swallows a rejected resume() (no unhandled rejection)', async () => {
          const resume = vi.fn().mockRejectedValue(new Error('InvalidStateError'));
          const ctx = {
              state: 'suspended',
              currentTime: 0,
              resume,
              close: vi.fn().mockResolvedValue(undefined),
              destination: {},
              createOscillator: vi.fn(() => ({
                  type: 'sine',
                  frequency: { setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
                  connect: vi.fn(),
                  start: vi.fn(),
                  stop: vi.fn(),
                  onended: null,
              })),
              createGain: vi.fn(() => ({
                  gain: {
                      setValueAtTime: vi.fn(),
                      linearRampToValueAtTime: vi.fn(),
                      exponentialRampToValueAtTime: vi.fn(),
                      setTargetAtTime: vi.fn(),
                      cancelScheduledValues: vi.fn(),
                  },
                  connect: vi.fn(),
                  disconnect: vi.fn(),
              })),
          };
          vi.stubGlobal('AudioContext', vi.fn(function () { return ctx; }));
          try {
              provider.playEarcon('bookmark_captured');
              // Let the rejected promise settle; an unswallowed rejection fails the run.
              await new Promise((r) => setTimeout(r, 0));
              expect(resume).toHaveBeenCalledTimes(1);
          } finally {
              vi.unstubAllGlobals();
          }
      });
  });

  describe('utterance lifecycle regressions', () => {
      const VOICE = { name: 'Voice 1', lang: 'en-US' };
      const OPTIONS = { voiceId: 'Voice 1', speed: 1 };
      let spoken: SpeechSynthesisUtterance[];
      let events: string[];

      const fireStart = (u: SpeechSynthesisUtterance) => u.onstart?.({} as SpeechSynthesisEvent);
      const fireEnd = (u: SpeechSynthesisUtterance) => u.onend?.({} as SpeechSynthesisEvent);
      const fireBoundary = (u: SpeechSynthesisUtterance) => u.onboundary?.({ charIndex: 3 } as SpeechSynthesisEvent);
      const fireError = (u: SpeechSynthesisUtterance, error: SpeechSynthesisErrorCode) =>
          u.onerror?.({ error, type: 'error' } as SpeechSynthesisErrorEvent);
      /** What play() settled with; 'pending' if it has not settled yet. */
      const outcome = (p: Promise<void>): Promise<unknown> => Promise.race([
          p.then(() => 'resolved', (e: unknown) => e),
          new Promise((r) => setTimeout(() => r('pending'), 0)),
      ]);

      beforeEach(() => {
          spoken = [];
          events = [];
          // Unlike the shared stub above, every utterance is its own object here.
          vi.mocked(global.SpeechSynthesisUtterance).mockImplementation(function (text?: string) {
              return { text } as SpeechSynthesisUtterance;
          });
          mockSynth.getVoices.mockReturnValue([VOICE]);
          mockSynth.speak.mockImplementation((u: SpeechSynthesisUtterance) => { spoken.push(u); });
          provider.on((e) => events.push(e.type));
      });

      describe('regression: late events from a cancelled utterance', () => {
          it('do not end, fail or move the sentence that replaced it', async () => {
              const first = provider.play('one', OPTIONS);
              await vi.waitFor(() => expect(spoken).toHaveLength(1));
              fireStart(spoken[0]);
              await first;
              const second = provider.play('two', OPTIONS);
              fireStart(spoken[1]);
              await second;
              events.length = 0;

              fireBoundary(spoken[0]);
              fireEnd(spoken[0]);
              fireError(spoken[0], 'interrupted');
              expect(events).toEqual([]);

              fireEnd(spoken[1]);
              expect(events).toEqual(['end']);
          });

          it('are ignored after stop()', async () => {
              const play = provider.play('one', OPTIONS);
              await vi.waitFor(() => expect(spoken).toHaveLength(1));
              fireStart(spoken[0]);
              await play;
              provider.stop();
              events.length = 0;
              fireEnd(spoken[0]);
              expect(events).toEqual([]);
          });
      });

      describe('regression: play() stopped or superseded before it starts', () => {
          it('rejects as an interruption when the engine reports "canceled"', async () => {
              await provider.init();
              const play = provider.play('one', OPTIONS);
              mockSynth.cancel.mockImplementation(() => fireError(spoken[0], 'canceled'));
              provider.stop();
              expect(isPlaybackInterruption(await outcome(play))).toBe(true);
          });

          it('rejects as an interruption when the engine fires no event at all', async () => {
              await provider.init();
              const first = provider.play('one', OPTIONS);
              const second = provider.play('two', OPTIONS);
              expect(isPlaybackInterruption(await outcome(first))).toBe(true);
              fireStart(spoken[1]);
              expect(await outcome(second)).toBe('resolved');
          });

          it('never speaks a sentence stopped while voices were loading', async () => {
              mockSynth.getVoices.mockReturnValue([]);
              const play = provider.play('one', OPTIONS);
              provider.stop();
              mockSynth.getVoices.mockReturnValue([VOICE]);
              mockSynth.dispatchEvent('voiceschanged');
              expect(isPlaybackInterruption(await outcome(play))).toBe(true);
              expect(spoken).toEqual([]);
          });
      });

      describe('regression: play() after pause()', () => {
          it('starts on a synthesizer whose cancel() leaves it paused', async () => {
              await provider.init();
              mockSynth.speaking = true;
              mockSynth.pause.mockImplementation(() => { mockSynth.paused = true; });
              mockSynth.resume.mockImplementation(() => { mockSynth.paused = false; });
              mockSynth.speak.mockImplementation((u: SpeechSynthesisUtterance) => {
                  if (!mockSynth.paused) queueMicrotask(() => fireStart(u));
              });

              provider.pause();
              expect(await outcome(provider.play('one', OPTIONS))).toBe('resolved');
          });
      });

      describe('regression: an utterance that never fires start', () => {
          it('counts as an instantly finished sentence when it ends', async () => {
              await provider.init();
              const play = provider.play('***', OPTIONS);
              fireEnd(spoken[0]);
              expect(await outcome(play)).toBe('resolved');
              expect(events).toEqual(['start', 'end']);
          });

          it('fails, and is cancelled, when the engine stays silent', async () => {
              await provider.init();
              vi.useFakeTimers();
              try {
                  let settled: unknown = 'pending';
                  provider.play('one', OPTIONS).catch((e: unknown) => { settled = e; });
                  mockSynth.cancel.mockClear();
                  await vi.advanceTimersByTimeAsync(60_000);

                  expect(settled).toBeInstanceOf(Error);
                  expect(isPlaybackInterruption(settled)).toBe(false);
                  expect(mockSynth.cancel).toHaveBeenCalledTimes(1);
                  fireStart(spoken[0]);
                  expect(events).toEqual([]);
              } finally {
                  vi.useRealTimers();
              }
          });

          it('does not time out a sentence that started and is still being read', async () => {
              await provider.init();
              vi.useFakeTimers();
              try {
                  const play = provider.play('a long sentence', OPTIONS);
                  fireStart(spoken[0]);
                  await play;
                  mockSynth.cancel.mockClear();
                  await vi.advanceTimersByTimeAsync(60_000);
                  expect(mockSynth.cancel).not.toHaveBeenCalled();
              } finally {
                  vi.useRealTimers();
              }
          });
      });

      describe('regression: a voice the browser announces late', () => {
          it('is used once chosen, instead of the default voice', async () => {
              await provider.init();
              const late = { name: 'Google US English', lang: 'en-US' };
              mockSynth.getVoices.mockReturnValue([VOICE, late]);

              const play = provider.play('one', { voiceId: late.name, speed: 1 });
              expect(spoken[0].voice).toBe(late);
              fireStart(spoken[0]);
              await play;
          });
      });

      describe('regression: a browser that lists no voices', () => {
          it('waits for voices once, not before every sentence', async () => {
              vi.useFakeTimers();
              vi.spyOn(console, 'warn').mockImplementation(() => {});
              mockSynth.getVoices.mockReturnValue([]);
              try {
                  const first = provider.play('one', OPTIONS);
                  await vi.advanceTimersByTimeAsync(1000);
                  fireStart(spoken[0]);
                  await first;

                  const second = provider.play('two', OPTIONS);
                  await vi.advanceTimersByTimeAsync(0);
                  expect(spoken).toHaveLength(2);
                  fireStart(spoken[1]);
                  await second;
              } finally {
                  vi.useRealTimers();
              }
          });
      });
  });

  describe('playback controls', () => {
      it('stop should cancel synthesis', () => {
          provider.stop();
          expect(mockSynth.cancel).toHaveBeenCalled();
      });

      it('pause should pause synthesis if speaking', () => {
          mockSynth.speaking = true;
          provider.pause();
          expect(mockSynth.pause).toHaveBeenCalled();
      });

      it('dispose cancels synthesis and detaches listeners (no events after dispose)', async () => {
          mockSynth.getVoices.mockReturnValue([{ name: 'Voice 1', lang: 'en-US' }]);
          await provider.init();

          const events: string[] = [];
          provider.on((e) => events.push(e.type));

          provider.dispose();
          expect(mockSynth.cancel).toHaveBeenCalled();

          // Driving the (now-detached) provider must not reach the listener.
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (provider as any).emit({ type: 'start' });
          expect(events).toEqual([]);
      });
  });

  describe('regression: a dropped long sentence does not cancel the next one', () => {
      it('leaves newer speech alone when an old chunk reports interrupted', async () => {
          mockSynth.getVoices.mockReturnValue([{ name: 'Google 普通话', lang: 'zh-CN', localService: false }]);
          const spoken: Array<{ onstart: () => void; onerror: (e: { error: string }) => void }> = [];
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          global.SpeechSynthesisUtterance = vi.fn(function() { return { ...mockUtterance }; }) as any;
          mockSynth.speak.mockImplementation((u: (typeof spoken)[number]) => spoken.push(u));
          await provider.init();

          const first = provider.play('他说了很多话，'.repeat(20), { voiceId: 'Google 普通话', speed: 1 });
          await Promise.resolve();
          const old = spoken[0];
          old.onstart();
          await first;

          void provider.play('下一句。', { voiceId: 'Google 普通话', speed: 1 });
          const cancels = mockSynth.cancel.mock.calls.length;
          // Chrome reports the cancelled utterance after the new one is queued.
          old.onerror({ error: 'interrupted' });

          expect(mockSynth.cancel.mock.calls.length).toBe(cancels);
      });
  });

  describe('regression: text with no matching voice keeps its language', () => {
    it.each([
      ['他走进了房间。', 'zh-CN'],
      ['彼は部屋に入った。', 'ja-JP'],
      ['그는 방에 들어갔다.', 'ko-KR'],
      ['He walked into the room.', undefined],
    ])('asks the browser for %s as %s', async (text, lang) => {
      mockSynth.getVoices.mockReturnValue([{ name: 'English', lang: 'en-US' }]);
      mockSynth.speak.mockImplementation(() => mockUtterance.onstart());

      await provider.play(text, { voiceId: '', speed: 1 });

      expect(mockUtterance.lang).toBe(lang);
    });
  });
});
