/**
 * The TTS simulator: the real read-aloud engine on simulated hardware and
 * simulated time. Start with {@link TtsRig}; see README.md for the tour.
 */
export { TtsRig } from './rig';
export { makeSimBook } from './host';
export { SPEECH_ENGINES, type SpeechEngineName } from './webSpeech';
