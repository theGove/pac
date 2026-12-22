/**
 * Conformance suite v1 (draft). checkOperator() runs black-box checks against an operator's API as a
 * course-mode client would, with a fresh random code, and deletes the test profile at the end.
 * Each check is { id, ok, detail }; ids name the specification section they come from.
 */
import * as core from '@pacport/core';
import { validate } from './schemas.js';

export { validate, SCHEMAS } from './schemas.js';

/** @param {string} base operator API URL @param {{ fetch?: typeof fetch, origin?: string }} [o] */
export async function checkOperator(base, o = {}) {
  const f = o.fetch ?? fetch;
  base = base.replace(/\/$/, '');
  const results = [];
  const check = (id, ok, detail = '') => { results.push({ id, ok: !!ok, detail }); return !!ok; };
  const headers = o.origin ? { origin: o.origin } : {};
  const get = (p) => f(`${base}${p}`, { headers });
  const post = (p, body, method = 'POST') => f(`${base}${p}`, { method, headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const text = async (r) => {
    let b = new Uint8Array(await r.arrayBuffer());
    if (b[0] === 0x1f && b[1] === 0x8b) b = new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
    return new TextDecoder().decode(b);
  };

  // Operator entry and catalog
  const entry = await (await get('/operator.json')).json().catch(() => null);
  if (!check('operator.entry', entry?.auth_key?.public_key && entry?.feed_endpoint, 'operator.json with auth_key and feed_endpoint')) return results;
  const authPub = core.fromB64u(entry.auth_key.public_key);
  check('operator.key_id', (await core.keyId(authPub)) === entry.auth_key.key_id, 'auth_key.key_id is the SHA-256 of the public key');
  const catalog = await (await get('/catalog.json')).json().catch(() => null);
  check('operator.catalog', Array.isArray(catalog?.books), 'catalog.json lists books');

  // Profiles and events
  const code = core.generateCode();
  const k = await core.deriveProfile(code);
  const reg = await post('/profiles', { lookup_id: k.lookupId, sign_pub: core.toB64u(k.signPub), enc_pub: core.toB64u(k.encPub) });
  if (!check('profiles.register', reg.status === 201, `status ${reg.status}`)) return results;
  const again = await post('/profiles', { lookup_id: k.lookupId, sign_pub: core.toB64u(k.signPub), enc_pub: core.toB64u(k.encPub) });
  check('profiles.idempotent', again.status === 200, `re-registering the same keys: status ${again.status}`);
  const other = core.newSigningKey();
  const clash = await post('/profiles', { lookup_id: k.lookupId, sign_pub: core.toB64u(other.pub), enc_pub: core.toB64u(k.encPub) });
  check('profiles.conflict', clash.status === 409, `different keys for the same lookup ID: status ${clash.status}`);
  const today = new Date().toISOString().slice(0, 10);
  const ev = core.sealRecord({ v: 1, type: 'chapter_complete', book: 'conformance', chapter: 1, date: today }, k.encPub, k.signSecret);
  check('events.accept', (await post(`/profiles/${k.lookupId}/events`, ev)).status === 201, 'a signed event is stored');
  const forged = core.sealRecord({ v: 1, type: 'chapter_complete', book: 'conformance', chapter: 2, date: today }, k.encPub, other.secret);
  check('events.reject_forged', (await post(`/profiles/${k.lookupId}/events`, forged)).status === 403, 'an event signed by another key is refused');

  // Feed
  const pr = await get(`/feed/prefix/${k.lookupId.slice(0, 3)}`);
  const lines = (await text(pr)).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const mine = lines.filter((r) => r.lookup_id === k.lookupId);
  check('feed.prefix', pr.ok && mine.some((r) => r.kind === 'profile') && mine.some((r) => r.kind === 'event' && r.ciphertext === ev.ciphertext), 'the prefix bucket holds the profile and the event');
  const bad = lines.map((r) => validate('feed-record', r)).filter((e) => e.length);
  check('feed.schema', !bad.length, bad[0]?.join('; ') ?? `${lines.length} records match feed-record.json`);
  check('feed.sorted', lines.every((r, i) => !i || lines[i - 1].lookup_id < r.lookup_id || (lines[i - 1].lookup_id === r.lookup_id && lines[i - 1].seq < r.seq)), 'records sorted by lookup ID, then seq');
  check('feed.prefix_length', (await get('/feed/prefix/ab')).status === 400, 'a prefix that is not 3 characters is refused');
  const snap = await (await get(`/feed/snapshots/${today}`)).json().catch(() => null);
  const se = snap ? validate('snapshot-index', snap) : ['no snapshot'];
  check('snapshot.schema', !se.length, se.join('; ') || 'matches snapshot-index.json');
  check('snapshot.signature', snap && snap.key_id === entry.auth_key.key_id && core.verifyCanonical(snap.index, snap.signature, authPub), 'index signed with the authorization key');
  if (snap?.index?.parts?.[0]) {
    const part = await f(snap.index.parts[0].url);
    const bytes = new Uint8Array(await part.clone().arrayBuffer());
    check('snapshot.part_hash', core.toHex(await core.sha256(bytes)) === snap.index.parts[0].sha256, 'part SHA-256 matches the index');
  }

  // Vendor authorizations, if the operator offers assessments
  const a = catalog?.assessments?.[0];
  if (a) {
    const ak = await core.deriveAssessmentKeys(code, a.vendor_id, a.assessment_id);
    const body = { lookup_id: k.lookupId, vendor_id: a.vendor_id, assessment_id: a.assessment_id, assess_pub: core.toB64u(ak.pub) };
    check('authz.reject_forged', (await post('/authorizations', { ...body, signature: core.signCanonical({ action: 'authorize', ...body }, other.secret) })).status === 403, 'a request not signed by the profile key is refused');
    const r = await post('/authorizations', { ...body, signature: core.signCanonical({ action: 'authorize', ...body }, k.signSecret) });
    const j = await r.json().catch(() => ({}));
    if (check('authz.issue', r.status === 201 && j.authorization, `status ${r.status}`)) {
      const { header, claims } = core.decodeAuthorization(j.authorization);
      const ce = validate('authorization-claims', claims);
      check('authz.schema', !ce.length, ce.join('; ') || 'matches authorization-claims.json');
      check('authz.header', header.alg === 'EdDSA' && header.kid === entry.auth_key.key_id, 'EdDSA, kid is the authorization key');
      let ok = false;
      try { ok = !!core.verifyAuthorization(j.authorization, { audience: a.vendor_id, keyFor: () => ({ public_key: entry.auth_key.public_key, operator_id: entry.operator_id }) }); } catch { ok = false; }
      check('authz.signature', ok, 'verifies with the operator key; iss, aud and expiry are right');
      check('authz.lifetime', claims.exp - claims.iat <= 4 * 3600, 'at most 4 hours');
      check('authz.anonymous', !JSON.stringify(claims).includes(k.lookupId), 'no lookup ID in the claims');
      check('authz.pub', claims.assess_pub === body.assess_pub, 'carries the per-assessment public key');
      const fake = core.sealRecord({ v: 1, type: 'assessment_result', assessment_id: a.assessment_id, score: 1, max_score: 1, item_results: [], date: today }, ak.pub, other.secret);
      const rr = await post('/results', { handle: claims.handle, assessment_id: a.assessment_id, ...fake, vendor_key_id: await core.keyId(other.pub) });
      check('results.reject_unregistered', rr.status === 403, `a result signed by an unregistered key: status ${rr.status}`);
      const rh = await post('/results', { handle: core.newHandle(), assessment_id: a.assessment_id, ...fake, vendor_key_id: await core.keyId(other.pub) });
      check('results.reject_unknown_handle', rh.status === 404, `an unknown handle: status ${rh.status}`);
    }
    ak.secret.fill(0);
  }

  // Signed deletion
  check('profiles.reject_unsigned_delete', (await post(`/profiles/${k.lookupId}`, { signature: core.signCanonical({ action: 'delete_profile', lookup_id: k.lookupId }, other.secret) }, 'DELETE')).status === 403, 'deletion signed by another key is refused');
  check('profiles.delete', (await post(`/profiles/${k.lookupId}`, { signature: core.signCanonical({ action: 'delete_profile', lookup_id: k.lookupId }, k.signSecret) }, 'DELETE')).status === 200, 'signed deletion');
  const after = (await text(await get(`/feed/prefix/${k.lookupId.slice(0, 3)}`))).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  check('profiles.deleted_from_feed', !after.some((r) => r.lookup_id === k.lookupId), 'the profile\'s records leave the feed');
  return results;
}
