// Client pinning when an operator moves: the connector follows the registry's new entry at once.
import { describe, expect, it } from 'vitest';
import { sha256, toHex, utf8 } from '@pacport/core';
import { asyncDb } from '../src/db.js';
import { SCHEMA } from '../src/schema.js';
import { createEgress } from '../src/egress.js';
import { createOperators } from '../src/operators.js';
import { testDb } from './test-db.js';

const OLD = 'https://client-old.test', NEW = 'https://client-new.test';
const manifest = (v) => `{"format":"pac-client-release/1","version":"${v}"}`;

describe('operators', () => {
  it('re-reads a moved operator entry before refusing a pinned client', async () => {
    const db = asyncDb(await testDb());
    await db.exec(SCHEMA);
    let current = { course_mode_origin: OLD, feed_endpoint: 'https://op-old.test', client_manifest_url: `${OLD}/m.json` };
    const served = { 'client-old.test': null, 'client-new.test': manifest('2') };
    const egress = createEgress(new Set(['op.test']), async (url) => {
      const u = new URL(url);
      if (u.host === 'op.test') return Response.json({ operator_id: 'op' });
      const body = served[u.host];
      return body ? new Response(body) : new Response('gone', { status: 404 });
    });
    // Like the real one, the registry is cached until asked for a fresh copy (maxAge 0).
    let cached = null;
    const registry = { load: async (maxAge = 3600_000) => {
      if (!cached || maxAge === 0) cached = { ...current };
      const e = cached;
      return { operator: () => ({ ...e, key_id: 'k', public_key: 'p' }) };
    } };
    const pin = toHex(await sha256(utf8(manifest('2'))));
    const ops = createOperators({ db, egress, configured: [{ id: 'op', registry_url: 'https://op.test/operator.json', pinned_client_sha256: pin }], registry });

    expect((await ops.entry('op')).course_mode_origin).toBe(OLD); // cached for an hour
    current = { course_mode_origin: NEW, feed_endpoint: 'https://op-new.test', client_manifest_url: `${NEW}/m.json` };
    expect(await ops.clientStatus('op')).toMatchObject({ ok: true, sha256: pin });
    expect((await ops.entry('op')).course_mode_origin).toBe(NEW);
  });

  it('still refuses a client that does not match the pin', async () => {
    const db = asyncDb(await testDb());
    await db.exec(SCHEMA);
    const egress = createEgress(new Set(['op.test']), async (url) =>
      new URL(url).host === 'op.test' ? Response.json({ operator_id: 'op' }) : new Response(manifest('3')));
    const registry = { load: async () => ({ operator: () => ({ course_mode_origin: NEW, feed_endpoint: 'https://op.test', client_manifest_url: `${NEW}/m.json`, key_id: 'k', public_key: 'p' }) }) };
    const ops = createOperators({ db, egress, configured: [{ id: 'op', registry_url: 'https://op.test/operator.json', pinned_client_sha256: 'ab'.repeat(32) }], registry });
    expect(await ops.clientStatus('op')).toMatchObject({ ok: false });
  });
});
