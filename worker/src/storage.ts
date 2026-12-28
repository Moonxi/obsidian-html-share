import { sha256Hex } from "./auth";

export const CHUNK_SIZE = 524_288; // 512 KB
const D1_WRITE_BATCH_LIMIT = 1; // Keep each D1 RPC payload <= 512 KB for real Cloudflare D1 limits
const D1_READ_CHUNK_PAGE_SIZE = 4; // Read <= 2 MB per D1 query to stay well under D1 response caps
const MAX_ALIAS_HOPS = 5;

export class ShareStorageError extends Error {
  public readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "ShareStorageError";
    this.status = status;
  }
}

export interface ShareRecord {
  share_id: string;
  title: string;
  content_type: string;
  etag: string;
  byte_size: number;
  chunk_count: number;
  active_version: number;
  password_hash: string | null;
  active: number;
  created_at: string;
  updated_at: string;
}

export interface ShareAssetRecord {
  share_id: string;
  asset_path: string;
  content_type: string;
  etag: string;
  byte_size: number;
  chunk_count: number;
  active_version: number;
  updated_at: string;
}

export interface ShareAliasRecord {
  alias_id: string;
  target_share_id: string;
  created_at: string;
}

export type PasswordAction = "keep" | "set" | "clear";

function toUint8Array(raw: unknown): Uint8Array {
  if (raw instanceof Uint8Array) {
    return raw;
  }
  if (raw instanceof ArrayBuffer) {
    return new Uint8Array(raw);
  }
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  if (Array.isArray(raw)) {
    return new Uint8Array(raw);
  }
  if (typeof raw === "string") {
    return new TextEncoder().encode(raw);
  }
  return new Uint8Array(0);
}

export function splitIntoChunks(bytes: Uint8Array, chunkSize = CHUNK_SIZE): Uint8Array[] {
  if (bytes.byteLength === 0) {
    return [];
  }
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    chunks.push(bytes.subarray(offset, Math.min(offset + chunkSize, bytes.byteLength)));
  }
  return chunks;
}

export async function getActiveShare(db: D1Database, shareId: string): Promise<ShareRecord | null> {
  const row = await db
    .prepare(
      `SELECT share_id, title, content_type, etag, byte_size, chunk_count, active_version,
              password_hash, active, created_at, updated_at
         FROM shares
        WHERE share_id = ?1 AND active = 1`,
    )
    .bind(shareId)
    .first<ShareRecord>();
  return row ?? null;
}

export async function getShareAnyState(
  db: D1Database,
  shareId: string,
): Promise<ShareRecord | null> {
  const row = await db
    .prepare(
      `SELECT share_id, title, content_type, etag, byte_size, chunk_count, active_version,
              password_hash, active, created_at, updated_at
         FROM shares
        WHERE share_id = ?1`,
    )
    .bind(shareId)
    .first<ShareRecord>();
  return row ?? null;
}

/**
 * Follows `share_aliases` up to `maxHops` (default 5) with cycle detection.
 * Returns the active target `ShareRecord` if found, otherwise `null`.
 */
export async function resolveAliasTarget(
  db: D1Database,
  aliasId: string,
  maxHops = MAX_ALIAS_HOPS,
): Promise<ShareRecord | null> {
  const visited = new Set<string>([aliasId]);
  let current = aliasId;

  for (let hop = 0; hop < maxHops; hop++) {
    const aliasRow = await db
      .prepare(`SELECT target_share_id FROM share_aliases WHERE alias_id = ?1`)
      .bind(current)
      .first<{ target_share_id: string }>();
    if (!aliasRow || !aliasRow.target_share_id) {
      return null;
    }
    const nextId = aliasRow.target_share_id;
    if (visited.has(nextId)) {
      return null;
    }
    visited.add(nextId);

    const activeTarget = await getActiveShare(db, nextId);
    if (activeTarget) {
      return activeTarget;
    }
    current = nextId;
  }

  return null;
}

export async function listActiveSharesWithAliases(
  db: D1Database,
): Promise<
  Array<{
    shareId: string;
    title: string;
    etag: string;
    byteSize: number;
    hasPassword: boolean;
    updatedAt: string;
    aliases: string[];
  }>
