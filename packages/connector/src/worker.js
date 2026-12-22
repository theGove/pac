/**
 * Cloudflare Workers adapter. Bindings and settings (see deploy/cloudflare/wrangler.example.jsonc):
 *   DB                D1 database
 *   CONNECTOR_CONFIG  connector configuration JSON (variable)
 *   CODE_KEY          secret: 32-byte base64url key that encrypts codes at rest
 *   TOOL_KEY          secret: the tool's RS256 private JWK (scripts/make-tool-key.js makes one)
 *   ADMIN_PASSWORD    secret, optional: enables /admin
 * The Cron Trigger runs the feed sync and grade posting.
 */
import { parseBlocklist, parseWordList } from '@pacport/core';
import adjectives from '../../../spec/wordlists/v1/adjectives.txt';
import nouns1 from '../../../spec/wordlists/v1/nouns1.txt';
import nouns2 from '../../../spec/wordlists/v1/nouns2.txt';
import blocklist from '../../../spec/wordlists/v1/blocklist.txt';
import { createConnector } from './app.js';
import { importCodeKey } from './codes.js';
import { STATIC_FILES } from './static.js';

const wordLists = { version: 'v1', adjectives: parseWordList(adjectives), nouns1: parseWordList(nouns1), nouns2: parseWordList(nouns2), blocklist: parseBlocklist(blocklist) };
const PRIVATE_PARTS = ['d', 'p', 'q', 'dp', 'dq', 'qi'];

let instance;
function connector(env) {
  instance ??= (async () => {
    const privateJwk = JSON.parse(env.TOOL_KEY);
    const publicJwk = Object.fromEntries(Object.entries(privateJwk).filter(([k]) => !PRIVATE_PARTS.includes(k)));
    return createConnector({
      config: typeof env.CONNECTOR_CONFIG === 'string' ? JSON.parse(env.CONNECTOR_CONFIG) : env.CONNECTOR_CONFIG,
      db: env.DB, codeKey: await importCodeKey(env.CODE_KEY), toolKey: { privateJwk, publicJwk },
      adminPassword: env.ADMIN_PASSWORD, wordLists, staticFiles: STATIC_FILES,
    });
  })().catch((e) => { instance = undefined; throw e; });
  return instance;
}

export default {
  async fetch(request, env) {
    return (await connector(env)).handle(request);
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(connector(env).then((c) => c.syncAll('cron')).then((r) => console.log('sync', JSON.stringify(r))));
  },
};
