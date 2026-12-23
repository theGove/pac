/**
 * Operator profiles. Each configured operator is described by its entry: operator ID, course-mode
 * origin, feed endpoint, catalog, client release manifest and authorization key. The operator
 * publishes operator.json (named in configuration). When the connector has the steward's registry,
 * the registry's operator entry wins for everything it lists, so an operator cannot point a connector
 * somewhere its certification does not cover. No connector code knows any particular operator.
 */
import { sha256, toHex } from '@pacport/core';
import { hostOf } from './egress.js';

export function createOperators({ db, egress, configured, registry = null, now = () => new Date() }) {
  const get = db.prepare('SELECT * FROM operator_profiles WHERE operator_id = ?');
  const put = db.prepare(`INSERT INTO operator_profiles (operator_id, entry, fetched) VALUES (?, ?, ?)
    ON CONFLICT(operator_id) DO UPDATE SET entry = excluded.entry, fetched = excluded.fetched`);
  const setClient = db.prepare('UPDATE operator_profiles SET client_manifest_sha256 = ?, client_checked = ? WHERE operator_id = ?');

  const api = {
    configured,
    /** @param {string} id @param {number} [registryMaxAgeMs] how old a cached registry may be */
    async refresh(id, registryMaxAgeMs) {
      const cfg = configured.find((c) => c.id === id);
      const r = await egress(cfg.registry_url, { headers: { accept: 'application/json' } });
      if (!r.ok) throw new Error('registry_unavailable');
      let entry = await r.json();
      if (entry.operator_id !== id) throw new Error('registry_mismatch');
      if (registry) {
        const reg = (await registry.load(registryMaxAgeMs)).operator(id, now().toISOString().slice(0, 10));
        if (!reg) throw new Error('operator_not_in_registry');
        entry = {
          ...entry, course_mode_origin: reg.course_mode_origin, feed_endpoint: reg.feed_endpoint,
          client_manifest_url: reg.client_manifest_url ?? entry.client_manifest_url, catalog_url: reg.catalog_url ?? entry.catalog_url,
          auth_key: { key_id: reg.key_id, public_key: reg.public_key }, from_registry: true,
        };
      }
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
      const pinned = cfg.pinned_client_sha256 ?? null;
      let e = await api.entry(id);
      if (!e.client_manifest_url) return { ok: !pinned, sha256: null, pinned };
      const row = await get.get(id);
      let hash = row?.client_manifest_sha256;
      const stale = !hash || !row.client_checked || now().getTime() - new Date(row.client_checked).getTime() > 15 * 60_000;
      const fetchHash = async (url) => {
        const r = await egress(url).catch(() => null);
        return r?.ok ? toHex(await sha256(new Uint8Array(await r.arrayBuffer()))) : null;
      };
      // A cached hash that disagrees with the pin is re-checked before refusing, so a new release
      // that was just pinned works at once.
      if (stale || (pinned && hash !== pinned)) {
        hash = await fetchHash(e.client_manifest_url);
        // The operator may have moved its client (a new registry entry): read its entry again once
        // before refusing, instead of waiting for the cached one to expire.
        if (pinned && hash !== pinned) {
          const fresh = await api.refresh(id, 0).catch(() => null);
          if (fresh?.client_manifest_url && fresh.client_manifest_url !== e.client_manifest_url) {
            e = fresh;
            hash = await fetchHash(e.client_manifest_url);
          }
        }
        if (!hash) throw new Error('client_manifest_unavailable');
        await setClient.run(hash, now().toISOString(), id);
      }
      return { ok: !pinned || pinned === hash, sha256: hash, pinned };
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
