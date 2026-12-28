import { getAssetMimeType } from "./assets";
import { computeSha256Hex } from "./htmlHelpers";
import { t } from "./i18n";
import type {
  HttpTransport,
  RemoteShareStatus,
  RemoteShareSummary,
  RenameShareIdResult,
  ShareProvider,
  SyncShareInput,
  SyncShareResult,
  TransportRequest,
  TransportResponse,
  UpdateShareMetaResult,
  UpsertShareAliasResult,
} from "./types";

export { computeSha256Hex } from "./htmlHelpers";

export const DEFAULT_DIRECT_UPLOAD_LIMIT = 2 * 1024 * 1024; // 2 MB
export const DEFAULT_CHUNK_SIZE = 512 * 1024; // 512 KB

function toExactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function encodeAssetUrlSegments(relPath: string): string {
  return relPath
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

function areAssetHashesEqual(
  prev: Record<string, string>,
  next: Record<string, string>,
): boolean {
  const prevKeys = Object.keys(prev);
  const nextKeys = Object.keys(next);
  if (prevKeys.length !== nextKeys.length) {
    return false;
  }
  for (const key of nextKeys) {
    if (!Object.prototype.hasOwnProperty.call(prev, key) || prev[key] !== next[key]) {
      return false;
    }
  }
  return true;
}

/**
 * Fallback standard Fetch transport when no custom `options.transport` (such as Obsidian's
 * `requestUrl` wrapper or unit-test bridge transport) is injected.
 * Zero CommonJS dynamic obsidian imports or `node:*` imports so mobile & test runtimes load cleanly.
 */
export function createDefaultTransport(): HttpTransport {
  return async (req: TransportRequest): Promise<TransportResponse> => {
    let fetchBody: BodyInit | undefined;
    if (typeof req.body === "string") {
      fetchBody = req.body;
    } else if (req.body instanceof Uint8Array) {
      fetchBody = toExactArrayBuffer(req.body);
    } else if (req.body instanceof ArrayBuffer) {
      fetchBody = req.body;
    }

    const host = typeof window !== "undefined" ? window : self;
    const res = await host.fetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: fetchBody,
    });
    const text = await res.text();
    const headersObj: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      headersObj[k.toLowerCase()] = v;
    });
    return {
      status: res.status,
      headers: headersObj,
      text,
      json: <T = unknown>() => JSON.parse(text || "{}") as T,
    };
  };
}

export interface CloudflareWorkerProviderOptions {
  getEndpointUrl: () => string;
  getApiToken: () => string;
  transport?: HttpTransport;
  directUploadLimitBytes?: number;
  chunkSizeBytes?: number;
}

export class CloudflareWorkerProvider implements ShareProvider {
  private readonly getEndpointUrl: () => string;
  private readonly getApiToken: () => string;
  private readonly transport: HttpTransport;
  private readonly directUploadLimitBytes: number;
  private readonly chunkSizeBytes: number;

  constructor(options: CloudflareWorkerProviderOptions) {
    this.getEndpointUrl = options.getEndpointUrl;
    this.getApiToken = options.getApiToken;
    this.transport = options.transport ?? createDefaultTransport();
    this.directUploadLimitBytes =
      options.directUploadLimitBytes ?? DEFAULT_DIRECT_UPLOAD_LIMIT;
    this.chunkSizeBytes = options.chunkSizeBytes ?? DEFAULT_CHUNK_SIZE;
  }

  private getBaseUrl(): string {
    const raw = this.getEndpointUrl().trim().replace(/\/+$/, "");
    if (!raw) {
      throw new Error(t().providerEndpointMissing);
    }
    return raw;
  }

  private buildAuthHeaders(extra?: Record<string, string>): Record<string, string> {
    const token = this.getApiToken().trim();
    if (!token) {
      throw new Error(t().providerTokenMissing);
    }
    return {
      Authorization: `Bearer ${token}`,
      ...extra,
    };
  }

  public buildPublicUrl(shareId: string): string {
    return `${this.getBaseUrl()}/s/${encodeURIComponent(shareId)}/`;
  }

