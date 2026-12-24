#!/usr/bin/env node
/**
 * Container / Node adapter. Environment:
 *   CONFIG_FILE     connector configuration JSON (see deploy/container/connector.example.json)
 *   DATA_DIR        SQLite database and generated keys (default ./data)
 *   DATABASE_URL    postgres://... to keep the connector's data in Postgres instead of SQLite
 *   CODE_KEY        32-byte base64url key that encrypts codes at rest (required in production; use a KMS)
 *   ADMIN_PASSWORD  enables /admin
 *   PORT            default 8787
 *   RERUN_PACKAGES_DIR  scoring packages the vendor licensed to the university for the re-run check (one
 *                   subdirectory each); scorer results for them are run again and compared
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { exportJWK, generateKeyPair } from 'jose';
import { loadWordLists } from '@pacport/core/wordlists';
import { createConnector } from './app.js';
import { importCodeKey } from './codes.js';
import { serve } from './http.js';
import { STATIC_FILES } from './static.js';
import { loadPackages } from '@pacport/scorer/load';
import { runIsolated } from '@pacport/scorer/runner';

const env = process.env;
const dataDir = env.DATA_DIR ?? './data';
mkdirSync(dataDir, { recursive: true });
const config = JSON.parse(readFileSync(env.CONFIG_FILE ?? join(dataDir, 'connector.json'), 'utf8'));

if (!env.CODE_KEY) { console.error('CODE_KEY is required (32 bytes, base64url).'); process.exit(1); }
const codeKey = await importCodeKey(env.CODE_KEY);

// The tool's LTI signing key: RS256, 2048 bits, kept in DATA_DIR.
const keyFile = join(dataDir, 'tool-key.json');
if (!existsSync(keyFile)) {
  const { privateKey, publicKey } = await generateKeyPair('RS256', { modulusLength: 2048, extractable: true });
  const kid = new Date().toISOString().slice(0, 10) + '-' + Math.random().toString(36).slice(2, 8);
  const privateJwk = { ...(await exportJWK(privateKey)), kid, alg: 'RS256', use: 'sig' };
  const publicJwk = { ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' };
  writeFileSync(keyFile, JSON.stringify({ privateJwk, publicJwk }), { mode: 0o600 });
}
const toolKey = JSON.parse(readFileSync(keyFile, 'utf8'));

async function openDb() {
  if (!env.DATABASE_URL) return new DatabaseSync(join(dataDir, 'connector.sqlite'));
  const { default: pg } = await import('pg');
  return new pg.Pool({ connectionString: env.DATABASE_URL, max: Number(env.DATABASE_POOL ?? 5) });
}

// Re-run check: packages are read (and their signatures checked) at most every 10 minutes.
let held = { at: 0, packages: new Map() };
async function rerun({ packageId, answers, vendorKey }) {
  if (Date.now() - held.at > 600_000) {
    const { packages, rejected } = await loadPackages(env.RERUN_PACKAGES_DIR, vendorKey);
    for (const r of rejected) console.error(`re-run package ${r.dir} not loaded: ${r.reason}`);
    held = { at: Date.now(), packages };
  }
  const pkg = held.packages.get(packageId);
  return pkg ? runIsolated(pkg.moduleBytes, { answers, items: pkg.items }, pkg.data, pkg.manifest.limits) : null;
}

const connector = await createConnector({
  config, db: await openDb(), codeKey, toolKey,
  adminPassword: env.ADMIN_PASSWORD, wordLists: loadWordLists('v1'), staticFiles: STATIC_FILES,
  rerun: env.RERUN_PACKAGES_DIR ? rerun : undefined,
});
const port = Number(env.PORT ?? 8787);
await serve(connector.handle, port);
console.log(`connector listening on ${port}`);

const minutes = Number(config.feed_interval_minutes ?? 24 * 60);
setInterval(() => connector.syncAll().catch((e) => console.error('sync failed:', e.message)), minutes * 60_000).unref?.();
