/**
 * A registry read over HTTP and refreshed every 10 minutes, for services such as vendors and scorers.
 * Either the tlog-tiles log (logUrl + origin, optionally witnesses and quorum) or the signed list (url).
 * A log must extend the last checkpoint accepted and a list must not be older than the last one; when
 * a refresh fails, the last good view is kept.
 */
import { fromB64u } from '@pacport/core';
import { openRegistry } from './index.js';
import { openLog, parseWitnesses } from './log.js';

/**
 * @param {{ logUrl?: string, origin?: string, url?: string, stewardKey: string, witnesses?: string, quorum?: number,
 *   fetch?: typeof fetch, maxAgeMs?: number }} o
 * @returns {() => Promise<any>}
 */
export function remoteRegistry(o) {
  if (!(o.url || (o.logUrl && o.origin)) || !o.stewardKey) throw new Error('set the registry log URL and origin (or the list URL), and the steward key');
  const doFetch = o.fetch ?? fetch;
  const maxAge = o.maxAgeMs ?? 600_000;
  let current = null, fetched = 0, checkpoint;
  return async function registry() {
    if (current && Date.now() - fetched < maxAge) return current;
    try {
      if (o.logUrl) {
        const fetchFile = async (path) => {
          const r = await doFetch(`${o.logUrl.replace(/\/$/, '')}/${path}`);
          if (!r.ok) throw new Error(`registry ${r.status}`);
          return new Uint8Array(await r.arrayBuffer());
        };
        ({ view: current, checkpoint } = await openLog({ fetchFile, origin: o.origin, stewardPub: fromB64u(o.stewardKey), previous: checkpoint,
          witnesses: parseWitnesses(o.witnesses), quorum: o.quorum }));
      } else {
        const r = await doFetch(o.url, { headers: { accept: 'application/json' } });
        if (!r.ok) throw new Error(`registry ${r.status}`);
        current = await openRegistry(await r.json(), fromB64u(o.stewardKey), { notBefore: current?.issued });
      }
      fetched = Date.now();
    } catch (e) {
      console.error('registry refresh failed:', e.code ?? e.message);
      if (!current) throw e;
    }
    return current;
  };
}

/** From the environment variables the PacPort services share. */
export const registryFromEnv = (env) => remoteRegistry({
  logUrl: env.REGISTRY_LOG_URL, origin: env.REGISTRY_ORIGIN, url: env.REGISTRY_URL, stewardKey: env.STEWARD_KEY,
  witnesses: env.REGISTRY_WITNESSES, quorum: env.REGISTRY_WITNESS_QUORUM ? Number(env.REGISTRY_WITNESS_QUORUM) : undefined,
});