  public async syncShare(input: SyncShareInput): Promise<SyncShareResult> {
    const baseUrl = this.getBaseUrl();
    let publicUrl = this.buildPublicUrl(input.shareId);

    const htmlHash = await computeSha256Hex(input.htmlBytes);
    const nextAssetHashes: Record<string, string> = {};
    for (const asset of input.assets) {
      nextAssetHashes[asset.relativePath] = await computeSha256Hex(asset.bytes);
    }

    // SYNC-03: End-to-end SHA-256 content + asset set short-circuit deduplication (zero network calls)
    const isKeepPassword = !input.passwordAction || input.passwordAction === "keep";
    if (
      Boolean(input.previousEtag) &&
      input.previousEtag === htmlHash &&
      isKeepPassword &&
      areAssetHashesEqual(input.previousAssetHashes, nextAssetHashes)
    ) {
      return {
        shareId: input.shareId,
        url: publicUrl,
        etag: htmlHash,
        version: 0,
        byteSize: input.htmlBytes.byteLength,
        hasPassword: false,
        updatedAt: new Date().toISOString(),
        assetHashes: nextAssetHashes,
        skipped: true,
      };
    }

    // 1. Incrementally upload new or modified static assets
    for (const asset of input.assets) {
      const hash = nextAssetHashes[asset.relativePath]!;
      if (input.previousAssetHashes[asset.relativePath] === hash) {
        continue;
      }

      const contentType = asset.contentType ?? getAssetMimeType(asset.relativePath);
      if (asset.bytes.byteLength <= this.directUploadLimitBytes) {
        const encodedPath = encodeAssetUrlSegments(asset.relativePath);
        const resp = await this.transport({
          url: `${baseUrl}/_api/shares/${encodeURIComponent(input.shareId)}/assets/${encodedPath}`,
          method: "PUT",
          headers: this.buildAuthHeaders({
            "Content-Type": contentType,
            "X-Share-Content-Type": encodeURIComponent(contentType),
          }),
          body: asset.bytes,
        });
        this.assertOk(resp, t().providerUploadAssetFailed(asset.relativePath));
      } else {
        await this.uploadViaChunks({
          baseUrl,
          shareId: input.shareId,
          assetPath: asset.relativePath,
          bytes: asset.bytes,
          precomputedEtag: hash,
          contentType,
        });
      }
    }

    // 2. Upload main HTML document (direct PUT <= 2MB, chunked init->chunk->commit > 2MB)
    let mainEtag: string;
    let mainVersion: number;
    let hasPassword: boolean;
    let updatedAt: string;

    if (input.htmlBytes.byteLength <= this.directUploadLimitBytes) {
      const headers: Record<string, string> = {
        "Content-Type": "text/html; charset=utf-8",
        "X-Share-Title": encodeURIComponent(input.title),
        "X-Share-Content-Type": encodeURIComponent("text/html; charset=utf-8"),
      };
      if (input.passwordAction) {
        headers["X-Share-Password-Action"] = input.passwordAction;
      }
      if (input.passwordAction === "set" && input.password) {
        headers["X-Share-Password"] = encodeURIComponent(input.password);
      }

      const resp = await this.transport({
        url: `${baseUrl}/_api/shares/${encodeURIComponent(input.shareId)}`,
        method: "PUT",
        headers: this.buildAuthHeaders(headers),
        body: input.htmlBytes,
      });
      this.assertOk(resp, t().providerSyncHtmlFailed);
      const data = resp.json<{
        ok: boolean;
        url?: string;
        etag: string;
        version: number;
        hasPassword: boolean;
        updatedAt: string;
      }>();
      mainEtag = data.etag;
      mainVersion = data.version;
      hasPassword = data.hasPassword;
      updatedAt = data.updatedAt;
      if (data.url) {
        publicUrl = data.url;
      }
    } else {
      const committed = await this.uploadViaChunks({
        baseUrl,
        shareId: input.shareId,
        assetPath: "",
        bytes: input.htmlBytes,
        precomputedEtag: htmlHash,
        title: input.title,
        contentType: "text/html; charset=utf-8",
        passwordAction: input.passwordAction,
        password: input.password,
      });
      mainEtag = committed.etag;
      mainVersion = committed.version;
      hasPassword = committed.hasPassword;
      updatedAt = committed.updatedAt;
      if (committed.url) {
        publicUrl = committed.url;
      }
    }

    // 3. Remove obsolete static assets that are no longer referenced
    for (const oldRelPath of Object.keys(input.previousAssetHashes)) {
      if (!Object.prototype.hasOwnProperty.call(nextAssetHashes, oldRelPath)) {
        const encodedPath = encodeAssetUrlSegments(oldRelPath);
        const delResp = await this.transport({
          url: `${baseUrl}/_api/shares/${encodeURIComponent(input.shareId)}/assets/${encodedPath}`,
          method: "DELETE",
          headers: this.buildAuthHeaders(),
        });
        this.assertOk(delResp, t().providerDeleteAssetFailed(oldRelPath));
      }
    }

    return {
      shareId: input.shareId,
      url: publicUrl,
      etag: mainEtag,
      version: mainVersion,
      byteSize: input.htmlBytes.byteLength,
      hasPassword,
      updatedAt,
      assetHashes: nextAssetHashes,
    };
  }

