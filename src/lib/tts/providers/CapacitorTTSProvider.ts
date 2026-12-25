import { TextToSpeech } from '@capacitor-community/text-to-speech';
import { toTTSErrorPayload } from './types';
import type { ITTSProvider, TTSOptions, TTSEvent, TTSVoice, Unsubscribe } from './types';
import type { PluginListenerHandle } from '@capacitor/core';
import { playEarconOscillators } from '../earcons';
import { flightRecorder } from '../TTSFlightRecorder';

/** Android refuses longer input outright (TextToSpeech.getMaxSpeechInputLength()). */
const MAX_NATIVE_INPUT = 4000;

/** Cut text into pieces the native engine accepts, between words where possible. */
function splitForNative(text: string): string[] {
  const pieces: string[] = [];
  let rest = text;
  while (rest.length > MAX_NATIVE_INPUT) {
    // Chinese and Japanese have no spaces between words, so their punctuation counts too.
    const pause = /^[\s\S]*[\s\u3001\u3002\uFF0C\uFF1B]/.exec(rest.slice(0, MAX_NATIVE_INPUT));
    let cut = pause ? pause[0].length : MAX_NATIVE_INPUT;
    // Never separate the two halves of a surrogate pair.
    if (/[\uD800-\uDBFF]/.test(rest[cut - 1])) cut--;
    pieces.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  return [...pieces, rest];
}

/** One sentence handed to the native engine, as one or more consecutive pieces. */
interface NativeUtterance {
  /** Settles once every piece was spoken, or as soon as one fails. */
  done: Promise<void>;
  /** Where the piece being spoken starts in the sentence: ranges are reported per piece. */
  offset: number;
}

/** The rejection the engine treats as a deliberate interruption, not a failure. */
const interrupted = () => new DOMException('TTS playback stopped', 'AbortError');

export class CapacitorTTSProvider implements ITTSProvider {
  id = 'local';
  private voiceMap = new Map<string, TTSVoice>();
  /** voice id → its position in the plugin's voice list (how the plugin selects a voice). */
  private voiceIndex = new Map<string, number>();
  /** The book's language (engine → setLocale): what Default speaks in. */
  private locale: string | null = null;
  private eventListeners: ((event: TTSEvent) => void)[] = [];
  private activeUtteranceId = 0;
  private listenerHandle: PluginListenerHandle | null = null;
  /** The init() in flight, shared so overlapping callers add one native listener. */
  private initInFlight: Promise<void> | null = null;
  /** The list init() just read, handed once to the getVoices() that follows it. */
  private voicesFromInit: TTSVoice[] | null = null;

  // State for Smart Handoff
  private nextText: string | null = null;
  private nextUtterance: NativeUtterance | null = null;
  /** The voice, language and rate the queued utterance was submitted with. */
  private nextSettings: string | null = null;
  private currentUtteranceFinished = false;

  private lastText: string | null = null;
  private currentUtterance: NativeUtterance | null = null;
  private audioContext: AudioContext | null = null;
  private disposed = false;
  /** Set by stop(), pause() or a failure, cleared by play(): nothing may be queued natively meanwhile. */
  private halted = false;

  init(): Promise<void> {
    this.initInFlight ??= this.doInit().finally(() => { this.initInFlight = null; });
    return this.initInFlight;
  }

  private async doInit(): Promise<void> {
    const voices = await this.readNativeVoices();
    this.voicesFromInit = voices.length > 0 ? voices : null;
    // init() runs on every reader mount; one listener serves the provider's lifetime.
    if (this.listenerHandle || this.disposed) return;
    try {
        const handle = await TextToSpeech.addListener('onRangeStart', (info) => {
             if (!this.lastText) return;

             // If the index is outside the bounds of the current text,
             // it belongs to a previous, longer utterance.
             const charIndex = (this.currentUtterance?.offset ?? 0) + info.start;
             if (charIndex >= this.lastText.length) return;

             this.emit({ type: 'boundary', charIndex });
        });
        if (this.disposed) {
            await handle.remove();
            return;
        }
        this.listenerHandle = handle;
    } catch (e) {
        console.warn('Failed to add listener for TTS', e);
    }
  }

  /** LocaleAware: the active book language, used when no voice is chosen. */
  setLocale(locale: string): void {
    this.locale = locale || null;
  }

  /**
   * What to ask the plugin for. Sending only the voice's LANGUAGE made every
   * voice of that language sound the same (the system picked its own), so
   * switching between two English voices changed nothing; the chosen voice's
   * list position is sent too. With no voice chosen ("Default") the book's
   * language is used — it used to be en-US even for a Chinese book.
   */
  private speechTarget(voiceId: string): { lang: string; voice?: number } {
    const voice = this.voiceMap.get(voiceId);
    if (voice) return { lang: voice.lang, voice: this.voiceIndex.get(voiceId) };
    return { lang: this.locale ?? 'en-US' };
  }

  /** Identity of everything besides the text that shapes how an utterance sounds. */
  private settingsKey(options: TTSOptions): string {
    const { lang, voice } = this.speechTarget(options.voiceId);
    return JSON.stringify([lang, voice, options.speed]);
  }

  private speakNatively(text: string, options: TTSOptions, queueStrategy: 0 | 1): NativeUtterance {
    const { lang, voice } = this.speechTarget(options.voiceId);
    const utterance: NativeUtterance = { done: Promise.resolve(), offset: 0 };
    let end = 0;
    utterance.done = Promise.all(splitForNative(text).map(async (piece, index) => {
      end += piece.length;
      const nextOffset = end;
      await TextToSpeech.speak({
        text: piece,
        lang,
        ...(voice === undefined ? {} : { voice }),
        // Playback-time rate: native speech has no synthesized artifact (and thus no
        // cache), so the engine legitimately speaks live at the requested rate here.
        rate: options.speed,
        category: 'playback',
        queueStrategy: index === 0 ? queueStrategy : 1
      });
      utterance.offset = nextOffset;
    })).then(() => {});
    return utterance;
  }

  async getVoices(): Promise<TTSVoice[]> {
    const fromInit = this.voicesFromInit;
    this.voicesFromInit = null;
    return fromInit ?? this.readNativeVoices();
  }

  /** Read the installed voices over the native bridge (hundreds of rows on a phone). */
  private async readNativeVoices(): Promise<TTSVoice[]> {
    try {
      const { voices } = await TextToSpeech.getSupportedVoices();
      const mappedVoices: TTSVoice[] = (voices || []).map(v => ({
        id: v.voiceURI,
        name: v.name,
        lang: v.lang,
        provider: 'local'
      }));

      this.voiceMap.clear();
      this.voiceIndex.clear();
      mappedVoices.forEach((v, index) => {
        this.voiceMap.set(v.id, v);
        // The plugin selects a voice by its POSITION in this list.
        this.voiceIndex.set(v.id, index);
      });

      return mappedVoices;
    } catch (e) {
      console.warn('Failed to load native voices', e);
      return [];
    }
  }

  async play(text: string, options: TTSOptions): Promise<void> {
    if (this.disposed) throw interrupted();
    this.halted = false;

    // Check for Smart Handoff eligibility
    const isContentMatch = text === this.nextText && this.nextSettings === this.settingsKey(options);
    const isNaturalFlow = this.currentUtteranceFinished;

    this.lastText = text;
    const myId = ++this.activeUtteranceId;

    // Reset flags for the NEW utterance (it hasn't finished yet)
    this.currentUtteranceFinished = false;

    if (isContentMatch && isNaturalFlow && this.nextUtterance) {
        // --- SMART HANDOFF ---
        const promiseToTrack = this.nextUtterance.done;
        this.currentUtterance = this.nextUtterance;
        const wasFinished = this.currentUtteranceFinished;

        flightRecorder.record('CAP', 'play.handoff', {
            uttId: myId,
            textLen: text.length,
            promiseSettled: wasFinished
        });

        // Native audio is already queued/playing. We just adopt the promise.
        this.emit({ type: 'start' });

        // Clear preload state so we don't re-use it
        this.nextText = null;
        this.nextUtterance = null;

        promiseToTrack
            .then(() => {
                if (this.activeUtteranceId === myId) {
                    this.currentUtteranceFinished = true;
                    this.emit({ type: 'end' });
                }
            })
            .catch((e) => {
                if (this.activeUtteranceId === myId) this.fail(e);
            });

        return;
    }

    // --- STANDARD FLUSH ---
    // If we are here, we are NOT handing off.
    try {
        await TextToSpeech.stop();
    } catch {
        // Ignore errors if nothing was playing
    }

    // Android binds to its speech service in the background, so the voice list can be
    // empty at startup. Without it the chosen voice is unknown and silently replaced.
    if (options.voiceId && this.voiceMap.size === 0 && this.activeUtteranceId === myId) {
        await this.getVoices();
    }

    // A stop, pause, dispose or newer play during the awaits owns the speaker now.
    // Rejecting as an interruption also keeps the caller from queueing a preload.
    if (this.activeUtteranceId !== myId) throw interrupted();

    // The flush below drops everything queued natively, so no preload survives it.
    this.nextText = null;
    this.nextUtterance = null;

    flightRecorder.record('CAP', 'play.flush', {
        uttId: myId,
        textLen: text.length
    });

    this.emit({ type: 'start' });

    this.currentUtterance = this.speakNatively(text, options, 0 /* Flush */);

    this.currentUtterance.done.then(() => {
        if (this.activeUtteranceId === myId) {
            this.currentUtteranceFinished = true;
            this.emit({ type: 'end' });
        }
    }).catch((e) => {
        if (this.activeUtteranceId === myId) this.fail(e);
    });
  }

  /**
   * Report that the current utterance failed. The native queue carries on after an
   * error, so whatever is queued behind it must be dropped or it is spoken anyway.
   */
  private fail(e: unknown): void {
    this.halted = true;
    this.nextText = null;
    this.nextUtterance = null;
    TextToSpeech.stop().catch(err => console.warn('Failed to stop TTS', err));
    this.emit({ type: 'error', error: toTTSErrorPayload(e) });
  }

  async preload(text: string, options: TTSOptions): Promise<void> {
      // Preload the next utterance to achieve gapless playback (Smart Handoff).
      // We use QueueStrategy 1 (Add) to append this to the native Android buffer
      // immediately after the current utterance. The `play` method will later
      // check if `nextText` matches and adopt the running promise instead of restarting.
      // With playback halted the native queue is empty, so "add" would speak out loud.
      if (this.disposed || this.halted) return;

      this.nextText = text;
      this.nextSettings = this.settingsKey(options);

      flightRecorder.record('CAP', 'preload', {
          uttId: this.activeUtteranceId + 1,
          textLen: text.length
      });

      // Fire and forget native call, but store the utterance
      const queued = this.speakNatively(text, options, 1 /* Add (Queue) */);
      this.nextUtterance = queued;

      // A preload is only a hint: if it fails before play() adopts it, forget it so
      // play() speaks the sentence itself instead of adopting a failure.
      queued.done.catch(() => {
          if (this.nextUtterance !== queued) return;
          this.nextText = null;
          this.nextUtterance = null;
      });

      // We do NOT await it here.
  }

  stop(): void {
    flightRecorder.record('CAP', 'stop');
    this.activeUtteranceId++;
    this.halted = true;
    this.lastText = null;

    // Clear preload state
    this.nextText = null;
    this.nextUtterance = null;
    this.currentUtteranceFinished = false;

    TextToSpeech.stop().catch(e => console.warn('Failed to stop TTS', e));
  }

  pause(): void {
    flightRecorder.record('CAP', 'pause');
    // Native pause not reliable, so we stop.
    this.activeUtteranceId++;
    this.halted = true;

    // Clear preload state
    this.nextText = null;
    this.nextUtterance = null;
    this.currentUtteranceFinished = false;

    // lastText is retained: the onRangeStart boundary listener bounds-checks against it.
    TextToSpeech.stop().catch(e => console.warn('Failed to stop TTS', e));
  }

  on(callback: (event: TTSEvent) => void): Unsubscribe {
      this.eventListeners.push(callback);
      return () => {
          this.eventListeners = this.eventListeners.filter(l => l !== callback);
      };
  }

  /** Stop speech, remove the native range listener, detach everything. */
  dispose(): void {
      if (this.disposed) return;
      this.disposed = true;
      this.stop();
      this.eventListeners = [];
      if (this.listenerHandle) {
          void this.listenerHandle.remove().catch(() => {});
          this.listenerHandle = null;
      }
      if (this.audioContext) {
          void this.audioContext.close().catch(() => {});
          this.audioContext = null;
      }
  }

  playEarcon(type: 'bookmark_captured' | 'bookmark_failed'): void {
      // Fallback for CapacitorTTSProvider (which doesn't use AudioElementPlayer).
      // Like WebSpeechProvider, this just plays the earcon: the native TTS volume lives
      // outside Web Audio and cannot be ducked this way.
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
      flightRecorder.record('CAP', event.type, {
          uttId: this.activeUtteranceId,
          ...(event.type === 'error' ? { error: String(event.error) } : {}),
          ...(event.type === 'boundary' ? { charIndex: event.charIndex } : {})
      });
      this.eventListeners.forEach(l => l(event));
  }
}
