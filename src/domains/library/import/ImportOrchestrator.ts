/**
 * ImportOrchestrator — the ONE entry into the import pipeline.
 *
 * Every entry point (LibraryView input/drop, FileUploader, settings, Drive,
 * ContentMissing restore, ReprocessingInterstitial, and the reader-side
 * reprocess calls) enqueues jobs here. Stages per import job:
 *
 *   repair (a zip that holds an EPUB but does not open as one is rewritten
 *   here, so everything after this point — hashes, stored binary, reader —
 *   sees a conforming file) → validate → identify (one metadata-depth extractBook: contentHash +
 *   legacy fingerprint + ghost-probe metadata from a single epubjs open) →
 *   policy (filename duplicate, then ghost matching — on the batch path
 *   too) → extract (full, reusing the probe preamble)
 *   → persist (one gated tx via LibraryPersistence) → register (inventory +
 *   reading-list entry WITH the bookId FK + static-metadata projection +
 *   offloaded clear, under the book's mutex).
 *
 * Concurrency: jobs run on a FIFO queue with two priority classes — normal
 * (user-initiated) and idle (the background re-ingest wave) — and every
 * per-book mutation runs inside the shared KeyedMutex, so reprocess overlap
 * and restore-vs-delete races are impossible by construction.
 */
import type { BookMetadata, StaticBookManifest } from '~types/book';
import type { UserInventoryItem } from '~types/user-data';
import type { StaticManifestRow } from '@data/rows/static';
import { AppError, StorageFullError } from '~types/errors';
import { createLogger } from '@lib/logger';
import { isGenericTitle, primaryAuthorKey, volumesConflict } from '@lib/entity-resolution';
import { measureSince } from '@lib/perf';
import { formatMessage } from '@kernel/locale/messages';
import type { KeyedMutex } from '../mutex';
import type {
  InventoryPort,
  ReadingListPort,
  LibraryProjectionPort,
  LibraryPersistence,
  ExtractionOptionsProvider,
  BatchImportSummary,
} from '../ports';
import {
  extractBook as realExtractBook,
  type BookMetadataExtraction,
  type FullBookExtraction,
} from './extract';
import { listZipEpubEntries as realListZipEpubEntries } from './zip';
import { retargetExtraction } from './persist';
import { computeContentHash, matchesLegacyFingerprint } from './identity';

const logger = createLogger('ImportOrchestrator');

/** What extract.ts substitutes when an EPUB declares no creator. */
const PLACEHOLDER_AUTHOR = 'Unknown Author';

export type ImportJobKind = 'import' | 'restore' | 'reprocess' | 'reingest';

export interface ImportPolicy {
  onDuplicate: 'ask' | 'replace' | 'skip';
  adoptGhosts: boolean;
}

export interface RestoreOptions {
  /**
   * Accept a file whose content hash does NOT match the offloaded book's
   * stored manifest — the "updated the EPUB on purpose" override behind the
   * mismatch warning. Skips the {@link acceptedForRestore} gate and
   * re-derives the book under its existing id (the same path a synced
   * download with no local manifest takes), so the derived content matches
   * the new binary while reading progress and notes are preserved.
   */
  allowContentMismatch?: boolean;
}

export type ImportJobResult =
  | { status: 'imported'; bookId: string; adoptedGhost?: boolean }
  | { status: 'replaced'; bookId: string }
  | { status: 'duplicate'; existingBookId: string }
  | { status: 'skipped'; filename: string }
  | { status: 'failed'; error: AppError };

export interface ImportOrchestratorDeps {
  mutex: KeyedMutex;
  inventory: InventoryPort;
  readingList: ReadingListPort;
  projection: LibraryProjectionPort;
  persistence: LibraryPersistence;
  extractionOptions: ExtractionOptionsProvider;
  /**
   * Called after a book's content was REPLACED by another file, by a replace
   * or by a restore that overrode the content mismatch (not for a ghost
   * adoption or a restore of the same file). Whatever was derived
   * from the old text and lives outside this domain goes stale with it —
   * the AI content analysis above all: its table descriptions are applied
   * by position, and after a new edition they were read over ordinary text.
   */
  onContentReplaced?: (bookId: string) => void;
  /** Pure-function seams (default real; injected by tests). */
  extract?: typeof realExtractBook;
  /**
   * Zip enumeration: the archive is listed (reporting read progress) and its
   * entries are read and inflated on demand, one at a time. This is the ONE zip
   * seam — there is no eager variant to inject, so a test that stubs it
   * drives exactly the code production runs.
   */
  listZipEpubs?: typeof realListZipEpubEntries;
  /** Container repair: returns the same File when there is nothing to repair. */
  repairContainer?: (file: File) => Promise<File>;
  now?: () => number;
}

