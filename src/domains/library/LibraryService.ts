/**
 * LibraryService — owner of the delete/offload/restore/hydrate workflows.
 * Carries five invariants:
 *
 *   I-1 hydrate is a per-key merge (a book written after hydrate's read
 *       snapshot is never clobbered);
 *   I-2 hydration never resurrects (keys absent from inventory at write
 *       time are dropped);
 *   I-3 restore re-validates existence inside the mutexed register step
 *       (delete(X)/restore(X) serialize on X — via the orchestrator);
 *   I-4 failure paths restore the CAPTURED prior state (offloaded stays
 *       offloaded);
 *   I-5 the offloaded set is updated per-key (structural: the projection
 *       port has no wholesale setter).
 *
 * The suite that proves them is LibraryService.invariants.test.ts.
 */
import { createLogger } from '@lib/logger';
import type { BookMetadata } from '~types/book';
import type { UserInventoryItem } from '~types/user-data';
import type { KeyedMutex } from './mutex';
import type { InventoryPort, LibraryProjectionPort, LibraryPersistence } from './ports';
import type { ImportOrchestrator, RestoreOptions } from './import/ImportOrchestrator';

const logger = createLogger('LibraryService');

export interface LibraryServiceDeps {
  mutex: KeyedMutex;
  inventory: InventoryPort;
  projection: LibraryProjectionPort;
  persistence: LibraryPersistence;
  orchestrator: ImportOrchestrator;
  /**
   * Best-effort cleanup of a removed book's shared cloud embeddings. The app
   * shares a book's embeddings to the user's other devices via the cloud, keyed
   * by content hash; each device that has the book also publishes a small
   * directory record (`embedCache/{key}`) pointing at the shared blob. When a
   * book is removed locally, this injected app-layer port drops THIS device's
   * directory record. It deliberately does NOT delete the shared blob itself — a
   * sibling device may still need it; a background sweeper reclaims the blob once
   * no device references it. The adapter (createLibrary.ts) resolves the content
   * hash, derives the key, and calls the backend, so LibraryService stays free
   * of any store/backend dependency.
   *
   * MUST run BEFORE `persistence.deleteBook`, because the content hash lives on
   * the manifest row that deleteBook's transaction destroys. A rejection is
   * logged but NEVER aborts the local delete (best-effort degrade — an orphaned
   * directory record is reclaimed by the sweeper's TTL). Undefined when no
   * adapter is wired (no cloud backend, or an older book with no shared artifact
   * is a clean no-op there).
   */
  purgeBookArtifact?(bookId: string): Promise<void>;
}

export class LibraryService {
  private hydrating = false;
  /**
   * Passes in flight. A forced hydrate is admitted while another pass runs, so
   * the first one to end must not report the library idle for the other.
   */
  private activePasses = 0;
  /** Books arrived while a pass was reading: it did not see them, so run another. */
  private arrivedDuringPass = false;
  private unsubscribeInventory: (() => void) | null = null;
  private knownBookIds = new Set<string>();
  /** Books that appeared since the last delta check; non-empty while one is scheduled. */
  private addedBookIds: string[] = [];
  /**
   * Projection entries {@link ensureFullMetadata} wrote. Keyed by the entry
   * OBJECT, not the book id: whatever later replaces the entry (a forced
   * hydrate, a file replace) is judged on its own, so a downgraded entry is
   * re-read rather than trusted because the id was once loaded.
   */
  private fullEntries = new WeakSet<BookMetadata>();

  constructor(private readonly deps: LibraryServiceDeps) {}

  /**
   * Subscribe to inventory deltas: new books trigger a hydration pass.
   * Returns an unsubscribe.
   */
  start(): () => void {
    if (this.unsubscribeInventory) return this.unsubscribeInventory;

    this.knownBookIds = new Set(Object.keys(this.deps.inventory.all()));
    const unsubscribe = this.deps.inventory.subscribe((books) => {
      // Every inventory write lands here, nearly all of them on a book that
      // is already known: the id set is rebuilt only when it changed.
      let count = 0;
      const added: string[] = [];
      for (const id in books) {
        count++;
        if (!this.knownBookIds.has(id)) added.push(id);
      }
      if (added.length === 0 && count === this.knownBookIds.size) return;
      this.knownBookIds = new Set(Object.keys(books));
      if (added.length > 0) this.scheduleDeltaHydration(added);
    });
    this.unsubscribeInventory = () => {
      unsubscribe();
      this.unsubscribeInventory = null;
    };
    return this.unsubscribeInventory;
  }

  private hydrateDelta(): void {
    void this.hydrate().catch((e) => logger.error('Delta hydration failed:', e));
  }

