/**
 * The typed message catalog (docs/adr/0001-i18n-strategy.md).
 *
 * The library decision deferred by the ADR's §6 is made here: **no i18n
 * library yet.** This is a minimal in-repo catalog — a plain `en` record
 * behind a `MessageKey` union and a `formatMessage(key, params)` resolver.
 * Plain TS module: importable from stores, services and the TTS worker
 * (no React, no DOM), tree-shakeable, zero runtime bet. When a second UI
 * locale ships, Paraglide/Lingui replaces only this module's INTERNALS —
 * the choke-point signatures (`MessageInput` on the toast queue,
 * `useConfirm`, the settings registry's `labelKey`) are the contract; the
 * catalog backend is an implementation detail.
 *
 * Conventions (ADR §2):
 *  - keys are domain-namespaced (`sync.cleanSync.applied`,
 *    `settings.tab.general`, …);
 *  - the `errors.*` namespace keys 1:1 by the C10 `AppErrorCode` union —
 *    `errors.<CODE>` exists for EVERY code by construction (the mapped
 *    type below makes a missing entry a compile error);
 *  - params use `{name}` placeholders, resolved by {@link formatMessage}.
 *    No ICU plural/select yet — English-only catalog; plural-bearing
 *    messages take pre-pluralized params or split keys until a real
 *    library lands.
 */
import { APP_ERROR_CODES, type AppErrorCode } from '~types/errors';

/** Parameter bag for placeholder substitution. */
export type MessageParams = Record<string, string | number>;

type ErrorMessages = { [C in AppErrorCode as `errors.${C}`]: string };

/**
 * English catalog for the C10 error codes (`presentError` resolves
 * `code → errors.<code>`; UI never renders `err.message` verbatim).
 */
const errorMessages: ErrorMessages = {
  'errors.APP_UNKNOWN': 'Something went wrong. Please try again.',
  'errors.DB_UNKNOWN': 'A local storage error occurred.',
  'errors.DB_QUOTA_EXCEEDED': 'Storage is full. Free up space and try again.',
  'errors.SYNC_UNKNOWN': 'Sync failed. Please try again.',
  'errors.SYNC_WORKSPACE_DELETED': 'This workspace has been deleted.',
  'errors.SYNC_MIGRATION_FAILED': 'Workspace migration failed.',
  'errors.TTS_UNKNOWN': 'Audio playback failed.',
  'errors.GENAI_UNKNOWN': 'The AI request failed.',
  'errors.GENAI_NOT_CONFIGURED': 'Add a Gemini API key in Settings to use AI features.',
  'errors.GENAI_INVALID_RESPONSE': 'The AI returned an unusable response.',
  'errors.GENAI_EMBEDDING_NOT_CONFIGURED':
    'Add a Gemini API key in Settings to use semantic search.',
  'errors.DRIVE_UNKNOWN': 'Google Drive request failed.',
  'errors.DRIVE_API_ERROR': 'Google Drive returned an error.',
  'errors.DRIVE_RANGE_UNSUPPORTED': 'Google Drive could not serve a partial download.',
  'errors.INGEST_UNKNOWN': 'Import failed.',
  'errors.INGEST_DUPLICATE_BOOK': 'This book is already in your library.',
  'errors.INGEST_INVALID_FILE': 'This file is not a valid EPUB.',
  'errors.INGEST_FILE_MISMATCH': 'The file does not match the expected book.',
  'errors.INGEST_CANCELLED': 'Import cancelled.',
  'errors.INGEST_VERIFICATION_FAILED': 'Imported data failed verification.',
  'errors.INGEST_PROTECTED_FILE': 'This book is copy-protected and cannot be opened here.',
  'errors.SEARCH_UNKNOWN': 'Search failed.',
  'errors.SEARCH_SESSION_DISPOSED': 'Search session ended. Try searching again.',
  'errors.NET_UNKNOWN': 'Network request failed.',
  'errors.NET_UNKNOWN_DESTINATION': 'Unknown network destination.',
  'errors.NET_HOST_NOT_ALLOWED': 'Blocked request to an unapproved host.',
  'errors.NET_CONSENT_REQUIRED': 'This feature needs your consent before sending data.',
  'errors.NET_TIMEOUT': 'The request timed out.',
  'errors.NET_OFFLINE': 'You appear to be offline.',
  'errors.NET_RATE_LIMITED': 'Rate limit reached. Please wait a moment and try again.',
  'errors.BACKUP_SNAPSHOT_INVALID': 'The backup file is invalid.',
  'errors.GOOGLE_AUTH_REQUIRED': 'Sign in with Google to continue.',
  'errors.GOOGLE_AUTH_REVOKED': 'Google access was revoked. Reconnect to continue.',
  'errors.GOOGLE_AUTH_TRANSIENT': 'Google sign-in hiccuped. Please try again.',
  'errors.GOOGLE_UNKNOWN_SERVICE': 'Unknown Google service.',
};

