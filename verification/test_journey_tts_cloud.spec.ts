import type { Page, Route } from '@playwright/test';
import {
  test,
  expect,
  resetApp,
  ensureLibraryWithBook,
  waitForReaderReady,
  navigateToChapter,
  waitForTtsQueueOnCurrentSection,
  waitForTtsState,
  ttsState,
  openSettings,
  gotoSettingsTab,
  closeSettings,
  switchAudioPanelView,
  captureScreenshot,
  noWorkerPastRoutes,
} from './utils';

test.use({ serviceWorkers: noWorkerPastRoutes });

/**
 * Cloud voices, end to end: provider + key in settings, the request each
 * service receives, playback from its answer, and every way that answer can be
 * wrong. The three services are answered by page.route — nothing leaves the
 * machine — with real (silent) WAV audio, so the media element actually plays.
 */

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': '*',
};

/** A silent 8 kHz mono 16-bit WAV of the given length. */
function silentWav(seconds: number): Buffer {
  const rate = 8000;
  const dataSize = Math.round(rate * seconds) * 2;
  const wav = Buffer.alloc(44 + dataSize);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + dataSize, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // mono
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(dataSize, 40);
  return wav;
}

/** Long enough that a sentence never ends while a test is looking at it. */
const LONG_CLIP = silentWav(60);

const audioReply = (route: Route, body: Buffer = LONG_CLIP) =>
  route.fulfill({ status: 200, headers: CORS, contentType: 'audio/mpeg', body });

const errorReply = (route: Route, status: number) =>
  route.fulfill({
    status,
    headers: CORS,
    contentType: 'application/json',
    body: JSON.stringify({ error: { message: `mock ${status}` } }),
  });

interface SpeechRequest {
  url: string;
  headers: Record<string, string>;
  body: { model?: string; input?: string; voice?: string; response_format?: string };
}

/**
 * Answer one OpenAI-style speech endpoint and record what it was asked. `answer`
 * sees the 1-based number of the request, so a test can fail the first only.
 */
async function mockSpeechEndpoint(
  page: Page,
  url: string,
  answer: (route: Route, nth: number) => Promise<void>,
): Promise<SpeechRequest[]> {
  const requests: SpeechRequest[] = [];
  await page.route(url, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    requests.push({
      url: request.url(),
      headers: await request.allHeaders(),
      body: request.postDataJSON() as SpeechRequest['body'],
    });
    return answer(route, requests.length);
  });
  return requests;
}

const OPENAI_URL = 'https://api.openai.com/v1/audio/speech';
const LEMONFOX_URL = 'https://api.lemonfox.ai/v1/audio/speech';

/** Settings → TTS Engine: make `option` the provider and, optionally, save a key. */
async function chooseProvider(page: Page, option: string, id: string, key?: string) {
  await openSettings(page);
  await gotoSettingsTab(page, 'tts');
  await page.getByTestId('tts-provider-select').click();
  await page.getByRole('option', { name: option }).click();
  await expect(page.getByTestId('tts-provider-select')).toHaveText(option);
  if (key !== undefined) {
    await page.locator(`#tts-${id}-key`).fill(key);
    await page.locator(`#tts-${id}-key`).blur();
  }
}

/** Open the only book at a text chapter, with the audio deck showing its queue. */
async function openBookWithAudioDeck(page: Page) {
  await page.locator("[data-testid^='book-card-']").first().click();
  await expect(page.getByTestId('reader-back-button')).toBeVisible();
  await waitForReaderReady(page);
  await navigateToChapter(page);
  expect(await waitForTtsQueueOnCurrentSection(page)).toBe(true);
  await openAudioDeck(page);
}

async function openAudioDeck(page: Page) {
  await page.getByTestId('reader-audio-button').click();
  await expect(page.getByTestId('tts-panel')).toBeVisible();
  await expect(page.getByTestId('tts-play-pause-button')).toBeEnabled();
}

const playPause = (page: Page) => page.getByTestId('tts-play-pause-button');

