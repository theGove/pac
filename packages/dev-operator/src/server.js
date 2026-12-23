#!/usr/bin/env node
// Environment: PORT, DATA_DIR, PUBLIC_URL, COURSE_MODE_ORIGIN, OPERATOR_ID, CLIENT_MANIFEST_URL, BUNDLES_DIR, CHECKS_FILE,
// and for vendor assessments: REGISTRY_FILE (the steward's signed list), STEWARD_KEY (its public key, base64url) or STEWARD_KEY_FILE,
// ASSESSMENTS_FILE (the vendor assessments this operator offers); PROFILE_EXPIRY_DAYS (default 180);
// REGISTRY_LOG_DIR (a mirror of the steward's tlog-tiles log, served at /registry/log/).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fromB64u, newSigningKey, toB64u } from '@pacport/core';
import { openRegistry } from '@pacport/registry';
import { statSync } from 'node:fs';
import { createOperator } from './app.js';
import { serve } from './http.js';
import { openStore } from './store.js';

const env = process.env;
if (!env.STEWARD_KEY && env.STEWARD_KEY_FILE && existsSync(env.STEWARD_KEY_FILE)) env.STEWARD_KEY = readFileSync(env.STEWARD_KEY_FILE, 'utf8').trim();
const dataDir = env.DATA_DIR ?? './data';
mkdirSync(dataDir, { recursive: true });
// OPERATOR_KEY_FILE: a key made elsewhere (the split deployment's build host registers and rotates it).
const keyFile = env.OPERATOR_KEY_FILE ?? join(dataDir, 'operator-key.json');
if (!env.OPERATOR_KEY_FILE && !existsSync(keyFile)) {
  const k = newSigningKey();
  writeFileSync(keyFile, JSON.stringify({ secret: toB64u(k.secret), public: toB64u(k.pub) }), { mode: 0o600 });
}
const authSecret = fromB64u(JSON.parse(readFileSync(keyFile, 'utf8')).secret);
// The registry list is re-read when the file changes, and only a list that verifies is used.
let reg = { mtime: 0, doc: null, view: null };
async function registry() {
  if (!env.REGISTRY_FILE || !env.STEWARD_KEY || !existsSync(env.REGISTRY_FILE)) return null;
  const mtime = statSync(env.REGISTRY_FILE).mtimeMs;
  if (mtime !== reg.mtime) {
    const doc = JSON.parse(readFileSync(env.REGISTRY_FILE, 'utf8'));
    try {
      reg = { mtime, doc, view: await openRegistry(doc, fromB64u(env.STEWARD_KEY), { notBefore: reg.view?.issued }) };
    } catch (e) { console.error('registry rejected:', e.code ?? e.message); reg.mtime = mtime; }
  }
  return reg.view;
}
await registry();

const handler = await createOperator({
  db: openStore(join(dataDir, 'operator.sqlite')),
  operatorId: env.OPERATOR_ID ?? 'dev-operator',
  name: 'PacPort development operator',
  publicUrl: env.PUBLIC_URL ?? 'http://localhost:8788',
  courseModeOrigin: env.COURSE_MODE_ORIGIN ?? 'http://localhost:8080',
  clientManifestUrl: env.CLIENT_MANIFEST_URL,
  authSecret,
  bundlesDir: env.BUNDLES_DIR ?? new URL('../../../examples/bundles', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'),
  checks: JSON.parse(readFileSync(env.CHECKS_FILE ?? new URL('../data/checks.json', import.meta.url), 'utf8')),
  assessments: JSON.parse(readFileSync(env.ASSESSMENTS_FILE ?? new URL('../data/assessments.json', import.meta.url), 'utf8')),
  registry,
  registryDoc: () => reg.view && reg.doc,
  profileExpiryDays: env.PROFILE_EXPIRY_DAYS ? Number(env.PROFILE_EXPIRY_DAYS) : undefined,
  registryLogDir: env.REGISTRY_LOG_DIR,
});
console.log(`expired profiles: ${handler.expireProfiles()}`);
setInterval(() => handler.expireProfiles(), 6 * 3600_000).unref();
const port = Number(env.PORT ?? 8788);
await serve(handler, port);
console.log(`dev operator listening on ${port}`);