  /**
   * Hydrate for books that just appeared, once the current synchronous work
   * is over. The import pipeline writes the inventory entry and then the
   * projection entry in one go, so by then a local import has everything a
   * pass would read; a pass covers the whole library, and running one per
   * imported book makes a batch import cost books times library size. A book
   * that arrived any other way (sync, a restored backup) has no projection
   * entry yet and does start a pass.
   */
  private scheduleDeltaHydration(added: readonly string[]): void {
    const isScheduled = this.addedBookIds.length > 0;
    this.addedBookIds.push(...added);
    if (isScheduled) return;
    queueMicrotask(() => {
      const ids = this.addedBookIds;
      this.addedBookIds = [];
      const staticIds = this.deps.projection.staticIds();
      if (ids.every((id) => staticIds.has(id))) return;
      // A running pass does not cover books added after it started and
      // refuses a second one: it starts the next one itself when it ends.
      if (this.hydrating) this.arrivedDuringPass = true;
      else this.hydrateDelta();
    });
  }

  /**
   * Hydrate the static-metadata/offloaded projection from IDB for every
   * inventoried book. Per-key merge + never-resurrect + per-key offload
   * deltas (I-1, I-2, I-5).
   */
  async hydrate(forceBookIds?: string[]): Promise<void> {
    const { inventory, projection, persistence } = this.deps;
    const bookIds = Object.keys(inventory.all());
    logger.debug(`Hydrate called. Books in store: ${bookIds.length}`);

    if (bookIds.length === 0) {
      projection.setHasHydrated(true);
      return;
    }
    if (this.hydrating && !forceBookIds) return;

    this.hydrating = true;
    this.activePasses += 1;
    projection.setHydrating(true);
    try {
      // Capture the offloaded snapshot BEFORE any async work to detect
      // concurrent removals during the DB read (I-5).
      const offloadedBefore = new Set(projection.offloaded());

      const force = new Set(forceBookIds ?? []);
      // An entry already in the projection is kept unless forced (I-1), so
      // reading its manifest again would only be thrown away.
      const presentIds = projection.staticIds();
      const wantedIds = bookIds.filter((id) => force.has(id) || !presentIds.has(id));

      let manifests: (Awaited<ReturnType<LibraryPersistence['getBookMetadata']>>)[] = [];
      if (persistence.getBookMetadataBulk) {
        // The bulk read is the boot projection (no stored TOC, no cover bytes).
        // A forced id is an explicit "refresh THIS book" and replaces whatever
        // is in the projection, so it must not downgrade a full entry — those
        // few are read through the single-book path instead.
        const bulkIds = wantedIds.filter((id) => !force.has(id));
        const forcedIds = wantedIds.filter((id) => force.has(id));
        if (bulkIds.length > 0) manifests = await persistence.getBookMetadataBulk(bulkIds);
        if (forcedIds.length > 0) {
          manifests = manifests.concat(await Promise.all(forcedIds.map((id) => persistence.getBookMetadata(id))));
        }
      } else {
        manifests = await Promise.all(wantedIds.map((id) => persistence.getBookMetadata(id)));
      }

      const staticIds = projection.staticIds();
      // Collected, then written ONCE (boot critical path): a per-book write
      // re-derives the whole library view per book, so hydrating an N-book
      // shelf would cost N rebuilds + N sorts. The per-key merge semantics
      // below are per book; only the projection write is batched.
      const hydrated: Array<readonly [string, BookMetadata]> = [];
      for (const manifest of manifests) {
        if (!manifest || !manifest.id) continue;
        // I-2: never resurrect — inventory presence checked at WRITE time.
        if (!inventory.get(manifest.id)) continue;
        // I-1: per-key merge — existing (possibly newer) entries are kept
        // unless this id was explicitly forced.
        if (staticIds.has(manifest.id) && !force.has(manifest.id)) continue;
        hydrated.push([manifest.id, manifest]);
      }
      if (hydrated.length > 0) projection.setStaticMany(hydrated);

      // Offloaded status — per-key deltas only (I-5).
      try {
        // Offloaded means this device HAS the book's manifest but not its
        // file. A book without a local manifest only arrived by sync (a
        // ghost): nobody offloaded it here, and the shelf and the restore
        // dialog describe the two differently.
        // Every book with a manifest is in the projection by now.
        const withManifest = projection.staticIds();

        const offloadedNow = new Set<string>();
        if (persistence.getAvailableResourceIds) {
          const available = await persistence.getAvailableResourceIds();
          for (const id of bookIds) {
            if (!available.has(id)) offloadedNow.add(id);
          }
        } else {
          const map = await persistence.getOffloadedStatus(bookIds);
          map.forEach((isOffloaded, id) => {
            if (isOffloaded) offloadedNow.add(id);
          });
        }

        const current = projection.offloaded();
        const toMark: string[] = [];
        for (const id of offloadedNow) {
          // Concurrently cleared while the DB read was pending (e.g. a
          // restore) → do NOT re-add from the stale snapshot.
          if (offloadedBefore.has(id) && !current.has(id)) continue;
          // I-2 sibling: never mark books that left the inventory.
          if (!inventory.get(id)) continue;
          if (!withManifest.has(id)) continue;
          if (!current.has(id)) toMark.push(id);
        }
        // One write (see setStaticMany above). `current` is the pre-loop set,
        // so the membership checks above read the pre-loop state.
        if (toMark.length > 0) projection.addOffloadedMany(toMark);
      } catch (e) {
        logger.error('Failed to hydrate offload status:', e);
      }
    } catch (err) {
      logger.error('Failed to hydrate static metadata:', err);
    } finally {
      this.activePasses -= 1;
      // An overlapping pass (a forced one, or the one it was admitted beside)
      // is still reading: it reports the end, and starts the follow-up pass.
      if (this.activePasses === 0) {
        this.hydrating = false;
        projection.setHydrating(false);
        projection.setHasHydrated(true);
        if (this.arrivedDuringPass) {
          this.arrivedDuringPass = false;
          this.hydrateDelta();
        }
      }
    }
  }

