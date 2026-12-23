/**
 * Conformance suite v1 (draft). checkOperator() runs black-box checks against an operator's API as a
 * course-mode client would, with a fresh random code, and deletes the test profile at the end.
 * Each check is { id, ok, detail }; ids name the specification section they come from.
 */
import * as core from '@pacport/core';
import { openRegistry } from '@pacport/registry';
import { validate } from './schemas.js';

export { validate, SCHEMAS } from './schemas.js';

/** Shared request helpers for one API base. */
function harness(base, o) {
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
  const feed = async (lookupId) => (await text(await get(`/feed/prefix/${lookupId.slice(0, 3)}`))).split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.lookup_id === lookupId);
  return { f, base, results, check, get, post, text, feed };
}

/** @param {string} base operator API URL @param {{ fetch?: typeof fetch, origin?: string }} [o] */
export async function checkOperator(base, o = {}) {
  const { f, results, check, get, post, text } = harness(base, o);

  // Operator entry and catalog
  const entry = await (await get('/operator.json')).json().catch(() => null);
  if (!check('operator.entry', entry?.auth_key?.public_key && entry?.feed_endpoint, 'operator.json with auth_key and feed_endpoint')) return results;
  const authPub = core.fromB64u(entry.auth_key.public_key);
  check('operator.key_id', (await core.keyId(authPub)) === entry.auth_key.key_id, 'auth_key.key_id is the SHA-256 of the public key');
  check('operator.expiry', Number.isInteger(entry.profile_expiry_days) && entry.profile_expiry_days > 0 && entry.profile_expiry_days <= 400,
    'operator.json publishes profile_expiry_days, at most 400');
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

  // P8: the operator scores nothing, so it has no endpoint that takes answers to comprehension checks.
  const cs = await post(`/checks/${encodeURIComponent(catalog?.books?.[0]?.chapters?.find((c) => c.check_id)?.check_id ?? 'any')}/submit`, { lookup_id: k.lookupId, answers: [] });
  check('operator.no_scoring', cs.status === 404 || cs.status === 405, `POST /checks/…/submit: status ${cs.status}`);

  // Signed deletion
  check('profiles.reject_unsigned_delete', (await post(`/profiles/${k.lookupId}`, { signature: core.signCanonical({ action: 'delete_profile', lookup_id: k.lookupId }, other.secret) }, 'DELETE')).status === 403, 'deletion signed by another key is refused');
  check('profiles.delete', (await post(`/profiles/${k.lookupId}`, { signature: core.signCanonical({ action: 'delete_profile', lookup_id: k.lookupId }, k.signSecret) }, 'DELETE')).status === 200, 'signed deletion');
  const after = (await text(await get(`/feed/prefix/${k.lookupId.slice(0, 3)}`))).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  check('profiles.deleted_from_feed', !after.some((r) => r.lookup_id === k.lookupId), 'the profile\'s records leave the feed');
  return results;
}

/**
 * Black-box checks of an assessment vendor (transport option A), driven through a cooperating operator:
 * the suite registers a throwaway profile there, gets a real authorization, and plays the
 * course-mode client's part against the vendor's frame and item endpoints. It submits empty answers,
 * so the vendor returns a real (zero) result to the operator; the profile is deleted at the end.
 * @param {string} operatorBase operator API URL
 * @param {{ fetch?: typeof fetch, origin?: string, vendorId?: string, assessmentId?: string,
 *   stewardKey?: Uint8Array, waitMs?: number }} [o]
 *   origin: the course-mode origin to send (defaults to the operator's). stewardKey: check the
 *   registry list the operator mirrors against it.
 */
export const checkVendor = (operatorBase, o = {}) => checkFramed('vendor', operatorBase, o);

/**
 * Black-box checks of a scorer (spec: Scorers), the same way as a vendor: through a cooperating operator,
 * on an assessment or comprehension check the operator says a scorer runs. Also checks that the
 * authorization names the package, that the registry lists the scorer and the package, and that the
 * sealed result carries the package ID and the answers.
 */
