// verification/tts-polyfill.js
//
// Mock implementation of the Web Speech API for e2e tests.
//
// The speech "engine" (word-by-word timing that drives start/boundary/end events)
// runs ON THE MAIN THREAD via setTimeout, not in a Web Worker: WebKit's worker<->main
// postMessage delivery is unreliable in the headless test container, so messages
// (e.g. the 'start' event, or a 'PAUSE') would intermittently get dropped or stalled.
// Because the app's WebSpeechProvider resolves play() on the utterance 'start' event
// and serialises play/pause through a single task chain, a dropped 'start' wedges the
// whole TTS sequencer (and made the audio-bookmarking journey WebKit-flaky). Running the
// engine inline avoids the worker message channel entirely, so the events fire
// deterministically.
//
// The engine behaves like SimSpeechSynthesis (src/test/harness/ttsSim/webSpeech.ts),
// the double the unit tests use; polyfill.test.ts holds the two together. Browsers
// disagree about cancel() and pause(), so a spec can pick a behaviour by name before
// this file loads, with an init script added ahead of this one:
//
//     window.__mockTTSBehaviour = 'strictPaused';
//
// The names are those of SPEECH_ENGINES; the default is 'polite'.

(function () {
    if (window.__mockTTSLoaded) return;
    window.__mockTTSLoaded = true;

    console.log('%c 🗣️ [MockTTS] Injecting Polyfill (main thread)', 'background: #222; color: #bada55');

    const WPM = 150;
    const BASE_MS_PER_WORD = (60 / WPM) * 1000; // 400ms/word at rate 1

    // The fields mean what they do in SpeechEngineProfile.
    const POLITE = {
        startLatencyMs: 20,
        voicesAfterMs: 0,
        onCancel: 'error',
        cancelEventDelayMs: 0,
        cancelKeepsPaused: false,
        pauseWorks: true,
        onSilentText: 'start-end',
        boundaries: true
    };
    const BEHAVIOURS = {
        polite: POLITE,
        lateCancelError: { ...POLITE, voicesAfterMs: 150, cancelEventDelayMs: 5 },
        lateCancelEnd: { ...POLITE, onCancel: 'end', cancelEventDelayMs: 40, boundaries: false },
        silent: { ...POLITE, onCancel: 'nothing', onSilentText: 'nothing', boundaries: false },
        strictPaused: { ...POLITE, cancelKeepsPaused: true, cancelEventDelayMs: 5 },
        noPause: { ...POLITE, pauseWorks: false, onSilentText: 'end', startLatencyMs: 250 }
    };
    const behaviourName = window.__mockTTSBehaviour || 'polite';
    const behaviour = BEHAVIOURS[behaviourName];
    if (!behaviour) {
        throw new Error('[MockTTS] unknown __mockTTSBehaviour: ' + behaviourName);
    }

    // Create debug element
    function ensureDebugElement() {
        // TOP FRAME ONLY. Playwright init scripts run in every frame, so without
        // this guard the fixed-position readout would also be injected into epub.js's
        // paginated content iframe. There, WebKit resolves the `right: 10px`
        // fixed element against a document whose width epub.js re-derives from
        // scrollWidth on every layout pass — a feedback loop that balloons the
        // rendition by ~97k px per re-layout (thousands of blank columns), so
        // next() pages through emptiness and the reader CFI never changes (the
        // nightly WebKit compass-rail failure). Every consumer reads
        // #tts-debug from the main document, so subframes never need it.
        if (window !== window.top) return null;
        let debugEl = document.getElementById('tts-debug');
        if (!debugEl && document.body) {
            debugEl = document.createElement('div');
            debugEl.id = 'tts-debug';
            debugEl.style.position = 'fixed';
            debugEl.style.bottom = '10px';
            debugEl.style.right = '10px';
            debugEl.style.background = 'rgba(0,0,0,0.8)';
            debugEl.style.color = 'white';
            debugEl.style.padding = '5px';
            debugEl.style.zIndex = '9999';
            debugEl.style.fontSize = '12px';
            debugEl.style.pointerEvents = 'none';
            debugEl.setAttribute('data-testid', 'tts-debug');
            // Decorative test-harness readout (never shipped to users). Hide it
            // from the a11y tree so the reader-surface axe scan does not count it
            // as an unlandmarked 'region' node once TTS has been exercised.
            debugEl.setAttribute('aria-hidden', 'true');
            document.body.appendChild(debugEl);
        }
        return debugEl;
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', ensureDebugElement);
    } else {
        ensureDebugElement();
    }

    class MockSpeechSynthesisUtterance extends EventTarget {
        constructor(text) {
            super();
            this.text = text || '';
            this.voice = null;
            this.rate = 1;
            this.pitch = 1;
            this.volume = 1;
            this.lang = '';

            // Events
            this.onstart = null;
            this.onend = null;
            this.onerror = null;
            this.onpause = null;
            this.onresume = null;
            this.onboundary = null;
            this.onmark = null;

            // Internal ID
            this._id = Math.random().toString(36).substring(7);
        }
    }

    class MockSpeechSynthesis extends EventTarget {
        constructor() {
            super();
            this.paused = false;
            this._voices = [
                { name: 'Mock Voice 1', lang: 'en-US', default: true, localService: true, voiceURI: 'mock-1' },
                { name: 'Mock Voice 2', lang: 'en-GB', default: false, localService: true, voiceURI: 'mock-2' }
            ];
            this._voicesReady = behaviour.voicesAfterMs === 0;

            // Main-thread speech engine state. A job is one utterance on its way
            // through: its words, and the wait it is in (kept so pause() can
            // hold on to what is left of it).
            this._queue = [];
            this._current = null;
        }

        get speaking() {
            return this._current !== null;
        }

        get pending() {
            return this._queue.length > 0;
        }

        getVoices() {
            return this._voicesReady ? this._voices : [];
        }

        speak(utterance) {
            console.log('🗣️ [MockTTS] speak called:', (utterance.text || '').substring(0, 50));

            // Update debug element with rate for test verification
            const debugEl = ensureDebugElement();
            if (debugEl) {
                debugEl.setAttribute('data-rate', String(utterance.rate));
            }

            const words = Array.from((utterance.text || '').matchAll(/[\p{L}\p{N}]+/gu),
                (match) => ({ word: match[0], index: match.index }));
            this._queue.push({
                utterance, words, wordIndex: 0, started: false,
                step: null, remainingMs: 0, waitingSince: 0, timer: null
            });
            this._pump();
        }

        cancel() {
            console.log('🗣️ [MockTTS] cancel called');
            const removed = (this._current ? [this._current] : []).concat(this._queue);
            this._current = null;
            this._queue = [];
            if (!behaviour.cancelKeepsPaused) this.paused = false;
            this._show('[[CANCELED]]', 'canceled');
            removed.forEach((job) => this._cut(job));
        }

        pause() {
            console.log('🗣️ [MockTTS] pause called');
            if (!behaviour.pauseWorks) {
                this.cancel();
                return;
            }
            if (this.paused) return;
            // The flag sticks even with nothing to say: what is spoken next waits.
            this.paused = true;
            this._show('[[PAUSED]]', 'paused');
            const job = this._current;
            if (!job) return;
            if (job.timer !== null) {
                clearTimeout(job.timer);
                job.timer = null;
                job.remainingMs = Math.max(0, job.remainingMs - (Date.now() - job.waitingSince));
            }
            if (job.started) this._dispatch(job.utterance, 'pause');
        }

        resume() {
            console.log('🗣️ [MockTTS] resume called');
            if (!this.paused) return;
            this.paused = false;
            this._show('[[RESUMED]]', 'resumed');
            const job = this._current;
            if (job) {
                if (job.started) this._dispatch(job.utterance, 'resume');
                if (job.step) this._wait(job, job.remainingMs, job.step);
            }
            this._pump();
        }

        _pump() {
            if (this._current || this.paused) return;
            const job = this._queue.shift();
            if (!job) return;
            this._current = job;
            this._wait(job, behaviour.startLatencyMs, () => this._begin(job));
        }

        _wait(job, ms, step) {
            job.step = step;
            job.remainingMs = ms;
            job.waitingSince = Date.now();
            job.timer = setTimeout(() => {
                job.timer = null;
                job.step = null;
                step();
            }, ms);
        }

        _begin(job) {
            if (job.words.length === 0) {
                if (behaviour.onSilentText === 'start-end') this._dispatch(job.utterance, 'start');
                this._finish(job, behaviour.onSilentText !== 'nothing');
                return;
            }
            job.started = true;
            this._dispatch(job.utterance, 'start');
            // A start handler may have cancelled us.
            if (this._current === job) this._sayNextWord(job);
        }

        _sayNextWord(job) {
            const word = job.words[job.wordIndex];
            if (!word) {
                this._finish(job, true);
                return;
            }
            if (behaviour.boundaries) {
                this._dispatch(job.utterance, 'boundary', {
                    charIndex: word.index,
                    charLength: word.word.length,
                    name: 'word',
                    text: word.word
                });
                if (this._current !== job) return;
            }
            job.wordIndex++;
            this._wait(job, BASE_MS_PER_WORD / (job.utterance.rate || 1), () => this._sayNextWord(job));
        }

        _finish(job, announce) {
            this._current = null;
            if (announce) {
                this._dispatch(job.utterance, 'end', { charIndex: (job.utterance.text || '').length });
            }
            this._pump();
        }

        // What an utterance removed by cancel() fires. It leaves the readout alone,
        // which by then says CANCELED or already belongs to the next utterance.
        _cut(job) {
            if (job.timer !== null) clearTimeout(job.timer);
            const report = () => {
                if (behaviour.onCancel === 'error') {
                    this._fire(job.utterance, 'error', { error: job.started ? 'interrupted' : 'canceled' });
                } else if (behaviour.onCancel === 'end') {
                    this._fire(job.utterance, 'end');
                }
            };
            if (behaviour.cancelEventDelayMs === 0) report();
            else setTimeout(report, behaviour.cancelEventDelayMs);
        }

        _show(text, status) {
            const debugEl = ensureDebugElement();
            if (debugEl) {
                debugEl.textContent = text;
                debugEl.setAttribute('data-status', status);
            }
        }

        _dispatch(utterance, type, data = {}) {
            const debugEl = ensureDebugElement();
            if (debugEl) {
                debugEl.setAttribute('data-last-event', type);
                if (type === 'start') {
                    debugEl.setAttribute('data-status', 'start');
                } else if (type === 'boundary') {
                    debugEl.textContent = data.text || '';
                    debugEl.setAttribute('data-char-index', String(data.charIndex));
                    debugEl.setAttribute('data-status', 'speaking');
                } else if (type === 'end') {
                    debugEl.textContent = '[[END]]';
                    debugEl.setAttribute('data-status', 'end');
                }
            }
            this._fire(utterance, type, data);
        }

        _fire(utterance, type, data = {}) {
            const event = new window.SpeechSynthesisEvent(type, { ...data, utterance });
            const handler = utterance['on' + type];
            if (handler) handler.call(utterance, event);
            utterance.dispatchEvent(event);
        }
    }

    // Always Polyfill SpeechSynthesisEvent to avoid native constructor checks failing with MockUtterance
    window.SpeechSynthesisEvent = class SpeechSynthesisEvent extends Event {
        constructor(type, init) {
            super(type, init);
            this.utterance = init.utterance;
            this.charIndex = init.charIndex || 0;
            this.elapsedTime = init.elapsedTime || 0;
            this.name = init.name || '';
            this.charLength = init.charLength || 0;
            this.error = init.error || '';
        }
    }

    // Overwrite globals
    window.SpeechSynthesisUtterance = MockSpeechSynthesisUtterance;

    try {
        const mockSynth = new MockSpeechSynthesis();

        Object.defineProperty(window, 'speechSynthesis', {
            value: mockSynth,
            writable: true,
            configurable: true
        });

        console.log('🗣️ [MockTTS] window.speechSynthesis overwritten');

        setTimeout(() => {
            mockSynth._voicesReady = true;
            console.log('🗣️ [MockTTS] Dispatching voiceschanged');
            mockSynth.dispatchEvent(new Event('voiceschanged'));
            if (mockSynth.onvoiceschanged) mockSynth.onvoiceschanged(new Event('voiceschanged'));
        }, behaviour.voicesAfterMs || 500);

    } catch (e) {
        console.error('🗣️ [MockTTS] Failed to overwrite window.speechSynthesis', e);
    }

})();
