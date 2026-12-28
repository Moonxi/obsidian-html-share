import {
  embedShareIdIntoHtml,
  extractEmbeddedShareId,
  isValidShareIdFormat,
  posixDirname,
  removeEmbeddedShareIdFromHtml,
} from "./htmlHelpers";
import type {
  RemoteReconcileResult,
  RemoteShareSummary,
  ShareManifestData,
  ShareManifestEntry,
  VaultIO,
} from "./types";

const BASE62_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const DEFAULT_RECENT_RENAME_WINDOW_MS = 10_000;

export function normalizeVaultPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+/g, "/");
}

export function isHtmlPath(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return lower.endsWith(".html") || lower.endsWith(".htm");
}

export function generateShareId(length = 16): string {
  const safeLen = Math.max(8, Math.min(48, Math.floor(length)));
  const maxUnbiased = Math.floor(256 / BASE62_ALPHABET.length) * BASE62_ALPHABET.length; // 248
  const buf = new Uint8Array(safeLen * 2);
  let out = "";
  while (out.length < safeLen) {
    crypto.getRandomValues(buf);
    for (let i = 0; i < buf.length && out.length < safeLen; i++) {
      const byte = buf[i] ?? 0;
      if (byte < maxUnbiased) {
        out += BASE62_ALPHABET[byte % BASE62_ALPHABET.length];
      }
    }
  }
  return out;
}

function cloneEntry(entry: ShareManifestEntry): ShareManifestEntry {
  return {
    ...entry,
    aliases: entry.aliases ? [...entry.aliases] : undefined,
    assetHashes: { ...entry.assetHashes },
  };
}

function extractShareIdUpToHeadEnd(rawHtml: string): string | null {
  if (!rawHtml) {
    return null;
  }
  // Slice through `</head>` first so multi-megabyte `<body>` base64 images are skipped during head scans
  const lower = rawHtml.toLowerCase();
  const headCloseIdx = lower.indexOf("</head>");
  if (headCloseIdx >= 0) {
    const headCandidate = extractEmbeddedShareId(rawHtml.slice(0, headCloseIdx + 7));
    if (headCandidate) {
      return headCandidate;
    }
  }
  return extractEmbeddedShareId(rawHtml);
}

export interface ManifestStoreOptions {
  io: VaultIO;
  manifestPath: string;
}

export class ManifestStore {
  private readonly io: VaultIO;
  private readonly manifestPath: string;
  private data: ShareManifestData = { version: 1, shares: {} };
  private saveChain: Promise<void> = Promise.resolve();
  private readonly inFlightEnsures = new Map<string, Promise<ShareManifestEntry>>();

  constructor(options: ManifestStoreOptions) {
    this.io = options.io;
    this.manifestPath = normalizeVaultPath(options.manifestPath);
  }

  public getVaultIO(): VaultIO {
    return this.io;
  }

  public getManifestFilePath(): string {
    return this.manifestPath;
  }

  public async load(): Promise<ShareManifestData> {
    try {
      const exists = await this.io.exists(this.manifestPath);
      if (!exists) {
        this.data = { version: 1, shares: {} };
        return this.data;
      }
      const raw = await this.io.readText(this.manifestPath);
      const parsed = JSON.parse(raw) as Partial<ShareManifestData>;
      if (parsed && typeof parsed === "object" && parsed.shares && typeof parsed.shares === "object") {
        const cleanedShares: Record<string, ShareManifestEntry> = {};
        for (const [shareId, entry] of Object.entries(parsed.shares)) {
          if (!entry || typeof entry !== "object" || typeof entry.path !== "string") {
            continue;
          }
          const normPath = normalizeVaultPath(entry.path);
          const cleanedAliases = Array.isArray(entry.aliases)
            ? Array.from(
                new Set(
                  entry.aliases.filter(
                    (a): a is string => typeof a === "string" && a.length > 0 && a !== shareId,
                  ),
                ),
              ).sort()
            : [];
          cleanedShares[shareId] = {
            shareId,
            path: normPath,
            lastKnownPath:
              typeof entry.lastKnownPath === "string"
                ? normalizeVaultPath(entry.lastKnownPath)
                : normPath,
            inode: typeof entry.inode === "number" ? entry.inode : undefined,
            active: Boolean(entry.active),
            missingLocally: entry.missingLocally ? true : undefined,
            missingSince:
              typeof entry.missingSince === "string" ? entry.missingSince : undefined,
            aliases: cleanedAliases.length > 0 ? cleanedAliases : undefined,
            hasPassword: Boolean(entry.hasPassword),
            title: typeof entry.title === "string" ? entry.title : undefined,
            etag: typeof entry.etag === "string" ? entry.etag : undefined,
            updatedAt:
              typeof entry.updatedAt === "string" ? entry.updatedAt : new Date().toISOString(),
            pendingSync: Boolean(entry.pendingSync),
            assetHashes:
              entry.assetHashes && typeof entry.assetHashes === "object"
                ? { ...entry.assetHashes }
                : {},
          };
        }
        this.data = { version: 1, shares: cleanedShares };
      } else {
        this.data = { version: 1, shares: {} };
      }
    } catch {
      this.data = { version: 1, shares: {} };
    }
    return this.data;
  }

