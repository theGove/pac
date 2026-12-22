#!/usr/bin/env node
// Prints a new RS256 (2048-bit) private JWK for the connector's LTI tool key, for a Workers secret:
//   node scripts/make-tool-key.js | npx wrangler secret put TOOL_KEY
import { exportJWK, generateKeyPair } from 'jose';

const { privateKey } = await generateKeyPair('RS256', { modulusLength: 2048, extractable: true });
const kid = new Date().toISOString().slice(0, 10) + '-' + crypto.randomUUID().slice(0, 6);
process.stdout.write(JSON.stringify({ ...(await exportJWK(privateKey)), kid, alg: 'RS256', use: 'sig' }));