> {
  const sharesRes = await db
    .prepare(
      `SELECT share_id, title, etag, byte_size, password_hash, updated_at
         FROM shares
        WHERE active = 1
        ORDER BY updated_at DESC, share_id ASC`,
    )
    .all<{
      share_id: string;
      title: string;
      etag: string;
      byte_size: number;
      password_hash: string | null;
      updated_at: string;
    }>();

  const aliasesRes = await db
    .prepare(`SELECT alias_id, target_share_id FROM share_aliases ORDER BY alias_id ASC`)
    .all<{ alias_id: string; target_share_id: string }>();

  const activeRows = sharesRes.results ?? [];
  const activeSet = new Set(activeRows.map((r) => r.share_id));
  const aliasEdgeMap = new Map<string, string>();
  for (const row of aliasesRes.results ?? []) {
    aliasEdgeMap.set(row.alias_id, row.target_share_id);
  }

  const aliasesByTarget = new Map<string, string[]>();
  for (const aliasId of aliasEdgeMap.keys()) {
    if (activeSet.has(aliasId)) {
      continue;
    }
    const visited = new Set<string>([aliasId]);
    let cursor: string | undefined = aliasEdgeMap.get(aliasId);
    let resolvedTarget: string | null = null;
    for (let hop = 0; hop < MAX_ALIAS_HOPS && cursor; hop++) {
      if (visited.has(cursor)) {
        break;
      }
      visited.add(cursor);
      if (activeSet.has(cursor)) {
        resolvedTarget = cursor;
        break;
      }
      cursor = aliasEdgeMap.get(cursor);
    }
    if (resolvedTarget) {
      const list = aliasesByTarget.get(resolvedTarget) ?? [];
      list.push(aliasId);
      aliasesByTarget.set(resolvedTarget, list);
    }
  }

  return activeRows.map((row) => ({
    shareId: row.share_id,
    title: row.title,
    etag: row.etag,
    byteSize: Number(row.byte_size ?? 0),
    hasPassword: Boolean(row.password_hash),
    updatedAt: row.updated_at,
    aliases: aliasesByTarget.get(row.share_id) ?? [],
  }));
}

export async function listAliasesForShare(
  db: D1Database,
  targetShareId: string,
): Promise<string[]> {
  const [sharesRes, aliasesRes] = await Promise.all([
    db
      .prepare(`SELECT share_id FROM shares WHERE active = 1`)
      .all<{ share_id: string }>(),
    db
      .prepare(`SELECT alias_id, target_share_id FROM share_aliases ORDER BY alias_id ASC`)
      .all<{ alias_id: string; target_share_id: string }>(),
  ]);

  const activeSet = new Set((sharesRes.results ?? []).map((r) => r.share_id));
  if (!activeSet.has(targetShareId)) {
    return [];
  }

  const aliasEdgeMap = new Map<string, string>();
  for (const row of aliasesRes.results ?? []) {
    aliasEdgeMap.set(row.alias_id, row.target_share_id);
  }

  const matched: string[] = [];
  for (const aliasId of aliasEdgeMap.keys()) {
    if (activeSet.has(aliasId)) {
      continue;
    }
    const visited = new Set<string>([aliasId]);
    let cursor: string | undefined = aliasEdgeMap.get(aliasId);
    for (let hop = 0; hop < MAX_ALIAS_HOPS && cursor; hop++) {
      if (visited.has(cursor)) {
        break;
      }
      visited.add(cursor);
      if (cursor === targetShareId) {
        matched.push(aliasId);
        break;
      }
      if (activeSet.has(cursor)) {
        break;
      }
      cursor = aliasEdgeMap.get(cursor);
    }
  }

  return matched;
}

