// A stand-in for a D1 binding over node:sqlite, with D1's call shapes (bind/first/all/run/batch),
// so tests exercise the connector's D1 code path.
import { DatabaseSync } from 'node:sqlite';

export function fakeD1() {
  const db = new DatabaseSync(':memory:');
  const stmt = (sql, params = []) => ({
    bind: (...p) => {
      if (p.some((v) => v === undefined)) throw new Error('D1_TYPE_ERROR: undefined is not a supported type');
      return stmt(sql, p);
    },
    first: async () => db.prepare(sql).get(...params) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...params), success: true }),
    run: async () => {
      const r = db.prepare(sql).run(...params);
      return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
    },
  });
  return {
    prepare: (sql) => stmt(sql),
    batch: async (stmts) => Promise.all(stmts.map((s) => s.run())),
  };
}
