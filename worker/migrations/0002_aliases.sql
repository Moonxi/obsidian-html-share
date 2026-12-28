-- MoonXi HTML Share: Alias table for custom slugs & permanent 302 redirects

CREATE TABLE IF NOT EXISTS share_aliases (
  alias_id TEXT PRIMARY KEY,
  target_share_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_share_aliases_target
  ON share_aliases(target_share_id);
