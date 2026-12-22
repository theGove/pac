// The database the connector tests run on. PAC_TEST_DB=pglite runs them on Postgres (PGlite, in
// process); PAC_TEST_DB=postgres://... on a real Postgres server (each database in a fresh schema);
// PAC_TEST_DB=d1 on the D1-shaped fake; anything else on node:sqlite.
import { DatabaseSync } from 'node:sqlite';
import { fakeD1 } from './fake-d1.js';

export async function testDb() {
  if (process.env.PAC_TEST_DB === 'pglite') {
    const { PGlite } = await import('@electric-sql/pglite');
    return PGlite.create();
  }
  if (/^postgres(ql)?:\/\//.test(process.env.PAC_TEST_DB ?? '')) {
    const { default: pg } = await import('pg');
    const schema = `pac_test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const admin = new pg.Client({ connectionString: process.env.PAC_TEST_DB });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.end();
    return new pg.Pool({ connectionString: process.env.PAC_TEST_DB, options: `-c search_path=${schema}`, max: 2 });
  }
  if (process.env.PAC_TEST_DB === 'd1') return fakeD1();
  return new DatabaseSync(':memory:');
}