export async function renameShareId(
  db: D1Database,
  params: {
    oldShareId: string;
    newShareId: string;
    keepOldAlias: boolean;
  },
): Promise<{
  oldShareId: string;
  shareId: string;
  aliasCreated: boolean;
  updatedAt: string;
}> {
  if (params.oldShareId === params.newShareId) {
    throw new ShareStorageError("New shareId must differ from current shareId", 400);
  }

  const oldShare = await getActiveShare(db, params.oldShareId);
  if (!oldShare) {
    throw new ShareStorageError("Share not found", 404);
  }

  const conflict = await getShareAnyState(db, params.newShareId);
  if (conflict && conflict.active === 1) {
    throw new ShareStorageError("Target shareId is already in use", 409);
  }

  const now = new Date().toISOString();
  const statements: D1PreparedStatement[] = [
    // Defensively purge any inactive remnants under newShareId
    db.prepare(`DELETE FROM share_chunks WHERE share_id = ?1`).bind(params.newShareId),
    db.prepare(`DELETE FROM share_assets WHERE share_id = ?1`).bind(params.newShareId),
    db.prepare(`DELETE FROM shares WHERE share_id = ?1 AND active = 0`).bind(params.newShareId),
    // Migrate shares, share_assets, and share_chunks to newShareId (preserving password_hash)
    db
      .prepare(`UPDATE shares SET share_id = ?1, updated_at = ?2 WHERE share_id = ?3`)
      .bind(params.newShareId, now, params.oldShareId),
    db
      .prepare(`UPDATE share_assets SET share_id = ?1 WHERE share_id = ?2`)
      .bind(params.newShareId, params.oldShareId),
    db
      .prepare(`UPDATE share_chunks SET share_id = ?1 WHERE share_id = ?2`)
      .bind(params.newShareId, params.oldShareId),
    // Remove reverse alias `alias_id = newShareId` to prevent loops
    db.prepare(`DELETE FROM share_aliases WHERE alias_id = ?1`).bind(params.newShareId),
    // Re-point any historical aliases targeting oldShareId directly to newShareId
    db
      .prepare(`UPDATE share_aliases SET target_share_id = ?1 WHERE target_share_id = ?2`)
      .bind(params.newShareId, params.oldShareId),
    db.prepare(`DELETE FROM share_aliases WHERE alias_id = target_share_id`),
  ];

  if (params.keepOldAlias) {
    statements.push(
      db
        .prepare(
          `INSERT OR REPLACE INTO share_aliases (alias_id, target_share_id, created_at)
           VALUES (?1, ?2, ?3)`,
        )
        .bind(params.oldShareId, params.newShareId, now),
    );
  } else {
    statements.push(
      db.prepare(`DELETE FROM share_aliases WHERE alias_id = ?1`).bind(params.oldShareId),
    );
  }

  await db.batch(statements);

  return {
    oldShareId: params.oldShareId,
    shareId: params.newShareId,
    aliasCreated: params.keepOldAlias,
    updatedAt: now,
  };
}

