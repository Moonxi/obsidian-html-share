export const VIEW_TYPE_HTML = "moonxi-html-view";

export interface HtmlShareSettings {
  endpointUrl: string;
  apiToken: string;
  autoSyncOnSave: boolean;
  embedShareIdInHtml: boolean;
  strictSandbox: boolean;
  /**
   * Retained optionally for backward compatibility with existing `data.json` files; not exposed in UI.
   */
  externalEditorCommand?: string;
  enableMicroSounds: boolean;
}

export const DEFAULT_SETTINGS: HtmlShareSettings = {
  endpointUrl: "",
  apiToken: "",
  autoSyncOnSave: true,
  embedShareIdInHtml: true,
  strictSandbox: false,
  enableMicroSounds: true,
};

export interface VaultFileInfo {
  path: string;
  mtime: number;
  size: number;
}

export interface VaultIO {
  exists(relPath: string): Promise<boolean>;
  readText(relPath: string): Promise<string>;
  readBinary(relPath: string): Promise<Uint8Array>;
  writeText(relPath: string, content: string): Promise<void>;
  listHtmlFiles(): Promise<VaultFileInfo[]>;
  statFile(relPath: string): Promise<VaultFileInfo | null>;
}

export interface ShareManifestEntry {
  shareId: string;
  path: string;
  lastKnownPath?: string;
  inode?: number;
  active: boolean;
  missingLocally?: boolean;
  missingSince?: string;
  aliases?: string[];
  hasPassword: boolean;
  title?: string;
  etag?: string;
  updatedAt: string;
  pendingSync: boolean;
  assetHashes: Record<string, string>;
}

export interface ShareManifestData {
  version: 1;
  shares: Record<string, ShareManifestEntry>;
}

export interface RemoteReconcileResult {
  updatedAliases: number;
  prunedGhosts: number;
  syncedMetadata: number;
}

export interface LocalAssetPayload {
  relativePath: string;
  bytes: Uint8Array;
  contentType?: string;
}

export interface SyncShareInput {
  shareId: string;
  title: string;
  htmlBytes: Uint8Array;
  assets: LocalAssetPayload[];
  previousEtag?: string;
  previousAssetHashes: Record<string, string>;
  passwordAction?: "keep" | "set" | "clear";
  password?: string;
}

export interface SyncShareResult {
  shareId: string;
  url: string;
  etag: string;
  version: number;
  byteSize: number;
  hasPassword: boolean;
  updatedAt: string;
  assetHashes: Record<string, string>;
  skipped?: boolean;
}

export interface RemoteShareStatus {
  shareId: string;
  active: boolean;
  etag: string | null;
  version: number;
  hasPassword: boolean;
  updatedAt: string | null;
  assets: Array<{ path: string; etag: string }>;
  aliases?: string[];
}

export interface RemoteShareSummary {
  shareId: string;
  title: string;
  url?: string;
  etag: string;
  byteSize: number;
  hasPassword: boolean;
  updatedAt: string;
  aliases: string[];
}

export interface RenameShareIdResult {
  oldShareId: string;
  shareId: string;
  url: string;
  aliasCreated: boolean;
  updatedAt?: string;
}

export interface UpsertShareAliasResult {
  aliasId: string;
  targetShareId: string;
  url: string;
}

export interface UpdateShareMetaResult {
  shareId: string;
  title: string;
  hasPassword: boolean;
  updatedAt: string;
}

export interface ShareProvider {
  buildPublicUrl(shareId: string): string;
  syncShare(input: SyncShareInput): Promise<SyncShareResult>;
  updatePassword(shareId: string, password: string | null, title?: string): Promise<UpdateShareMetaResult>;
  renameShareId(oldShareId: string, newShareId: string, keepOldAlias?: boolean): Promise<RenameShareIdResult>;
  upsertAlias(aliasId: string, targetShareId: string): Promise<UpsertShareAliasResult>;
  deleteAlias(aliasId: string): Promise<void>;
  listShares(): Promise<RemoteShareSummary[]>;
  unpublish(shareId: string): Promise<void>;
  getStatus(shareId: string): Promise<RemoteShareStatus>;
  testConnection(): Promise<{ ok: boolean; message: string }>;
}

export interface TransportRequest {
  url: string;
  method: "GET" | "HEAD" | "PUT" | "POST" | "PATCH" | "DELETE";
  headers?: Record<string, string>;
  body?: string | ArrayBuffer | Uint8Array;
}

export interface TransportResponse {
  status: number;
  headers: Record<string, string>;
  text: string;
  json: <T = unknown>() => T;
}

export type HttpTransport = (req: TransportRequest) => Promise<TransportResponse>;