// Compile-time guarantee that the mapped type really covers every code
// (and the runtime list for tests/tooling).
export const ERROR_MESSAGE_KEYS = APP_ERROR_CODES.map((c) => `errors.${c}` as const);

/**
 * The catalog. Domain-namespaced; grow it as choke points adopt keys
 * (ADR §2: components may still author prose inline — only SHARED
 * infrastructure contracts are key-based).
 */
export const messages = {
  ...errorMessages,

  // --- common ---------------------------------------------------------
  'common.cancel': 'Cancel',
  'common.confirm': 'Confirm',
  'common.delete': 'Delete',
  'common.continue': 'Continue',
  'common.reload': 'Reload',
  'common.download': 'Download',
  'common.open': 'Open',
  'common.undo': 'Undo',
  'common.reconnect': 'Reconnect',

  // --- settings shell (registry labels) ---------------------------------
  'settings.tab.general': 'General',
  'settings.tab.tts': 'TTS Engine',
  'settings.tab.genai': 'Generative AI',
  'settings.tab.sync': 'Sync & Cloud',
  'settings.tab.devices': 'Devices',
  'settings.tab.dictionary': 'Dictionary',
  'settings.tab.recovery': 'Recovery',
  'settings.tab.diagnostics': 'Diagnostics',
  'settings.tab.data': 'Data Management',

  // --- reader control bar ------------------------------------------------
  'reader.audioNotReady': 'The book is still loading. Try playing again in a moment.',
  'reader.bookStillOpening': 'The book is still opening. Try again in a moment.',
  'reader.bookmark.saved': 'Bookmark saved as a highlight',
  'reader.bookmark.discarded': 'Bookmark discarded',

  // --- toasts: sync domain (the wireSyncEvents choke point) ------------
  'sync.cleanSync.started': 'Syncing library from cloud...',
  'sync.cleanSync.applied': 'Sync complete!',
  'sync.cleanSync.failed': 'Failed to sync. Please try again.',
  'sync.switch.downloading': 'Downloading workspace data...',
  'sync.switch.failedRollingBack': 'Workspace switch failed. Restoring your previous data...',
  'sync.switch.failedAborted': 'Workspace switch failed. Please try again.',
  'sync.tombstoned.connect': 'Sync disconnected: Remote workspace was deleted. Operating offline.',
  'sync.tombstoned.switch': 'Cannot switch: This workspace has been deleted.',
  // The transport (domains/sync/backend/permissionDenied.ts) keeps DETECTION,
  // the catalog owns the COPY.
  'sync.rulesOutOfDate':
    "Cloud sync was rejected by your Firebase project's security rules. Your deployed rules are likely out of date — redeploy firestore.rules and storage.rules from the Versicle repository (firebase deploy --only firestore:rules,storage).",
  'sync.failure.maxAttempts': 'Sync failed after multiple attempts. Please check your connection.',
  'sync.saveRejected.tooLarge':
    'Sync disabled: Document too large ({sizeBytes} bytes). Please export and clear data.',
  'sync.saveRejected.maxRetries': 'Sync save failed: Max retries exceeded. Check connection.',
  'sync.persistenceUnavailable': 'Offline sync unavailable (persistence failed)',
  'sync.workspacePurged': 'Remote workspace data purged ({docs}, {blobs}).',
  'sync.accountChanged':
    'You signed in with a different account. Sync is paused: choose or create a library for this account in Settings, Sync & Cloud.',
  'sync.epochChanged':
    'Sync storage was rebuilt on another device. Reload the app to pick up the optimized library.',
  'sync.epochChanged.self':
    'Sync storage optimized. Reload the app to complete the switch.',

  // --- confirms/alerts: app shell + data management --------------------
  'app.resetAll.title': 'Delete all data?',
  'app.resetAll.body':
    'This deletes every book, note, reading position and setting stored on this device. It cannot be undone.',
  'app.resetAll.confirm': 'Delete everything',
  'app.resetAll.failed': 'Failed to reset database. You may need to clear browser data manually.',

  // --- PWA shell ---------------------------------------------------------
  'app.updateReady': 'A new version of Versicle is ready.',
  // Installing the web app (src/app/install)
  'app.install.title': 'Install Versicle',
  'app.install.body':
    'Open Versicle from your home screen, dock or desktop, in a window of its own.',
  'app.install.startsEmpty':
    'The installed app keeps a separate library, so it starts empty. To bring your books and notes along, set up sync or export a backup first.',
  'app.install.action': 'Install',
  'app.install.failed': 'Versicle could not be installed. Try again, or use your browser’s menu.',
  // Android over-the-air updates (src/app/update)
  'app.updateAvailable': 'A new version of Versicle is available ({size}).',
  'app.updateDownloading': 'Downloading the new version…',
  'app.updateDownloadFailed': 'The new version could not be downloaded. It will be offered again later.',
  'app.updateRevert.title': 'Go back to the installed version?',
  'app.updateRevert.body':
    'Versicle will reload into the version it was installed with, which is older than the one running now. If the newer version already changed how your library is stored, the older one may not be able to open it until another update arrives. The version you are leaving will not be offered again.',
  'app.updateRevert.confirm': 'Go back',
  'app.updateRevert.failed': 'Could not go back to the installed version.',
  'app.swDegraded':
    'Offline features are unavailable in this session — book covers may not display. Reload to retry.',
  'tts.mediaSessionUnavailable':
    'Lock-screen and notification playback controls are unavailable in this session. Reading aloud still works. Restart the app to retry.',
  'data.clearAll.title': 'Delete ALL data?',
  'data.clearAll.body':
    'This deletes every book, note and setting from this device. It cannot be undone. If you may want them again, cancel and export a backup first.',
  'data.clearAll.confirm': 'Delete everything',
  'data.clearAll.failed': 'Your data could not be deleted. Close other Versicle tabs, then try again.',
  'data.clearAll.blocked':
    'Some data could not be deleted because Versicle is open in another tab or window. Close it, then clear all data again.',
  'data.exportReadingList.empty': 'Reading list is empty.',
  'data.exportReadingList.failed': 'Failed to export reading list.',
  'readingList.deleted.one': 'Deleted “{title}” from your reading list.',
  'readingList.deleted.many': 'Deleted {count} entries from your reading list.',
  'readingList.linked.one': 'Linked 1 reading list entry to your library.',
  'readingList.linked.many': 'Linked {count} reading list entries to your library.',
  'import.batch.noBooks': 'No EPUB books were found there. Choose a folder or ZIP archive that contains .epub files.',
  'data.importReadingList.failed':
    'No books could be read from that file. Choose a CSV exported from Versicle or Goodreads.',
  'data.orphans.title': 'Delete leftover data?',
  'data.orphans.body':
    'Found {items} from books that are no longer in your library. Deleting this frees space and does not affect the books you have.',
  'data.regenerate.title': 'Regenerate metadata?',
  'data.regenerate.body':
    'This reads {books} again from the stored files. It rebuilds their titles, authors and text. Your notes and reading progress stay. It may take a while.',
  'data.restoreBackup.title': 'Restore backup?',
  'data.restoreBackup.body':
    'Restoring "{file}" replaces the library on this device with what is in the backup. Books, notes and progress that are not in the backup will be removed. A checkpoint of your current library is saved first; you can return to it from Settings, Recovery.',
  'data.restoreBackup.bodySynced':
    'Restoring "{file}" replaces the library on this device with what is in the backup. Books, notes and progress that are not in the backup will be removed. Because cloud sync is on, the restored library goes into a NEW cloud library; your current one is left as it is, and your other devices keep using it until you switch them in Settings, Sync & Cloud. A checkpoint of your current library is saved first; you can return to it from Settings, Recovery.',
  'data.restoreBackup.confirm': 'Replace library',
  'data.downloadRecovery.failed': 'Failed to download data.',

  // --- confirms/alerts: settings panels --------------------------------
  // Per-book AI consent prompt (app/google/aiConsentPrompt.ts —
  // asked once per book on first TTS play when GenAI is enabled).
  'genai.consent.title': 'Allow AI analysis for this book?',
  'genai.consent.body':
    'Versicle can send short excerpts of this book to your configured AI provider to improve audio narration (skipping footnotes, describing tables). ' +
    "Choosing “Don’t allow” keeps this book's text on your device; playback works either way.",
  'genai.consent.allow': 'Allow',
  'genai.consent.deny': 'Don’t allow',
  'genai.clearCache.title': 'Clear analysis cache?',
  'genai.clearCache.body':
    'Are you sure you want to clear the Content Analysis cache? This will force re-analysis of content.',
  'genai.clearLogs.title': 'Clear AI debug logs?',
  'genai.clearLogs.body': 'This deletes every AI log entry on this device. It cannot be undone.',
  'genai.clearLogs.confirm': 'Clear logs',
  'genai.clearLogs.done': 'AI debug logs cleared.',
  'genai.exportLogs.done': 'AI debug logs exported.',
  'genai.exportLogs.failed': 'The AI debug logs were not exported. Try again.',
  'genai.clearCache.confirm': 'Clear cache',
  'genai.resetAll.confirm': 'Reset limits',
  'genai.resetAll.title': 'Reset all rate pools?',
  'genai.resetAll.body':
    'Are you sure you want to reset all rate limit pools to their default values? This will overwrite your customized limits.',
  'syncSettings.clearConfig.title': 'Clear Firebase configuration?',
  'syncSettings.clearConfig.body': 'Sync stops on this device until you enter the configuration again. Books, notes and progress on this device are kept.',
  'syncSettings.clearConfig.confirm': 'Clear configuration',
  'syncSettings.clearPreviewCache.title': 'Clear cached book previews?',
  'syncSettings.clearPreviewCache.body':
    'Frees {size} by removing {count} cached covers and details. Nothing in your library is deleted — previews are re-fetched as you browse Drive, or in the background if that is turned on.',
  'syncSettings.clearPreviewCache.confirm': 'Clear previews',
  'syncSettings.deleteWorkspace.title': 'Delete workspace "{name}"?',
  'syncSettings.deleteWorkspace.body':
    'Its cloud copy is permanently deleted, and devices using this workspace stop syncing. Books, notes and progress already on your devices are kept.',
  'diagnostics.deleteSnapshots.title': 'Delete all snapshots?',
  'diagnostics.deleteSnapshots.body': 'Are you sure you want to delete all diagnostic snapshots?',
  'diagnostics.deleteSnapshot.title': 'Delete this recording?',
  'diagnostics.deleteSnapshot.body': 'It is removed from this device and cannot be recovered.',
  'diagnostics.snapshot.captured': 'Snapshot captured.',
  'diagnostics.snapshot.captureFailed': 'Could not capture a snapshot. Try again.',
  'diagnostics.snapshot.shareFailed': 'Could not export the recording. Try again.',
  'diagnostics.snapshot.deleteFailed': 'Could not delete. Refresh the list and try again.',
  'reader.debug.copyFailed': 'Could not copy. Select the text and copy it by hand.',
  'diagnostics.syncRepair.title': 'Re-upload data the cloud is missing?',
  'diagnostics.syncRepair.body': "Downloads your cloud library, compares it with this device, and uploads only what the cloud is missing. Nothing is deleted or overwritten, and it is safe to run more than once. Run it on the device whose changes are not reaching your other devices.",
  'devices.applySettings.title': 'Use settings from "{name}"?',
  'devices.applySettings.body': 'This replaces the theme, font size, and read-aloud voice and speed on this device.',
  'devices.remove.title': 'Remove "{name}"?',
  'devices.remove.body': 'It will stop appearing in this list. Nothing on that device is deleted, and it comes back the next time Versicle opens there.',
  'devices.remove.confirm': 'Remove',

  // --- confirms/alerts: reader feature ---------------------------------
  'reader.annotation.delete.title': 'Delete this annotation?',
  'reader.annotation.delete.body': 'The highlight and any note attached to it will be removed.',
  'reader.annotation.delete.excerptBody': '“{excerpt}” will be removed from your annotations.',
  'reader.annotation.delete.withNoteBody': '“{excerpt}” will be removed from your annotations, along with its note.',
  'notes.bookmark.discarded': 'Audio bookmark discarded.',
  'notes.bookmark.undo': 'Undo',
  'notes.bookmark.kept': 'Saved as a highlight.',
  'notes.export.failed': 'Could not export notes. Please try again.',
  'notes.reassign.done': 'Annotations moved to "{title}".',
  'search.history.clear.title': 'Clear recent searches?',
  'search.history.clear.body':
    'This removes {count} from this device and any devices you sync with. Saved searches are kept.',
  'search.history.clear.confirm': 'Clear',
  'reader.importJump.failed': 'Could not find your saved place ({percent}%). Use the table of contents to get there.',
  'reader.importJump.timeout': 'Finding your saved place ({percent}%) took too long. Use the table of contents to get there.',
  'reader.reprocess.title': 'Reprocess this book?',
  'reader.reprocess.body':
    'This will re-extract all text and images. The page will reload.',
  'lexicon.import.replace.title': 'Replace pronunciation rules?',
  'lexicon.import.replace.body':
    'The {oldRules} shown now will be deleted and {newRules} from the file added.',
  'lexicon.import.replace.confirm': 'Replace',
  'lexicon.import.add.title': 'Import pronunciation rules?',
  'lexicon.import.add.body': '{newRules} will be added from the file.',
  'lexicon.import.add.confirm': 'Import',
  'lexicon.import.empty':
    'No usable rules found in the file. Your rules were not changed. Download the sample to see the format.',
  'lexicon.import.done': 'Imported {newRules}.',
  'lexicon.import.doneSkipped': 'Imported {newRules}. Skipped {skippedRules} with no original text or an invalid regular expression.',
  'lexicon.import.failed': 'The file could not be imported. Your existing rules were kept. Try again.',
  'lexicon.change.failed': 'The change was not saved. Try again.',
  'lexicon.export.failed': 'The file was not saved. Try again.',
  'lexicon.delete.title': 'Delete the rule for “{original}”?',
  'lexicon.delete.bodyGlobal': 'It will no longer be read as “{replacement}” in any book.',
  'lexicon.delete.bodyBook': 'It will no longer be read as “{replacement}” in this book.',
  'lexicon.discard.title': 'Discard this rule?',
  'lexicon.discard.body': 'Your changes to “{original}” have not been saved.',
  'lexicon.discard.confirm': 'Discard',
  'lexicon.discard.keep': 'Keep editing',
  'abbrev.import.empty': 'No usable entries found in the file. The {list} list was not changed.',
  'abbrev.import.failed': 'The file could not be read. Try again.',
  'abbrev.import.done': 'The {list} list was replaced with {entries}.',
  'abbrev.import.replaceValid.title': 'Replace the {list} list?',
  'abbrev.import.replaceValid.body':
    'This replaces your current list with {entries} from the file. {skipped} longer than 2 words will be skipped.',
  'abbrev.import.replace.title': 'Replace the {list} list?',
  'abbrev.import.replace.body': 'This replaces your current list with {entries} from the file.',
  'abbrev.replace.confirm': 'Replace',
  'abbrev.export.failed': 'The file was not saved. Try again.',
  'abbrev.reset.title': 'Reset the {list} list?',
  'abbrev.reset.body': 'Entries you added will be removed and the ones you removed will come back.',
  'abbrev.reset.confirm': 'Reset',

  // --- live announcements (TTS adapter) ---------------------------------
  'announce.tts.playing': 'Playing — {section}',
  'announce.tts.paused': 'Paused',
  'announce.tts.stopped': 'Stopped',
  'announce.tts.completed': 'Finished reading aloud',

  // --- read-aloud voices and keys ---------------------------------------
  'tts.voices.loadFailed': 'Could not load the voice list. Check your connection and try again.',
  'tts.voices.refreshed': 'Voice list updated.',
  'tts.voices.deleted': 'Voice data deleted.',
  'tts.voices.deleteFailed': 'Could not delete the voice data. Please try again.',
  'tts.key.missing': '{provider}: enter an API key first.',
  'tts.key.offline': '{provider}: could not check the key because you appear to be offline. Try again when connected.',
  'tts.key.failed': '{provider}: the key check failed. Check that you copied the whole key and that it is allowed to use this service.',

  // --- keyboard shortcuts (help sheet) ----------------------------------
  'shortcuts.help.title': 'Keyboard shortcuts',
  'shortcuts.help.moreInReader':
    'Open a book to see the shortcuts for turning pages and for listening.',
  'shortcuts.help.open': 'Show keyboard shortcuts',
  'shortcuts.reader.prevPage': 'Previous page',
  'shortcuts.reader.nextPage': 'Next page',
  'shortcuts.reader.closePanel': 'Close the side panel or exit immersive mode',
  'shortcuts.vocab.close': 'Close the Pinyin card',
  'shortcuts.tts.prevSentence': 'Previous sentence (while listening)',
  'shortcuts.tts.nextSentence': 'Next sentence (while listening)',
  'shortcuts.tts.playPause': 'Play / pause audio (while listening)',
  'shortcuts.tts.stop': 'Stop audio (while listening)',
} as const satisfies Record<string, string> & ErrorMessages;

/** Typed key union — the contract every keyed choke point accepts. */
export type MessageKey = keyof typeof messages;

/**
 * Keyed content accepted by choke-point APIs (toast queue, announcer):
 * a bare key, or a key with params.
 */
export type MessageInput = MessageKey | { key: MessageKey; params?: MessageParams };

/** True when `value` is a catalog key (vs free-form prose). */
export function isMessageKey(value: string): value is MessageKey {
  return Object.prototype.hasOwnProperty.call(messages, value);
}

/**
 * Resolve a key to its display string, substituting `{name}` placeholders
 * from `params`. Unknown placeholders are left verbatim (loud in review,
 * harmless in production).
 */
export function formatMessage(key: MessageKey, params?: MessageParams): string {
  const template = messages[key];
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in params ? String(params[name]) : match,
  );
}

/**
 * Resolve a {@link MessageInput} or raw prose to a display string.
 * The transitional overload for choke points whose legacy call sites
 * still pass prose (the deprecated `showToast(prose)` path).
 */
export function resolveMessage(content: MessageInput | string, params?: MessageParams): string {
  if (typeof content === 'object') return formatMessage(content.key, content.params);
  if (isMessageKey(content)) return formatMessage(content, params);
  return content;
}
