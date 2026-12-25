import type { ITTSProvider, TTSOptions, TTSEvent, TTSVoice, Unsubscribe } from './types';
import { splitLongSentence } from './splitLongSentence';
import { voiceSpeaksLanguage, voicesForLanguage } from './voiceLanguage';
import { playEarconOscillators } from '../earcons';

/**
 * Chrome cuts a network voice off after about 15 seconds without firing `end`,
 * so playback hangs there. Chinese is spoken at four to five characters a
 * second: one ordinary long sentence reaches that.
 */
const MAX_NETWORK_CHINESE_CHARS = 50;

/**
 * TTS Provider implementation using the browser's native Web Speech API.
 */
export class WebSpeechProvider implements ITTSProvider {
  id = 'local';
  private synth: SpeechSynthesis;
  private voices: SpeechSynthesisVoice[] = [];
  private eventListeners: ((event: TTSEvent) => void)[] = [];
  private voicesLoaded = false;
  /** A full wait for voices ended empty; play() must not repeat it per sentence. */
  private voiceWaitTimedOut = false;
  private audioContext: AudioContext | null = null;
  private disposed = false;
  /** Counts cancels, so a late event of dropped speech cannot cancel newer speech. */
  private generation = 0;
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

    return new Promise((resolve) => {
      let resolved = false;
      let timeoutId: ReturnType<typeof setTimeout> | null = null;
      let detach = () => {};

      const finish = () => {
        if (resolved) return;
        resolved = true;
        if (timeoutId) {
          clearTimeout(timeoutId);
          timeoutId = null;
        }
        // Every settle path detaches, the timeout included: a device with no voices
        // re-runs init() on each play().
        detach();
        this.voices = this.synth.getVoices();
        if (this.voices.length > 0) this.voicesLoaded = true;
        resolve();
      };
      const currentVoices = this.synth.getVoices();
      if (currentVoices.length > 0) {
        finish();
        return;
      }
      const onVoicesChanged = () => {
        finish();
      };
      if (this.synth.addEventListener) {
          this.synth.addEventListener('voiceschanged', onVoicesChanged);
          detach = () => this.synth.removeEventListener('voiceschanged', onVoicesChanged);
      } else {
          const original = this.synth.onvoiceschanged;
          const wrapper = (e: Event) => {
              if (original) original.call(this.synth, e);
              onVoicesChanged();
          };
          this.synth.onvoiceschanged = wrapper;
          detach = () => {
              if (this.synth.onvoiceschanged === wrapper) this.synth.onvoiceschanged = original;
          };
      }
      timeoutId = setTimeout(() => {
          if (!resolved) {
              console.warn('WebSpeechProvider: Voice loading timed out or no voices available.');
              this.voiceWaitTimedOut = true;
              finish();
          }
      }, 1000);
    });
  }

  /** LocaleAware: the active book language, used when no voice is chosen. */
  setLocale(locale: string): void {
    this.locale = locale || null;
  }

  /**
   * The chosen voice. With none chosen the browser speaks in the PAGE's
   * language, and its English voice skips every Chinese character, so a Chinese
   * book gets the best Chinese voice there is.
   */
  private resolveVoice(voiceId: string): SpeechSynthesisVoice | undefined {
    const chosen = this.voices.find(v => v.name === voiceId);
    if (chosen || this.locale !== 'zh') return chosen;
    const [best] = voicesForLanguage(this.describeVoices(), 'zh');
    return best && this.voices.find(v => v.name === best.id && v.lang === best.lang);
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

    if (this.voices.length === 0) {
      if (this.voiceWaitTimedOut) {
        // Late voices are still picked up; the device default speaks until then.
        this.voices = this.synth.getVoices();
        this.voicesLoaded = this.voices.length > 0;
      } else {
        await this.init();
      }
    }
    const generation = this.generation;

    return new Promise((resolve, reject) => {
        const voice = this.resolveVoice(options.voiceId);
        const chunks = voice?.localService === false && voiceSpeaksLanguage({ id: voice.name, name: voice.name, lang: voice.lang, provider: 'local' }, 'zh')
            ? splitLongSentence(text, MAX_NETWORK_CHINESE_CHARS)
            : [text];

        let started = false;
        let failed = false;
        let offset = 0;
        chunks.forEach((chunk, i) => {
            const utterance = new SpeechSynthesisUtterance(chunk);
            const start = text.indexOf(chunk, offset);
            offset = start + chunk.length;
            if (voice) utterance.voice = voice;
            // Android Chrome picks the speaker from `lang` alone and tags voices
            // `zh_CN`; left unset, `lang` is the page's (English) language.
            if (voice?.lang) utterance.lang = voice.lang.replace(/_/g, '-');
            else if (this.locale === 'zh') utterance.lang = 'zh-CN';
            // Playback-time rate: local speech has no synthesized artifact (and thus no
            // cache), so the engine legitimately speaks live at the requested rate here.
            utterance.rate = options.speed;

            utterance.onstart = () => {
                if (started || failed) return;
                started = true;
                this.emit({ type: 'start' });
                resolve();
            };
            utterance.onend = () => { if (i === chunks.length - 1) this.emit({ type: 'end' }); };
            utterance.onerror = (e) => {
                // One failure per play(): the chunks queued behind it are dropped.
                if (failed) return;
                failed = true;
                if (chunks.length > 1 && generation === this.generation) this.cancel();
                const errorMsg = `SpeechSynthesisError: ${e.error}`;
                if (!started) {
                    // Single-shot contract: a failure to START surfaces through the
                    // rejection ONLY — never additionally as an 'error' event (a
                    // double-signal would make the engine's fallback fire twice).
                    reject(new Error(errorMsg));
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
            utterance.onboundary = (e) => this.emit({ type: 'boundary', charIndex: start + e.charIndex });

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

  private emit(event: TTSEvent) {
      if (this.disposed) return;
      this.eventListeners.forEach(l => l(event));
  }

  private cancel() {
    this.generation++;
    if (this.synth) {
      this.synth.cancel();
    }
  }
}
