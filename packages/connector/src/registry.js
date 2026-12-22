/**
 * The steward's registry, as the connector sees it. Configuration, one of:
 *   "registry": { "log_url": "...", "origin": "<log name>", "steward_key": "<base64url>" }   the tlog-tiles log
 *   "registry": { "url": "...", "steward_key": "<base64url>" }                              the signed list
 * Fetched through egress and verified against the pinned steward key. A log must extend the last
 * checkpoint this connector accepted; a list must not be older than the last one accepted.
 * Used to verify vendor result signatures (at the record's date) and operator signing keys.
 */
import { fromB64u, PacError } from '@pacport/core';
import { openEntries, openRegistry } from '@pacport/registry';
import { openLog } from '@pacport/registry/log';
import { hostOf } from './egress.js';

export const registryHost = (config) => (config?.log_url ? hostOf(config.log_url) : config?.url ? hostOf(config.url) : null);

export function createRegistry({ db, egress, config, now = () => new Date() }) {
  if (!(config?.url || config?.log_url) || !config?.steward_key) return null;
  if (config.log_url && !config.origin) throw new PacError('invalid_config', 'registry.origin is required with log_url');
  const stewardKey = fromB64u(config.steward_key);
  const get = db.prepare('SELECT * FROM registry_cache WHERE id = 1');
  const put = db.prepare(`INSERT INTO registry_cache (id, doc, issued, fetched, checkpoint) VALUES (1, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET doc = excluded.doc, issued = excluded.issued, fetched = excluded.fetched, checkpoint = excluded.checkpoint`);
  let view = null;

  /** From the cache: entries were verified when they were stored, and are checked again here. */
  async function fromCache(row) {
    const doc = JSON.parse(row.doc);
    return Array.isArray(doc) ? openEntries(doc, stewardKey, row.issued) : openRegistry(doc, stewardKey);
  }

  async function fetchFresh(row) {
    if (config.log_url) {
      const base = config.log_url.replace(/\/$/, '');
      const fetchFile = async (path) => {
        const r = await egress(`${base}/${path}`);
        if (!r.ok) throw new Error(`registry_unavailable_${r.status}`);
        return new Uint8Array(await r.arrayBuffer());
      };
      const previous = row?.checkpoint ? JSON.parse(row.checkpoint) : undefined;
      const { view: fresh, checkpoint } = await openLog({ fetchFile, origin: config.origin, stewardPub: stewardKey, previous,
        witnesses: (config.witnesses ?? []).map((w) => ({ name: w.name, pub: fromB64u(w.key) })), quorum: config.witness_quorum });
      const entries = fresh.signedEntries;
      await put.run(JSON.stringify(entries), fresh.issued, now().toISOString(), JSON.stringify(checkpoint));
      return fresh;
    }
    const r = await egress(config.url, { headers: { accept: 'application/json' } });
    if (!r.ok) throw new Error(`registry_unavailable_${r.status}`);
    const doc = await r.json();
    const fresh = await openRegistry(doc, stewardKey, { notBefore: row?.issued });
    await put.run(JSON.stringify(doc), fresh.issued, now().toISOString(), null);
    return fresh;
  }

  async function load(maxAgeMs = 3600_000) {
    const row = await get.get();
    if (!view && row) view = await fromCache(row).catch(() => null);
    // A cache from the other kind of source (list or log) is refreshed at once, so a change of configuration takes effect.
    const sameSource = row && !!config.log_url === !!row.checkpoint;
    if (view && sameSource && now().getTime() - new Date(row.fetched).getTime() < maxAgeMs) return view;
    try {
      view = await fetchFresh(row);
    } catch (e) {
      if (!view) throw e;
      console.error('registry refresh failed:', e.code ?? e.message);
    }
    return view;
  }
  return { load, refresh: () => load(0) };
}
