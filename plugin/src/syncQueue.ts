import {
  extractCssUrls,
  extractHtmlTitle,
  extractRelativeAssetsFromHtml,
  getAssetMimeType,
} from "./assets";
import {
  posixBasename,
  posixDirname,
  posixJoin,
  posixRelative,
} from "./htmlHelpers";
import { type ManifestStore, normalizeVaultPath } from "./manifestStore";
import type {
  LocalAssetPayload,
  ShareManifestEntry,
  ShareProvider,
  SyncShareResult,
} from "./types";

const DEFAULT_RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000];

type TimerId = number;

interface TimerHost {
  setTimeout(handler: () => void, timeout?: number): TimerId;
  clearTimeout(id: TimerId): void;
}

function getTimerHost(): TimerHost {
  return typeof window !== "undefined" ? window : self;
}

function isSafeSubdirectoryRelativePath(relPath: string): boolean {
  if (
    !relPath ||
    relPath === "." ||
    relPath === ".." ||
    relPath.startsWith("../") ||
    relPath.startsWith("/") ||
    relPath.includes("\\") ||
    relPath.includes("\0")
  ) {
    return false;
  }
  const segments = relPath.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === ".." || seg.startsWith(".")) {
      return false;
    }
  }
  return true;
}

function createMissingVaultFileError(relPath: string): Error & { code: string } {
  const err = new Error(`ENOENT: Vault file not found '${relPath}'`) as Error & { code: string };
  err.code = "ENOENT";
  return err;
}

export type SyncStateListener = (
  shareId: string,
  state: "idle" | "syncing" | "pending" | "error",
  error?: string,
) => void;

export interface ShareSyncQueueOptions {
  manifestStore: ManifestStore;
  provider: ShareProvider;
  debounceMs?: number;
  retryDelaysMs?: number[];
  readDocument?: (vaultRelPath: string) => Promise<{
    htmlBytes: Uint8Array;
    assets: LocalAssetPayload[];
    title: string;
  }>;
}

interface QueueSlot {
  debounceTimer: TimerId | null;
  retryTimer: TimerId | null;
  retryAttempt: number;
  requestedSeq: number;
  completedSeq: number;
  cancelEpoch: number;
  runningPromise: Promise<SyncShareResult | null> | null;
  pendingWaiters: Array<{
    targetSeq: number;
    resolve: (res: SyncShareResult | null) => void;
    reject: (err: unknown) => void;
  }>;
}

export class ShareSyncQueue {
  private readonly manifestStore: ManifestStore;
  private readonly provider: ShareProvider;
  private readonly debounceMs: number;
  private readonly retryDelaysMs: number[];
  private readonly customReadDocument?: ShareSyncQueueOptions["readDocument"];
  private readonly slots = new Map<string, QueueSlot>();
  private readonly listeners = new Set<SyncStateListener>();
  private onlineHandler: (() => void) | null = null;
  private disposed = false;

  constructor(options: ShareSyncQueueOptions) {
    this.manifestStore = options.manifestStore;
    this.provider = options.provider;
    this.debounceMs = options.debounceMs ?? 500;
    this.retryDelaysMs = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
    this.customReadDocument = options.readDocument;
  }

  public attachOnlineListener(target?: {
    addEventListener: (type: string, cb: () => void) => void;
    removeEventListener: (type: string, cb: () => void) => void;
  }): void {
    const win =
      target ??
      (typeof window !== "undefined" && typeof window.addEventListener === "function"
        ? window
        : undefined);
    if (!win || this.onlineHandler) {
      return;
    }
    this.onlineHandler = () => {
      void this.flushPending();
    };
    win.addEventListener("online", this.onlineHandler);
  }

  public detachOnlineListener(target?: {
    removeEventListener: (type: string, cb: () => void) => void;
  }): void {
    const win =
      target ??
      (typeof window !== "undefined" && typeof window.removeEventListener === "function"
        ? window
        : undefined);
    if (win && this.onlineHandler) {
      win.removeEventListener("online", this.onlineHandler);
    }
    this.onlineHandler = null;
  }