async function expectStatus(page: Page, status: string) {
  await expect.poll(async () => (await ttsState(page))?.status).toBe(status);
}

/** The sentence the engine is on, as queued. */
async function currentSentence(page: Page): Promise<string> {
  const state = await ttsState(page);
  const item = state?.queue[state.currentIndex] as { text?: string } | undefined;
  return item?.text ?? '';
}

/** Record every sentence handed to the DEVICE voice (the mock synthesizer) from now on. */
async function recordDeviceSpeech(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const synth = window.speechSynthesis;
    const speak = synth.speak.bind(synth);
    const spoken: string[] = [];
    Object.assign(window, { __deviceSpeech: spoken });
    synth.speak = (u: SpeechSynthesisUtterance) => {
      if (u.text.trim()) spoken.push(u.text);
      speak(u);
    };
  });
  return () => page.evaluate(() => (window as unknown as { __deviceSpeech: string[] }).__deviceSpeech);
}

/** How many synthesized sentences the app has stored. */
const storedClips = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open('EpubLibraryDB');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const count = open.result.transaction('cache_audio_blobs').objectStore('cache_audio_blobs').count();
          count.onsuccess = () => {
            open.result.close();
            resolve(count.result);
          };
          count.onerror = () => reject(count.error);
        };
      }),
  );

test.beforeEach(async ({ page }) => {
  await resetApp(page);
  await ensureLibraryWithBook(page);
});

test('an OpenAI voice reads the chapter, and a replayed sentence is not bought twice', async ({ page }) => {
  const key = 'sk-e2e-openai-secret';
  const logs: string[] = [];
  page.on('console', (message) => logs.push(message.text()));
  const clip = silentWav(0.4); // short: this test is about moving from sentence to sentence
  const requests = await mockSpeechEndpoint(page, OPENAI_URL, (route) => audioReply(route, clip));

  await chooseProvider(page, 'OpenAI', 'openai', key);
  await closeSettings(page);
  await openBookWithAudioDeck(page);
  const deviceSpeech = await recordDeviceSpeech(page);

  // The deck offers OpenAI's voices, and none of the device's.
  await switchAudioPanelView(page, 'settings');
  const voicePicker = page.getByTestId('tts-panel').getByRole('combobox', { name: 'Select voice' });
  await voicePicker.click();
  await expect(page.getByRole('option')).toHaveText([/Default/, 'Alloy', 'Echo', 'Fable', 'Onyx', 'Nova', 'Shimmer']);
  await page.getByRole('option', { name: 'Nova' }).click();
  await expect(voicePicker).toHaveText('Nova');
  await switchAudioPanelView(page, 'queue');

  const firstSentence = await currentSentence(page);
  const startIndex = (await ttsState(page))?.currentIndex ?? -1;
  await playPause(page).click();

  await expect.poll(() => requests.length).toBeGreaterThan(0);
  expect(requests[0].body).toEqual({
    model: 'tts-1',
    input: firstSentence,
    voice: 'nova',
    response_format: 'mp3',
  });
  expect(requests[0].headers['authorization']).toBe(`Bearer ${key}`);

  // Each clip's end moves the highlight on by itself.
  expect(await waitForTtsState(page, (s, from) => s.currentIndex >= from + 3, startIndex)).toBe(true);
  await captureScreenshot(page, 'tts_cloud_openai_playing');
  await playPause(page).click();
  await expectStatus(page, 'paused');

  // The step buttons move by one sentence for every provider, and say so.
  await expect(page.getByTestId('tts-rewind-button')).toHaveAccessibleName('Previous sentence');
  await expect(page.getByTestId('tts-forward-button')).toHaveAccessibleName('Next sentence');

  // Back to the first sentence: it plays again from the cache.
  await page.getByTestId(`tts-queue-item-${startIndex}`).click();
  expect(await waitForTtsState(page, (s, from) => s.currentIndex === from + 1, startIndex)).toBe(true);
  const secondSentence = await currentSentence(page);
  const askedFor = (sentence: string) => requests.filter((r) => r.body.input === sentence).length;
  expect(askedFor(firstSentence)).toBe(1);
  expect(askedFor(secondSentence)).toBe(1);

  // The device voice never stepped in, and the key stayed in its header.
  expect(await deviceSpeech()).toEqual([]);
  expect(requests.every((r) => !r.url.includes(key))).toBe(true);
  expect(logs.filter((line) => line.includes(key))).toEqual([]);
});