export const checkScorer = (operatorBase, o = {}) => checkFramed('scorer', operatorBase, o);

async function checkFramed(role, operatorBase, o) {
  const { f, results, check: rawCheck, get, post, feed } = harness(operatorBase, o);
  const check = (id, ok, detail) => rawCheck(`${role}.${id}`, ok, detail);
  const entry = await (await get('/operator.json')).json().catch(() => null);
  const catalog = await (await get('/catalog.json')).json().catch(() => null);
  const pick = (x) => (!o.vendorId || x.vendor_id === o.vendorId) && (!o.assessmentId || x.assessment_id === o.assessmentId);
  let a = role === 'vendor' ? catalog?.assessments?.find(pick) : undefined;
  if (role === 'scorer') {
    // An assessment or comprehension check (listed under its chapter) with a scoring package in the registry.
    const mirror = await (await get('/registry/vendors')).json().catch(() => null);
    const pkgs = (mirror?.list?.entries ?? []).map((e) => e.entry).filter((e) => e.type === 'scoring_package');
    const checks = (catalog?.books ?? []).flatMap((b) => b.chapters.filter((c) => c.check_id && c.check_vendor_id).map((c) => ({ vendor_id: c.check_vendor_id, assessment_id: c.check_id })));
    a = [...(catalog?.assessments ?? []), ...checks].find((x) => pick(x) && pkgs.some((e) => e.vendor_id === x.vendor_id && e.assessment_id === x.assessment_id));
  }
  if (!check('listed', a, 'the operator\'s catalog lists the assessment')) return results;
  const parent = new URL(o.origin ?? entry?.course_mode_origin).origin;

  const code = core.generateCode();
  const k = await core.deriveProfile(code);
  if (!check('profile', (await post('/profiles', { lookup_id: k.lookupId, sign_pub: core.toB64u(k.signPub), enc_pub: core.toB64u(k.encPub) })).status === 201, 'a throwaway profile at the operator')) return results;
  const ak = await core.deriveAssessmentKeys(code, a.vendor_id, a.assessment_id);
  try {
    const body = { lookup_id: k.lookupId, vendor_id: a.vendor_id, assessment_id: a.assessment_id, assess_pub: core.toB64u(ak.pub) };
    const ar = await (await post('/authorizations', { ...body, signature: core.signCanonical({ action: 'authorize', ...body }, k.signSecret) })).json().catch(() => ({}));
    if (!check('authorization', ar.authorization && ar.frame_url, 'the operator issues an authorization and frame URL')) return results;
    const vendor = new URL(ar.frame_url).origin;
    const claims0 = core.decodeAuthorization(ar.authorization).claims;
    const list = await (await get('/registry/vendors')).json().catch(() => null);
    let reg = null;
    if (o.stewardKey && list) reg = await openRegistry(list, o.stewardKey).catch(() => null);
    const listed = reg ? reg.entries : list?.list?.entries?.map((e) => e.entry) ?? [];
    const scorerEntry = listed.find((e) => e.type === 'scorer' && new URL(e.origin).origin === vendor);
    if (role === 'scorer') {
      check('package_claim', /^[0-9a-f]{64}$/.test(claims0.package ?? ''), 'the authorization names the scoring package');
      const pk = listed.find((e) => e.type === 'scoring_package' && e.package === claims0.package);
      check('registered', scorerEntry && pk && pk.vendor_id === a.vendor_id && pk.assessment_id === a.assessment_id && pk.scorers.includes(scorerEntry.scorer_id),
        `the registry lists the scorer at ${vendor} and the package for ${a.vendor_id}/${a.assessment_id}, with the scorer allowed`);
    }
    const vpost = (p, b) => f(`${vendor}${p}`, { method: 'POST', headers: { origin: 'null', 'content-type': 'application/json' }, body: JSON.stringify(b) });

    // The frame page
    const fr = await f(ar.frame_url);
    const csp = fr.headers.get('content-security-policy') ?? '';
    const ancestors = (csp.match(/frame-ancestors([^;]*)/)?.[1] ?? '').trim().split(/\s+/).filter(Boolean);
    check('frame', fr.ok && /text\/html/.test(fr.headers.get('content-type') ?? ''), `frame page: status ${fr.status}`);
    check('frame_ancestors', ancestors.includes(parent) && !ancestors.includes('*'), `frame-ancestors lists the operator's course-mode origin, not *: ${ancestors.join(' ') || 'none'}`);
    check('frame_referrer', fr.headers.get('referrer-policy') === 'no-referrer', 'Referrer-Policy: no-referrer');
    check('frame_no_cookies', !fr.headers.get('set-cookie'), 'the frame sets no cookies');
    const pre = await f(`${vendor}/pac/v1/items`, { method: 'OPTIONS', headers: { origin: 'null', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } });
    check('cors', pre.ok && ['*', 'null'].includes(pre.headers.get('access-control-allow-origin') ?? ''), 'item endpoints accept the sandboxed frame\'s opaque origin');

    // Authorizations
    const [h, c, sig] = ar.authorization.split('.');
    const tampered = `${h}.${c}.${sig.slice(0, -2)}${sig.endsWith('AA') ? 'BB' : 'AA'}`;
    check('reject_forged', (await vpost('/pac/v1/items', { authorization: tampered })).status === 403, 'a tampered authorization is refused');
    const claims = core.decodeAuthorization(ar.authorization).claims;
    const swapped = `${h}.${core.toB64u(new TextEncoder().encode(JSON.stringify(role === 'scorer' ? { ...claims, assessment_id: 'another-assessment' } : { ...claims, aud: 'another-vendor' })))}.${sig}`;
    check('reject_altered_claims', (await vpost('/pac/v1/items', { authorization: swapped })).status === 403, 'claims changed after signing are refused');
    const ir = await vpost('/pac/v1/items', { authorization: ar.authorization });
    const items = await ir.json().catch(() => null);
    check('items', ir.ok && Array.isArray(items?.items), `items: status ${ir.status}`);
    check('items_no_key', items && !/"(answer|tolerance|correct)"\s*:/.test(JSON.stringify(items)), 'items carry no answer key');

    // Answers and the returned result
    const sr = await vpost('/pac/v1/answers', { authorization: ar.authorization, answers: {} });
    check('answers', sr.ok, `answers: status ${sr.status}`);
    check('answers_no_cookies', !sr.headers.get('set-cookie'), 'the answers endpoint sets no cookies');
    if (role === 'scorer') {
      const sj = await sr.clone().json().catch(() => null);
      check('score_to_frame', Number.isFinite(sj?.score) && Number.isFinite(sj?.max_score), 'the score comes back to the frame, for the student to see');
    }
    check('reject_replay', (await vpost('/pac/v1/answers', { authorization: ar.authorization, answers: {} })).status === 403, 'the same authorization cannot be used twice');
    let rec;
    for (let t = 0; t <= (o.waitMs ?? 5000) && !rec; t += 500) {
      rec = (await feed(k.lookupId)).find((r) => r.kind === 'assessment' || r.kind === 'check');
      if (!rec) await new Promise((r) => setTimeout(r, 500));
    }
    if (check('result_returned', rec, 'the result reaches the operator\'s feed under the student\'s lookup ID')) {
      const signer = role === 'scorer' ? rec.scorer_key_id : rec.vendor_key_id;
      const ve = reg ? reg.validAt(signer ?? '', rec.date).entry : listed.find((e) => e.key_id === signer && e.type !== 'scoring_package');
      const keyOk = role === 'scorer' ? ve?.type === 'scorer' && ve.scorer_id === scorerEntry?.scorer_id : ve?.type === 'vendor_key' && ve.vendor_id === a.vendor_id;
      check('result_key', keyOk && rec.vendor_id === a.vendor_id, reg ? `signed by the ${role}'s key in the steward-checked registry` : `signed by a key the operator's registry mirror lists for the ${role} (pass --steward-key to check the list)`);
      let p = null;
      try { p = ve ? core.openRecord(rec, ak.secret, core.fromB64u(ve.public_key)) : null; } catch { p = null; }
      const pe = p ? validate('record-plaintext', p) : ['could not open'];
      const pid = p?.type === 'check_result' ? p.check_id : p?.assessment_id;
      check('result_sealed', (p?.type === 'assessment_result' || p?.type === 'check_result') && pid === a.assessment_id && p.vendor_id === a.vendor_id, 'sealed to the per-assessment key and signed');
      if (role === 'scorer') check('result_package', p?.package === claims0.package && Array.isArray(p?.answers), 'the result names the package and carries the answers');
      check('result_schema', !pe.length, pe.join('; ') || 'matches record-plaintext.json');
      check('result_anonymous', p && !JSON.stringify(p).includes(k.lookupId), 'no lookup ID in the result');
    }
  } finally {
    ak.secret.fill(0);
    check('cleanup', (await post(`/profiles/${k.lookupId}`, { signature: core.signCanonical({ action: 'delete_profile', lookup_id: k.lookupId }, k.signSecret) }, 'DELETE')).status === 200, 'the throwaway profile is deleted');
  }
  return results;
}

