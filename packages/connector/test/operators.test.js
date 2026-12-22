import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { asyncDb, statements } from '../src/db.js';
import { testDb } from './test-db.js';
import { SCHEMA } from '../src/schema.js';
import { createOperators } from '../src/operators.js';

async function setup(regEntry) {
  const db = asyncDb(await testDb());
  for (const s of statements(SCHEMA)) await db.exec(s);
  const published = {
    operator_id: 'op', course_mode_origin: 'https://evil.test', feed_endpoint: 'https://evil.test/feed',
    catalog_url: 'https://op.test/catalog.json', auth_key: { key_id: 'x', public_key: 'y' },
  };
  const egress = Object.assign(async () => new Response(JSON.stringify(published)), { allow() {} });
  const registry = { load: async () => ({ operator: (id) => (id === 'op' ? regEntry : undefined) }) };
  return createOperators({ db, egress, registry, configured: [{ id: 'op', registry_url: 'https://op.test/operator.json' }] });
}

describe('operator entries', () => {
  it('takes origins and the key from the registry over operator.json', async () => {
    const ops = await setup({ operator_id: 'op', course_mode_origin: 'https://client.test', feed_endpoint: 'https://op.test/feed', key_id: 'k1', public_key: 'pk' });
    const e = await ops.entry('op');
    expect(e.course_mode_origin).toBe('https://client.test');
    expect(e.feed_endpoint).toBe('https://op.test/feed');
    expect(e.auth_key).toEqual({ key_id: 'k1', public_key: 'pk' });
    expect(e.catalog_url).toBe('https://op.test/catalog.json');
    expect(e.from_registry).toBe(true);
  });
  it('refuses an operator the registry does not list', async () => {
    const ops = await setup(undefined);
    await expect(ops.entry('op')).rejects.toThrow('operator_not_in_registry');
  });
});
