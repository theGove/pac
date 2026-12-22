#!/usr/bin/env node
/**
 * Container / Node adapter. Environment:
 *   CONFIG_FILE     connector configuration JSON (see deploy/container/connector.example.json)
 *   DATA_DIR        SQLite database and generated keys (default ./data)
 *   CODE_KEY        32-byte base64url key that encrypts codes at rest (required in production; use a KMS)
 *   ADMIN_PASSWORD  enables /admin
 *   PORT            default 8787
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { exportJWK, generateKeyPair } from 'jose';
import { loadWordLists } from '@pacport/core/wordlists';
import { createConnector } from './app.js';
import { importCodeKey } from './codes.js';
import { serve } from './http.js';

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

const staticDir = new URL('../static/', import.meta.url);
const TYPES = { js: 'text/javascript', css: 'text/css' };
const staticFiles = Object.fromEntries(readdirSync(staticDir).map((f) => [f, { body: readFileSync(new URL(f, staticDir)), type: TYPES[f.split('.').pop()] ?? 'application/octet-stream' }]));

const connector = createConnector({
  config, db: new DatabaseSync(join(dataDir, 'connector.sqlite')), codeKey, toolKey,
  adminPassword: env.ADMIN_PASSWORD, wordLists: loadWordLists('v1'), staticFiles,
});
const port = Number(env.PORT ?? 8787);
await serve(connector.handle, port);
console.log(`connector listening on ${port}`);

const minutes = Number(config.feed_interval_minutes ?? 24 * 60);
setInterval(() => connector.syncAll().catch((e) => console.error('sync failed:', e.message)), minutes * 60_000).unref?.();