  /**
   * Whether a projection entry is the full single-book view. A stored TOC
   * proves it (only the single-book read and the import path set one); the
   * WeakSet covers a book with no structure row, whose full view has none.
   */
  private isFullEntry(entry: BookMetadata | undefined): boolean {
    return entry !== undefined && (entry.syntheticToc !== undefined || this.fullEntries.has(entry));
  }

  /** Sync probe for {@link ensureFullMetadata}: nothing left to read for `bookId`. */
  hasFullMetadata(bookId: string): boolean {
    return this.isFullEntry(this.deps.projection.getStatic(bookId));
  }

  /**
   * Make sure the projection entry for `bookId` is the FULL single-book view.
   *
   * Boot hydration is served from the cover-less book index, so its entries
   * carry no stored TOC (`syntheticToc`) — reading every book's structure row
   * on every launch is what made boot scale with library size. The reader is
   * the only consumer of that field, and it reads it at book-load time, so the
   * reader route awaits this BEFORE mounting (src/app/reader/ReaderRoute.tsx).
   *
   * One read per projection entry, and never a wait: it does NOT take the
   * per-book mutex (a background reingest holds it for the whole job, and
   * opening that book must not stall behind it). Instead the write is a
   * compare-and-set — an import/reprocess/restore that replaced the entry
   * while the read was in flight wrote a newer view, and that one wins.
   * Never resurrects (I-2): a book that left the inventory, or has no local
   * manifest (ghost), is left alone.
   */
  async ensureFullMetadata(bookId: string): Promise<void> {
    const { inventory, projection, persistence } = this.deps;
    if (!inventory.get(bookId)) return;

    const before = projection.getStatic(bookId);
    if (this.isFullEntry(before)) return;

    const fresh = await persistence.getBookMetadata(bookId);
    if (!fresh || !inventory.get(bookId)) return;
    if (projection.getStatic(bookId) !== before) return;
    this.fullEntries.add(fresh);
    projection.setStatic(bookId, fresh);
  }

  /** Update user-editable inventory fields (pass-through to the synced store). */
  updateBook(bookId: string, updates: Partial<UserInventoryItem>): void {
    this.deps.inventory.update(bookId, updates);
  }

  /**
   * Remove a book and its local data. Serializes with restore/import on the same id.
   * Rejects when the local delete fails, so the caller never reports a delete that did not happen.
   */
  async remove(bookId: string): Promise<void> {
    const { inventory, projection, persistence } = this.deps;
    try {
      await this.deps.mutex.run(bookId, async () => {
        inventory.remove(bookId);
        projection.removeStatic(bookId);
        projection.removeOffloaded(bookId);
        // Drop this device's shared-embeddings directory record for the book.
        // The adapter reads the content hash off the manifest, so this MUST run
        // BEFORE deleteBook destroys that manifest row. A failure is logged but
        // NEVER aborts the local delete — the orphaned directory record is later
        // reclaimed by the cloud sweeper's TTL.
        if (this.deps.purgeBookArtifact) {
          try {
            await this.deps.purgeBookArtifact(bookId);
          } catch (err) {
            logger.warn('Best-effort cloud-artifact purge failed; deleting locally anyway:', err);
          }
        }
        await persistence.deleteBook(bookId);
      });
    } catch (err) {
      logger.error('Failed to remove book:', err);
      projection.setError('Failed to remove book.');
      await this.hydrate();
      throw err;
    }
  }

  /**
   * Offload the binary, keeping metadata. I-4: failure restores the CAPTURED
   * prior state, then rejects — the caller tells the user which one happened.
   */
  async offload(bookId: string): Promise<void> {
    const { projection, persistence } = this.deps;
    await this.deps.mutex.run(bookId, async () => {
      const wasAlreadyOffloaded = projection.offloaded().has(bookId);
      projection.addOffloaded(bookId); // optimistic
      try {
        await persistence.offloadBook(bookId);
      } catch (err) {
        logger.error('Failed to offload book:', err);
        projection.setError('Failed to offload book.');
        if (!wasAlreadyOffloaded) projection.removeOffloaded(bookId);
        throw err;
      }
    });
  }

  /**
   * Restore the binary (or download a synced book). Routed through the
   * orchestrator queue, so it serializes with delete on the same id (I-3);
   * failures reject AND surface via the projection's error field.
   */
  restore(bookId: string, file: File, opts?: RestoreOptions): Promise<void> {
    return this.deps.orchestrator.restore(bookId, file, opts);
  }
}
