import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import * as core from '@pacport/core';
import { loadWordLists } from '@pacport/core/wordlists';
import { createConnector } from '../src/app.js';
import { asyncDb } from '../src/db.js';
import { testDb } from './test-db.js';
import { importCodeKey } from '../src/codes.js';

describe('retention', () => {
  it('purges results, rotated codes and the audit log on the configured schedule', async () => {
    const raw = await testDb();
    const db = asyncDb(raw);
    const conn = await createConnector({
      config: { public_url: 'https://c.test', platforms: [], operators: [], retention: { results_days: 365, rotated_codes_days: 30, audit_days: 90 } },
      db: raw, codeKey: await importCodeKey(core.toB64u(core.randomBytes(32))), toolKey: { privateJwk: {}, publicJwk: {} }, wordLists: loadWordLists('v1'), staticFiles: {},
    });
    const ins = db.prepare(`INSERT INTO enrollments (platform_id, deployment_id, context_id, subject, operator_id, code_enc, lookup_id, issued, retired_on) VALUES ('p','d','c',?, 'op', 'x', ?, '2026-01-01', ?)`);
    await ins.run('old', 'a'.repeat(64), '2026-01-15');
    await ins.run('current', 'b'.repeat(64), null);
    const res = db.prepare(`INSERT INTO results (enrollment_id, lookup_id, seq, kind, type, payload, record_date, received) VALUES (?, ?, ?, 'event', 'chapter_complete', '{}', ?, ?)`);
    await res.run(1, 'a'.repeat(64), 1, '2026-01-02', '2026-01-02');
    await res.run(2, 'b'.repeat(64), 1, '2026-01-02', '2026-01-02');
    await res.run(2, 'b'.repeat(64), 2, '2026-06-01', '2026-06-01');
    await db.prepare(`INSERT INTO audit_log (at, actor, action) VALUES ('2026-01-01T00:00:00Z', 'admin', 'x')`).run();
    const out = await conn.purge(new Date('2027-03-01T00:00:00Z'));
    expect(out).toEqual({ results: 2, rotated_codes: 1, audit: 1 });
    expect((await db.prepare('SELECT COUNT(*) n FROM results').get()).n).toBe(1);
    expect((await db.prepare('SELECT subject FROM enrollments').all()).map((r) => r.subject)).toEqual(['current']);
  });
});