export async function upsertShareAlias(
  db: D1Database,
  params: {
    aliasId: string;
    targetShareId: string;
  },
): Promise<{ aliasId: string; targetShareId: string; createdAt: string }> {
  if (params.aliasId === params.targetShareId) {
    throw new ShareStorageError("aliasId and targetShareId cannot be identical", 400);
  }

  const activeConflict = await getActiveShare(db, params.aliasId);
  if (activeConflict) {
    throw new ShareStorageError("aliasId conflicts with an existing active share", 409);
  }

  const targetShare = await getActiveShare(db, params.targetShareId);
  if (!targetShare) {
    throw new ShareStorageError("Target share not found or inactive", 404);
  }

  // Cycle check: ensure following aliases from targetShareId never loops back to aliasId
  const seen = new Set<string>([params.aliasId]);
  let cursor: string | null = params.targetShareId;
  for (let i = 0; i < 16 && cursor; i++) {
    if (seen.has(cursor)) {
      throw new ShareStorageError("Alias would create a redirect cycle", 400);
    }
    seen.add(cursor);
    const nextRow: { target_share_id: string } | null = await db
      .prepare(`SELECT target_share_id FROM share_aliases WHERE alias_id = ?1`)
      .bind(cursor)
      .first<{ target_share_id: string }>();
    cursor = nextRow?.target_share_id ?? null;
  }

  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT OR REPLACE INTO share_aliases (alias_id, target_share_id, created_at)
       VALUES (?1, ?2, ?3)`,
    )
    .bind(params.aliasId, params.targetShareId, now)
    .run();

  return {
    aliasId: params.aliasId,
    targetShareId: params.targetShareId,
    createdAt: now,
  };
}

export async function deleteShareAlias(db: D1Database, aliasId: string): Promise<boolean> {
  const existing = await db
    .prepare(`SELECT alias_id FROM share_aliases WHERE alias_id = ?1`)
    .bind(aliasId)
    .first<{ alias_id: string }>();
  await db.prepare(`DELETE FROM share_aliases WHERE alias_id = ?1`).bind(aliasId).run();
  return existing !== null;
}

export async function getShareAsset(
  db: D1Database,
  shareId: string,
  assetPath: string,
): Promise<ShareAssetRecord | null> {
  const row = await db
    .prepare(
      `SELECT share_id, asset_path, content_type, etag, byte_size, chunk_count, active_version, updated_at
         FROM share_assets
        WHERE share_id = ?1 AND asset_path = ?2`,
    )
    .bind(shareId, assetPath)
    .first<ShareAssetRecord>();
  return row ?? null;
}

export async function listShareAssets(
  db: D1Database,
  shareId: string,
): Promise<Array<{ path: string; etag: string; byteSize: number; updatedAt: string }>> {
  const res = await db
    .prepare(
      `SELECT asset_path, etag, byte_size, updated_at
         FROM share_assets
        WHERE share_id = ?1
        ORDER BY asset_path ASC`,
    )
    .bind(shareId)
    .all<{ asset_path: string; etag: string; byte_size: number; updated_at: string }>();

  return (res.results ?? []).map((r) => ({
    path: r.asset_path,
    etag: r.etag,
    byteSize: Number(r.byte_size ?? 0),
    updatedAt: r.updated_at,
  }));
}

export async function readVersionChunksPage(
  db: D1Database,
  shareId: string,
  assetPath: string,
  version: number,
  startIndex: number,
  limit = D1_READ_CHUNK_PAGE_SIZE,
): Promise<Uint8Array[]> {
  const res = await db
    .prepare(
      `SELECT chunk_index, data
         FROM share_chunks
        WHERE share_id = ?1 AND asset_path = ?2 AND version = ?3 AND chunk_index >= ?4
        ORDER BY chunk_index ASC
        LIMIT ?5`,
    )
    .bind(shareId, assetPath, version, startIndex, limit)
    .all<{ chunk_index: number; data: unknown }>();

  return (res.results ?? []).map((row) => toUint8Array(row.data));
}

export function createVersionChunksStream(
  db: D1Database,
  shareId: string,
  assetPath: string,
  version: number,
  chunkCount: number,
): ReadableStream<Uint8Array> {
  let nextIndex = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (nextIndex >= chunkCount) {
        controller.close();
        return;
      }
      const parts = await readVersionChunksPage(
        db,
        shareId,
        assetPath,
        version,
        nextIndex,
        D1_READ_CHUNK_PAGE_SIZE,
      );
      if (parts.length === 0) {
        controller.close();
        return;
      }
      for (const part of parts) {
        if (part.byteLength > 0) {
          controller.enqueue(part);
        }
      }
      nextIndex += parts.length;
      if (nextIndex >= chunkCount) {
        controller.close();
      }
    },
  });
}

export async function readVersionChunks(
  db: D1Database,
  shareId: string,
  assetPath: string,
  version: number,
  expectedByteSize: number,
): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let startIndex = 0;
  while (true) {
    const page = await readVersionChunksPage(
      db,
      shareId,
      assetPath,
      version,
      startIndex,
      D1_READ_CHUNK_PAGE_SIZE,
    );
    if (page.length === 0) {
      break;
    }
    parts.push(...page);
    startIndex += page.length;
    if (page.length < D1_READ_CHUNK_PAGE_SIZE) {
      break;
    }
  }

  if (parts.length === 0) {
    return new Uint8Array(0);
  }
  const totalBytes = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(Math.max(totalBytes, expectedByteSize > 0 ? totalBytes : 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return offset === out.byteLength ? out : out.subarray(0, offset);
}

export async function allocateNextVersion(
  db: D1Database,
  shareId: string,
  assetPath: string,
): Promise<number> {
  let activeVer: number;
  if (assetPath === "") {
    const existing = await getShareAnyState(db, shareId);
    activeVer = existing ? Number(existing.active_version ?? 0) : 0;
  } else {
    const existing = await getShareAsset(db, shareId, assetPath);
    activeVer = existing ? Number(existing.active_version ?? 0) : 0;
  }

  const maxChunkRow = await db
    .prepare(
      `SELECT MAX(version) AS max_ver
         FROM share_chunks
        WHERE share_id = ?1 AND asset_path = ?2`,
    )
    .bind(shareId, assetPath)
    .first<{ max_ver: number | null }>();

  const maxChunkVer = Number(maxChunkRow?.max_ver ?? 0);
  return Math.max(activeVer, maxChunkVer) + 1;
}

async function writeChunksInBatches(
  db: D1Database,
  shareId: string,
  assetPath: string,
  version: number,
  chunks: Uint8Array[],
): Promise<void> {
  for (let i = 0; i < chunks.length; i += D1_WRITE_BATCH_LIMIT) {
    const slice = chunks.slice(i, i + D1_WRITE_BATCH_LIMIT);
    const statements = slice.map((chunk, idx) =>
      db
        .prepare(
          `INSERT OR REPLACE INTO share_chunks (share_id, asset_path, version, chunk_index, data)
           VALUES (?1, ?2, ?3, ?4, ?5)`,
        )
        .bind(shareId, assetPath, version, i + idx, chunk),
    );
    await db.batch(statements);
  }
}

export async function putMainHtmlDirect(
  db: D1Database,
  params: {
    shareId: string;
    bytes: Uint8Array;
    title?: string;
    contentType?: string;
    passwordAction: PasswordAction;
    passwordHashToSet?: string | null;
  },
): Promise<{
  etag: string;
  version: number;
  byteSize: number;
  chunkCount: number;
  hasPassword: boolean;
  updatedAt: string;
}> {
  const existing = await getShareAnyState(db, params.shareId);
  const newVersion = await allocateNextVersion(db, params.shareId, "");
  const etag = await sha256Hex(params.bytes);
  const chunks = splitIntoChunks(params.bytes);
  const now = new Date().toISOString();

  await writeChunksInBatches(db, params.shareId, "", newVersion, chunks);

  const resolvedTitle =
    params.title !== undefined ? params.title : (existing?.title ?? "");
  const resolvedContentType =
    params.contentType?.trim() || existing?.content_type || "text/html; charset=utf-8";

  let resolvedPasswordHash: string | null;
  if (params.passwordAction === "set") {
    resolvedPasswordHash = params.passwordHashToSet ?? null;
  } else if (params.passwordAction === "clear") {
    resolvedPasswordHash = null;
  } else {
    resolvedPasswordHash = existing?.password_hash ?? null;
  }

  const createdAt = existing?.created_at ?? now;

  await db.batch([
    db
      .prepare(
        `INSERT INTO shares (
           share_id, title, content_type, etag, byte_size, chunk_count,
           active_version, password_hash, active, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, ?9, ?10)
         ON CONFLICT(share_id) DO UPDATE SET
           title = excluded.title,
           content_type = excluded.content_type,
           etag = excluded.etag,
           byte_size = excluded.byte_size,
           chunk_count = excluded.chunk_count,
           active_version = excluded.active_version,
           password_hash = excluded.password_hash,
           active = 1,
           updated_at = excluded.updated_at`,
      )
      .bind(
        params.shareId,
        resolvedTitle,
        resolvedContentType,
        etag,
        params.bytes.byteLength,
        chunks.length,
        newVersion,
        resolvedPasswordHash,
        createdAt,
        now,
      ),
    db
      .prepare(
        `DELETE FROM share_chunks
          WHERE share_id = ?1 AND asset_path = '' AND version < ?2`,
      )
      .bind(params.shareId, newVersion),
    // Ensure an active share is never shadowed by a stale alias of the same ID
    db.prepare(`DELETE FROM share_aliases WHERE alias_id = ?1`).bind(params.shareId),
  ]);

  return {
    etag,
    version: newVersion,
    byteSize: params.bytes.byteLength,
    chunkCount: chunks.length,
    hasPassword: Boolean(resolvedPasswordHash),
    updatedAt: now,
  };
}

export async function putStaticAssetDirect(
  db: D1Database,
  params: {
    shareId: string;
    assetPath: string;
    bytes: Uint8Array;
    contentType: string;
  },
): Promise<{
  etag: string;
  version: number;
  byteSize: number;
  chunkCount: number;
  updatedAt: string;
}> {
  const newVersion = await allocateNextVersion(db, params.shareId, params.assetPath);
  const etag = await sha256Hex(params.bytes);
  const chunks = splitIntoChunks(params.bytes);
  const now = new Date().toISOString();

  await writeChunksInBatches(db, params.shareId, params.assetPath, newVersion, chunks);

  await db.batch([
    db
      .prepare(
        `INSERT INTO share_assets (
           share_id, asset_path, content_type, etag, byte_size, chunk_count, active_version, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(share_id, asset_path) DO UPDATE SET
           content_type = excluded.content_type,
           etag = excluded.etag,
           byte_size = excluded.byte_size,
           chunk_count = excluded.chunk_count,
           active_version = excluded.active_version,
           updated_at = excluded.updated_at`,
      )
      .bind(
        params.shareId,
        params.assetPath,
        params.contentType,
        etag,
        params.bytes.byteLength,
        chunks.length,
        newVersion,
        now,
      ),
    db
      .prepare(
        `DELETE FROM share_chunks
          WHERE share_id = ?1 AND asset_path = ?2 AND version < ?3`,
      )
      .bind(params.shareId, params.assetPath, newVersion),
  ]);

  return {
    etag,
    version: newVersion,
    byteSize: params.bytes.byteLength,
    chunkCount: chunks.length,
    updatedAt: now,
  };
}

export async function writeSingleUploadChunk(
  db: D1Database,
  params: {
    shareId: string;
    assetPath: string;
    version: number;
    chunkIndex: number;
    bytes: Uint8Array;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT OR REPLACE INTO share_chunks (share_id, asset_path, version, chunk_index, data)
       VALUES (?1, ?2, ?3, ?4, ?5)`,
    )
    .bind(params.shareId, params.assetPath, params.version, params.chunkIndex, params.bytes)
    .run();
}