  public onStateChange(listener: SyncStateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public isSyncing(shareId: string): boolean {
    const slot = this.slots.get(shareId);
    if (!slot) {
      return false;
    }
    return slot.runningPromise !== null || slot.debounceTimer !== null;
  }

  private emit(
    shareId: string,
    state: "idle" | "syncing" | "pending" | "error",
    error?: string,
  ): void {
    for (const listener of this.listeners) {
      try {
        listener(shareId, state, error);
      } catch {
        // Ignore listener error
      }
    }
  }

  private getSlot(shareId: string): QueueSlot {
    let slot = this.slots.get(shareId);
    if (!slot) {
      slot = {
        debounceTimer: null,
        retryTimer: null,
        retryAttempt: 0,
        requestedSeq: 0,
        completedSeq: 0,
        cancelEpoch: 0,
        runningPromise: null,
        pendingWaiters: [],
      };
      this.slots.set(shareId, slot);
    }
    return slot;
  }

  /**
   * Schedules a debounced sync for a shareId (default 500ms), coalescing rapid saves.
   */
  public scheduleSync(shareId: string, immediate = false): Promise<SyncShareResult | null> {
    if (this.disposed) {
      return Promise.resolve(null);
    }
    const timers = getTimerHost();
    const slot = this.getSlot(shareId);
    slot.requestedSeq += 1;
    const targetSeq = slot.requestedSeq;

    if (slot.retryTimer !== null) {
      timers.clearTimeout(slot.retryTimer);
      slot.retryTimer = null;
    }

    const promise = new Promise<SyncShareResult | null>((resolve, reject) => {
      slot.pendingWaiters.push({ targetSeq, resolve, reject });
    });

    if (slot.debounceTimer !== null) {
      timers.clearTimeout(slot.debounceTimer);
      slot.debounceTimer = null;
    }

    if (immediate || this.debounceMs <= 0) {
      this.kickWorker(shareId, slot);
    } else {
      slot.debounceTimer = timers.setTimeout(() => {
        slot.debounceTimer = null;
        this.kickWorker(shareId, slot);
      }, this.debounceMs);
    }

    return promise;
  }

  /**
   * Immediately flushes all active shares marked with `pendingSync: true` whose local file is present.
   */
  public async flushPending(): Promise<void> {
    if (this.disposed) {
      return;
    }
    const pendingEntries = this.manifestStore.listPendingSync();
    await Promise.allSettled(
      pendingEntries.map((entry) => this.scheduleSync(entry.shareId, true)),
    );
  }

  /**
   * Cancels any queued/in-flight sync or retry for `shareId`, calls `provider.unpublish`,
   * and removes the share from `manifestStore`.
   */
  public async unpublishShare(shareId: string): Promise<void> {
    this.cancelPendingForShare(shareId);
    await this.provider.unpublish(shareId);
    await this.manifestStore.markUnpublished(shareId);
    this.emit(shareId, "idle");
  }

  public cancelPendingForShare(shareId: string): void {
    const timers = getTimerHost();
    const slot = this.slots.get(shareId);
    if (slot) {
      slot.cancelEpoch += 1;
      if (slot.debounceTimer !== null) {
        timers.clearTimeout(slot.debounceTimer);
        slot.debounceTimer = null;
      }
      if (slot.retryTimer !== null) {
        timers.clearTimeout(slot.retryTimer);
        slot.retryTimer = null;
      }
      slot.retryAttempt = 0;
      const waiters = slot.pendingWaiters.splice(0, slot.pendingWaiters.length);
      for (const w of waiters) {
        w.resolve(null);
      }
    }
    const existing = this.manifestStore.findByShareId(shareId);
    if (existing && existing.pendingSync) {
      void this.manifestStore.updateEntry(shareId, { pendingSync: false });
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.detachOnlineListener();
    const timers = getTimerHost();
    for (const slot of this.slots.values()) {
      slot.cancelEpoch += 1;
      if (slot.debounceTimer !== null) {
        timers.clearTimeout(slot.debounceTimer);
        slot.debounceTimer = null;
      }
      if (slot.retryTimer !== null) {
        timers.clearTimeout(slot.retryTimer);
        slot.retryTimer = null;
      }
      const waiters = slot.pendingWaiters.splice(0, slot.pendingWaiters.length);
      for (const w of waiters) {
        w.resolve(null);
      }
    }
    this.slots.clear();
  }

  private kickWorker(shareId: string, slot: QueueSlot): void {
    if (slot.runningPromise || this.disposed) {
      return;
    }

    let currentPromise: Promise<SyncShareResult | null> | null = null;
    const clearRunningIfCurrent = (clearDebounce: boolean): void => {
      if (clearDebounce && slot.debounceTimer !== null) {
        getTimerHost().clearTimeout(slot.debounceTimer);
        slot.debounceTimer = null;
      }
      if (currentPromise !== null && slot.runningPromise === currentPromise) {
        slot.runningPromise = null;
      }
    };

    currentPromise = Promise.resolve()
      .then(async (): Promise<SyncShareResult | null> => {
        let latestResult: SyncShareResult | null = null;

        while (!this.disposed && slot.completedSeq < slot.requestedSeq) {
          const runSeq = slot.requestedSeq;
          const startEpoch = slot.cancelEpoch;
          const entry = this.manifestStore.findByShareId(shareId);
          if (!entry || !entry.active || entry.missingLocally) {
            slot.completedSeq = runSeq;
            clearRunningIfCurrent(slot.completedSeq >= slot.requestedSeq);
            this.settleWaitersUpTo(slot, runSeq, null);
            break;
          }

          this.emit(shareId, "syncing");

          try {
            const doc = await this.readDocumentFromVault(entry);
            if (slot.cancelEpoch !== startEpoch || this.disposed) {
              return null;
            }

            const synced = await this.provider.syncShare({
              shareId,
              title: doc.title,
              htmlBytes: doc.htmlBytes,
              assets: doc.assets,
              previousEtag: entry.etag,
              previousAssetHashes: entry.assetHashes,
            });

            if (slot.cancelEpoch !== startEpoch || this.disposed) {
              return null;
            }

            const currentEntry = this.manifestStore.findByShareId(shareId);
            let resolvedResult = synced;

            if (currentEntry && currentEntry.active) {
              const hasMoreEditsQueued = slot.requestedSeq > runSeq;
              if (synced.skipped) {
                // SYNC-03: On content-hash short-circuit, only clear pendingSync without clobbering hasPassword or updatedAt
                resolvedResult = {
                  ...synced,
                  hasPassword: currentEntry.hasPassword,
                  updatedAt: currentEntry.updatedAt,
                };
                if (currentEntry.pendingSync !== hasMoreEditsQueued || currentEntry.missingLocally) {
                  await this.manifestStore.updateEntry(shareId, {
                    pendingSync: hasMoreEditsQueued,
                    missingLocally: undefined,
                    missingSince: undefined,
                  });
                }
              } else {
                await this.manifestStore.updateEntry(shareId, {
                  title: doc.title,
                  etag: synced.etag,
                  hasPassword: synced.hasPassword,
                  updatedAt: synced.updatedAt,
                  missingLocally: undefined,
                  missingSince: undefined,
                  pendingSync: hasMoreEditsQueued,
                  assetHashes: synced.assetHashes,
                });
              }
            }

            slot.retryAttempt = 0;
            slot.completedSeq = runSeq;
            latestResult = resolvedResult;

            const isDrained = slot.completedSeq >= slot.requestedSeq;
            if (isDrained) {
              clearRunningIfCurrent(true);
            }
            this.settleWaitersUpTo(slot, runSeq, resolvedResult);

            if (isDrained) {
              this.emit(shareId, "idle");
              break;
            }
          } catch (err) {
            if (slot.cancelEpoch !== startEpoch || this.disposed) {
              return null;
            }

            const isMissingFileError =
              (typeof err === "object" &&
                err !== null &&
                "code" in err &&
                (err as { code?: string }).code === "ENOENT") ||
              (err instanceof Error && err.message.startsWith("ENOENT:"));

            const currentEntry = this.manifestStore.findByShareId(shareId);
            if (currentEntry && currentEntry.active) {
              if (isMissingFileError) {
                await this.manifestStore.updateEntry(shareId, {
                  missingLocally: true,
                  missingSince: currentEntry.missingSince ?? new Date().toISOString(),
                  pendingSync: false,
                });
                slot.completedSeq = runSeq;
                clearRunningIfCurrent(slot.completedSeq >= slot.requestedSeq);
                this.emit(shareId, "idle");
                this.settleWaitersUpTo(slot, runSeq, null);
                break;
              }
              await this.manifestStore.updateEntry(shareId, {
                pendingSync: true,
                updatedAt: new Date().toISOString(),
              });
            }

            slot.completedSeq = runSeq;
            clearRunningIfCurrent(false);
            const message = err instanceof Error ? err.message : String(err);
            this.emit(shareId, "pending", message);
            this.rejectWaitersUpTo(slot, runSeq, err);
            this.scheduleBackoffRetry(shareId, slot);
            break;
          }
        }

        return latestResult;
      })
      .finally(() => {
        if (currentPromise !== null && slot.runningPromise === currentPromise) {
          slot.runningPromise = null;
        }
        if (!this.disposed && slot.completedSeq < slot.requestedSeq && slot.debounceTimer === null) {
          this.kickWorker(shareId, slot);
        }
      });

    slot.runningPromise = currentPromise;
  }

  private scheduleBackoffRetry(shareId: string, slot: QueueSlot): void {
    if (this.disposed || slot.retryTimer !== null || this.retryDelaysMs.length === 0) {
      return;
    }
    const timers = getTimerHost();
    const idx = Math.min(slot.retryAttempt, this.retryDelaysMs.length - 1);
    const delay = this.retryDelaysMs[idx] ?? 5_000;
    slot.retryAttempt += 1;

    slot.retryTimer = timers.setTimeout(() => {
      slot.retryTimer = null;
      if (this.disposed) {
        return;
      }
      const entry = this.manifestStore.findByShareId(shareId);
      if (entry && entry.active && !entry.missingLocally && entry.pendingSync) {
        void this.scheduleSync(shareId, true).catch(() => {
          // Handled inside retry loop
        });
      }
    }, delay);
  }

  private settleWaitersUpTo(
    slot: QueueSlot,
    seq: number,
    result: SyncShareResult | null,
  ): void {
    const remaining: QueueSlot["pendingWaiters"] = [];
    for (const waiter of slot.pendingWaiters) {
      if (waiter.targetSeq <= seq) {
        waiter.resolve(result);
      } else {
        remaining.push(waiter);
      }
    }
    slot.pendingWaiters = remaining;
  }

  private rejectWaitersUpTo(slot: QueueSlot, seq: number, err: unknown): void {
    const remaining: QueueSlot["pendingWaiters"] = [];
    for (const waiter of slot.pendingWaiters) {
      if (waiter.targetSeq <= seq) {
        waiter.reject(err);
      } else {
        remaining.push(waiter);
      }
    }
    slot.pendingWaiters = remaining;
  }

  private async readDocumentFromVault(entry: ShareManifestEntry): Promise<{
    htmlBytes: Uint8Array;
    assets: LocalAssetPayload[];
    title: string;
  }> {
    if (this.customReadDocument) {
      return this.customReadDocument(entry.path);
    }

    const io = this.manifestStore.getVaultIO();
    const htmlVaultPath = normalizeVaultPath(entry.path);
    if (!(await io.exists(htmlVaultPath))) {
      throw createMissingVaultFileError(htmlVaultPath);
    }

    const htmlBytes = await io.readBinary(htmlVaultPath);
    const htmlText = new TextDecoder("utf-8").decode(htmlBytes);

    const fallbackTitle = posixBasename(htmlVaultPath).replace(/\.(html|htm)$/i, "");
    const title = extractHtmlTitle(htmlText, fallbackTitle);

    const htmlDir = posixDirname(htmlVaultPath);
    const discoveredRelPaths = new Set<string>(extractRelativeAssetsFromHtml(htmlText));
    const assets: LocalAssetPayload[] = [];
    const processed = new Set<string>();
    const queue = Array.from(discoveredRelPaths);

    while (queue.length > 0) {
      const relAsset = queue.shift()!;
      if (!isSafeSubdirectoryRelativePath(relAsset)) {
        continue;
      }

      const candidateVaultPath =
        htmlDir === "." ? posixJoin(relAsset) : posixJoin(htmlDir, relAsset);
      const verifiedRel = posixRelative(htmlDir, candidateVaultPath);
      if (!isSafeSubdirectoryRelativePath(verifiedRel) || processed.has(verifiedRel)) {
        continue;
      }
      processed.add(verifiedRel);

      try {
        if (!(await io.exists(candidateVaultPath))) {
          continue;
        }
        const bytes = await io.readBinary(candidateVaultPath);
        const contentType = getAssetMimeType(verifiedRel);
        assets.push({
          relativePath: verifiedRel,
          bytes,
          contentType,
        });

        // Recursively discover nested relative url(...) assets inside CSS stylesheets
        if (verifiedRel.toLowerCase().endsWith(".css")) {
          const cssText = new TextDecoder("utf-8").decode(bytes);
          const cssDir = posixDirname(verifiedRel);
          const nested = extractCssUrls(cssText, cssDir === "." ? "" : cssDir);
          for (const nestedPath of nested) {
            if (!processed.has(nestedPath)) {
              queue.push(nestedPath);
            }
          }
        }
      } catch {
        // Missing or unreadable optional local asset is skipped gracefully without blocking HTML share
      }
    }

    assets.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
    return { htmlBytes, assets, title };
  }
}
