import type { ITTSProvider, TTSOptions, TTSEvent, TTSVoice, Unsubscribe } from './types';
import { isPlaybackInterruption } from './types';
import { splitLongSentence } from './splitLongSentence';
import { voiceSpeaksLanguage, voicesForLanguage } from './voiceLanguage';
import { playEarconOscillators } from '../earcons';

/**
 * Chrome cuts a network voice off after about 15 seconds without firing `end`.
 * Chinese is spoken at four to five characters a second: one ordinary long
 * sentence reaches that.
 */
const MAX_NETWORK_CHINESE_CHARS = 50;

/** How long an utterance may take to start; network voices can need a few seconds. */
const START_TIMEOUT_MS = 10_000;

/**
 * The language a script gives away, for engines that pick a voice by utterance
 * language. Latin text stays unmarked so the user's default voice reads it.
 */
function scriptLanguage(text: string): string | undefined {
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) return 'ja-JP';
  if (/\p{Script=Hangul}/u.test(text)) return 'ko-KR';
  if (/\p{Script=Han}/u.test(text)) return 'zh-CN';
  return undefined;
}

/**
 * How far past the slowest plausible reading a sentence may run before it counts
 * as stalled. Many voices report no word boundaries, so a slow one looks just
 * like a dead one and gets much longer than a voice that has been reporting.
 */
const STALL_MARGIN_MS = 60_000;
const STALL_MARGIN_WITH_BOUNDARIES_MS = 10_000;

/**
 * The longest a healthy voice could need for `text`. Generous on purpose: about
 * half normal speed for alphabetic letters, and far more for digits, symbols
 * and ideographs, where one character can be a whole word. A rate above 1 earns no
 * reduction, because many voices cap it.
 */
function slowestReadingMs(text: string, rate: number): number {
  const spoken = text.replace(/\s+/g, '').length;
  const letters = text.match(/[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}]/gu)?.length ?? 0;
  return (letters * 150 + (spoken - letters) * 500) / Math.min(rate || 1, 1);
}

/** The typed rejection for a play() that was stopped or superseded before it started. */
function interruption(): DOMException {
  return new DOMException('Speech interrupted before it started', 'AbortError');
}

/** The sentence currently owned by the provider, and how to give up on its start. */
interface ActiveSpeech {
  /** The sentence's parts, in order: one, unless a network voice needs it cut up. */
  readonly utterances: SpeechSynthesisUtterance[];
  /** Rejects the pending play(); a no-op once it has settled. */
  readonly interrupt: () => void;
  /** The deadline by which started speech must finish or show progress. */
  stallTimer?: ReturnType<typeof setTimeout>;
  /** We paused it. Where pausing ends speech, the browser reports an interruption. */
  paused?: boolean;
}

/**
 * TTS Provider implementation using the browser's native Web Speech API.
 */
export class WebSpeechProvider implements ITTSProvider {
  id = 'local';
  private synth: SpeechSynthesis;
  private voices: SpeechSynthesisVoice[] = [];
  private eventListeners: ((event: TTSEvent) => void)[] = [];
  private voicesLoaded = false;
  /** The voice-list wait in progress, if any. */
  private voicesPending: Promise<void> | null = null;
  /** The browser announced no voices in time; play() must not pay that wait again. */
  private voicesTimedOut = false;
  private audioContext: AudioContext | null = null;
  private disposed = false;
  /** Bumped by every play/stop/dispose, so a play() waiting for voices can tell it lost. */
  private generation = 0;
  /**
   * The speech whose events count. Browsers report a cancelled utterance's
   * end/error late, and Chrome garbage-collects an unreferenced utterance and
   * then never fires its end event, so this is both the filter and the reference.
   */
  private active: ActiveSpeech | null = null;
  /** The active book language; decides who speaks when no voice is chosen. */
  private locale: string | null;

  constructor(locale?: string) {
    this.locale = locale || null;
    this.synth = window.speechSynthesis;
    if (!this.synth) {
      console.warn("WebSpeechProvider: window.speechSynthesis is not available");
    }
  }

  async init(): Promise<void> {
    if (!this.synth) return;
    if (this.voicesLoaded && this.voices.length > 0) return;
    this.refreshVoices();
    if (this.voicesLoaded) return;
    // Concurrent callers share one wait (and one listener).
    this.voicesPending ??= this.waitForVoices().finally(() => { this.voicesPending = null; });
    return this.voicesPending;
  }

  /** Re-read the browser's voice list. */
  private refreshVoices(): void {
    this.voices = this.synth.getVoices();
    if (this.voices.length > 0) this.voicesLoaded = true;
  }

