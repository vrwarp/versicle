
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AudioElementPlayer } from './AudioElementPlayer';

describe('AudioElementPlayer', () => {
  let player: AudioElementPlayer;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let mockAudio: any;

  beforeEach(() => {
    mockAudio = {
      play: vi.fn().mockResolvedValue(undefined),
      pause: vi.fn(),
      src: '',
      currentTime: 0,
      volume: 1,
      playbackRate: 1,
      defaultPlaybackRate: 1,
      ontimeupdate: null,
      onended: null,
      onerror: null,
      duration: 100,
    };

    // Stub Global Audio with a class-like function
    vi.stubGlobal('Audio', class {
        constructor() {
            return mockAudio;
        }
    });

    if (!global.URL) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        global.URL = { createObjectURL: vi.fn(), revokeObjectURL: vi.fn() } as any;
    } else {
        global.URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-url');
    }

    player = new AudioElementPlayer();
  });

  it('should play a blob', async () => {
    const blob = new Blob(['test'], { type: 'audio/wav' });
    await player.playBlob(blob);
    expect(mockAudio.src).toBe('blob:mock-url');
    expect(mockAudio.play).toHaveBeenCalled();
  });

  it('should play a url', async () => {
    const url = 'http://example.com/audio.mp3';
    await player.playUrl(url);
    expect(mockAudio.src).toBe(url);
    expect(mockAudio.play).toHaveBeenCalled();
  });

  it('should pause', () => {
    player.pause();
    expect(mockAudio.pause).toHaveBeenCalled();
  });

  it('should resume', async () => {
    await player.resume();
    expect(mockAudio.play).toHaveBeenCalled();
  });

  it('should stop', () => {
    player.stop();
    expect(mockAudio.pause).toHaveBeenCalled();
    expect(mockAudio.currentTime).toBe(0);
  });

  it('should set volume', () => {
    player.setVolume(0.5);
    expect(mockAudio.volume).toBe(0.5);
  });

  it('should set playback rate', () => {
    player.setRate(1.5);
    expect(mockAudio.playbackRate).toBe(1.5);
  });

  describe('regression: speed policy — rate survives source loads', () => {
    it('pins defaultPlaybackRate so the media load algorithm cannot reset the rate', () => {
      player.setRate(1.5);
      // The load algorithm resets playbackRate to defaultPlaybackRate when a new
      // src is assigned; pinning both keeps the rate across sentence loads.
      expect(mockAudio.playbackRate).toBe(1.5);
      expect(mockAudio.defaultPlaybackRate).toBe(1.5);
    });
  });

  it('should handle time updates', () => {
      const callback = vi.fn();
      player.setOnTimeUpdate(callback);

      // Simulate time update
      mockAudio.currentTime = 10;
      if (mockAudio.ontimeupdate) {
          mockAudio.ontimeupdate(new Event('timeupdate'));
      }

      expect(callback).toHaveBeenCalledWith(10);
  });

  it('should handle ended event', () => {
      const callback = vi.fn();
      player.setOnEnded(callback);

      if (mockAudio.onended) {
          mockAudio.onended(new Event('ended'));
      }

      expect(callback).toHaveBeenCalled();
  });

  describe('regression: a sink error must not strand the segment object URL', () => {
      // playBlob/playUrl/stop/onended all revoke the current object URL, so
      // onerror must too. The engine's recovery swaps to a local provider that
      // never touches this sink, so nothing else would revoke it — a provider
      // failing repeatedly would strand one blob per failure.
      const MEDIA_ERROR = { code: 3, message: 'decode' };
      const realRevoke = global.URL.revokeObjectURL;
      afterEach(() => { global.URL.revokeObjectURL = realRevoke; });

      it('revokes the failed segment URL and still forwards the MediaError', async () => {
          const revoke = vi.fn();
          global.URL.revokeObjectURL = revoke;
          const onError = vi.fn();
          player.setOnError(onError);

          await player.playBlob(new Blob(['segment'], { type: 'audio/wav' }));
          expect(revoke).not.toHaveBeenCalled();

          mockAudio.error = MEDIA_ERROR;
          mockAudio.onerror(new Event('error'));

          expect(revoke).toHaveBeenCalledWith('blob:mock-url');
          // Same argument, delivered AFTER the cleanup — the order onended uses.
          expect(onError).toHaveBeenCalledWith(MEDIA_ERROR);
          expect(revoke.mock.invocationCallOrder[0])
              .toBeLessThan(onError.mock.invocationCallOrder[0]);

          // The handle is gone, so a later stop cannot revoke it a second time.
          player.stop();
          expect(revoke).toHaveBeenCalledTimes(1);
      });

      it('a revoke that throws cannot swallow the error callback', async () => {
          const revoke = vi.fn(() => { throw new Error('revoke failed'); });
          global.URL.revokeObjectURL = revoke;
          const onError = vi.fn();
          player.setOnError(onError);

          await player.playBlob(new Blob(['segment'], { type: 'audio/wav' }));
          expect(() => mockAudio.onerror(new Event('error'))).not.toThrow();

          expect(revoke).toHaveBeenCalledWith('blob:mock-url');
          expect(onError).toHaveBeenCalledTimes(1);
      });
  });
  describe('regression: Web Audio promises must not escape as unhandled rejections', () => {
      // resume()/close() reject on a closed context. Both are best-effort
      // (ducking / teardown), so a rejection must be swallowed, not surfaced.
      it('playEarcon tolerates a rejecting resume() and destroy() a rejecting close()', async () => {
          const param = {
              value: 1,
              cancelScheduledValues: vi.fn(),
              setValueAtTime: vi.fn(),
              linearRampToValueAtTime: vi.fn(),
              exponentialRampToValueAtTime: vi.fn(),
          };
          // A rejection handler must be attached to each returned promise.
          const resumeResult = Promise.reject(new Error('closed'));
          const closeResult = Promise.reject(new Error('already closed'));
          const resumeThen = vi.spyOn(resumeResult, 'then');
          const closeThen = vi.spyOn(closeResult, 'then');
          const node = () => ({ connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), frequency: param, gain: param });
          const ctx = {
              state: 'suspended',
              currentTime: 0,
              destination: {},
              resume: vi.fn(() => resumeResult),
              close: vi.fn(() => closeResult),
              createGain: vi.fn(node),
              createOscillator: vi.fn(node),
              createMediaElementSource: vi.fn(node),
          };
          vi.stubGlobal('AudioContext', function () { return ctx; });
          // jsdom's window is the global here; make sure the lookup sees the stub.
          (window as unknown as { AudioContext: unknown }).AudioContext = (globalThis as unknown as { AudioContext: unknown }).AudioContext;

          player.playEarcon('bookmark_captured');
          player.destroy();
          await new Promise((resolve) => setTimeout(resolve, 0));

          expect(ctx.resume).toHaveBeenCalled();
          expect(ctx.close).toHaveBeenCalled();
          expect(resumeThen).toHaveBeenCalledWith(undefined, expect.any(Function));
          expect(closeThen).toHaveBeenCalledWith(undefined, expect.any(Function));
      });
  });

  describe('regression: a stopped source stays silent', () => {
      // The element queues `ended` and `error` as tasks, so one can still arrive
      // after the stop() that made it irrelevant.
      it('drops a late ended or error, then reports them again for the next source', async () => {
          const onEnded = vi.fn();
          const onError = vi.fn();
          player.setOnEnded(onEnded);
          player.setOnError(onError);

          await player.playBlob(new Blob(['a']));
          player.stop();
          mockAudio.onended(new Event('ended'));
          mockAudio.onerror(new Event('error'));
          expect(onEnded).not.toHaveBeenCalled();
          expect(onError).not.toHaveBeenCalled();

          await player.playBlob(new Blob(['b']));
          mockAudio.onended(new Event('ended'));
          mockAudio.onerror(new Event('error'));
          expect(onEnded).toHaveBeenCalledTimes(1);
          expect(onError).toHaveBeenCalledTimes(1);
      });
  });

  describe('regression: speech stays audible after the audio context is suspended', () => {
      it.each(['suspended', 'interrupted'])('resumes a context left %s before playing', async (state) => {
          const param = {
              value: 1,
              cancelScheduledValues: vi.fn(),
              setValueAtTime: vi.fn(),
              linearRampToValueAtTime: vi.fn(),
              exponentialRampToValueAtTime: vi.fn(),
          };
          const node = () => ({ connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), frequency: param, gain: param });
          const ctx = {
              state: 'running',
              currentTime: 0,
              destination: {},
              resume: vi.fn().mockResolvedValue(undefined),
              close: vi.fn().mockResolvedValue(undefined),
              createGain: vi.fn(node),
              createOscillator: vi.fn(node),
              createMediaElementSource: vi.fn(node),
          };
          vi.stubGlobal('AudioContext', function () { return ctx; });

          // The first earcon routes the element through the context for good.
          player.playEarcon('bookmark_captured');
          expect(ctx.resume).not.toHaveBeenCalled();

          ctx.state = state;
          await player.playBlob(new Blob(['next sentence']));
          expect(ctx.resume).toHaveBeenCalledTimes(1);
      });
  });
});
