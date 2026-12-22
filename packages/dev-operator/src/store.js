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
  `);
  return db;
}