  private async uploadViaChunks(params: {
    baseUrl: string;
    shareId: string;
    assetPath: string;
    bytes: Uint8Array;
    precomputedEtag?: string;
    title?: string;
    contentType: string;
    passwordAction?: "keep" | "set" | "clear";
    password?: string;
  }): Promise<{
    url?: string;
    etag: string;
    version: number;
    hasPassword: boolean;
    updatedAt: string;
  }> {
    const initResp = await this.transport({
      url: `${params.baseUrl}/_api/shares/${encodeURIComponent(params.shareId)}/upload/init`,
      method: "POST",
      headers: this.buildAuthHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        assetPath: params.assetPath || undefined,
        title: params.title,
        contentType: params.contentType,
      }),
    });
    this.assertOk(initResp, t().providerChunkInitFailed);
    const initData = initResp.json<{ version: number; chunkSize?: number }>();
    const version = initData.version;
    const effectiveChunkSize = Math.min(
      this.chunkSizeBytes,
      initData.chunkSize && initData.chunkSize > 0 ? initData.chunkSize : this.chunkSizeBytes,
    );

    let chunkCount = 0;
    for (let offset = 0; offset < params.bytes.byteLength; offset += effectiveChunkSize) {
      const slice = params.bytes.subarray(
        offset,
        Math.min(offset + effectiveChunkSize, params.bytes.byteLength),
      );
      const query = new URLSearchParams({
        version: String(version),
        index: String(chunkCount),
      });
      if (params.assetPath) {
        query.set("asset", params.assetPath);
      }

      const chunkResp = await this.transport({
        url: `${params.baseUrl}/_api/shares/${encodeURIComponent(params.shareId)}/upload/chunk?${query.toString()}`,
        method: "PUT",
        headers: this.buildAuthHeaders({ "Content-Type": "application/octet-stream" }),
        body: slice,
      });
      this.assertOk(chunkResp, t().providerChunkUploadFailed(chunkCount));
      chunkCount++;
    }

    const etag = params.precomputedEtag ?? (await computeSha256Hex(params.bytes));
    const commitResp = await this.transport({
      url: `${params.baseUrl}/_api/shares/${encodeURIComponent(params.shareId)}/upload/commit`,
      method: "POST",
      headers: this.buildAuthHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        version,
        chunkCount,
        byteSize: params.bytes.byteLength,
        etag,
        assetPath: params.assetPath || undefined,
        title: params.title,
        contentType: params.contentType,
        passwordAction: params.passwordAction,
        password: params.password,
      }),
    });
    this.assertOk(commitResp, t().providerChunkCommitFailed);
    return commitResp.json<{
      url?: string;
      etag: string;
      version: number;
      hasPassword: boolean;
      updatedAt: string;
    }>();
  }

  public async updatePassword(
    shareId: string,
    password: string | null,
    title?: string,
  ): Promise<UpdateShareMetaResult> {
    const baseUrl = this.getBaseUrl();
    const payload: Record<string, unknown> = { password };
    if (title !== undefined) {
      payload.title = title;
    }
    const resp = await this.transport({
      url: `${baseUrl}/_api/shares/${encodeURIComponent(shareId)}/meta`,
      method: "PATCH",
      headers: this.buildAuthHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(payload),
    });
    this.assertOk(resp, t().providerUpdatePasswordFailed);
    return resp.json<UpdateShareMetaResult>();
  }

  public async renameShareId(
    oldShareId: string,
    newShareId: string,
    keepOldAlias = true,
  ): Promise<RenameShareIdResult> {
    const baseUrl = this.getBaseUrl();
    const resp = await this.transport({
      url: `${baseUrl}/_api/shares/${encodeURIComponent(oldShareId)}/rename-id`,
      method: "POST",
      headers: this.buildAuthHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        newShareId,
        keepOldAlias,
      }),
    });
    this.assertOk(resp, t().providerRenameSlugFailed);
    return resp.json<RenameShareIdResult>();
  }

  public async upsertAlias(
    aliasId: string,
    targetShareId: string,
  ): Promise<UpsertShareAliasResult> {
    const baseUrl = this.getBaseUrl();
    const resp = await this.transport({
      url: `${baseUrl}/_api/aliases/${encodeURIComponent(aliasId)}`,
      method: "PUT",
      headers: this.buildAuthHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ targetShareId }),
    });
    this.assertOk(resp, t().providerUpsertAliasFailed);
    return resp.json<UpsertShareAliasResult>();
  }

  public async deleteAlias(aliasId: string): Promise<void> {
    const baseUrl = this.getBaseUrl();
    const resp = await this.transport({
      url: `${baseUrl}/_api/aliases/${encodeURIComponent(aliasId)}`,
      method: "DELETE",
      headers: this.buildAuthHeaders(),
    });
    this.assertOk(resp, t().providerDeleteAliasFailed);
  }

  public async listShares(): Promise<RemoteShareSummary[]> {
    const baseUrl = this.getBaseUrl();
    const resp = await this.transport({
      url: `${baseUrl}/_api/shares`,
      method: "GET",
      headers: this.buildAuthHeaders(),
    });
    this.assertOk(resp, t().providerListSharesFailed);
    const parsed = resp.json<{
      shares?: Array<{
        shareId?: string;
        share_id?: string;
        title?: string;
        url?: string;
        etag?: string;
        byteSize?: number;
        byte_size?: number;
        hasPassword?: boolean;
        has_password?: boolean;
        updatedAt?: string;
        updated_at?: string;
        aliases?: string[];
      }>;
    }>();

    return (parsed.shares ?? [])
      .map((item) => ({
        shareId: item.shareId ?? item.share_id ?? "",
        title: item.title ?? "",
        url: item.url,
        etag: item.etag ?? "",
        byteSize: Number(item.byteSize ?? item.byte_size ?? 0),
        hasPassword: Boolean(item.hasPassword ?? item.has_password),
        updatedAt: item.updatedAt ?? item.updated_at ?? "",
        aliases: Array.isArray(item.aliases) ? [...item.aliases] : [],
      }))
      .filter((item) => item.shareId.length > 0);
  }

  public async unpublish(shareId: string): Promise<void> {
    const baseUrl = this.getBaseUrl();
    const resp = await this.transport({
      url: `${baseUrl}/_api/shares/${encodeURIComponent(shareId)}`,
      method: "DELETE",
      headers: this.buildAuthHeaders(),
    });
    this.assertOk(resp, t().providerUnpublishFailed);
  }

  public async getStatus(shareId: string): Promise<RemoteShareStatus> {
    const baseUrl = this.getBaseUrl();
    const resp = await this.transport({
      url: `${baseUrl}/_api/shares/${encodeURIComponent(shareId)}/status`,
      method: "GET",
      headers: this.buildAuthHeaders(),
    });
    this.assertOk(resp, t().providerGetStatusFailed);
    return resp.json<RemoteShareStatus>();
  }

  public async testConnection(): Promise<{ ok: boolean; message: string }> {
    const strings = t();
    try {
      const baseUrl = this.getBaseUrl();
      const health = await this.transport({
        url: `${baseUrl}/_health`,
        method: "GET",
      });
      if (health.status !== 200) {
        return { ok: false, message: strings.providerHealthFailed(health.status) };
      }
      const authProbe = await this.transport({
        url: `${baseUrl}/_api/shares/probe_auth_check/status`,
        method: "GET",
        headers: this.buildAuthHeaders(),
      });
      if (authProbe.status === 401) {
        return { ok: false, message: strings.providerAuthUnauthorized };
      }
      if (authProbe.status !== 200) {
        return { ok: false, message: strings.providerAuthProbeFailed(authProbe.status) };
      }
      return { ok: true, message: strings.providerConnectionOk };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : strings.providerNetworkFailed,
      };
    }
  }

  private assertOk(resp: TransportResponse, context: string): void {
    if (resp.status >= 200 && resp.status < 300) {
      return;
    }
    let detail = `HTTP ${resp.status}`;
    try {
      const parsed = resp.json<{ error?: string }>();
      if (parsed?.error) {
        detail = `${detail}: ${parsed.error}`;
      }
    } catch {
      if (resp.text) {
        detail = `${detail}: ${resp.text.slice(0, 140)}`;
      }
    }
    throw new Error(`${context} (${detail})`);
  }
}
