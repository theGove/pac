#!/usr/bin/env node
// Environment: PORT, VENDOR_ID, VENDOR_KEY_FILE ({ secret } base64url; made if missing), STEWARD_KEY
// (base64url) or STEWARD_KEY_FILE, ASSESSMENTS_FILE, and the registry: REGISTRY_LOG_URL with REGISTRY_ORIGIN
// (the tlog-tiles log, or a mirror of it), or REGISTRY_URL (the signed list). With the log, REGISTRY_WITNESSES
// (name=base64url,...) or REGISTRY_WITNESSES_FILE, and REGISTRY_WITNESS_QUORUM (default 2 with three or more witnesses, else 1), require cosignatures.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fromB64u, keyId, newSigningKey, toB64u } from '@pacport/core';
import { openRegistry } from '@pacport/registry';
import { openLog, parseWitnesses } from '@pacport/registry/log';
import { createVendor } from '@pacport/vendor-sdk';
import { serve } from '../../dev-operator/src/http.js';
import { createVendorApp } from './app.js';

const env = process.env;
if (!env.STEWARD_KEY && env.STEWARD_KEY_FILE && existsSync(env.STEWARD_KEY_FILE)) env.STEWARD_KEY = readFileSync(env.STEWARD_KEY_FILE, 'utf8').trim();
if (!env.REGISTRY_WITNESSES && env.REGISTRY_WITNESSES_FILE && existsSync(env.REGISTRY_WITNESSES_FILE)) env.REGISTRY_WITNESSES = readFileSync(env.REGISTRY_WITNESSES_FILE, 'utf8').trim();
const keyFile = env.VENDOR_KEY_FILE ?? './vendor-key.json';
if (!existsSync(keyFile)) {
  const k = newSigningKey();
  writeFileSync(keyFile, JSON.stringify({ secret: toB64u(k.secret), public: toB64u(k.pub) }), { mode: 0o600 });
}
const secret = fromB64u(JSON.parse(readFileSync(keyFile, 'utf8')).secret);
if (!(env.REGISTRY_URL || (env.REGISTRY_LOG_URL && env.REGISTRY_ORIGIN)) || !env.STEWARD_KEY) throw new Error('set REGISTRY_LOG_URL and REGISTRY_ORIGIN (or REGISTRY_URL), and STEWARD_KEY');

// The registry is refetched every 10 minutes; a list that fails to verify, or is older, is not used.
let current = null, fetched = 0, checkpoint;
async function registry() {
  if (current && Date.now() - fetched < 600_000) return current;
  try {
    if (env.REGISTRY_LOG_URL) {
      const fetchFile = async (path) => {
        const r = await fetch(`${env.REGISTRY_LOG_URL.replace(/\/$/, '')}/${path}`);
        if (!r.ok) throw new Error(`registry ${r.status}`);
        return new Uint8Array(await r.arrayBuffer());
      };
      const out = await openLog({ fetchFile, origin: env.REGISTRY_ORIGIN, stewardPub: fromB64u(env.STEWARD_KEY), previous: checkpoint,
        witnesses: parseWitnesses(env.REGISTRY_WITNESSES), quorum: env.REGISTRY_WITNESS_QUORUM ? Number(env.REGISTRY_WITNESS_QUORUM) : undefined });
      ({ view: current, checkpoint } = out);
    } else {
      const r = await fetch(env.REGISTRY_URL, { headers: { accept: 'application/json' } });
      if (!r.ok) throw new Error(`registry ${r.status}`);
      current = await openRegistry(await r.json(), fromB64u(env.STEWARD_KEY), { notBefore: current?.issued });
    }
    fetched = Date.now();
  } catch (e) {
    console.error('registry refresh failed:', e.code ?? e.message);
    if (!current) throw e;
  }
  return current;
}

const vendor = await createVendor({ vendorId: env.VENDOR_ID ?? 'pacport-sample-vendor', secret, registry });
const st = (f, type) => ({ body: readFileSync(new URL(`../static/${f}`, import.meta.url), 'utf8'), type });
const handler = createVendorApp({
  vendor,
  assessments: JSON.parse(readFileSync(env.ASSESSMENTS_FILE ?? new URL('../data/assessments.json', import.meta.url), 'utf8')),
  staticFiles: { 'frame.html': st('frame.html', 'text/html'), 'frame.js': st('frame.js', 'text/javascript'), 'frame.css': st('frame.css', 'text/css') },
});
const port = Number(env.PORT ?? 8789);
await serve(handler, port);
console.log(`sample vendor listening on ${port}, key ${await keyId(fromB64u(JSON.parse(readFileSync(keyFile, 'utf8')).public))}`);
