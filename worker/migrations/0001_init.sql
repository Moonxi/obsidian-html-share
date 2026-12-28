-- MoonXi HTML Share: D1 strong-consistency chunked storage schema

CREATE TABLE IF NOT EXISTS shares (
  share_id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  content_type TEXT NOT NULL DEFAULT 'text/html; charset=utf-8',
  etag TEXT NOT NULL,
  byte_size INTEGER NOT NULL DEFAULT 0,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  active_version INTEGER NOT NULL DEFAULT 1,
  password_hash TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS share_assets (
  share_id TEXT NOT NULL,
  asset_path TEXT NOT NULL,
  content_type TEXT NOT NULL,
  etag TEXT NOT NULL,
  byte_size INTEGER NOT NULL DEFAULT 0,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  active_version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (share_id, asset_path)
);

CREATE TABLE IF NOT EXISTS share_chunks (
  share_id TEXT NOT NULL,
  asset_path TEXT NOT NULL,
  version INTEGER NOT NULL,
  chunk_index INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (share_id, asset_path, version, chunk_index)
);

CREATE INDEX IF NOT EXISTS idx_shares_active ON shares (share_id, active);
CREATE INDEX IF NOT EXISTS idx_assets_share ON share_assets (share_id);
CREATE INDEX IF NOT EXISTS idx_chunks_lookup ON share_chunks (share_id, asset_path, version);
