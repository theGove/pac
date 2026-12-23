import { DatabaseSync } from 'node:sqlite';

export function openStore(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS profiles (
      lookup_id TEXT PRIMARY KEY, sign_pub TEXT NOT NULL, enc_pub TEXT NOT NULL,
      created TEXT NOT NULL, last_active TEXT NOT NULL, record_count INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS records (
      lookup_id TEXT NOT NULL, seq INTEGER NOT NULL, kind TEXT NOT NULL, date TEXT NOT NULL,
      body TEXT NOT NULL, PRIMARY KEY (lookup_id, seq));
    CREATE INDEX IF NOT EXISTS records_date ON records(date);
    -- Return handles: the only place a vendor authorization is tied to a profile. Retired on use or expiry.
    CREATE TABLE IF NOT EXISTS handles (
      handle TEXT PRIMARY KEY, lookup_id TEXT NOT NULL, vendor_id TEXT NOT NULL, assessment_id TEXT NOT NULL, exp INTEGER NOT NULL,
      package TEXT, kind TEXT NOT NULL DEFAULT 'assessment');
    -- Aggregate counts for paying vendors; nothing per student.
    CREATE TABLE IF NOT EXISTS authorization_counts (vendor_id TEXT NOT NULL, month TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (vendor_id, month));
  `);
  // Stores made before scorers: add the handle's package and kind.
  const cols = db.prepare('PRAGMA table_info(handles)').all().map((c) => c.name);
  if (!cols.includes('package')) db.exec('ALTER TABLE handles ADD COLUMN package TEXT');
  if (!cols.includes('kind')) db.exec("ALTER TABLE handles ADD COLUMN kind TEXT NOT NULL DEFAULT 'assessment'");
  return db;
}