/** Loaded on first import: the package parser stays off the eager library graph. */
async function realRepairContainer(file: File): Promise<File> {
  const { repairEpubContainer } = await import('./epubContainer');
  return repairEpubContainer(file);
}

/**
 * One pending import: a name to report and dedupe on, and the File behind it
 * — which for a ZIP entry is not decompressed until it is that book's turn.
 */
interface ImportSource {
  name: string;
  read(): Promise<File>;
}

/**
 * Where a running import reports to. A single import owns the progress bar
 * and the error banner; in a batch it has one file's share of the bar, and
 * the summary names its failure.
 */
interface ImportReporter {
  progress(percent: number, message: string): void;
  failed(message: string): void;
}

interface QueueJob {
  kind: ImportJobKind;
  run: () => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}

export class ImportOrchestrator {
  private readonly extract: typeof realExtractBook;
  private readonly listZipEpubs: typeof realListZipEpubEntries;
  private readonly repairContainer: (file: File) => Promise<File>;
  private readonly now: () => number;
  private normalQueue: QueueJob[] = [];
  private idleQueue: QueueJob[] = [];
  private pumping = false;

  constructor(private readonly deps: ImportOrchestratorDeps) {
    this.extract = deps.extract ?? realExtractBook;
    this.listZipEpubs = deps.listZipEpubs ?? realListZipEpubEntries;
    this.repairContainer = deps.repairContainer ?? realRepairContainer;
    this.now = deps.now ?? Date.now;
  }

  // ── The queue ───────────────────────────────────────────────────────────