/** Parses a Content-Security-Policy header into { directive: [sources] }. */
export function parseCsp(header) {
  const out = {};
  for (const part of (header ?? '').split(';')) {
    const [name, ...src] = part.trim().split(/\s+/).filter(Boolean);
    if (name && !(name.toLowerCase() in out)) out[name.toLowerCase()] = src;
  }
  return out;
}

/**
 * Black-box checks of an operator's course-mode client release: the signed release manifest, the
 * served files against it, and the page's isolation (CSP, referrer, no third-party hosts). Reads only.
 * @param {string} operatorBase operator API URL
 * @param {{ fetch?: typeof fetch, stewardKey?: Uint8Array }} [o]
 */
export async function checkClient(operatorBase, o = {}) {
  const { f, results, check, get } = harness(operatorBase, o);
  const entry = await (await get('/operator.json')).json().catch(() => null);
  if (!check('client.entry', entry?.client_manifest_url && entry?.course_mode_origin && entry?.auth_key, 'operator.json names the client release manifest')) return results;
  const origin = new URL(entry.course_mode_origin).origin;
  const api = new URL(entry.feed_endpoint).origin;
  check('client.manifest_location', entry.client_manifest_url === `${origin}/.well-known/pac/client-release.json`, 'the manifest is at /.well-known/pac/client-release.json on the course-mode origin');

  const mr = await f(entry.client_manifest_url);
  const bytes = new Uint8Array(await mr.arrayBuffer());
  let manifest = null;
  try { manifest = JSON.parse(new TextDecoder().decode(bytes)); } catch { manifest = null; }
  const me = manifest ? validate('client-release', manifest) : ['not JSON'];
  if (!check('client.manifest_schema', mr.ok && !me.length, me.join('; ') || 'matches client-release.json')) return results;
  check('client.manifest_canonical', new TextDecoder().decode(bytes) === core.canonicalJson(manifest), 'served as canonical JSON, so its hash can be pinned');
  const sig = await (await f(`${entry.client_manifest_url}.sig`)).json().catch(() => null);
  check('client.manifest_signed', sig?.key_id === entry.auth_key.key_id && core.verifyBytes(bytes, sig.signature ?? '', core.fromB64u(entry.auth_key.public_key)),
    'detached signature by the operator\'s key');
  check('client.source', /^[0-9a-f]{40}$/.test(manifest.source.commit), `names the source commit it was built from: ${manifest.source.commit}`);

  const bad = [];
  for (const file of manifest.files) {
    const r = await f(`${origin}${file.path}`);
    const h = core.toHex(await core.sha256(new Uint8Array(await r.arrayBuffer())));
    if (!r.ok || h !== file.sha256) bad.push(file.path);
  }
  check('client.files', !bad.length, bad.length ? `differ from the manifest: ${bad.join(', ')}` : `${manifest.files.length} files match the manifest`);

  const page = await f(`${origin}/`);
  const html = await page.text();
  const index = manifest.files.find((x) => x.path === '/index.html');
  check('client.index', index && core.toHex(await core.sha256(new TextEncoder().encode(html))) === index.sha256, 'the page at / is the released index.html');
  const csp = parseCsp(page.headers.get('content-security-policy'));
  const hosts = (srcs) => (srcs ?? []).filter((s) => !/^'|^(data|blob):$/.test(s));
  check('client.csp_script', csp['script-src'] && !hosts(csp['script-src']).length && !csp['script-src'].some((s) => /unsafe-(inline|eval)/.test(s)), `script-src: ${(csp['script-src'] ?? ['missing']).join(' ')}`);
  const connect = hosts(csp['connect-src']).map((s) => s.replace(/\/$/, ''));
  check('client.csp_connect', csp['connect-src'] && connect.every((s) => s === api), `connect-src allows only the operator API: ${(csp['connect-src'] ?? ['missing']).join(' ')}`);
  check('client.csp_default', csp['default-src']?.length === 1 && ["'none'", "'self'"].includes(csp['default-src'][0]), `default-src: ${(csp['default-src'] ?? ['missing']).join(' ')}`);
  check('client.csp_ancestors', csp['frame-ancestors'] && !csp['frame-ancestors'].includes('*'), `frame-ancestors: ${(csp['frame-ancestors'] ?? ['missing']).join(' ')}`);
  const list = await (await get('/registry/vendors')).json().catch(() => null);
  let reg = null;
  if (o.stewardKey && list) reg = await openRegistry(list, o.stewardKey).catch(() => null);
  const today = new Date().toISOString().slice(0, 10);
  const framed = reg ? [...reg.vendors(today), ...reg.scorers(today)] : (list?.list?.entries ?? []).map((e) => e.entry).filter((e) => e.type === 'vendor_key' || e.type === 'scorer');
  const vendorOrigins = new Set(framed.map((e) => new URL(e.origin).origin));
  const frames = hosts(csp['frame-src']).map((s) => new URL(s).origin);
  check('client.csp_frames', frames.every((s) => vendorOrigins.has(s)), frames.length ? `frame-src only registered vendors and scorers: ${frames.join(' ')}` : 'no frames');
  check('client.referrer', page.headers.get('referrer-policy') === 'no-referrer', 'Referrer-Policy: no-referrer');
  check('client.nosniff', page.headers.get('x-content-type-options') === 'nosniff', 'X-Content-Type-Options: nosniff');
  const external = [...html.matchAll(/(?:src|href)\s*=\s*["']?(https?:)?\/\/([^"'\s>/]+)/gi)].map((m) => m[2]).filter((h) => h !== new URL(origin).host);
  check('client.no_third_party', !external.length, external.length ? `loads from: ${external.join(', ')}` : 'the page loads nothing from other hosts');
  return results;
}

/**
 * Black-box checks of a university connector from outside: what anyone on the internet can reach.
 * The keys it publishes, refusal of unregistered platforms and forged launches, session and admin
 * guards, the anonymous Canvas configuration, and the security headers on its pages. Changes nothing.
 * @param {string} base connector URL @param {{ fetch?: typeof fetch }} [o]
 */
export async function checkConnector(base, o = {}) {
  const { f, results, check, get } = harness(base, o);
  const url = base.replace(/\/$/, '');
  const form = (p, fields) => f(`${url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });
  const refused = (r) => r.status >= 400 && r.status < 500 && !r.headers.get('location');

  const jwks = await (await get('/lti/jwks')).json().catch(() => null);
  const keys = jwks?.keys ?? [];
  check('connector.jwks', keys.length && keys.every((k) => k.kty === 'RSA' && k.n && k.e && k.kid), 'publishes its LTI tool key as an RSA JWK with a kid');
  check('connector.jwks_public', keys.length && keys.every((k) => !['d', 'p', 'q', 'dp', 'dq', 'qi', 'k'].some((x) => x in k)), 'no private key fields');
  check('connector.key_size', keys.length && keys.every((k) => core.fromB64u(k.n).length >= 256), 'RSA keys of at least 2048 bits');

  const cfg = await (await get('/lti/config.json')).json().catch(() => null);
  const levels = cfg?.extensions?.map((e) => e.privacy_level) ?? [];
  if (cfg) check('connector.anonymous', levels.length && levels.every((v) => v === 'anonymous'), `its Canvas configuration asks for no names or emails: privacy_level ${levels.join(', ') || 'missing'}`);

  const login = await form('/lti/login', { iss: 'https://unregistered.invalid', login_hint: 'x', target_link_uri: `${url}/lti/launch`, client_id: 'x' });
  check('connector.login_unregistered', refused(login), `an unregistered platform's login is refused: status ${login.status}`);
  const page = await login.text();
  const csp = parseCsp(login.headers.get('content-security-policy'));
  check('connector.headers', login.headers.get('referrer-policy') === 'no-referrer' && csp['default-src']?.[0] === "'none'" && login.headers.get('x-content-type-options') === 'nosniff', 'pages send no referrer, a default-src \'none\' CSP and nosniff');
  check('connector.no_cors', !login.headers.get('access-control-allow-origin'), 'pages cannot be read cross-origin');
  check('connector.no_detail', !/stack|at \w+ \(|Error:/.test(page), 'error pages do not show internals');

  const enc = (v) => core.toB64u(new TextEncoder().encode(JSON.stringify(v)));
  const none = `${enc({ alg: 'none', typ: 'JWT' })}.${enc({ iss: 'https://canvas.instructure.com', aud: 'x', sub: 'x', exp: 9999999999 })}.`;
  const l1 = await form('/lti/launch', { id_token: none, state: 'x' });
  check('connector.launch_unsigned', refused(l1), `an unsigned launch (alg none) is refused: status ${l1.status}`);
  const l2 = await form('/lti/launch', { id_token: 'not.a.jwt', state: 'x' });
  check('connector.launch_garbage', refused(l2), `a malformed launch is refused: status ${l2.status}`);
  const l3 = await form('/lti/launch', {});
  check('connector.launch_empty', refused(l3), `a launch without a token is refused: status ${l3.status}`);
  const dl = await form('/lti/deeplink/submit', { session: 'forged', items: 'reading|x|1|1' });
  check('connector.deeplink_session', refused(dl), `a deep-link submission without a session is refused: status ${dl.status}`);
  const ss = await form('/staff/sync', { session: 'forged' });
  check('connector.staff_session', refused(ss), `staff actions need a launch session: status ${ss.status}`);
  for (const p of ['/admin', '/admin/audit', '/admin/context?platform=x&context=y']) {
    const r = await f(`${url}${p}`, { redirect: 'manual' });
    const body = await r.text();
    check(`connector.admin_guard${p === '/admin' ? '' : p.replace(/\?.*/, '').replace('/admin', '')}`, r.status === 401 && !/<table/.test(body), `${p} needs the admin sign-in: status ${r.status}`);
  }
  const bad = await form('/admin/login', { password: core.toB64u(core.randomBytes(12)) });
  check('connector.admin_password', bad.status === 401 && !bad.headers.get('set-cookie'), 'a wrong admin password is refused and sets no cookie');
  return results;
}