  /**
   * Serializes manifest writes through an internal promise queue so concurrent updates
   * never interleave or clobber newer state snapshots.
   */
  public save(): Promise<void> {
    const next = this.saveChain.then(async () => {
      const serialized = `${JSON.stringify(this.data, null, 2)}\n`;
      await this.io.writeText(this.manifestPath, serialized);
    });
    this.saveChain = next.catch(() => {
      // Prevent a transient disk error from wedging subsequent queued saves
    });
    return next;
  }

  /**
   * Full-head embedded `<meta name="moonxi-share-id">` scanner (`SYNC-01`):
   * eliminates the legacy 8 KB truncation limit so large inline `<style>` blocks (10–30+ KB)
   * preceding `<meta name="moonxi-share-id">` are recognized reliably across all platforms.
   */
  public async readEmbeddedShareIdFromDisk(vaultRelPath: string): Promise<string | null> {
    const normalized = normalizeVaultPath(vaultRelPath);
    try {
      if (!(await this.io.exists(normalized))) {
        return null;
      }
      const raw = await this.io.readText(normalized);
      return extractShareIdUpToHeadEnd(raw);
    } catch {
      return null;
    }
  }

  /**
   * Writes `<meta name="moonxi-share-id" content="...">` into the local HTML file if not already
   * up to date. Returns `true` if file bytes changed, `false` if already identical or unreadable.
   */
  public async writeEmbeddedShareIdToDisk(
    vaultRelPath: string,
    shareId: string,
  ): Promise<boolean> {
    if (!isValidShareIdFormat(shareId)) {
      return false;
    }
    const normalized = normalizeVaultPath(vaultRelPath);
    try {
      if (!(await this.io.exists(normalized))) {
        return false;
      }
      const raw = await this.io.readText(normalized);
      const next = embedShareIdIntoHtml(raw, shareId);
      if (next === raw) {
        return false;
      }
      await this.io.writeText(normalized, next);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Removes `<meta name="moonxi-share-id" ...>` from the local HTML file upon explicit user revoke.
   * Returns `true` if file bytes changed.
   */
  public async removeEmbeddedShareIdFromDisk(vaultRelPath: string): Promise<boolean> {
    const normalized = normalizeVaultPath(vaultRelPath);
    try {
      if (!(await this.io.exists(normalized))) {
        return false;
      }
      const raw = await this.io.readText(normalized);
      const next = removeEmbeddedShareIdFromHtml(raw);
      if (next === raw) {
        return false;
      }
      await this.io.writeText(normalized, next);
      return true;
    } catch {
      return false;
    }
  }

  public findByShareId(shareId: string): ShareManifestEntry | undefined {
    const entry = this.data.shares[shareId];
    return entry ? cloneEntry(entry) : undefined;
  }

  public findByPath(
    vaultRelPath: string,
    includeInactiveOrMissing = false,
  ): ShareManifestEntry | undefined {
    const target = normalizeVaultPath(vaultRelPath);
    let fallbackMissingActive: ShareManifestEntry | undefined;
    let fallbackInactive: ShareManifestEntry | undefined;

    for (const entry of Object.values(this.data.shares)) {
      if (entry.path === target || (includeInactiveOrMissing && entry.lastKnownPath === target)) {
        if (entry.path === target && entry.active && !entry.missingLocally) {
          return cloneEntry(entry);
        }
        if (includeInactiveOrMissing) {
          if (entry.active && entry.missingLocally) {
            fallbackMissingActive = cloneEntry(entry);
          } else if (!fallbackInactive) {
            fallbackInactive = cloneEntry(entry);
          }
        }
      }
    }
    return fallbackMissingActive ?? fallbackInactive;
  }

  public listAll(): ShareManifestEntry[] {
    return Object.values(this.data.shares)
      .map((e) => cloneEntry(e))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  public listActive(options?: { includeMissingLocally?: boolean }): ShareManifestEntry[] {
    const includeMissing = options?.includeMissingLocally !== false;
    return Object.values(this.data.shares)
      .filter((e) => e.active && (includeMissing || !e.missingLocally))
      .map((e) => cloneEntry(e))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  public listMissingLocally(): ShareManifestEntry[] {
    return Object.values(this.data.shares)
      .filter((e) => e.active && Boolean(e.missingLocally))
      .map((e) => cloneEntry(e))
      .sort((a, b) => (a.lastKnownPath ?? a.path).localeCompare(b.lastKnownPath ?? b.path));
  }

  public listPendingSync(): ShareManifestEntry[] {
    return Object.values(this.data.shares)
      .filter((e) => e.active && !e.missingLocally && e.pendingSync)
      .map((e) => cloneEntry(e));
  }

  public async ensureShareForPath(vaultRelPath: string): Promise<ShareManifestEntry> {
    const normalized = normalizeVaultPath(vaultRelPath);
    const inFlight = this.inFlightEnsures.get(normalized);
    if (inFlight) {
      return cloneEntry(await inFlight);
    }

    const task = this.ensureShareForPathInternal(normalized);
    this.inFlightEnsures.set(normalized, task);
    try {
      return cloneEntry(await task);
    } finally {
      if (this.inFlightEnsures.get(normalized) === task) {
        this.inFlightEnsures.delete(normalized);
      }
    }
  }

  private async ensureShareForPathInternal(normalized: string): Promise<ShareManifestEntry> {

    // 1. Try reclaiming via embedded `<meta name="moonxi-share-id">`, same-path, or recent rename
    const claimed = await this.onCreate(normalized);
    if (claimed.entry && claimed.entry.active && !claimed.entry.missingLocally) {
      return claimed.entry;
    }

    const existing = this.findByPath(normalized, true);
    const now = new Date().toISOString();

    if (existing) {
      const revived: ShareManifestEntry = {
        ...existing,
        path: normalized,
        lastKnownPath: normalized,
        active: true,
        missingLocally: undefined,
        missingSince: undefined,
        updatedAt: now,
      };
      this.data.shares[revived.shareId] = revived;
      await this.save();
      return cloneEntry(revived);
    }

    let shareId = generateShareId(16);
    while (this.data.shares[shareId]) {
      shareId = generateShareId(16);
    }

    const created: ShareManifestEntry = {
      shareId,
      path: normalized,
      lastKnownPath: normalized,
      active: true,
      hasPassword: false,
      updatedAt: now,
      pendingSync: true,
      assetHashes: {},
    };
    this.data.shares[shareId] = created;
    await this.save();
    return cloneEntry(created);
  }

  public async upsert(entry: ShareManifestEntry): Promise<ShareManifestEntry> {
    const normalizedPath = normalizeVaultPath(entry.path);
    const stored: ShareManifestEntry = {
      ...entry,
      path: normalizedPath,
      lastKnownPath: entry.lastKnownPath
        ? normalizeVaultPath(entry.lastKnownPath)
        : normalizedPath,
      aliases: entry.aliases ? [...entry.aliases] : undefined,
      assetHashes: { ...entry.assetHashes },
    };
    this.data.shares[stored.shareId] = stored;
    await this.save();
    return cloneEntry(stored);
  }

  public async updateEntry(
    shareId: string,
    patch: Partial<Omit<ShareManifestEntry, "shareId">>,
  ): Promise<ShareManifestEntry | undefined> {
    const current = this.data.shares[shareId];
    if (!current) {
      return undefined;
    }
    const nextPath = patch.path !== undefined ? normalizeVaultPath(patch.path) : current.path;

    const updated: ShareManifestEntry = {
      ...current,
      ...patch,
      shareId,
      path: nextPath,
      lastKnownPath:
        patch.lastKnownPath !== undefined
          ? normalizeVaultPath(patch.lastKnownPath)
          : patch.path !== undefined
            ? nextPath
            : current.lastKnownPath,
      aliases:
        patch.aliases !== undefined
          ? patch.aliases.length > 0
            ? [...patch.aliases]
            : undefined
          : current.aliases
            ? [...current.aliases]
            : undefined,
      assetHashes: patch.assetHashes ? { ...patch.assetHashes } : { ...current.assetHashes },
    };
    this.data.shares[shareId] = updated;
    await this.save();
    return cloneEntry(updated);
  }

  public async renameShareIdKey(
    oldShareId: string,
    newShareId: string,
    keepOldAlias = true,
  ): Promise<ShareManifestEntry | undefined> {
    const current = this.data.shares[oldShareId];
    if (!current) {
      return undefined;
    }
    if (oldShareId === newShareId) {
      return cloneEntry(current);
    }

    const aliasSet = new Set<string>(current.aliases ?? []);
    aliasSet.delete(newShareId);
    if (keepOldAlias) {
      aliasSet.add(oldShareId);
    }

    const migrated: ShareManifestEntry = {
      ...current,
      shareId: newShareId,
      aliases: aliasSet.size > 0 ? Array.from(aliasSet).sort() : undefined,
      updatedAt: new Date().toISOString(),
      assetHashes: { ...current.assetHashes },
    };

    delete this.data.shares[oldShareId];
    this.data.shares[newShareId] = migrated;
    await this.save();
    return cloneEntry(migrated);
  }

  /**
   * Binds `vaultRelPath` to an existing local or remote `targetShareId`.
   * If `vaultRelPath` previously owned a different temporary `shareId`, detaches that temporary
   * entry and returns `detachedTempShareId` so the caller can convert it into a 302 alias redirect.
   */
  public async bindPathToExistingShare(params: {
    vaultRelPath: string;
    targetShareId: string;
    hasPassword?: boolean;
    title?: string;
    aliases?: string[];
  }): Promise<{
    entry: ShareManifestEntry;
    detachedTempShareId?: string;
    detachedWasSynced?: boolean;
    displacedOldPath?: string;
  }> {
    const norm = normalizeVaultPath(params.vaultRelPath);
    const now = new Date().toISOString();

    let detachedTempShareId: string | undefined;
    let detachedWasSynced = false;
    const prevAliases: string[] = [];

    for (const [id, entry] of Object.entries(this.data.shares)) {
      if (id !== params.targetShareId && entry.path === norm) {
        detachedTempShareId = id;
        detachedWasSynced = Boolean(entry.etag);
        if (entry.aliases) {
          prevAliases.push(...entry.aliases);
        }
        delete this.data.shares[id];
      }
    }

    const existingTarget = this.data.shares[params.targetShareId];
    const displacedOldPath =
      existingTarget && existingTarget.path !== norm ? existingTarget.path : undefined;

    const mergedAliases = new Set<string>([
      ...(existingTarget?.aliases ?? []),
      ...(params.aliases ?? []),
      ...prevAliases,
    ]);
    if (detachedTempShareId) {
      mergedAliases.add(detachedTempShareId);
    }
    mergedAliases.delete(params.targetShareId);

    const nextEntry: ShareManifestEntry = {
      shareId: params.targetShareId,
      path: norm,
      lastKnownPath: norm,
      active: true,
      missingLocally: undefined,
      missingSince: undefined,
      aliases: mergedAliases.size > 0 ? Array.from(mergedAliases).sort() : undefined,
      hasPassword: params.hasPassword ?? existingTarget?.hasPassword ?? false,
      title: params.title ?? existingTarget?.title,
      etag: existingTarget?.etag,
      updatedAt: now,
      pendingSync: true,
      assetHashes: existingTarget ? { ...existingTarget.assetHashes } : {},
    };

    this.data.shares[params.targetShareId] = nextEntry;
    await this.save();

    return {
      entry: cloneEntry(nextEntry),
      detachedTempShareId,
      detachedWasSynced,
      displacedOldPath,
    };
  }

  public async markUnpublished(shareId: string): Promise<boolean> {
    const current = this.data.shares[shareId];
    if (!current) {
      return false;
    }
    delete this.data.shares[shareId];
    await this.save();
    return true;
  }

  public async onRename(
    oldVaultPath: string,
    newVaultPath: string,
  ): Promise<ShareManifestEntry | undefined> {
    const oldNorm = normalizeVaultPath(oldVaultPath);
    const newNorm = normalizeVaultPath(newVaultPath);
    const target = Object.values(this.data.shares).find(
      (e) => (e.path === oldNorm || e.lastKnownPath === oldNorm) && e.active,
    );
    if (!target) {
      return undefined;
    }
    target.path = newNorm;
    target.lastKnownPath = newNorm;
    target.missingLocally = undefined;
    target.missingSince = undefined;
    target.updatedAt = new Date().toISOString();
    await this.save();
    return cloneEntry(target);
  }

  /**
   * Handles local file deletion in Vault WITHOUT ever revoking the cloud share or dropping `shareId`.
   * First attempts embedded `<meta name="moonxi-share-id">` reconciliation; if genuinely deleted locally,
   * marks `missingLocally = true`, `missingSince`, and `lastKnownPath` while keeping `active = true`.
   */
  public async onDelete(
    vaultRelPath: string,
  ): Promise<
    | { healed: true; entry: ShareManifestEntry }
    | { healed: false; missingEntry?: ShareManifestEntry }
  > {
    const norm = normalizeVaultPath(vaultRelPath);
    const entry = Object.values(this.data.shares).find(
      (e) => e.path === norm && e.active && !e.missingLocally,
    );
    if (!entry) {
      return { healed: false };
    }

    const healedByMeta = await this.reconcileEmbeddedIds();
    const afterCheck = this.data.shares[entry.shareId];
    if (
      afterCheck &&
      !afterCheck.missingLocally &&
      ((healedByMeta > 0 && afterCheck.path !== norm) || (await this.io.exists(afterCheck.path)))
    ) {
      return {
        healed: true,
        entry: cloneEntry(afterCheck),
      };
    }

    if (await this.io.exists(norm)) {
      return {
        healed: true,
        entry: cloneEntry(entry),
      };
    }

    const now = new Date().toISOString();
    const target = this.data.shares[entry.shareId];
    if (!target) {
      return { healed: false };
    }
    target.active = true;
    target.missingLocally = true;
    target.missingSince = now;
    target.lastKnownPath = norm;
    target.pendingSync = false;
    target.updatedAt = now;
    await this.save();

    return {
      healed: false,
      missingEntry: cloneEntry(target),
    };
  }

  /**
   * Automatically reclaims an existing fixed `shareId` when a new `.html`/`.htm` file appears in Vault:
   * 1. Priority 1 (`embedded-id`): full-head `<meta name="moonxi-share-id" content="...">` scan.
   * 2. Priority 2 (`same-path`): exact path match against an existing / `missingLocally` entry (atomic overwrite).
   * 3. Priority 3 (`recent-dir-rename`): single missing entry in the same directory within `recentWindowMs` (default 10s).
   */
  public async onCreate(
    vaultRelPath: string,
    options?: { recentWindowMs?: number; nowMs?: number },
  ): Promise<{
    claimed: boolean;
    reason?: "embedded-id" | "same-path" | "same-inode" | "recent-dir-rename";
    entry?: ShareManifestEntry;
  }> {
    const norm = normalizeVaultPath(vaultRelPath);
    if (!(await this.io.exists(norm))) {
      return { claimed: false };
    }

    const nowMs = options?.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const embeddedId = await this.readEmbeddedShareIdFromDisk(norm);

    // Priority 1: Document carries `<meta name="moonxi-share-id" content="...">`
    if (embeddedId) {
      const existingById = this.data.shares[embeddedId];
      if (!existingById) {
        const adopted: ShareManifestEntry = {
          shareId: embeddedId,
          path: norm,
          lastKnownPath: norm,
          active: true,
          hasPassword: false,
          updatedAt: nowIso,
          pendingSync: true,
          assetHashes: {},
        };
        this.data.shares[embeddedId] = adopted;
        await this.save();
        return {
          claimed: true,
          reason: "embedded-id",
          entry: cloneEntry(adopted),
        };
      }

      const oldPathExists =
        existingById.path !== norm &&
        !existingById.missingLocally &&
        (await this.io.exists(existingById.path));

      if (!oldPathExists) {
        const wasDifferentOrMissing =
          existingById.path !== norm ||
          Boolean(existingById.missingLocally) ||
          !existingById.active;

        existingById.path = norm;
        existingById.lastKnownPath = norm;
        existingById.active = true;
        existingById.missingLocally = undefined;
        existingById.missingSince = undefined;
        if (wasDifferentOrMissing) {
          existingById.pendingSync = true;
          existingById.updatedAt = nowIso;
          await this.save();
          return {
            claimed: true,
            reason: "embedded-id",
            entry: cloneEntry(existingById),
          };
        }
        return {
          claimed: false,
          entry: cloneEntry(existingById),
        };
      }
    }

    // Priority 2: Same-path atomic overwrite / regeneration (`rm` + `write` or temp-file rename)
    const samePathEntry = Object.values(this.data.shares).find(
      (e) => e.path === norm || (e.missingLocally && e.lastKnownPath === norm),
    );
    if (samePathEntry) {
      const needsReclaim = Boolean(samePathEntry.missingLocally) || !samePathEntry.active;

      samePathEntry.path = norm;
      samePathEntry.lastKnownPath = norm;
      samePathEntry.active = true;
      samePathEntry.missingLocally = undefined;
      samePathEntry.missingSince = undefined;

      if (needsReclaim) {
        samePathEntry.pendingSync = true;
        samePathEntry.updatedAt = nowIso;
        await this.save();
        return {
          claimed: true,
          reason: "same-path",
          entry: cloneEntry(samePathEntry),
        };
      }

      return {
        claimed: false,
        entry: cloneEntry(samePathEntry),
      };
    }

    // Priority 3: Single recently missing entry in the exact same directory within 10s
    if (!embeddedId) {
      const windowMs = options?.recentWindowMs ?? DEFAULT_RECENT_RENAME_WINDOW_MS;
      const targetDir = posixDirname(norm);
      const recentDirCandidates: ShareManifestEntry[] = [];

      for (const e of Object.values(this.data.shares)) {
        if (!e.active || !e.missingLocally || !e.missingSince) {
          continue;
        }
        if (posixDirname(e.path) !== targetDir) {
          continue;
        }
        const missingTs = Date.parse(e.missingSince);
        if (Number.isNaN(missingTs)) {
          continue;
        }
        const elapsed = nowMs - missingTs;
        if (elapsed < -1_000 || elapsed > windowMs) {
          continue;
        }
        if (await this.io.exists(e.path)) {
          continue;
        }
        recentDirCandidates.push(e);
      }

      if (recentDirCandidates.length === 1) {
        const target = recentDirCandidates[0]!;
        target.path = norm;
        target.lastKnownPath = norm;
        target.missingLocally = undefined;
        target.missingSince = undefined;
        target.pendingSync = true;
        target.updatedAt = nowIso;
        await this.save();
        return {
          claimed: true,
          reason: "recent-dir-rename",
          entry: cloneEntry(target),
        };
      }
    }

    return { claimed: false };
  }

  /**
   * Scans all `.html`/`.htm` files in Vault via `VaultIO.listHtmlFiles()` (without 8 KB truncation)
   * for `<meta name="moonxi-share-id">` and heals `manifestStore` paths/entries.
   */
  public async reconcileEmbeddedIds(): Promise<number> {
    let htmlFiles: Array<{ path: string }>;
    try {
      htmlFiles = await this.io.listHtmlFiles();
    } catch {
      return 0;
    }

    const foundByShareId = new Map<string, string[]>();
    for (const fileInfo of htmlFiles) {
      const relPath = normalizeVaultPath(fileInfo.path);
      if (!isHtmlPath(relPath)) {
        continue;
      }
      const embeddedId = await this.readEmbeddedShareIdFromDisk(relPath);
      if (embeddedId) {
        const list = foundByShareId.get(embeddedId) ?? [];
        list.push(relPath);
        foundByShareId.set(embeddedId, list);
      }
    }

    let healedCount = 0;
    let dirty = false;
    const now = new Date().toISOString();

    for (const [shareId, locations] of foundByShareId.entries()) {
      const existing = this.data.shares[shareId];
      if (!existing) {
        const chosen = locations[0]!;
        this.data.shares[shareId] = {
          shareId,
          path: chosen,
          lastKnownPath: chosen,
          active: true,
          hasPassword: false,
          updatedAt: now,
          pendingSync: false,
          assetHashes: {},
        };
        healedCount++;
        dirty = true;
        continue;
      }

      const exactLoc = locations.find((loc) => loc === existing.path);
      if (exactLoc) {
        if (existing.missingLocally || !existing.active) {
          existing.missingLocally = undefined;
          existing.missingSince = undefined;
          existing.active = true;
          existing.updatedAt = now;
          healedCount++;
          dirty = true;
        }
        continue;
      }

      if (existing.missingLocally || !(await this.io.exists(existing.path))) {
        const chosen = locations[0]!;
        existing.path = chosen;
        existing.lastKnownPath = chosen;
        existing.active = true;
        existing.missingLocally = undefined;
        existing.missingSince = undefined;
        existing.pendingSync = true;
        existing.updatedAt = now;
        healedCount++;
        dirty = true;
      }
    }

    if (dirty) {
      await this.save();
    }
    return healedCount;
  }

  /**
   * Bidirectional reconciliation with remote Cloudflare D1 active shares & aliases (`SYNC-02`):
   * 1. Merges remote `aliases`, `hasPassword`, and missing `title` / `etag` into local active entries.
   * 2. Prunes local `active: false` ghost entries whose `shareId` appears in remote `aliases`
   *    (or is no longer active remotely), plus missing local entries absorbed as an alias of an
   *    existing local active target.
   * 3. Never deletes unsynced local `active: true` (`pendingSync: true`) entries.
   */
  public async reconcileWithRemote(
    remoteShares: RemoteShareSummary[],
  ): Promise<RemoteReconcileResult> {
    const remoteById = new Map<string, RemoteShareSummary>();
    const remoteAliasToTarget = new Map<string, string>();

    for (const rem of remoteShares) {
      if (!rem || !rem.shareId) {
        continue;
      }
      remoteById.set(rem.shareId, rem);
      for (const alias of rem.aliases ?? []) {
        if (typeof alias === "string" && alias.length > 0 && alias !== rem.shareId) {
          remoteAliasToTarget.set(alias, rem.shareId);
        }
      }
    }

    let updatedAliases = 0;
    let prunedGhosts = 0;
    let syncedMetadata = 0;
    let dirty = false;

    // 1. Prune `active: false` ghost entries and missing local entries absorbed into a remote alias target
    for (const [localId, localEntry] of Object.entries(this.data.shares)) {
      if (!localEntry.active) {
        if (remoteAliasToTarget.has(localId) || !remoteById.has(localId)) {
          delete this.data.shares[localId];
          prunedGhosts++;
          dirty = true;
        }
        continue;
      }

      if (localEntry.missingLocally && remoteAliasToTarget.has(localId)) {
        const targetId = remoteAliasToTarget.get(localId)!;
        const localTarget = this.data.shares[targetId];
        if (targetId !== localId && localTarget && localTarget.active) {
          const merged = new Set<string>([
            ...(localTarget.aliases ?? []),
            ...(localEntry.aliases ?? []),
            localId,
          ]);
          merged.delete(targetId);
          localTarget.aliases = merged.size > 0 ? Array.from(merged).sort() : undefined;
          delete this.data.shares[localId];
          prunedGhosts++;
          dirty = true;
        }
      }
    }

    // 2. Reconcile aliases & metadata on matching active entries
    for (const [shareId, rem] of remoteById.entries()) {
      const entry = this.data.shares[shareId];
      if (!entry || !entry.active) {
        continue;
      }

      const nextAliases = Array.from(
        new Set(
          (rem.aliases ?? []).filter(
            (a): a is string => typeof a === "string" && a.length > 0 && a !== shareId,
          ),
        ),
      ).sort();
      const prevAliases = Array.from(new Set(entry.aliases ?? [])).sort();

      const aliasesDiffer =
        prevAliases.length !== nextAliases.length ||
        prevAliases.some((val, idx) => val !== nextAliases[idx]);

      if (aliasesDiffer) {
        entry.aliases = nextAliases.length > 0 ? nextAliases : undefined;
        updatedAliases++;
        dirty = true;
      }

      let metaChanged = false;
      const remoteHasPw = Boolean(rem.hasPassword);
      if (entry.hasPassword !== remoteHasPw) {
        entry.hasPassword = remoteHasPw;
        metaChanged = true;
      }
      if ((!entry.title || entry.title.trim().length === 0) && rem.title && rem.title.trim().length > 0) {
        entry.title = rem.title;
        metaChanged = true;
      }
      if (!entry.etag && !entry.pendingSync && rem.etag) {
        entry.etag = rem.etag;
        metaChanged = true;
      }
      if (metaChanged) {
        syncedMetadata++;
        dirty = true;
      }
    }

    if (dirty) {
      await this.save();
    }

    return {
      updatedAliases,
      prunedGhosts,
      syncedMetadata,
    };
  }
}