  private enqueue<T>(kind: ImportJobKind, run: () => Promise<T>, priority: 'normal' | 'idle' = 'normal'): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const job: QueueJob = {
        kind,
        run,
        resolve: resolve as (value: unknown) => void,
        reject,
      };
      (priority === 'idle' ? this.idleQueue : this.normalQueue).push(job);
      void this.pump();
    });
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      // Idle jobs (the re-ingest wave) only run while no user job waits.
      for (;;) {
        const job = this.normalQueue.shift() ?? this.idleQueue.shift();
        if (!job) break;
        try {
          job.resolve(await job.run());
        } catch (error) {
          job.reject(error);
        }
      }
    } finally {
      this.pumping = false;
    }
  }

  /** Pending job count by priority class. */
  pendingCount(): { normal: number; idle: number } {
    return { normal: this.normalQueue.length, idle: this.idleQueue.length };
  }

  // ── Public jobs ─────────────────────────────────────────────────────────

  /** Single import. `'ask'` surfaces the Replace dialog via the 'duplicate' result. */
  importFile(file: File, policy?: Partial<ImportPolicy>): Promise<ImportJobResult> {
    const effective: ImportPolicy = { onDuplicate: 'ask', adoptGhosts: true, ...policy };
    return this.enqueue('import', async () => {
      const projection = this.deps.projection;
      projection.importStarted();
      // The outcome of an earlier batch says nothing about this file.
      projection.setBatchSummary(null);
      try {
        const result = await this.runImport(file, effective, {
          progress: (percent, message) => projection.importProgress(percent, message),
          failed: (message) => projection.setError(message),
        });
        return result;
      } finally {
        projection.importFinished();
      }
    });
  }

  /**
   * Batch import: ZIPs expand, every input file is accounted for in the
   * summary, duplicates skip, and each imported file gets ghost matching AND
   * a reading-list entry.
   */
  importFiles(files: File[], policy?: Partial<ImportPolicy>): Promise<BatchImportSummary> {
    const effective: ImportPolicy = { onDuplicate: 'skip', adoptGhosts: true, ...policy };
    return this.enqueue('import', async () => {
      const projection = this.deps.projection;
      projection.importStarted();
      projection.setBatchSummary(null);
      try {
        const summary: BatchImportSummary = { imported: 0, skipped: [], failed: [] };
        // Sources, not files: a ZIP's entries are enumerated (cheap) but each
        // EPUB is inflated only when its turn comes, so a 40-book archive
        // does not hold 40 decompressed books in memory for the whole batch.
        const sources = await this.expandToSources(files, summary);

        const seen = new Set<string>();
        for (let i = 0; i < sources.length; i++) {
          const source = sources[i];
          // One bar for the whole batch: a file moves it through its own share.
          const progress = (percent: number) =>
            projection.importProgress(
              Math.round(((i + Math.min(100, Math.max(0, percent)) / 100) / sources.length) * 100),
              `Importing ${i + 1} of ${sources.length}: ${source.name}`,
            );
          progress(0);

          if (seen.has(source.name)) {
            summary.skipped.push(source.name);
            continue;
          }

          let epub: File;
          try {
            epub = await source.read();
          } catch (e) {
            logger.warn(`Failed to read ${source.name}:`, e);
            summary.failed.push({ filename: source.name, reason: plainReason(e, 'This file could not be read.') });
            continue;
          }

          const result = await this.runImport(epub, effective, { progress, failed: () => undefined });
          switch (result.status) {
            case 'imported':
            case 'replaced':
              summary.imported += 1;
              seen.add(source.name);
              break;
            case 'duplicate':
            case 'skipped':
              summary.skipped.push(source.name);
              break;
            case 'failed':
              summary.failed.push({ filename: source.name, reason: plainReason(result.error) });
              break;
          }
        }

        projection.setBatchSummary(summary);
        if (summary.skipped.length > 0 || summary.failed.length > 0) {
          logger.warn(
            `Batch import finished with ${summary.skipped.length} duplicate(s) skipped and ${summary.failed.length} failure(s).`,
            summary,
          );
        }
        return summary;
      } finally {
        projection.importFinished();
      }
    });
  }

  /**
   * Restore a book's binary (ContentMissing flow). Acceptance: contentHash
   * match OR the legacy fingerprint's filename-independent content tail
   * (renamed files restore), with the lazy contentHash manifest
   * upgrade on legacy acceptance. Without a local manifest this is a
   * synced-book download: a full import under the EXISTING id.
   *
   * `opts.allowContentMismatch` (the mismatch-warning "Proceed Anyway"
   * override for a deliberately-updated EPUB) skips the acceptance gate and
   * routes through the same full re-derivation, rebuilding the book's
   * content from the new binary while its progress and notes are preserved.
   */
  restore(bookId: string, original: File, opts: RestoreOptions = {}): Promise<void> {
    return this.enqueue('restore', async () => {
      const { projection, persistence } = this.deps;
      projection.importStarted();
      try {
        // The stored hashes are usually the repaired file's; the user hands back
        // the original. Repair is deterministic, so the two meet again here.
        const file = await this.repairContainer(original);
        const manifest = await persistence.getManifest(bookId);
        if (manifest && !opts.allowContentMismatch) {
          await persistence.restoreResource(bookId, await this.acceptedForRestore(bookId, manifest, new Set([file, original])));
          await this.deps.mutex.run(bookId, async () => {
            // I-3: re-validate existence inside the mutexed register step.
            if (!this.deps.inventory.get(bookId)) return;
            projection.removeOffloaded(bookId);
            const fresh = await persistence.getBookMetadata(bookId);
            if (fresh && this.deps.inventory.get(bookId)) projection.setStatic(bookId, fresh);
          });
        } else {
          logger.info(
            manifest
              ? `Book ${bookId} restored from a content-mismatched file (user override). Re-deriving under the existing ID.`
              : `Book ${bookId} has no local manifest. Importing with existing ID for synced book.`,
          );
          const extraction = await this.extract(file, {
            depth: 'full',
            extraction: this.deps.extractionOptions(),
            onProgress: (p, m) => projection.importProgress(p, m),
          });
          await this.registerWithExistingId(bookId, extraction, 'restore', file.name);
          // The user override put ANOTHER file's text under this id. Without a
          // manifest there was no local text to go stale.
          if (manifest) this.deps.onContentReplaced?.(bookId);
        }
      } catch (error) {
        logger.error('Failed to restore book:', error);
        projection.setError(plainReason(error, 'Failed to restore book.'));
        throw error;
      } finally {
        projection.importFinished();
      }
    });
  }

  /**
   * Re-derive a book's content from its stored binary. Same-book overlap is
   * impossible: the work runs under the book's mutex. The background
   * re-ingest wave passes `verifyDerived` (old rows are retained when the
   * self-check fails).
   */
  reprocess(
    bookId: string,
    priority: 'normal' | 'idle' = 'normal',
    opts: Pick<Parameters<LibraryPersistence['reprocess']>[1], 'verifyDerived'> = {},
  ): Promise<void> {
    return this.enqueue(
      priority === 'idle' ? 'reingest' : 'reprocess',
      () =>
        this.deps.mutex.run(bookId, async () => {
          const result = await this.deps.persistence.reprocess(bookId, {
            extraction: this.deps.extractionOptions(),
            verifyDerived: opts.verifyDerived,
          });
          if (result.coverPalette || result.perceptualPalette) {
            // Only the re-derived half is written: an explicit `undefined`
            // for the other would wipe its stored value (the manifest keeps
            // the old one in this case — see reprocessBookContent).
            this.deps.inventory.update(bookId, {
              ...(result.coverPalette && { coverPalette: result.coverPalette }),
              ...(result.perceptualPalette && { perceptualPalette: result.perceptualPalette }),
            });
          }
          const fresh = await this.deps.persistence.getBookMetadata(bookId);
          if (fresh && this.deps.inventory.get(bookId)) {
            this.deps.projection.setStatic(bookId, fresh);
          }
        }),
      priority,
    );
  }

  // ── Import pipeline stages ──────────────────────────────────────────────

  private async runImport(original: File, policy: ImportPolicy, report: ImportReporter): Promise<ImportJobResult> {
    try {
      // policy: filename duplicate (inventory first — synchronous, races
      // with recent adds excluded — then the DB index backstop).
      const existingId = this.findExistingBookIdByFilename(original.name);
      if (existingId && policy.onDuplicate === 'ask') return { status: 'duplicate', existingBookId: existingId };
      if (
        existingId &&
        policy.onDuplicate === 'skip' &&
        policy.adoptGhosts &&
        !this.deps.projection.staticIds().has(existingId)
      ) {
        // The library knows this book (same file name) but THIS device has
        // no content for it — a book that arrived by sync. The file being
        // imported is its missing file, not a duplicate: skipping it made a
        // second device pass over every synced book it was handed. (Only
        // the silent 'skip' policy needs this: 'ask' offers Replace, which
        // supplies the file too.)
        //
        // A file name alone is not an identity, though ("book.epub"): the
        // file must also BE that book, or a different book would inherit the
        // synced one's notes and progress. When title and author do not
        // match, it stays an ordinary duplicate and is skipped.
        let candidate: File | undefined;
        let probe: BookMetadataExtraction | undefined;
        try {
          candidate = await this.repairContainer(original);
          probe = await this.extract(candidate, { depth: 'metadata' });
          if (!this.isSameBook(this.deps.inventory.get(existingId), probe)) candidate = undefined;
        } catch (e) {
          candidate = undefined;
          logger.warn(`Could not read "${original.name}" to match it against synced book ${existingId}`, e);
        }
        if (candidate) {
          logger.info(`"${original.name}" supplies the missing file for synced book ${existingId}; linking.`);
          report.progress(0, 'Linking to existing entry...');
          const extraction = await this.extract(candidate, {
            depth: 'full',
            extraction: this.deps.extractionOptions(),
            preamble: probe,
            onProgress: (p, m) => report.progress(p, m),
          });
          await this.registerWithExistingId(existingId, extraction, 'ghost', candidate.name);
          return { status: 'imported', bookId: existingId, adoptedGhost: true };
        }
      }
      if (existingId && policy.onDuplicate === 'skip') return { status: 'skipped', filename: original.name };

      const file = await this.repairContainer(original);
      if (existingId) return await this.replaceExisting(existingId, file, report);

      // identify + ghost probe: ONE metadata-depth extraction.
      let probe: BookMetadataExtraction | undefined;
      if (policy.adoptGhosts) {
        try {
          report.progress(0, 'Checking for existing library entries...');
          probe = await this.extract(file, { depth: 'metadata' });
        } catch (e) {
          // A probe failure falls through to the standard import (which
          // re-validates the file).
          logger.warn('Smart matching check failed, proceeding with standard import', e);
        }

        const ghost = probe ? this.findGhost(probe, file.name) : undefined;
        if (ghost) {
          logger.info(
            `Found Ghost Book match by metadata for file "${file.name}": "${ghost.title}" (${ghost.bookId}). Linking binary file to existing record...`,
          );
          report.progress(0, `Linking to existing entry: ${ghost.title}...`);
          const extraction = await this.extract(file, {
            depth: 'full',
            extraction: this.deps.extractionOptions(),
            preamble: probe,
            onProgress: (p, m) => report.progress(p, m),
          });
          await this.registerWithExistingId(ghost.bookId, extraction, 'ghost', file.name);
          return { status: 'imported', bookId: ghost.bookId, adoptedGhost: true };
        }
      }

      // extract (full) → persist → register.
      const extraction = await this.extract(file, {
        depth: 'full',
        extraction: this.deps.extractionOptions(),
        preamble: probe,
        onProgress: (p, m) => report.progress(p, m),
      });
      const persistStart = performance.now();
      await this.deps.persistence.ingest(extraction, { mode: 'add' });
      measureSince('import:persist', persistStart);
      await this.registerNew(extraction, file.name);
      return { status: 'imported', bookId: extraction.bookId };
    } catch (error) {
      logger.error('Failed to import book:', error);
      const message =
        error instanceof StorageFullError
          ? 'Device storage full. Please delete some books.'
          : 'Failed to import book.';
      report.failed(message);
      return { status: 'failed', error: toAppError(error) };
    }
  }

  private async replaceExisting(bookId: string, file: File, report: ImportReporter): Promise<ImportJobResult> {
    report.progress(0, 'Updating existing content...');
    logger.info(`Overwriting book ${bookId}. Preserving user progress.`);

    const extraction = await this.extract(file, {
      depth: 'full',
      extraction: this.deps.extractionOptions(),
      onProgress: (p, m) => report.progress(p, m),
    });
    await this.registerWithExistingId(bookId, extraction, 'replace', file.name);
    return { status: 'replaced', bookId };
  }

  /** persist + register for ghost/replace/restore-download flavors. */
  private async registerWithExistingId(
    bookId: string,
    extraction: FullBookExtraction,
    flavor: 'ghost' | 'replace' | 'restore',
    filename: string,
  ): Promise<void> {
    const retargeted = retargetExtraction(extraction, bookId);
    await this.deps.persistence.ingest(retargeted, { mode: 'overwrite' });
    if (flavor === 'replace') this.deps.onContentReplaced?.(bookId);

    await this.deps.mutex.run(bookId, () => {
      const { inventory, readingList, projection } = this.deps;
      const existing = inventory.get(bookId);

      // Zombie guard (I-2/I-3): a concurrently-removed book is never
      // resurrected by a slow import landing afterwards.
      if (!existing) {
        logger.warn(`Book ${bookId} was removed while importing; skipping registration.`);
        return;
      }

      if (flavor === 'replace') {
        inventory.upsert({
          ...existing,
          title: retargeted.manifest.title,
          author: retargeted.manifest.author,
          sourceFilename: filename,
          lastInteraction: this.now(),
          coverPalette: retargeted.manifest.coverPalette,
          perceptualPalette: retargeted.manifest.perceptualPalette,
          language: retargeted.manifest.language,
          // status, tags, rating, addedAt preserved from the existing item.
        });

        const entry = readingList.get(filename);
        if (entry) {
          readingList.update(filename, {
            title: retargeted.manifest.title,
            author: retargeted.manifest.author,
            lastUpdated: this.now(),
            bookId: entry.bookId ?? bookId,
          });
        } else {
          readingList.upsert({ ...retargeted.readingListEntry, bookId });
        }
      } else {
        // ghost / restore: inventory stays as the user knows it; only the
        // FK backfill (copy-if-absent) touches the reading list.
        const entry = readingList.get(existing.sourceFilename ?? filename);
        if (entry && entry.bookId === undefined) {
          readingList.update(entry.filename, { bookId });
        }
      }

      projection.setStatic(bookId, toBookMetadata(retargeted.manifest, bookId, existing.addedAt ?? this.now()));
      projection.removeOffloaded(bookId);
    });
  }

  private async registerNew(extraction: FullBookExtraction, filename: string): Promise<void> {
    await this.deps.mutex.run(extraction.bookId, () => {
      const { inventory, readingList, projection } = this.deps;

      // The ONE inventory producer is the extractor output.
      inventory.upsert(extraction.inventory);

      // Reading-list registration WITH the bookId FK.
      const entry = readingList.get(filename);
      if (entry) {
        readingList.update(filename, {
          title: extraction.title,
          author: extraction.author,
          lastUpdated: this.now(),
          bookId: entry.bookId ?? extraction.bookId,
        });
      } else {
        readingList.upsert({ ...extraction.readingListEntry, bookId: extraction.bookId });
      }

      projection.setStatic(extraction.bookId, {
        ...toBookMetadata(extraction.manifest, extraction.bookId, this.now()),
        // The stored TOC (resolved + label-repaired at extraction) — what a
        // reload reads from static_structure. Without it a freshly imported
        // book would have no stored TOC until the next boot.
        syntheticToc: extraction.structure.toc,
      });
      projection.removeOffloaded(extraction.bookId);
    });
  }

  // ── Policy helpers ──────────────────────────────────────────────────────

  private findExistingBookIdByFilename(filename: string): string | undefined {
    const books = this.deps.inventory.all();
    for (const key in books) {
      if (!Object.prototype.hasOwnProperty.call(books, key)) continue;
      if (books[key] && books[key].sourceFilename === filename) {
        return books[key].bookId;
      }
    }
    return this.deps.persistence.getBookIdByFilename(filename);
  }

  /**
   * Whether a file that already shares the entry's FILE NAME is that book:
   * the titles agree (trimmed, case-insensitive) and are real, and the
   * authors do not disagree. An author that is missing or the extractor's
   * placeholder on either side settles nothing — plenty of books list none,
   * and requiring one left such a synced book without its file — but two
   * real, different authors are a different book.
   */
  private isSameBook(item: UserInventoryItem | undefined, probe: BookMetadataExtraction): boolean {
    const norm = (value: string | undefined) => (value ?? '').trim().toLowerCase();
    const realAuthor = (value: string | undefined) => {
      const author = norm(value);
      return author && author !== PLACEHOLDER_AUTHOR.toLowerCase() ? author : null;
    };
    const title = norm(probe.title);
    if (!item || !title || isGenericTitle(probe.title.trim())) return false;
    if (norm(item.title) !== title) return false;
    const mine = realAuthor(item.author);
    const theirs = realAuthor(probe.author);
    return mine === null || theirs === null || mine === theirs;
  }

  /**
   * Ghost = inventory entry with NO local static metadata. Matched by
   * trimmed title+author, in order of certainty: the strings this build
   * derives; the package's strings as earlier builds stored them (the entry
   * may come from one, here or on another device); the same title with the
   * same first author. File names that say "Book 1" and "Book 2" keep
   * identically labeled volumes apart, and "Untitled" identifies no book.
   */
  private findGhost(probe: BookMetadataExtraction, filename: string): UserInventoryItem | undefined {
    const books = this.deps.inventory.all();
    const staticIds = this.deps.projection.staticIds();
    const title = probe.title.trim();
    const author = probe.author.trim();
    if (!author) return undefined;
    const titles = new Set([title, probe.declared?.title.trim() ?? ''].filter((t) => !isGenericTitle(t)));
    const authors = new Set([author, probe.declared?.author.trim()]);
    const persons = new Set([...authors].map((a) => primaryAuthorKey(a ?? '')).filter(Boolean));

    let best: UserInventoryItem | undefined;
    let bestRank = Infinity;
    for (const key in books) {
      if (!Object.prototype.hasOwnProperty.call(books, key)) continue;
      const b = books[key];
      if (!b?.bookId || !b.title || !b.author || staticIds.has(b.bookId)) continue;
      const ghostTitle = b.title.trim();
      const ghostAuthor = b.author.trim();
      if (!titles.has(ghostTitle)) continue;
      let rank: number;
      if (ghostTitle === title && ghostAuthor === author) rank = 0;
      else if (authors.has(ghostAuthor)) rank = 1;
      else if (persons.has(primaryAuthorKey(ghostAuthor))) rank = 2;
      else continue;
      if (rank < bestRank && !volumesConflict(filename, b.sourceFilename ?? '')) {
        best = b;
        bestRank = rank;
      }
    }
    return best;
  }

  /**
   * The one of `candidates` that is the book's own binary, or a throw. Both the
   * repaired and the original file qualify: an earlier build may have imported
   * as it was what this one repairs, and such a book keeps the file it has.
   */
  private async acceptedForRestore(
    bookId: string,
    manifest: StaticManifestRow,
    candidates: ReadonlySet<File>,
  ): Promise<File> {
    if (manifest.contentHash) {
      for (const file of candidates) if ((await computeContentHash(file)) === manifest.contentHash) return file;
      throw new AppError('File verification failed: content hash mismatch.', {
        code: 'INGEST_FILE_MISMATCH',
        context: { bookId },
      });
    }

    // Manifest without a contentHash: accept via the filename-independent
    // legacy tail (renamed files restore), then lazily upgrade the manifest.
    let accepted: File | undefined;
    for (const file of candidates) {
      if (!manifest.fileHash || (await matchesLegacyFingerprint(manifest.fileHash, file))) accepted ??= file;
    }
    if (!accepted) {
      throw new AppError('File verification failed: fingerprint mismatch.', {
        code: 'INGEST_FILE_MISMATCH',
        context: { bookId },
      });
    }
    try {
      await this.deps.persistence.writeContentHash(bookId, await computeContentHash(accepted));
    } catch (e) {
      logger.warn('Lazy contentHash manifest upgrade failed (will retry next restore):', e);
    }
    return accepted;
  }

  private async expandToSources(picked: File[], summary: BatchImportSummary): Promise<ImportSource[]> {
    const projection = this.deps.projection;
    // A folder pick hands over everything below the folder: covers, metadata,
    // what the file manager left there. The user chose none of those one by
    // one, so they are passed over, and only a folder with no book is named.
    const folderOf = (file: File) => file.webkitRelativePath?.split('/')[0] || undefined;
    const isBook = (file: File) => /\.(?:epub|zip)$/i.test(file.name) && !file.name.startsWith('._');
    const files = picked.filter((file) => !folderOf(file) || isBook(file));
    const foldersWithBooks = new Set(files.map(folderOf));
    for (const folder of new Set(picked.map(folderOf))) {
      if (folder && !foldersWithBooks.has(folder)) {
        summary.failed.push({ filename: folder, reason: 'No EPUB files found in this folder.' });
      }
    }

    const totalSize = files.reduce((acc, f) => acc + f.size, 0);
    let processedBytes = 0;
    const sources: ImportSource[] = [];
    const percentOf = (done: number) =>
      totalSize > 0 ? Math.min(100, Math.round((done / totalSize) * 100)) : 100;

    for (const file of files) {
      const startBytes = processedBytes;
      const name = file.name.toLowerCase();
      if (name.endsWith('.zip')) {
        try {
          // Enumeration reads the archive's directory, or an unusual archive
          // whole (and reports that read, weighted by this file's share of
          // the batch's bytes); the entries themselves are inflated later,
          // one at a time, under importProgress.
          const entries = await this.listZipEpubs(file, (percent) => {
            const done = startBytes + (percent / 100) * file.size;
            projection.uploadProgress(percentOf(done), `Processing ${file.name}...`);
          });
          sources.push(...entries.map((entry) => ({ name: entry.name, read: () => entry.read() })));
          if (entries.length === 0) {
            summary.failed.push({ filename: file.name, reason: 'No EPUB files found in this archive.' });
          }
        } catch (e) {
          logger.warn(`Failed to extract zip ${file.name}:`, e);
          summary.failed.push({ filename: file.name, reason: plainReason(e, 'This ZIP file could not be opened.') });
        }
      } else if (name.endsWith('.epub')) {
        sources.push({ name: file.name, read: async () => file });
      } else {
        summary.failed.push({ filename: file.name, reason: 'Unsupported file type (expected .epub or .zip).' });
      }
      processedBytes += file.size;
    }

    projection.uploadProgress(100, 'All files processed. Starting import...');
    return sources;
  }
}

function toBookMetadata(manifest: StaticBookManifest, bookId: string, addedAt: number): BookMetadata {
  return {
    ...manifest,
    id: bookId,
    version: manifest.schemaVersion,
    addedAt,
  } as BookMetadata;
}

/**
 * What the reader is told about a failure: the plain sentence for the error's
 * code, or `fallback` when the error carries no specific code. Exception text
 * belongs in the log, not on the screen.
 */
function plainReason(error: unknown, fallback = formatMessage('errors.INGEST_UNKNOWN')): string {
  const { code } = toAppError(error);
  return code === 'INGEST_UNKNOWN' || code === 'APP_UNKNOWN' ? fallback : formatMessage(`errors.${code}`);
}

function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  return new AppError(error instanceof Error ? error.message : String(error), {
    code: 'INGEST_UNKNOWN',
    cause: error,
  });
}