  /** Resolves once the browser announces its voices, or after a second without any. */
  private waitForVoices(): Promise<void> {
    return new Promise((resolve) => {
      let detach = () => {};
      const finish = () => {
        clearTimeout(timeoutId);
        detach();
        this.refreshVoices();
        resolve();
      };
      const timeoutId = setTimeout(() => {
          this.voicesTimedOut = true;
          console.warn('WebSpeechProvider: Voice loading timed out or no voices available.');
          finish();
      }, 1000);
      if (this.synth.addEventListener) {
          this.synth.addEventListener('voiceschanged', finish);
          detach = () => this.synth.removeEventListener('voiceschanged', finish);
      } else {
          const original = this.synth.onvoiceschanged;
          const wrapper = (e: Event) => {
              if (original) original.call(this.synth, e);
              finish();
          };
          this.synth.onvoiceschanged = wrapper;
          detach = () => {
              if (this.synth.onvoiceschanged === wrapper) this.synth.onvoiceschanged = original;
          };
      }
    });
  }

  /** LocaleAware: the active book language, used when no voice is chosen. */
  setLocale(locale: string): void {
    this.locale = locale || null;
  }

  async getVoices(): Promise<TTSVoice[]> {
    if (!this.synth) return [];
    if (!this.voicesLoaded || this.voices.length === 0) {
        const current = this.synth.getVoices();
        if (current.length > 0) {
            this.voices = current;
            this.voicesLoaded = true;
        } else {
            await this.init();
        }
    }
    if (this.voices.length === 0) {
        this.voices = this.synth.getVoices();
        if (this.voices.length > 0) this.voicesLoaded = true;
    }
    // Plain serializable voice metadata; the live SpeechSynthesisVoice stays internal
    // (resolved from `this.voices` by id at play time).
    return this.describeVoices();
  }

  private describeVoices(): TTSVoice[] {
    return this.voices.map(v => ({
      id: v.name,
      name: v.name,
      lang: v.lang,
      provider: 'local'
    }));
  }

  async play(text: string, options: TTSOptions): Promise<void> {
    if (!this.synth) throw new Error("SpeechSynthesis API not available");

    this.cancel();
    const generation = this.generation;

    // Late voices are still picked up; the device default speaks until then.
    if (this.voices.length === 0) this.refreshVoices();
    if (this.voices.length === 0 && !this.voicesTimedOut) await this.init();
    if (generation !== this.generation) throw interruption();

    return new Promise((resolve, reject) => {
        // Some engines drop an utterance without any event. The engine runs playback
        // commands one at a time, so an unsettled play() would block them all.
        const startTimer = setTimeout(() => {
            reject(new Error('Speech synthesis did not start in time'));
            this.cancel();
        }, START_TIMEOUT_MS);
        const speech: ActiveSpeech = {
            utterances: [],
            interrupt: () => {
                clearTimeout(startTimer);
                reject(interruption());
            },
        };
        this.active = speech;
        const isStale = () => this.active !== speech;
        const voice = this.resolveVoice(options.voiceId);
        const chunks = voice?.localService === false && voiceSpeaksLanguage({ id: voice.name, name: voice.name, lang: voice.lang, provider: 'local' }, 'zh')
            ? splitLongSentence(text, MAX_NETWORK_CHINESE_CHARS)
            : [text];
        // Android Chrome picks the speaker from `lang` alone and tags voices
        // `zh_CN`; left unset, `lang` is the page's (English) language, and an
        // English default voice reads a Chinese book.
        const lang = voice?.lang ? voice.lang.replace(/_/g, '-') : this.locale === 'zh' ? 'zh-CN' : scriptLanguage(text);

        // Chrome's network voices, and Android after a screen lock, can go quiet
        // mid-sentence without another event. Nothing else would ever end the
        // sentence, so the reader would show 'playing' in silence for good.
        const expectProgress = (remaining: string, marginMs = STALL_MARGIN_MS) => {
            clearTimeout(speech.stallTimer);
            speech.stallTimer = setTimeout(() => {
                if (isStale()) return;
                this.cancel();
                const message = 'The voice stopped responding';
                this.emit({ type: 'error', error: { error: 'stalled', message, type: 'error' } });
            }, marginMs + slowestReadingMs(remaining, options.speed));
        };

        let started = false;
        const markStarted = () => {
            started = true;
            expectProgress(text);
            clearTimeout(startTimer);
            this.emit({ type: 'start' });
            resolve();
        };
        let chunkEnd = 0;
        chunks.forEach((chunk, i) => {
            // An earlier part already failed or was cancelled.
            if (isStale()) return;
            const utterance = new SpeechSynthesisUtterance(chunk);
            speech.utterances.push(utterance);
            const start = text.indexOf(chunk, chunkEnd);
            const end = chunkEnd = start + chunk.length;
            if (voice) utterance.voice = voice;
            if (lang) utterance.lang = lang;
            // Playback-time rate: local speech has no synthesized artifact (and thus no
            // cache), so the engine legitimately speaks live at the requested rate here.
            utterance.rate = options.speed;
            utterance.onstart = () => {
                if (isStale()) return;
                if (!started) markStarted();
            };
            utterance.onend = () => {
                if (isStale()) return;
                // Text with nothing to pronounce can end without ever starting; report
                // it as an instantly finished sentence so playback moves on.
                if (!started) markStarted();
                if (i < chunks.length - 1) {
                    expectProgress(text.slice(end));
                    return;
                }
                clearTimeout(speech.stallTimer);
                this.active = null;
                this.emit({ type: 'end' });
            };
            utterance.onerror = (e) => {
                if (isStale()) return;
                this.active = null;
                clearTimeout(startTimer);
                clearTimeout(speech.stallTimer);
                // The parts queued behind the failed one are dropped with it.
                if (chunks.length > 1) this.cancel();
                const errorMsg = `SpeechSynthesisError: ${e.error}`;
                if (!started) {
                    // Single-shot contract: a failure to START surfaces through the
                    // rejection ONLY — never additionally as an 'error' event (a
                    // double-signal would make the engine's fallback fire twice).
                    reject(new Error(errorMsg));
                    return;
                }
                // Our own cancel() detaches the utterance first, so an interruption that
                // gets here is someone else's: another app or a browser extension took
                // the voice. Reported under its own code, because the browser's codes
                // mean "deliberate" upstream and playback would show 'playing' in silence.
                if (!speech.paused && isPlaybackInterruption(e)) {
                    const message = 'Something else on this device interrupted the voice';
                    this.emit({ type: 'error', error: { error: 'taken-over', message, type: e.type } });
                    return;
                }
                // Mid-playback failure (after play() resolved): the event channel is
                // the only one left; the engine normalizes interruptions upstream.
                this.emit({
                    type: 'error',
                    error: {
                        error: e.error,
                        message: errorMsg,
                        type: e.type,
                    }
                });
            };
            utterance.onboundary = (e) => {
                if (isStale()) return;
                if (!this.synth.paused) expectProgress(text.slice(start + e.charIndex), STALL_MARGIN_WITH_BOUNDARIES_MS);
                this.emit({ type: 'boundary', charIndex: start + e.charIndex });
            };
            // The browser or OS can pause speech by itself; that silence is no stall.
            utterance.onpause = () => { clearTimeout(speech.stallTimer); };
            utterance.onresume = () => {
                if (!isStale() && started) expectProgress(text.slice(start));
            };

            this.synth.speak(utterance);
        });
    });
  }