export async function commitChunkedUpload(
  db: D1Database,
  params: {
    shareId: string;
    assetPath: string;
    version: number;
    chunkCount: number;
    byteSize: number;
    etag: string;
    title?: string;
    contentType: string;
    passwordAction?: PasswordAction;
    passwordHashToSet?: string | null;
  },
): Promise<{
  etag: string;
  version: number;
  byteSize: number;
  chunkCount: number;
  hasPassword: boolean;
  updatedAt: string;
}> {
  const stats = await db
    .prepare(
      `SELECT COUNT(*) AS cnt,
              MIN(chunk_index) AS min_idx,
              MAX(chunk_index) AS max_idx,
              COALESCE(SUM(LENGTH(data)), 0) AS total_bytes
         FROM share_chunks
        WHERE share_id = ?1 AND asset_path = ?2 AND version = ?3`,
    )
    .bind(params.shareId, params.assetPath, params.version)
    .first<{
      cnt: number;
      min_idx: number | null;
      max_idx: number | null;
      total_bytes: number;
    }>();

  const actualCount = Number(stats?.cnt ?? 0);
  const actualBytes = Number(stats?.total_bytes ?? 0);
  if (actualCount !== params.chunkCount) {
    throw new Error(
      `Chunk count mismatch: expected ${params.chunkCount}, found ${actualCount}`,
    );
  }
  if (params.chunkCount > 0) {
    const minIdx = Number(stats?.min_idx ?? -1);
    const maxIdx = Number(stats?.max_idx ?? -1);
    if (minIdx !== 0 || maxIdx !== params.chunkCount - 1) {
      throw new Error("Chunk indices are not contiguous starting at 0");
    }
  }
  if (actualBytes !== params.byteSize) {
    throw new Error(`Byte size mismatch: expected ${params.byteSize}, found ${actualBytes}`);
  }

  const fullBytes = await readVersionChunks(
    db,
    params.shareId,
    params.assetPath,
    params.version,
    params.byteSize,
  );
  const computedEtag = await sha256Hex(fullBytes);
  if (params.etag && params.etag.toLowerCase() !== computedEtag.toLowerCase()) {
    throw new Error("ETag SHA-256 mismatch against uploaded chunks");
  }

  const now = new Date().toISOString();

  if (params.assetPath === "") {
    const existing = await getShareAnyState(db, params.shareId);
    const resolvedTitle =
      params.title !== undefined ? params.title : (existing?.title ?? "");
    const passwordAction = params.passwordAction ?? "keep";
    let resolvedPasswordHash: string | null;
    if (passwordAction === "set") {
      resolvedPasswordHash = params.passwordHashToSet ?? null;
    } else if (passwordAction === "clear") {
      resolvedPasswordHash = null;
    } else {
      resolvedPasswordHash = existing?.password_hash ?? null;
    }
    const createdAt = existing?.created_at ?? now;

    await db.batch([
      db
        .prepare(
          `INSERT INTO shares (
             share_id, title, content_type, etag, byte_size, chunk_count,
             active_version, password_hash, active, created_at, updated_at
           ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, ?9, ?10)
           ON CONFLICT(share_id) DO UPDATE SET
             title = excluded.title,
             content_type = excluded.content_type,
             etag = excluded.etag,
             byte_size = excluded.byte_size,
             chunk_count = excluded.chunk_count,
             active_version = excluded.active_version,
             password_hash = excluded.password_hash,
             active = 1,
             updated_at = excluded.updated_at`,
        )
        .bind(
          params.shareId,
          resolvedTitle,
          params.contentType,
          computedEtag,
          params.byteSize,
          params.chunkCount,
          params.version,
          resolvedPasswordHash,
          createdAt,
          now,
        ),
      db
        .prepare(
          `DELETE FROM share_chunks
            WHERE share_id = ?1 AND asset_path = '' AND version < ?2`,
        )
        .bind(params.shareId, params.version),
      db.prepare(`DELETE FROM share_aliases WHERE alias_id = ?1`).bind(params.shareId),
    ]);

    return {
      etag: computedEtag,
      version: params.version,
      byteSize: params.byteSize,
      chunkCount: params.chunkCount,
      hasPassword: Boolean(resolvedPasswordHash),
      updatedAt: now,
    };
  }

  const parent = await getShareAnyState(db, params.shareId);
  await db.batch([
    db
      .prepare(
        `INSERT INTO share_assets (
           share_id, asset_path, content_type, etag, byte_size, chunk_count, active_version, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(share_id, asset_path) DO UPDATE SET
           content_type = excluded.content_type,
           etag = excluded.etag,
           byte_size = excluded.byte_size,
           chunk_count = excluded.chunk_count,
           active_version = excluded.active_version,
           updated_at = excluded.updated_at`,
      )
      .bind(
        params.shareId,
        params.assetPath,
        params.contentType,
        computedEtag,
        params.byteSize,
        params.chunkCount,
        params.version,
        now,
      ),
    db
      .prepare(
        `DELETE FROM share_chunks
          WHERE share_id = ?1 AND asset_path = ?2 AND version < ?3`,
      )
      .bind(params.shareId, params.assetPath, params.version),
  ]);

  return {
    etag: computedEtag,
    version: params.version,
    byteSize: params.byteSize,
    chunkCount: params.chunkCount,
    hasPassword: Boolean(parent?.password_hash),
    updatedAt: now,
  };
}