test('a Google voice is listed from the account and speaks its base64 audio', async ({ page }) => {
  const key = 'google-e2e-secret';
  let voicesStatus = 200;
  const urls: string[] = [];
  const voiceKeys: (string | null)[] = [];
  const synthesis: { key: string | null; body: unknown }[] = [];
  await page.route('https://texttospeech.googleapis.com/**', async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    urls.push(request.url());
    const sentKey = await request.headerValue('x-goog-api-key');
    if (request.url().endsWith('/voices')) {
      voiceKeys.push(sentKey);
      if (voicesStatus !== 200) return errorReply(route, voicesStatus);
      return route.fulfill({
        status: 200,
        headers: CORS,
        json: {
          voices: [
            { name: 'en-US-Neural2-C', ssmlGender: 'FEMALE', languageCodes: ['en-US'] },
            { name: 'en-GB-Standard-B', ssmlGender: 'MALE', languageCodes: ['en-GB'] },
          ],
        },
      });
    }
    synthesis.push({ key: sentKey, body: request.postDataJSON() });
    return route.fulfill({
      status: 200,
      headers: CORS,
      json: { audioContent: silentWav(0.4).toString('base64'), timepoints: [{ markName: 's', timeSeconds: 0 }] },
    });
  });

  await chooseProvider(page, 'Google Cloud TTS', 'google', key);
  await closeSettings(page);
  await openBookWithAudioDeck(page);

  await switchAudioPanelView(page, 'settings');
  const voicePicker = page.getByTestId('tts-panel').getByRole('combobox', { name: 'Select voice' });
  await voicePicker.click();
  await page.getByRole('option', { name: 'en-GB-Standard-B (MALE)' }).click();
  await switchAudioPanelView(page, 'queue');

  const sentence = await currentSentence(page);
  const startIndex = (await ttsState(page))?.currentIndex ?? -1;
  await playPause(page).click();
  await expect.poll(() => synthesis.length).toBeGreaterThan(0);
  expect(synthesis[0]).toMatchObject({
    key,
    body: {
      input: { text: sentence },
      voice: { name: 'en-GB-Standard-B', languageCode: 'en-GB' },
      audioConfig: { audioEncoding: 'MP3' },
    },
  });
  expect(await waitForTtsState(page, (s, from) => s.currentIndex >= from + 2, startIndex)).toBe(true);
  expect(voiceKeys.every((sent) => sent === key)).toBe(true);
  expect(urls.every((url) => !url.includes(key))).toBe(true);
  await playPause(page).click();
  await expectStatus(page, 'paused');

  // Switch away, then back once the account no longer answers: the picker must not
  // keep offering the other provider's voices under Google's name.
  await page.getByTestId('tts-panel').press('Escape');
  await page.getByTestId('reader-back-button').click();
  await chooseProvider(page, 'OpenAI', 'openai', 'sk-e2e');
  voicesStatus = 403;
  await page.getByTestId('tts-provider-select').click();
  await page.getByRole('option', { name: 'Google Cloud TTS' }).click();
  await expect(page.getByText('Could not load voices. Google TTS List Voices Error: 403')).toBeVisible();
  await closeSettings(page);

  await page.locator("[data-testid^='book-card-']").first().click();
  await waitForReaderReady(page);
  await openAudioDeck(page);
  await switchAudioPanelView(page, 'settings');
  await voicePicker.click();
  await expect(page.getByRole('option')).toHaveText([/Default/]);
});