  async preload(_text: string, _options: TTSOptions): Promise<void> {
      void _text;
      void _options;
      // No-op
  }

  stop(): void {
    this.cancel();
  }

  pause(): void {
    // Paused speech is silent on purpose; play() starts the sentence afresh.
    if (this.active) {
      clearTimeout(this.active.stallTimer);
      this.active.paused = true;
    }
    if (this.synth && this.synth.speaking) {
      this.synth.pause();
    }
  }

  on(callback: (event: TTSEvent) => void): Unsubscribe {
      this.eventListeners.push(callback);
      return () => {
          this.eventListeners = this.eventListeners.filter(l => l !== callback);
      };
  }

  /** Cancel speech, detach all listeners, release the earcon AudioContext. */
  dispose(): void {
      if (this.disposed) return;
      this.disposed = true;
      this.cancel();
      this.eventListeners = [];
      if (this.audioContext) {
          void this.audioContext.close().catch(() => {});
          this.audioContext = null;
      }
  }

  playEarcon(type: 'bookmark_captured' | 'bookmark_failed'): void {
      // Fallback for WebSpeechProvider (which doesn't use AudioElementPlayer)
      // This will just play the earcon without ducking the native Web Speech API volume
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return;
      if (!this.audioContext) {
          this.audioContext = new AudioContextClass();
      }
      const ctx = this.audioContext;
      // playEarconOscillators resumes a suspended context itself (best-effort, with
      // the rejection swallowed), so no separate resume() here.
      playEarconOscillators(ctx, type);
  }

  /**
   * The live voice for an id. Chrome announces its network voices after the
   * device ones, so a miss re-reads the list before settling for the default.
   */
  private findVoice(voiceId: string): SpeechSynthesisVoice | undefined {
      const find = () => this.voices.find(v => v.name === voiceId);
      const cached = find();
      if (cached || !voiceId) return cached;
      this.refreshVoices();
      return find();
  }

  /**
   * The chosen voice. With none chosen the browser speaks in the PAGE's
   * language, and its English voice skips every Chinese character, so a Chinese
   * book gets the best Chinese voice there is.
   */
  private resolveVoice(voiceId: string): SpeechSynthesisVoice | undefined {
      const chosen = this.findVoice(voiceId);
      if (chosen || this.locale !== 'zh') return chosen;
      const [best] = voicesForLanguage(this.describeVoices(), 'zh');
      return best && this.voices.find(v => v.name === best.id && v.lang === best.lang);
  }

  private emit(event: TTSEvent) {
      if (this.disposed) return;
      this.eventListeners.forEach(l => l(event));
  }

  private cancel() {
    this.generation++;
    // Detach before synth.cancel(): some engines fire the cancelled utterance's
    // events synchronously from inside it.
    const speech = this.active;
    this.active = null;
    clearTimeout(speech?.stallTimer);
    speech?.interrupt();
    if (this.synth) {
      this.synth.cancel();
      // cancel() leaves a paused synthesizer paused (Web Speech spec), and speech
      // queued on one never starts.
      if (this.synth.paused) this.synth.resume();
    }
  }
}
