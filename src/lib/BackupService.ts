import { setPostReloadNotice, takePostReloadNotice } from './postReloadNotice';
import JSZip from 'jszip';
// Type-only on purpose (just the Y.Map cast): the snapshot primitives live in
// YjsSnapshotService — keep yjs out of this module's runtime graph.
import type * as Y from 'yjs';
import { exportFile } from './export';
import { exportGzipped } from './exportGzipped';
import { readMaybeGzippedText } from './gzip';
import { bookContent } from '@data/repos/bookContent';
import type { StaticManifestRow } from '@data/rows';
import type { StaticBookManifest } from '~types/book';
import type { UserInventoryItem } from '~types/user-data';
import type { BookLocations } from '~types/cache';
import { getYDoc, waitForYjsSync, getYjsPersistence, CURRENT_SCHEMA_VERSION } from '@store/yjs-provider';
import { captureDoc, validateSnapshot, applySnapshot, copyDeviceEntry } from '@data/snapshot/YjsSnapshotService';
import { backupManifestEnvelopeSchema, backupStaticManifestRowSchema, bookLocationsRowSchema } from '@data/rows';
import { createLogger } from './logger';
import { getDeviceId } from './device-id';
import { useLibraryStore } from '@store/useLibraryStore';


const logger = createLogger('BackupService');

/**
 * V2 Backup Manifest using Yjs Snapshots (legacy read format)
 *
 * Uses Y.encodeStateAsUpdate() to capture the entire CRDT state,
 * preserving vector clocks and enabling proper merging on restore.
 *
 * Known defect (the reason v3 exists): `staticManifests` rows were embedded
 * verbatim, so binary `coverBlob` values became `{}` through JSON.stringify.
 * The v2 reader is kept forever and sanitizes those rows on import.
 */
export interface BackupManifestV2 {
  /** Backup schema version. Must be 2 for this format. */
  version: 2;
  /** ISO timestamp of when the backup was created. */
  timestamp: string;

  // === Deterministic Restore Payload (Active Execution) ===
  /** The entire Y.Doc state as a base64-encoded binary snapshot */
  yjsSnapshot: string;
  /** Static manifests for Ghost Book metadata support */
  staticManifests: StaticBookManifest[];
  /** Location data from cache_render_metrics */
  locations: BookLocations[];

  // === Human-Readable Payload (Passive Artifact) ===
  // Untyped on purpose: a passive export — typing it would re-import the
  // sync manifest shape for no behavior.
  semanticData?: Record<string, unknown>;
}

/**
 * A static manifest row as serialized in a v3 backup: the binary cover is
 * base64-encoded (`coverBlobBase64`) so the manifest survives JSON.stringify
 * losslessly. `coverBlob` itself is never present in a v3 backup.
 */
export type BackupStaticManifestV3 = Omit<StaticBookManifest, 'coverBlob'> & {
  /**
   * Base64-encoded bytes of the cover image thumbnail, if the book has one.
   * Always omitted by the light (JSON) backup — the palettes stand in.
   */
  coverBlobBase64?: string;
};

/**
 * V3 Backup Manifest. Identical to v2 except binary fields in
 * `staticManifests` are explicitly base64-encoded instead of being corrupted
 * to `{}` by JSON serialization.
 */
export interface BackupManifestV3 {
  /** Backup schema version. Must be 3 for this format. */
  version: 3;
  /** ISO timestamp of when the backup was created. */
  timestamp: string;
  /**
   * The device that made the backup: whose per-device preferences a restore
   * onto another device takes over. Absent in older v3 files.
   */
  deviceId?: string;

  // === Deterministic Restore Payload (Active Execution) ===
  /** The entire Y.Doc state as a base64-encoded binary snapshot */
  yjsSnapshot: string;
  /** Static manifests for Ghost Book metadata support (covers as base64) */
  staticManifests: BackupStaticManifestV3[];
  /** Location data from cache_render_metrics */
  locations: BookLocations[];

  // === Human-Readable Payload (Passive Artifact) ===
  // Untyped on purpose: a passive export — typing it would re-import the
  // sync manifest shape for no behavior.
  semanticData?: Record<string, unknown>;
}