test('switching service re-synthesizes a voice both services call "alloy"', async ({ page }) => {
  const openai = await mockSpeechEndpoint(page, OPENAI_URL, (route) => audioReply(route));
  const lemonfox = await mockSpeechEndpoint(page, LEMONFOX_URL, (route) => audioReply(route));

  await chooseProvider(page, 'OpenAI', 'openai', 'sk-e2e-openai');
  await closeSettings(page);
  await openBookWithAudioDeck(page);
  const sentence = await currentSentence(page);
  await playPause(page).click();
  await expectStatus(page, 'playing');
  expect(openai[0].body).toMatchObject({ input: sentence, voice: 'alloy' });
  await playPause(page).click();
  await expectStatus(page, 'paused');

  await page.getByTestId('tts-panel').press('Escape');
  await page.getByTestId('reader-back-button').click();
  await chooseProvider(page, 'LemonFox.ai', 'lemonfox', 'lf-e2e');
  await closeSettings(page);

  await page.locator("[data-testid^='book-card-']").first().click();
  await waitForReaderReady(page);
  await openAudioDeck(page);
  await expect.poll(() => currentSentence(page)).toBe(sentence);
  await switchAudioPanelView(page, 'settings');
  await page.getByTestId('tts-panel').getByRole('combobox', { name: 'Select voice' }).click();
  await page.getByRole('option', { name: 'Alloy (US)' }).click();
  await switchAudioPanelView(page, 'queue');
  await playPause(page).click();
  await expectStatus(page, 'playing');

  // The same sentence and voice id, but LemonFox's own "alloy" — not OpenAI's
  // cached recording of it.
  expect(lemonfox[0]?.body).toEqual({ input: sentence, voice: 'alloy', response_format: 'mp3' });
  expect(lemonfox[0]?.headers['authorization']).toBe('Bearer lf-e2e');
});

test('a refused key is reported by Test Key, and playback carries on with the device voice', async ({ page }) => {
  let keyWorks = false;
  const requests = await mockSpeechEndpoint(page, OPENAI_URL, (route) =>
    keyWorks ? audioReply(route) : errorReply(route, 401));

  // OpenAI's voice list is built in, so only a real request can tell a good key
  // from any other text.
  await chooseProvider(page, 'OpenAI', 'openai', 'not-a-key');
  await page.getByRole('button', { name: 'Test Key' }).click();
  await expect(page.getByText(/^OpenAI: the key check failed\./)).toBeVisible();
  await expect(page.getByText(/key OK/)).toHaveCount(0);
  await captureScreenshot(page, 'tts_cloud_key_refused');
  await closeSettings(page);

  await openBookWithAudioDeck(page);
  const deviceSpeech = await recordDeviceSpeech(page);
  const sentence = await currentSentence(page);
  await playPause(page).click();
  await expect.poll(deviceSpeech).toEqual([sentence]);
  await expectStatus(page, 'playing');
  await playPause(page).click();
  await expectStatus(page, 'paused');

  // With the key corrected at the service, the next Play goes back to the chosen
  // voice — the fallback does not outlive the failure.
  keyWorks = true;
  const refused = requests.length;
  await playPause(page).click();
  await expect.poll(() => requests.length).toBeGreaterThan(refused);
  expect(requests[refused].body.input).toBe(sentence);
  await expectStatus(page, 'playing');
  expect(await deviceSpeech()).toEqual([sentence]);
});

