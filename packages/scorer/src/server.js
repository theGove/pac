#!/usr/bin/env node
// PacPort scorer (Node). Environment: PORT, SCORER_ID, SCORER_KEY_FILE ({ secret } base64url; made if missing),
// CONNECTOR_URL (a university-hosted scorer's own connector, where its results go),
// PACKAGES_DIR (one subdirectory per scoring package), USAGE_TOKEN (optional, for GET /pac/v1/usage), and the
// registry as for the sample vendor: REGISTRY_LOG_URL with REGISTRY_ORIGIN, or REGISTRY_URL; STEWARD_KEY or
// STEWARD_KEY_FILE; REGISTRY_WITNESSES or REGISTRY_WITNESSES_FILE; REGISTRY_WITNESS_QUORUM.
// Packages are loaded at start and again every 10 minutes, so a newly registered one is picked up.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fromB64u, keyId, newSigningKey, toB64u } from '@pacport/core';
import { registryFromEnv } from '@pacport/registry/remote';
import { serve } from '../../dev-operator/src/http.js';
import { createScorerApp } from './app.js';
import { loadPackages } from './load.js';
import { createScorer } from './scorer.js';

const env = process.env;
if (!env.STEWARD_KEY && env.STEWARD_KEY_FILE && existsSync(env.STEWARD_KEY_FILE)) env.STEWARD_KEY = readFileSync(env.STEWARD_KEY_FILE, 'utf8').trim();
if (!env.REGISTRY_WITNESSES && env.REGISTRY_WITNESSES_FILE && existsSync(env.REGISTRY_WITNESSES_FILE)) env.REGISTRY_WITNESSES = readFileSync(env.REGISTRY_WITNESSES_FILE, 'utf8').trim();
const keyFile = env.SCORER_KEY_FILE ?? './scorer-key.json';
if (!existsSync(keyFile)) {
  const k = newSigningKey();
  writeFileSync(keyFile, JSON.stringify({ secret: toB64u(k.secret), public: toB64u(k.pub) }), { mode: 0o600 });
}
const secret = fromB64u(JSON.parse(readFileSync(keyFile, 'utf8')).secret);
const registry = registryFromEnv(env);
const packagesDir = env.PACKAGES_DIR ?? './packages';
const packages = new Map();

async function reload() {
  const reg = await registry();
  const today = new Date().toISOString().slice(0, 10);
  const vendorKey = (kid, vendorId) => {
    const v = reg.validAt(kid ?? '', today);
    return v.ok && v.entry.type === 'vendor_key' && v.entry.vendor_id === vendorId ? fromB64u(v.entry.public_key) : undefined;
  };
  const { packages: fresh, rejected } = await loadPackages(packagesDir, vendorKey);
  packages.clear();
  for (const [id, p] of fresh) packages.set(id, p);
  for (const r of rejected) console.error(`package ${r.dir} not loaded: ${r.reason}`);
  return fresh.size;
}

const scorer = await createScorer({ scorerId: env.SCORER_ID ?? 'pacport-test-scorer', secret, registry, packages, connectorUrl: env.CONNECTOR_URL });
console.log(`packages loaded: ${await reload()}`);
setInterval(() => reload().catch((e) => console.error('package reload failed:', e.code ?? e.message)), 600_000).unref();
const st = (f, type) => ({ body: readFileSync(new URL(`../static/${f}`, import.meta.url), 'utf8'), type });
const handler = createScorerApp({
  scorer, usageToken: env.USAGE_TOKEN,
  staticFiles: { 'frame.html': st('frame.html', 'text/html'), 'frame.js': st('frame.js', 'text/javascript'), 'frame.css': st('frame.css', 'text/css') },
});
const port = Number(env.PORT ?? 8790);
await serve(handler, port);
console.log(`scorer ${scorer.scorerId} listening on ${port}, key ${await keyId(fromB64u(JSON.parse(readFileSync(keyFile, 'utf8')).public))}`);
