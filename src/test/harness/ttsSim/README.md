# TTS simulator

The real read-aloud engine on simulated hardware and simulated time.
`PlaybackController`, `TTSProviderManager` and the Web Speech provider are
production code. The clock, the browser's speech engine, the library, the
persisted state and the lock screen are stand-ins. A scenario presses buttons,
lets time pass and reads what the listener heard. An hour of listening takes
milliseconds and runs the same way every time.

## A first scenario

Put it in a `*.test.ts` and run `npx vitest run <file>`. This one is run by
`readme.test.ts`, so it works as written.

```ts
it('finishes the sentence it was cut off in after a phone call', async () => {
    rig = await TtsRig.create({ speech: 'lateCancelEnd' });
    await rig.open('A');
    await rig.loadChapter(0);
    await rig.until('sentence 2', () => rig.audible === 'Book A chapter 1 sentence 2.');

    rig.media.press('pause');
    await rig.advance(60_000);
    expect(rig.audible).toBeNull();

    rig.media.press('play');
    await rig.until('sentence 3', () => rig.audible === 'Book A chapter 1 sentence 3.');
    expect(rig.heard).toEqual(['Book A chapter 1 sentence 1.', 'Book A chapter 1 sentence 2.']);
    await rig.close();
});
```

Around it you need:

```ts
import { afterEach, expect, it } from 'vitest';
import { TtsRig } from '@test/harness/ttsSim';

let rig: TtsRig;
afterEach(() => { rig?.dispose(); });
```

`dispose()` puts the real timers and speech globals back when an assertion
throws first. `close()` is the verdict: it throws if a rule was ever broken.

## The rig

| Ask | Answer |
|---|---|
| `rig.heard` | sentences read to the end, in order |
| `rig.begun` | sentences started, including those cut off |
| `rig.audible` | what can be heard now, or `null` |
| `rig.status`, `rig.current` | what the engine says it is doing |
| `rig.snapshots`, `rig.errors` | what the UI was told |
| `rig.host.store` | what was persisted |

Commands are `open`, `play`, `pause`, `stop`, `next`, `prev`, `jumpTo`,
`seek`, `loadChapter`, `nextChapter`, `prevChapter`, `setSpeed`, `setVoice`
and `preview`. Each returns once the immediate consequences have happened; it
does not wait for speech. Time moves only through `advance(ms)` and
`until(what, done)`. Never sleep for real.

Books come from `makeSimBook(id, { sections, sentences })`; every sentence
names its book, chapter and position. The default library is books `A` and `B`,
three chapters of four sentences. To close the app and open it again, pass the
first rig's `host.store` as the next rig's `store`.

## Speech engine behaviours

`speech:` takes one of these names (or your own `SpeechEngineProfile`).
`describe.each(Object.keys(SPEECH_ENGINES))` runs a scenario against all of
them, as `ttsSim.test.ts` does. None claims to copy one browser version; each
isolates a family of quirks.

| Name | What it does | What it stands for |
|---|---|---|
| `polite` (default) | the obvious thing, at once | the happy path |
| `lateCancelError` | `error` for a cancelled utterance 5 ms later; voices arrive after 150 ms | engines that report cancellation when the next utterance is already queued, and load voices late |
| `lateCancelEnd` | `end` for a cancelled utterance 40 ms later; no word boundaries | engines that report a cut sentence as if it had finished |
| `silent` | nothing for a cancelled utterance or for text with no words | code that waits for an event that never comes |
| `strictPaused` | `cancel()` leaves the engine paused | the specification, followed to the letter |
| `noPause` | `pause()` ends speech; word-less text ends without starting; 250 ms start latency | Chrome on Android |

## Breaking the speech engine

`rig.speech.inject(fault)` breaks the next utterance to reach the front of the
queue. Several faults queue up, one per utterance.

