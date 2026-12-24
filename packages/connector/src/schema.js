/** Tables (SQLite; the same SQL runs on D1). See docs: Storage. */
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS enrollments (
  id INTEGER PRIMARY KEY,
  platform_id TEXT NOT NULL, deployment_id TEXT NOT NULL, context_id TEXT NOT NULL, subject TEXT NOT NULL,
  operator_id TEXT NOT NULL,
  code_enc TEXT NOT NULL,           -- AES-GCM under CODE_KEY; AAD is the lookup ID
  lookup_id TEXT NOT NULL UNIQUE,   -- in clear so feed records can be matched
  issued TEXT NOT NULL,
  retired_on TEXT,                  -- set when the code is rotated; events from this date are ignored
  replaced_by INTEGER
);
CREATE INDEX IF NOT EXISTS enrollments_ctx ON enrollments(platform_id, context_id, subject);
CREATE TABLE IF NOT EXISTS placements (
  id INTEGER PRIMARY KEY,
  platform_id TEXT NOT NULL, deployment_id TEXT NOT NULL, context_id TEXT NOT NULL, resource_link_id TEXT NOT NULL,
  title TEXT, kind TEXT NOT NULL, book TEXT, edition TEXT, chapter INTEGER, vendor TEXT, assessment TEXT,
  created TEXT NOT NULL,
  UNIQUE (platform_id, resource_link_id)
);
CREATE TABLE IF NOT EXISTS line_items (
  placement_id INTEGER PRIMARY KEY, lineitem_url TEXT NOT NULL, score_maximum REAL NOT NULL DEFAULT 100
);
CREATE TABLE IF NOT EXISTS results (
  id INTEGER PRIMARY KEY,
  enrollment_id INTEGER NOT NULL, lookup_id TEXT NOT NULL, seq INTEGER NOT NULL,
  kind TEXT NOT NULL, type TEXT, payload TEXT NOT NULL, record_date TEXT NOT NULL, received TEXT NOT NULL,
  UNIQUE (lookup_id, seq)
);
CREATE TABLE IF NOT EXISTS grade_posts (
  placement_id INTEGER NOT NULL, subject TEXT NOT NULL, score REAL NOT NULL, posted TEXT NOT NULL,
  PRIMARY KEY (placement_id, subject)
);
CREATE TABLE IF NOT EXISTS feed_state (
  operator_id TEXT NOT NULL, prefix TEXT NOT NULL, since TEXT NOT NULL, PRIMARY KEY (operator_id, prefix)
);
CREATE TABLE IF NOT EXISTS operator_profiles (
  operator_id TEXT PRIMARY KEY, entry TEXT NOT NULL, fetched TEXT NOT NULL,
  client_manifest_sha256 TEXT, client_checked TEXT
);
CREATE TABLE IF NOT EXISTS registry_cache (
  id INTEGER PRIMARY KEY CHECK (id = 1), doc TEXT NOT NULL, issued TEXT NOT NULL, fetched TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY, at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT
);
CREATE TABLE IF NOT EXISTS lti_states (
  state TEXT PRIMARY KEY, nonce TEXT NOT NULL, platform_id TEXT NOT NULL, created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS lti_nonces ( nonce TEXT PRIMARY KEY, used INTEGER NOT NULL );
CREATE TABLE IF NOT EXISTS deep_link_sessions (
  id TEXT PRIMARY KEY, platform_id TEXT NOT NULL, deployment_id TEXT NOT NULL, context_id TEXT,
  return_url TEXT NOT NULL, data TEXT, accept_line_item INTEGER NOT NULL, created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS scorer_results ( signature TEXT PRIMARY KEY, received TEXT NOT NULL );
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, platform_id TEXT, context_id TEXT, subject TEXT, created INTEGER NOT NULL
);
`;

/**
 * Changes to tables that already exist, applied once each, in order, and recorded in schema_migrations.
 * Never edit or remove one that has shipped; add another.
 */
export const MIGRATIONS = [
  { id: '2026-12-22-placement-edition-checked', sql: 'ALTER TABLE placements ADD COLUMN edition_checked INTEGER NOT NULL DEFAULT 0' },
  { id: '2026-12-22-registry-checkpoint', sql: 'ALTER TABLE registry_cache ADD COLUMN checkpoint TEXT' },
];
