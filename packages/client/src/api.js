/** Calls to the operator's API. No request ever carries the code, the display name or two lookup IDs. */
import { CONFIG } from './config.js';

async function call(path, init) {
  const r = await fetch(CONFIG.operatorApi + path, { ...init, referrerPolicy: 'no-referrer', credentials: 'omit', cache: 'no-store' });
  const body = r.headers.get('content-type')?.includes('json') ? await r.json() : await r.arrayBuffer();
  if (!r.ok) throw Object.assign(new Error(body?.error ?? `http_${r.status}`), { status: r.status });
  return body;
}
const post = (path, body) => call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export const api = {
  operator: () => call('/operator.json'),
  catalog: () => call('/catalog.json'),
  register: (p) => post('/profiles', p),
  event: (lookupId, rec) => post(`/profiles/${lookupId}/events`, rec),
  check: (id) => call(`/checks/${encodeURIComponent(id)}`),
  submitCheck: (id, body) => post(`/checks/${encodeURIComponent(id)}/submit`, body),
  authorize: (body) => post('/authorizations', body),
  registry: () => call('/registry/vendors'),
  registryFile: (path) => call(`/registry/log/${path}`).then((b) => new Uint8Array(b)),
  deleteProfile: (lookupId, signature) => call(`/profiles/${lookupId}`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ signature }) }),
  bookFile: (book, edition, path) => call(`/books/${book}/${edition}/${path}`).then((b) => new Uint8Array(b)),
  /** The whole 3-hex-character bucket, so the operator cannot tell which profile in it is asking. */
  async prefix(prefix) {
    const lines = [];
    let cursor = '';
    for (;;) {
      const r = await fetch(`${CONFIG.operatorApi}/feed/prefix/${prefix}${cursor ? `?cursor=${cursor}` : ''}`, { referrerPolicy: 'no-referrer', credentials: 'omit', cache: 'no-store' });
      if (!r.ok) throw new Error(`http_${r.status}`);
      lines.push(...(await r.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l)));
      cursor = r.headers.get('pac-next');
      if (!cursor) return lines;
    }
  },
};