| Fault | Effect |
|---|---|
| `{ kind: 'refuse', code }` | `error` before `start` |
| `{ kind: 'die', code, afterWords }` | `error` partway through |
| `{ kind: 'stall', afterWords }` | goes quiet and never fires again |

```ts
rig.speech.inject({ kind: 'die', code: 'audio-hardware', afterWords: 2 });
```

While a stall has the device hung, the `audible when playing` rule stands down:
the silence is the device's fault.

## Reading a failure

`until()` and `close()` print the end of the timeline: simulated time, who
acted (`user`, `engine`, `device`, `host`, `media`, `rule`) and what happened.
Read it from the last `user` line down and find the first line that surprises
you. `rig.timeline.tail(200)` shows more.

The rules in `rules.ts` are checked after every timer the clock fires. A bad
state counts only when it outlasts its grace period.

| Rule | Grace |
|---|---|
| `silent when not playing` | 100 ms |
| `audible when playing` | 3 s |
| `loading ends` | 45 s |
| `what is heard is what is highlighted` | 100 ms |
| `index stays inside the queue` | none |
| `books do not mix` | none |
| `commands finish` | 45 s |

Then decide who is wrong. The simulator may only do what a real browser, OS or
server does. If it does something else, fix the simulator. Otherwise fix the
product and keep the scenario as the test.

## Extending it

- **A speaker or device.** Implement `SimSpeaker` (one `audible` getter) and
  pass it in `speakers`, so the audibility rules hear it. Record what it does
  on the timeline. To replace the audio side altogether, pass `backend`, a
  `PlaybackBackendFactory`.
- **A behaviour.** Add a named entry to `SPEECH_ENGINES` in `webSpeech.ts`,
  with a comment saying which real quirk it stands for. A new kind of quirk is
  a new field on `SpeechEngineProfile`. Existing `describe.each` suites pick the
  entry up.
- **A rule.** Append to `RULES` in `rules.ts`: a name, a grace period and a
  `broken(rig)` that returns a description or `null`. It applies to every
  scenario, so it must be true of all of them.

## Layers beyond the browser voice

`TtsRig` covers the browser's own voice. These cover the rest of the path. The
header comment of each file is the full account, and the test beside it shows
how to drive it.

| To test | Start from | File |
|---|---|---|
| the controls and stores the listener sees | `AppRig` | `appRig.ts` |
| a cloud voice: server, `fetch`, audio element | `CloudSession`, `SimCloudServer` | `cloudServer.ts`, `audioElement.ts` |
| the Piper voice and its synthesis worker | `SimPiper`, `SimAudioSink` | `piperWorker.ts` |
| the phone's native speech engine | `createNativeRig` (the test file must `vi.mock` the plugin) | `nativeTts.ts` |
| the engine behind the worker boundary | `createWorkerRig` | `workerRig.ts` |
| the real media session and keep-alive audio | `SimLockScreen` | `lockScreen.ts` |
| a chapter's XHTML through to spoken words | `listenTo` | `listen.ts` |
| random sessions, shrunk when they fail | `randomSession`, `playSession`, `shrinkSession` | `randomSession.ts` |

Scenario suites by subject: `faults` (every speech fault at every place),
`bookmarks`, `skipping`, `restore`, `settings`, and `polyfill` (the unit and
Playwright speech doubles held to one table), each a `*.test.ts` here.

## Which test tool

| Use | When the question is |
|---|---|
| this simulator | what does the listener hear, over time, on a device that behaves like this? |
| `FakePlaybackBackend` (`@lib/tts/engine/FakePlaybackBackend`) | which calls does the controller make, and what does it do with an event you emit by hand? |
| parity scenarios (`src/lib/tts/engine/engineParityScenarios.ts`) | does the engine behave the same in-process and behind the worker boundary? |
| Playwright journeys (`verification/`) | does it work in a real browser with the real UI? |

The simulator says nothing about real browsers' timing, audio output or the UI.