/** Any backup manifest this client can restore. */
export type BackupManifest = BackupManifestV2 | BackupManifestV3;

// Envelope validation lives with the other untrusted-ingress schemas in
// src/data/rows/backup.ts; per-row validation + binary sanitization
// happen at write time in `processManifest`/`sanitizeManifestRow`.

/** A loosely-typed manifest row as found inside a backup file. */
type BackupManifestRow = { bookId: string } & Record<string, unknown>;

/**
 * EPUBs inflated (and written) in parallel during a full restore. Two keeps
 * the write gate busy without holding the whole backup in memory.
 */
const RESTORE_CONCURRENCY = 2;

/** Extension of each book file inside a full-backup archive's `files/` folder. */
const EPUB_EXTENSION = '.epub';

/** Said by every rejection that happens before anything local was replaced. */
const UNTOUCHED = 'Your library was left as it was.';

/** `what` names the version that is ahead of this build (the file format or the library format). */
const madeByNewerVersion = (what: string) =>
  `Invalid backup manifest: it was made by a newer version of Versicle (${what}). Update Versicle, then restore it. ${UNTOUCHED}`;

/** JSON.parse whose failure tells the reader what is wrong with the file, not where the parser stopped. */
function parseManifest(text: string): BackupManifest {
  try {
    return JSON.parse(text) as BackupManifest;
  } catch (cause) {
    throw new Error(`This backup file is damaged or incomplete. ${UNTOUCHED}`, { cause });
  }
}

/** base64 window size (bytes on the encode side). */
const BASE64_CHUNK_BYTES = 0x8000;
/** …and on the decode side, a multiple of 4 (one base64 quantum). */
const BASE64_CHUNK_CHARS = 0x8000;

