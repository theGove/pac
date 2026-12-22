/**
 * One async database interface for every platform: node:sqlite (DatabaseSync) in the container, D1 on
 * Cloudflare Workers. The SQL is the same; only the calls differ.
 *
 * @typedef {{ changes: number, lastInsertRowid: number }} RunResult
 * @typedef {{ get: (...p: any[]) => Promise<any>, all: (...p: any[]) => Promise<any[]>, run: (...p: any[]) => Promise<RunResult> }} Statement
 * @typedef {{ prepare: (sql: string) => Statement, exec: (sql: string) => Promise<void>, __pacAsync?: boolean }} Db
 */

const params = (p) => p.map((v) => (v === undefined ? null : v));

/** Splits a schema script into single statements (comments removed). */
export const statements = (sql) => sql.replace(/--[^\n]*/g, '').split(';').map((s) => s.trim()).filter(Boolean);

/** @param {any} raw a node:sqlite DatabaseSync or a D1 database binding @returns {Db} */
export function asyncDb(raw) {
  if (raw?.__pacAsync) return raw;
  if (typeof raw?.batch === 'function') return d1(raw);
  return {
    __pacAsync: true,
    prepare(sql) {
      const st = raw.prepare(sql);
      return {
        get: async (...p) => st.get(...params(p)),
        all: async (...p) => st.all(...params(p)),
        run: async (...p) => {
          const r = st.run(...params(p));
          return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
        },
      };
    },
    async exec(sql) { raw.exec(sql); },
  };
}

function d1(raw) {
  return {
    __pacAsync: true,
    prepare(sql) {
      const st = raw.prepare(sql);
      return {
        get: async (...p) => (await st.bind(...params(p)).first()) ?? undefined,
        all: async (...p) => (await st.bind(...params(p)).all()).results,
        run: async (...p) => {
          const r = await st.bind(...params(p)).run();
          return { changes: r.meta?.changes ?? 0, lastInsertRowid: r.meta?.last_row_id ?? 0 };
        },
      };
    },
    async exec(sql) { await raw.batch(statements(sql).map((s) => raw.prepare(s))); },
  };
}
