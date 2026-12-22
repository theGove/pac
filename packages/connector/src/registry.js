/**
 * The steward's registry, as the connector sees it: fetched through egress, verified against the
 * pinned steward key, and never accepted if it is older than the last list this connector accepted.
 * Configuration: "registry": { "url": "...", "steward_key": "<base64url Ed25519 public key>" }.
 * Used to verify vendor result signatures (at the record's date) and operator signing keys.
 */
import { fromB64u } from '@pacport/core';
import { openRegistry } from '@pacport/registry';

export function createRegistry({ db, egress, config, now = () => new Date() }) {
  if (!config?.url || !config?.steward_key) return null;
  const stewardKey = fromB64u(config.steward_key);
  const get = db.prepare('SELECT * FROM registry_cache WHERE id = 1');
  const put = db.prepare(`INSERT INTO registry_cache (id, doc, issued, fetched) VALUES (1, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET doc = excluded.doc, issued = excluded.issued, fetched = excluded.fetched`);
  let view = null;

  async function load(maxAgeMs = 3600_000) {
    const row = await get.get();
    if (!view && row) view = await openRegistry(JSON.parse(row.doc), stewardKey).catch(() => null);
    if (view && row && now().getTime() - new Date(row.fetched).getTime() < maxAgeMs) return view;
    try {
      const r = await egress(config.url, { headers: { accept: 'application/json' } });
      if (!r.ok) throw new Error(`registry_unavailable_${r.status}`);
      const doc = await r.json();
      const fresh = await openRegistry(doc, stewardKey, { notBefore: row?.issued });
      await put.run(JSON.stringify(doc), fresh.issued, now().toISOString());
      view = fresh;
    } catch (e) {
      if (!view) throw e;
      console.error('registry refresh failed:', e.code ?? e.message);
    }
    return view;
  }
  return { load, refresh: () => load(0) };
}