function decodeBase64Window(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Service responsible for creating and restoring backups of the application data.
 *
 * v3 Architecture (Yjs Snapshots + lossless binary fields):
 * - Generate: Captures entire Y.Doc state via encodeStateAsUpdate(); cover
 *   blobs are base64-encoded so they survive JSON round-trips.
 * - Restore: validates the manifest (zod), dry-runs the snapshot on a scratch
 *   Y.Doc and writes an automatic pre-restore checkpoint BEFORE any
 *   destructive step. v2 backups remain restorable forever (corrupt `{}`
 *   covers are sanitized on import).
 */
export class BackupService {
  private readonly BACKUP_VERSION = 3;

  /**
   * Quick JSON export (gzipped to `.json.gz`): everything except the cover thumbnails. Covers are
   * the bulk of the file (base64 inflates them a further 4/3), and a large
   * library pushed this past what Android could hand to the native layer.
   * Each book's `coverPalette` / `perceptualPalette` still ride along, so a
   * restore onto a device without the cover renders the gradient cover; a
   * device that already has the cover keeps it (see `sanitizeManifestRow`).
   * The full ZIP backup keeps the cover bytes.
   */
  async createLightBackup(): Promise<void> {
    const manifest = await this.generateManifest({ includeCovers: false });
    const filename = `versicle_backup_light_${new Date().toISOString().split('T')[0]}.json`;

    await exportGzipped({
      filename,
      data: JSON.stringify(manifest),
      mimeType: 'application/json'
    });
  }

  /**
   * @returns how many of the library's books have NO file in the archive
   *   (offloaded, missing or unreadable) — the caller must say so rather
   *   than report an incomplete backup as complete.
   */
  async createFullBackup(onProgress?: (percent: number, message: string) => void): Promise<{ omittedFiles: number }> {
    let omittedFiles = 0;
    onProgress?.(0, 'Preparing your library...');
    const manifest = await this.generateManifest();
    const zip = new JSZip();

    // JSZip stores entries uncompressed unless told otherwise. Only the
    // manifest asks for DEFLATE: EPUBs are already zips, so deflating them
    // again costs time for almost no gain.
    // As a Blob, so the platform does the UTF-8 encoding: given a string, the
    // streaming writer encodes it in 16 KiB blocks and splits a surrogate
    // pair (astral Han in a title) into invalid UTF-8.
    const manifestBytes = new Blob([JSON.stringify(manifest, null, 2)]);
    zip.file('manifest.json', manifestBytes, { compression: 'DEFLATE' });

    const filesFolder = zip.folder('files');
    if (!filesFolder) throw new Error('Failed to create zip folder');

    // Get book IDs from Yjs library
    const libraryMap = getYDoc().getMap('library');
    // Books are stored in the library map's 'books' submap
    const booksMap = libraryMap.get('books') as Y.Map<UserInventoryItem>;
    const bookIds = booksMap ? Array.from(booksMap.keys()) : [];
    const totalBooks = bookIds.length;
    let processed = 0;

    onProgress?.(10, `Processing ${totalBooks} books...`);

    // Get offloaded status
    const offloadedBookIds = useLibraryStore.getState().offloadedBookIds;

    for (const bookId of bookIds) {
      if (offloadedBookIds.has(bookId)) {
        logger.warn(`Skipping offloaded book ${bookId} in full backup`);
        omittedFiles++;
        processed++;
        continue;
      }

      try {
        const fileData = await bookContent.getBookFile(bookId);
        if (fileData) {
          filesFolder.file(`${bookId}.epub`, fileData);
        } else {
          logger.error(`Missing file for book ${bookId}`);
          omittedFiles++;
        }
      } catch (e) {
        logger.error(`Failed to export file for book ${bookId}`, e);
        omittedFiles++;
      }

      processed++;
      const percent = 10 + Math.floor((processed / totalBooks) * 80);
      const book = booksMap.get(bookId);
      onProgress?.(percent, `Archiving ${book?.title || bookId}...`);
    }

    onProgress?.(90, 'Compressing archive...');
    const content = await this.generateZipBlob(zip, (percent) => {
      onProgress?.(90 + (percent * 0.1), 'Compressing...');
    });

    const filename = `versicle_backup_full_${new Date().toISOString().split('T')[0]}.zip`;

    await exportFile({
      filename,
      data: content,
      mimeType: 'application/zip'
    });

    onProgress?.(100, 'Done!');
    return { omittedFiles };
  }

  /**
   * Drain the archive through JSZip's chunk stream into a Blob built from the
   * chunk list.
   *
   * `generateAsync({ type: 'blob' })` accumulates every chunk, concatenates
   * them into one Uint8Array, converts THAT to an ArrayBuffer and only then
   * constructs the Blob — three full copies of the whole library resident at
   * once. `new Blob(chunks)` hands the pieces to the browser's blob store
   * (which may spill to disk) with no intermediate copy.
   *
   * `streamFiles: true` lets JSZip emit each entry's local header before the
   * entry is compressed (sizes ride in a trailing data descriptor), so no
   * single EPUB is buffered whole either. The central directory still carries
   * the real sizes, so the archive reads back the same everywhere — the
   * round-trip through `restoreFullBackup` is pinned in the suite.
   *
   * `onPercent` fires only when the whole-number part of `metadata.percent`
   * advances: JSZip emits one chunk per few KB, and each report re-renders
   * the status line.
   */
  private generateZipBlob(zip: JSZip, onPercent: (percent: number) => void): Promise<Blob> {
    return new Promise<Blob>((resolve, reject) => {
      // BlobPart, not Uint8Array[]: jszip types its chunks over
      // ArrayBufferLike, which lib.dom's BlobPart (ArrayBufferView<ArrayBuffer>)
      // does not accept. The runtime values are plain Uint8Arrays.
      const chunks: BlobPart[] = [];
      let reported = -1;
      zip
        .generateInternalStream({ type: 'uint8array', streamFiles: true })
        .on('data', (chunk, metadata) => {
          chunks.push(chunk as BlobPart);
          const whole = Math.floor(metadata.percent);
          if (whole > reported) {
            reported = whole;
            onPercent(metadata.percent);
          }
        })
        .on('error', reject)
        .on('end', () => {
          resolve(new Blob(chunks, { type: 'application/zip' }));
        })
        .resume();
    });
  }

  async restoreBackup(file: File, onProgress?: (percent: number, message: string) => void): Promise<void> {
    onProgress?.(0, 'Reading the backup...');

    // File managers and memory cards may hand back an upper-case name (BACKUP.ZIP).
    const name = file.name.toLowerCase();
    if (name.endsWith('.json') || name.endsWith('.gz')) {
      await this.restoreLightBackup(file, onProgress);
    } else if (name.endsWith('.zip') || name.endsWith('.vbackup')) {
      await this.restoreFullBackup(file, onProgress);
    } else {
      throw new Error('Unsupported file format. Please use .json, .json.gz or .zip files.');
    }
  }

  /**
   * Generate a v3 backup manifest using a Yjs snapshot.
   *
   * v3: binary cover blobs are base64-encoded (`coverBlobBase64`) so they
   * survive JSON.stringify losslessly. v2 embedded the raw rows and silently
   * corrupted every cover to `{}`.
   *
   * `includeCovers: false` omits `coverBlobBase64` from every row (the
   * light backup); restore already treats a missing cover as "keep the
   * local one, else none".
   */
  async generateManifest({ includeCovers = true }: { includeCovers?: boolean } = {}): Promise<BackupManifestV3> {
    // Ensure Yjs is synced before capturing snapshot, and drain the y-idb
    // debounce queue (the y-idb fork's flush()) so a backup can never miss the
    // last 200ms write window.
    await waitForYjsSync();
    await getYjsPersistence()?.flush();

    // Capture the semantic tree (passive artifact), then the entire Y.Doc
    // state as a binary update
    const semanticData = await import('./sync/semantic-tree').then(m => m.generateSemanticTree());

    const stateUpdate = captureDoc(getYDoc());
    const yjsSnapshot = this.uint8ArrayToBase64(stateUpdate);

    const staticManifestRows = await bookContent.listManifests();
    const staticManifests = await Promise.all(
      staticManifestRows.map(row => this.toBackupManifestRow(row, includeCovers))
    );
    const metrics = await bookContent.listLocations();

    // Map metrics to locations
    const locations: BookLocations[] = metrics.map(met => ({
      bookId: met.bookId,
      locations: met.locations
    }));

    // Note: the Lexicon lives in Yjs, so it's captured in yjsSnapshot.

    return {
      version: this.BACKUP_VERSION,
      timestamp: new Date().toISOString(),
      deviceId: getDeviceId(),
      yjsSnapshot,
      staticManifests,
      locations,
      semanticData
    };
  }

  private async restoreLightBackup(file: File, onProgress?: (percent: number, message: string) => void): Promise<void> {
    const text = await readMaybeGzippedText(file);

    await this.processManifest(parseManifest(text), undefined, onProgress);
  }

  private async restoreFullBackup(file: File, onProgress?: (percent: number, message: string) => void): Promise<void> {
    let zip: JSZip;
    try {
      // The checksums are verified HERE, while nothing has been replaced yet:
      // book files are stored uncompressed, so a damaged one would otherwise
      // unpack without complaint and overwrite the good copy on this device.
      zip = await JSZip.loadAsync(file, { checkCRC32: true });
    } catch (cause) {
      logger.error('Backup archive could not be read', cause);
      throw new Error(`This .zip backup is damaged or incomplete. ${UNTOUCHED}`, { cause });
    }

    const manifestFile = zip.file('manifest.json');
    if (!manifestFile) {
      throw new Error('Invalid backup: manifest.json is missing');
    }

    const manifestText = await manifestFile.async('string');

    await this.processManifest(parseManifest(manifestText), zip, onProgress);
  }

  /**
   * Process a v2/v3 manifest by applying the Yjs snapshot.
   *
   * Order of operations (validate-before-destroy):
   * 1. zod-validate the manifest envelope.
   * 2. Decode the snapshot, dry-run Y.applyUpdate on a scratch Y.Doc, and
   *    refuse a library format this build could not open again.
   * 3. Write an automatic pre-restore checkpoint (CheckpointService).
   * 4. Only then perform the destructive replacement.
   * Any failure before step 4 leaves local data untouched.
   */
  async processManifest(
    manifest: BackupManifest,
    zip?: JSZip,
    onProgress?: (percent: number, message: string) => void
  ): Promise<void> {
    // === Phase 1: Validation — nothing destructive may run until every check passes ===
    const version: unknown = (manifest as { version?: unknown } | null)?.version;
    if (typeof version !== 'number') {
      throw new Error(`This file is not a Versicle backup. ${UNTOUCHED}`);
    }
    if (version > this.BACKUP_VERSION) {
      throw new Error(madeByNewerVersion(`backup format ${version}`));
    }
    if (!manifest.yjsSnapshot) {
      throw new Error("Fatal: yjsSnapshot is missing. Legacy V1 restoration is not supported.");
    }

    onProgress?.(2, 'Checking the backup...');

    const envelope = backupManifestEnvelopeSchema.safeParse(manifest);
    if (!envelope.success) {
      const detail = envelope.error.issues
        .map(issue => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
        .join('; ');
      throw new Error(`Invalid backup manifest: ${detail}`);
    }

    logger.info(`Starting processManifest (v${manifest.version} Yjs snapshot)`);

    // Decode the snapshot and prove it is an applicable Yjs update on a
    // scratch doc BEFORE touching local persistence.
    let stateUpdate: Uint8Array;
    try {
      stateUpdate = this.base64ToUint8Array(manifest.yjsSnapshot);
    } catch {
      throw new Error('Invalid backup: yjsSnapshot is not valid base64. Local data was left untouched.');
    }

    try {
      validateSnapshot(stateUpdate);
    } catch (e) {
      logger.error('Backup snapshot failed dry-run validation', e);
      throw new Error('Invalid backup: yjsSnapshot is not a decodable Yjs update. Local data was left untouched.');
    }

    // The library inside has a format of its own. One from a newer app would
    // replace this library with one this build refuses to open: the next
    // start ends at the "Update Required" lock, with no way back from there.
    const { readUpdateSchemaVersion } = await import('@domains/sync/core/quarantine');
    const libraryVersion = readUpdateSchemaVersion(stateUpdate);
    if (libraryVersion > CURRENT_SCHEMA_VERSION) {
      throw new Error(madeByNewerVersion(`library format ${libraryVersion}`));
    }

    logger.debug(`Validated Yjs snapshot: ${stateUpdate.byteLength} bytes`);

    // === Phase 2: Safety net — automatic pre-restore checkpoint ===
    onProgress?.(5, 'Saving a checkpoint of your current library...');
    // Dynamic import to keep CheckpointService (and its sync deps) out of this
    // module's eager import graph, mirroring the semantic-tree import above.
    const { CheckpointService } = await import('@domains/sync/checkpoints/CheckpointService');
    let checkpointId: number;
    try {
      checkpointId = await CheckpointService.createCheckpoint('pre-restore');
      logger.info(`Created pre-restore checkpoint #${checkpointId}`);
    } catch (e) {
      logger.error('Failed to create pre-restore checkpoint; aborting restore', e);
      throw new Error('Restore aborted: could not create a pre-restore checkpoint. Local data was left untouched.');
    }

    // === Phase 3: Destructive replacement (only reachable after validation + checkpoint) ===
    try {
      await this.applyBackup(manifest, zip, stateUpdate, onProgress);
    } catch (error) {
      // The saved library has already been replaced by the time most of
      // this can fail (storage full while writing book files, say), but the
      // page still shows the old one and nothing it does would be saved.
      // Do not leave it half-restored: go back to the checkpoint taken above
      // (which reloads the page).
      logger.error('Restore failed after the library was replaced; rolling back to the pre-restore checkpoint', error);
      const reason = error instanceof Error ? error.message : String(error);
      // What happened to the library comes first: the toast shows two lines.
      const outcome = `Restore failed. Your previous library was put back. ${reason}`;
      // Restoring the checkpoint RELOADS the page, which would wipe any
      // message shown now: leave it for the app to show once it is back.
      setPostReloadNotice(outcome);
      try {
        await CheckpointService.restoreCheckpoint(checkpointId);
      } catch (rollbackError) {
        logger.error('Rollback to the pre-restore checkpoint failed', rollbackError);
        takePostReloadNotice(); // not true after all
        throw new Error(
          `Restore failed (${reason}) and the automatic rollback failed too. Reload, then restore the "pre-restore" checkpoint from Settings, Recovery.`,
        );
      }
      throw new Error(outcome);
    }
  }

  /** The destructive half of a restore: replace the saved library, then write the static rows and files. */
  private async applyBackup(
    manifest: Parameters<BackupService['processManifest']>[0],
    zip: Parameters<BackupService['processManifest']>[1],
    stateUpdate: Uint8Array,
    onProgress?: (percent: number, message: string) => void,
  ): Promise<void> {
    onProgress?.(10, 'Restoring your library...');

    // CRDT Issue: If we apply snapshot to current doc, deleted items remain deleted (Delete wins).
    // Solution: Wipe IDB data, then write snapshot cleanly.
    // The App must be reloaded after this to pick up the new state.

    // 1. Clear existing persistence (clearData destroys the live binding —
    //    applySnapshot's precondition).
    const persistence = getYjsPersistence();
    if (persistence) {
      logger.debug('Clearing existing database...');
      await persistence.clearData();
    }

    // 2. Write the snapshot durably: applySnapshot resolves only after the
    //    transaction has COMMITTED (the y-idb fork's writeSnapshot, through
    //    the cross-context write gate), so the reload after restore cannot
    //    lose it.
    //    Preferences are kept per device. On another device — or this one
    //    after "Clear All Data", which gives it a new id — the restored theme,
    //    font and layout would sit under an id nobody reads, so this device
    //    takes over the entry of the one that made the backup.
    logger.debug('Writing Yjs snapshot via YjsSnapshotService...');
    const madeBy = (manifest as Partial<BackupManifestV3>).deviceId;
    await applySnapshot(
      copyDeviceEntry(stateUpdate, {
        map: 'preferences',
        from: typeof madeBy === 'string' ? madeBy : undefined,
        to: getDeviceId(),
      }),
    );

    onProgress?.(30, 'Restoring notes and reading progress...');

    // === Write Static Data to IDB (through the bookContent repo) ===

    // Write static manifests (for Ghost Book support). Untrusted-ingress row
    // validation (src/data/rows): rows that fail the backup-row schema
    // are SKIPPED with a warning instead of being written as garbage.
    const rawManifestRows = (manifest.staticManifests ?? []) as unknown[];
    const incomingManifests: BackupManifestRow[] = [];
    for (const raw of rawManifestRows) {
      const parsed = backupStaticManifestRowSchema.safeParse(raw);
      if (parsed.success) {
        incomingManifests.push(parsed.data as BackupManifestRow);
      } else {
        logger.warn('Skipping invalid staticManifests row in backup', parsed.error.issues);
      }
    }
    if (incomingManifests.length > 0) {
      onProgress?.(40, 'Restoring book details...');

      // Read existing rows BEFORE the write so we can merge covers (the repo
      // writer is a synchronous gated transaction).
      const existingRows = ((await bookContent.listManifests()) ?? []) as unknown as BackupManifestRow[];
      const existingByBookId = new Map(existingRows.map(row => [row.bookId, row]));
      const sanitized = incomingManifests.map(row => {
        const existing = existingByBookId.get(row.bookId);
        const clean = this.sanitizeManifestRow(row, existing);
        // A backup carries the book file and its metadata, NOT the derived
        // caches (the prepared speech text, the search corpus). A book that
        // is new to this device therefore arrives looking fully processed
        // while Play has nothing to read. Marking it as an old processing
        // version sends its first open through the existing reprocess step,
        // which rebuilds them. Books already here keep their caches.
        //
        // A book that IS here keeps the lower of the two versions: the local
        // row may itself be a not-yet-reprocessed restore (version 0), and
        // taking the backup's current version over it — a second restore
        // before the book was ever opened — cancelled the pending rebuild.
        if (!existing) return { ...clean, schemaVersion: 0 };
        const local = (existing as { schemaVersion?: number }).schemaVersion ?? 0;
        const incoming = (clean as { schemaVersion?: number }).schemaVersion ?? 0;
        return { ...clean, schemaVersion: Math.min(local, incoming) };
      });

      await bookContent.putManifests(sanitized as unknown as StaticManifestRow[]);
    }

    // Write locations. Untrusted-ingress row validation (src/data/rows):
    // a malformed row (e.g. `locations` missing/non-string) is skipped with a
    // warning rather than written as `{ bookId, locations: undefined }`.
    if (manifest.locations && manifest.locations.length > 0) {
      onProgress?.(60, 'Restoring page positions...');
      const validLocations: { bookId: string; locations: string }[] = [];
      for (const raw of manifest.locations as unknown[]) {
        const parsed = bookLocationsRowSchema.safeParse(raw);
        if (parsed.success) {
          validLocations.push({ bookId: parsed.data.bookId, locations: parsed.data.locations });
        } else {
          logger.warn('Skipping invalid locations row in backup', parsed.error.issues);
        }
      }
      await bookContent.putLocations(validLocations);
    }

    // === Restore Files (if ZIP) ===
    if (zip) {
      onProgress?.(70, 'Restoring book files...');

      const filesFolder = zip.folder('files');
      const restoredBookIds: string[] = [];

      if (filesFolder) {
        // Collect the entries first, then inflate them a couple at a time.
        // A `Promise.all` over every entry would start N simultaneous
        // inflations — every EPUB in the backup decompressed into memory at
        // once, each then waiting its turn on the single write gate. The
        // bound keeps peak memory at ~RESTORE_CONCURRENCY books while the
        // gate stays saturated.
        const entries: { bookId: string; zipFile: JSZip.JSZipObject }[] = [];
        filesFolder.forEach((relativePath, zipFile) => {
          if (relativePath.endsWith(EPUB_EXTENSION)) {
            // Strip only the trailing extension (an id may contain ".epub" elsewhere).
            entries.push({ bookId: relativePath.slice(0, -EPUB_EXTENSION.length), zipFile });
          }
        });

        let next = 0;
        const worker = async (): Promise<void> => {
          while (next < entries.length) {
            const { bookId, zipFile } = entries[next++];
            const arrayBuffer = await zipFile.async('arraybuffer');

            // Repo write (read-merge outside the gate, synchronous put inside).
            await bookContent.restoreResource(bookId, arrayBuffer);

            restoredBookIds.push(bookId);
          }
        };

        await Promise.all(
          Array.from({ length: Math.min(RESTORE_CONCURRENCY, entries.length) }, worker),
        );
      }

      // Clear offloaded status for restored books — per-key deltas only
      // (the projection store has no wholesale setter for the offloaded set).
      if (restoredBookIds.length > 0) {
        try {
          const { unmarkOffloaded } = useLibraryStore.getState();
          for (const id of restoredBookIds) unmarkOffloaded(id);
        } catch {
          // Ignore store update errors during restore
        }
        logger.debug(`Cleared offload status for ${restoredBookIds.length} restored books`);
      }
    }

    // No flush wait needed: applySnapshot already awaited the commit.
    onProgress?.(100, 'Restore complete!');
    logger.info('Restore complete (Yjs snapshot applied)');
  }

  // === Manifest row conversion / sanitization ===

  /**
   * Convert an IDB manifest row to its v3 backup form: a binary cover (stored
   * as ArrayBuffer for WebKit compatibility, or as Blob in older rows) becomes
   * base64; non-binary garbage (e.g. `{}` left behind by pre-v3 restores) is
   * stripped so it never re-enters a backup file. With `includeCovers`
   * false the cover is dropped entirely.
   */
  private async toBackupManifestRow(manifest: StaticManifestRow, includeCovers: boolean): Promise<BackupStaticManifestV3> {
    const { coverBlob, ...rest } = manifest;
    const row: BackupStaticManifestV3 = { ...rest };
    const cover: unknown = coverBlob;

    if (!includeCovers) {
      return row;
    }
    if (cover instanceof ArrayBuffer) {
      row.coverBlobBase64 = this.uint8ArrayToBase64(new Uint8Array(cover));
    } else if (cover instanceof Blob) {
      row.coverBlobBase64 = this.uint8ArrayToBase64(new Uint8Array(await cover.arrayBuffer()));
    }

    return row;
  }

  /**
   * Sanitize an incoming backup manifest row before it is written to IDB.
   *
   * - v3 rows carry the cover as base64 (`coverBlobBase64`) → decoded back to
   *   an ArrayBuffer (matching how ingestion stores covers).
   * - v2 rows that went through JSON carry `coverBlob: {}` garbage
   *   (JSON.stringify of an ArrayBuffer/Blob); any non-binary coverBlob is
   *   stripped.
   * - If the incoming row has no usable cover but the local row does, the
   *   local cover is preserved (merge, not blind-put), so a restore can never
   *   destroy a healthy local cover.
   */
  private sanitizeManifestRow(
    incoming: BackupManifestRow,
    existing: BackupManifestRow | undefined
  ): BackupManifestRow {
    const { coverBlobBase64, coverBlob, ...rest } = incoming;
    const row: BackupManifestRow = { ...rest };

    if (typeof coverBlobBase64 === 'string' && coverBlobBase64.length > 0) {
      try {
        row.coverBlob = this.base64ToUint8Array(coverBlobBase64).buffer;
      } catch {
        logger.warn(`Dropping undecodable cover for book ${incoming.bookId}`);
      }
    } else if (coverBlob instanceof Blob || coverBlob instanceof ArrayBuffer) {
      // Direct (in-memory) v2 manifest with a real binary cover — keep it.
      row.coverBlob = coverBlob;
    }

    if (row.coverBlob === undefined && existing) {
      const localCover: unknown = existing.coverBlob;
      if (localCover instanceof Blob || localCover instanceof ArrayBuffer) {
        row.coverBlob = localCover;
      }
    }

    return row;
  }

  // === Utility Methods ===

  /**
   * base64 in 32 KiB windows. A per-byte `binary += String.fromCharCode(…)`
   * is quadratic in practice (rope flattening) — ~74 ms per MB, so a
   * library with 500 covers plus the Yjs snapshot would block the main
   * thread for the better part of two seconds on every backup. The windows
   * are concatenated before the single btoa(), so the output is identical to
   * a one-shot encode.
   */
  private uint8ArrayToBase64(bytes: Uint8Array): string {
    const parts: string[] = [];
    for (let i = 0; i < bytes.byteLength; i += BASE64_CHUNK_BYTES) {
      const window = bytes.subarray(i, i + BASE64_CHUNK_BYTES);
      // `apply` over a typed-array view: no intermediate number[] copy.
      parts.push(String.fromCharCode.apply(null, window as unknown as number[]));
    }
    return btoa(parts.join(''));
  }

  /**
   * The inverse, decoded in 4-char-aligned windows so the whole binary string
   * never exists alongside the output bytes. A base64 quantum is 4 chars and
   * BASE64_CHUNK_CHARS is a multiple of 4, so every window but the last is
   * padding-free and decodes independently.
   *
   * `atob` also tolerates embedded ASCII whitespace (MIME-wrapped base64),
   * which would shift the window alignment — such input takes the
   * single-shot path so the result stays identical to a one-shot decode.
   */
  private base64ToUint8Array(base64: string): Uint8Array {
    if (base64.length <= BASE64_CHUNK_CHARS || /\s/.test(base64)) {
      return decodeBase64Window(base64);
    }

    const windows: Uint8Array[] = [];
    let total = 0;
    for (let i = 0; i < base64.length; i += BASE64_CHUNK_CHARS) {
      const decoded = decodeBase64Window(base64.slice(i, i + BASE64_CHUNK_CHARS));
      windows.push(decoded);
      total += decoded.byteLength;
    }

    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const window of windows) {
      bytes.set(window, offset);
      offset += window.byteLength;
    }
    return bytes;
  }
}

export const backupService = new BackupService();