export async function deleteStaticAsset(
  db: D1Database,
  shareId: string,
  assetPath: string,
): Promise<boolean> {
  const existing = await getShareAsset(db, shareId, assetPath);
  await db.batch([
    db
      .prepare(`DELETE FROM share_assets WHERE share_id = ?1 AND asset_path = ?2`)
      .bind(shareId, assetPath),
    db
      .prepare(`DELETE FROM share_chunks WHERE share_id = ?1 AND asset_path = ?2`)
      .bind(shareId, assetPath),
  ]);
  return existing !== null;
}

export async function updateShareMetadata(
  db: D1Database,
  params: {
    shareId: string;
    title?: string;
    updatePassword: boolean;
    passwordHash: string | null;
  },
): Promise<ShareRecord | null> {
  const existing = await getActiveShare(db, params.shareId);
  if (!existing) {
    return null;
  }
  const nextTitle = params.title !== undefined ? params.title : existing.title;
  const nextPasswordHash = params.updatePassword ? params.passwordHash : existing.password_hash;
  const now = new Date().toISOString();

  await db
    .prepare(
      `UPDATE shares
          SET title = ?1,
              password_hash = ?2,
              updated_at = ?3
        WHERE share_id = ?4 AND active = 1`,
    )
    .bind(nextTitle, nextPasswordHash, now, params.shareId)
    .run();

  return getActiveShare(db, params.shareId);
}

export async function revokeAndDeleteShare(db: D1Database, shareId: string): Promise<void> {
  await db.batch([
    db.prepare(`DELETE FROM share_chunks WHERE share_id = ?1`).bind(shareId),
    db.prepare(`DELETE FROM share_assets WHERE share_id = ?1`).bind(shareId),
    db.prepare(`DELETE FROM shares WHERE share_id = ?1`).bind(shareId),
    db
      .prepare(`DELETE FROM share_aliases WHERE target_share_id = ?1 OR alias_id = ?1`)
      .bind(shareId),
  ]);
}
