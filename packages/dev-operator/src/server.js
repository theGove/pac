#!/usr/bin/env node
// Environment: PORT, DATA_DIR, PUBLIC_URL, COURSE_MODE_ORIGIN, OPERATOR_ID, CLIENT_MANIFEST_URL, BUNDLES_DIR, CHECKS_FILE
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fromB64u, newSigningKey, toB64u } from '@pacport/core';
import { createOperator } from './app.js';
import { serve } from './http.js';
import { openStore } from './store.js';

const env = process.env;
const dataDir = env.DATA_DIR ?? './data';
mkdirSync(dataDir, { recursive: true });
const keyFile = join(dataDir, 'operator-key.json');
if (!existsSync(keyFile)) {
  const k = newSigningKey();
  writeFileSync(keyFile, JSON.stringify({ secret: toB64u(k.secret), public: toB64u(k.pub) }), { mode: 0o600 });
}
const authSecret = fromB64u(JSON.parse(readFileSync(keyFile, 'utf8')).secret);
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
});
const port = Number(env.PORT ?? 8788);
await serve(handler, port);
console.log(`dev operator listening on ${port}`);