for (const [name, contentType, body] of [
  ['an error document', 'application/json', '{"error":"over capacity"}'],
  ['audio that cannot be decoded', 'audio/mpeg', 'not audio at all'],
] as const) {
  test(`a 200 answer carrying ${name} is not kept as the sentence's audio`, async ({ page }) => {
    const requests = await mockSpeechEndpoint(page, OPENAI_URL, (route, nth) =>
      nth === 1 ? route.fulfill({ status: 200, headers: CORS, contentType, body }) : audioReply(route));

    await chooseProvider(page, 'OpenAI', 'openai', 'sk-e2e');
    await closeSettings(page);
    await openBookWithAudioDeck(page);
    const deviceSpeech = await recordDeviceSpeech(page);
    const sentence = await currentSentence(page);
    await playPause(page).click();

    // The device voice takes over, and the failure is not reported a second time:
    // that stopped the replacement voice and showed an error for a recovered play.
    await expect.poll(deviceSpeech).toEqual([sentence]);
    await expectStatus(page, 'playing');
    // Still playing when the next sentence comes round, with nothing on screen.
    expect(await waitForTtsState(page, (s) => s.currentIndex > 0 && s.status === 'playing', null, 20000)).toBe(true);
    await expect(page.getByText(/Playback Error/)).toHaveCount(0);

    // Asked again for that same sentence, the service is asked again too.
    await playPause(page).click();
    await expectStatus(page, 'paused');
    const asked = () => requests.filter((r) => r.body.input === sentence).length;
    expect(asked()).toBe(1);
    await page.getByTestId('tts-queue-item-0').click();
    await playPause(page).click();
    await expectStatus(page, 'paused');
    await playPause(page).click();
    await expect.poll(asked).toBe(2);
    await expectStatus(page, 'playing');
  });
}

test('Pause takes effect while the service is still synthesizing', async ({ page }) => {
  const held: Route[] = [];
  let stalled = true;
  const requests = await mockSpeechEndpoint(page, OPENAI_URL, async (route) => {
    if (stalled) held.push(route);
    else await audioReply(route);
  });

  await chooseProvider(page, 'OpenAI', 'openai', 'sk-e2e');
  await closeSettings(page);
  await openBookWithAudioDeck(page);
  const sentence = await currentSentence(page);

  // "Default" is an empty voice id inside the app; the service refuses one.
  await switchAudioPanelView(page, 'settings');
  await page.getByTestId('tts-panel').getByRole('combobox', { name: 'Select voice' }).click();
  await page.getByRole('option', { name: /Default/ }).click();
  await switchAudioPanelView(page, 'queue');

  await playPause(page).click();
  await expect.poll(() => held.length).toBe(1);
  expect(requests[0].body.voice).toBe('alloy');
  await expectStatus(page, 'loading');

  // The request never answers; Pause must not wait for it.
  await playPause(page).click();
  await expectStatus(page, 'paused');
  await expect(playPause(page)).toHaveAccessibleName('Play');

  stalled = false;
  await playPause(page).click();
  await expect.poll(() => requests.length).toBeGreaterThan(1);
  expect(requests[1].body.input).toBe(sentence);
  await expectStatus(page, 'playing');
});

test('offline, sentences already synthesized keep the cloud voice', async ({ page, context, browserName }) => {
  const requests = await mockSpeechEndpoint(page, OPENAI_URL, (route) => audioReply(route));
  await chooseProvider(page, 'OpenAI', 'openai', 'sk-e2e');
  await closeSettings(page);
  await openBookWithAudioDeck(page);
  const deviceSpeech = await recordDeviceSpeech(page);
  const queue = (await ttsState(page))?.queue as { text: string }[];

  // Playing sentence 0 also fetches sentence 1 ahead of time.
  await playPause(page).click();
  await expect.poll(() => requests.map((r) => r.body.input)).toEqual([queue[0].text, queue[1].text]);
  await expectStatus(page, 'playing');
  // Asked for is not yet kept: going offline now would lose the second answer.
  await expect.poll(() => storedClips(page)).toBe(2);

  // Playwright's WebKit, set offline, refuses blob: URLs too, which is how a
  // stored clip is played. There the requests are refused instead.
  if (browserName === 'webkit') await page.route(/^https?:/, (route) => route.abort('internetdisconnected'));
  else await context.setOffline(true);
  await page.getByTestId('tts-queue-item-1').click();
  await expect.poll(async () => (await ttsState(page))?.currentIndex).toBe(1);
  await expectStatus(page, 'playing');
  expect(await deviceSpeech()).toEqual([]);

  // Sentence 5 was never fetched: the device voice reads it instead of stalling.
  await page.getByTestId('tts-queue-item-5').click();
  await expect.poll(deviceSpeech).toEqual([queue[5].text]);
  await expectStatus(page, 'playing');
});
