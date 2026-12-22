/**
 * Operator profiles. Each configured operator is described by its registry entry (operator ID,
 * course-mode origin, feed endpoint, catalog, client release manifest, authorization key). Until the
 * steward's registry log exists (milestone 4), entries are read from each operator's published
 * operator.json, named in configuration. No connector code knows any particular operator.
 */
import { sha256, toHex } from '@pacport/core';
import { hostOf } from './egress.js';

export function createOperators({ db, egress, configured, now = () => new Date() }) {
  const get = db.prepare('SELECT * FROM operator_profiles WHERE operator_id = ?');
  const put = db.prepare(`INSERT INTO operator_profiles (operator_id, entry, fetched) VALUES (?, ?, ?)
    ON CONFLICT(operator_id) DO UPDATE SET entry = excluded.entry, fetched = excluded.fetched`);
  const setClient = db.prepare('UPDATE operator_profiles SET client_manifest_sha256 = ?, client_checked = ? WHERE operator_id = ?');

  const api = {
    configured,
    async refresh(id) {
      const cfg = configured.find((c) => c.id === id);
      const r = await egress(cfg.registry_url, { headers: { accept: 'application/json' } });
      if (!r.ok) throw new Error('registry_unavailable');
      const entry = await r.json();
      if (entry.operator_id !== id) throw new Error('registry_mismatch');
      for (const u of [entry.feed_endpoint, entry.catalog_url, entry.client_manifest_url]) if (u) egress.allow(hostOf(u));
      await put.run(id, JSON.stringify(entry), now().toISOString());
      return entry;
    },
    async entry(id, maxAgeMs = 3600_000) {
      const row = await get.get(id);
      if (row && now().getTime() - new Date(row.fetched).getTime() < maxAgeMs) {
        const e = JSON.parse(row.entry);
        for (const u of [e.feed_endpoint, e.catalog_url, e.client_manifest_url]) if (u) egress.allow(hostOf(u));
        return e;
      }
      try { return await api.refresh(id); } catch (err) { if (row) return JSON.parse(row.entry); throw err; }
    },
    /**
     * Client pinning: refuse to send students to a client whose release manifest does not hash to
     * the pinned value. Returns { ok, sha256, pinned }.
     */
    async clientStatus(id) {
      const cfg = configured.find((c) => c.id === id);
      const e = await api.entry(id);
      if (!e.client_manifest_url) return { ok: !cfg.pinned_client_sha256, sha256: null, pinned: cfg.pinned_client_sha256 ?? null };
      const row = await get.get(id);
      let hash = row?.client_manifest_sha256;
      const stale = !hash || !row.client_checked || now().getTime() - new Date(row.client_checked).getTime() > 15 * 60_000;
      // A cached hash that disagrees with the pin is re-checked before refusing, so a new release
      // that was just pinned works at once.
      if (stale || (cfg.pinned_client_sha256 && hash !== cfg.pinned_client_sha256)) {
        const r = await egress(e.client_manifest_url);
        if (!r.ok) throw new Error('client_manifest_unavailable');
        hash = toHex(await sha256(new Uint8Array(await r.arrayBuffer())));
        await setClient.run(hash, now().toISOString(), id);
      }
      return { ok: !cfg.pinned_client_sha256 || cfg.pinned_client_sha256 === hash, sha256: hash, pinned: cfg.pinned_client_sha256 ?? null };
    },
    async catalog(id) {
      const e = await api.entry(id);
      const r = await egress(e.catalog_url, { headers: { accept: 'application/json' } });
      if (!r.ok) throw new Error('catalog_unavailable');
      return r.json();
    },
  };
  return api;
}
