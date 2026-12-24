// Vendor assessment end to end, in one process: mock LMS, dev operator, sample vendor (option A
// endpoints), a steward-signed registry, and the connector on a D1-shaped database. Routed by host
// through egress control.
import { describe, expect, it, beforeAll } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { SignJWT, exportJWK, generateKeyPair, decodeJwt } from 'jose';
import * as core from '@pacport/core';
import { loadWordLists } from '@pacport/core/wordlists';
import { countersign, makeEntry, openRegistry, signList } from '@pacport/registry';
import { buildLog, cosignCheckpoint } from '@pacport/registry/log';
import { createVendor } from '@pacport/vendor-sdk';
import { createConnector } from '../src/app.js';
import { importCodeKey } from '../src/codes.js';
import { asyncDb } from '../src/db.js';
import { bodyText } from '../src/feed.js';
import { fakeD1 } from './fake-d1.js';
import { testDb } from './test-db.js';
import { createOperator } from '../../dev-operator/src/app.js';
import { openStore } from '../../dev-operator/src/store.js';
import { createVendorApp } from '../../dev-vendor/src/app.js';

const LMS = 'https://lms.test', CONN = 'https://connector.test', OPS = 'https://operator.test', CLIENT = 'https://client.test', VENDOR = 'https://vendor.test';
const ISS = 'https://canvas.instructure.com', CLIENT_ID = '10000000000001', DEPLOY = '1:abc';
const MT = 'https://purl.imsglobal.org/spec/lti/claim/message_type';
const ROLES = 'https://purl.imsglobal.org/spec/lti/claim/roles';
const CTX = 'https://purl.imsglobal.org/spec/lti/claim/context';
const INSTRUCTOR = ['http://purl.imsglobal.org/vocab/lis/v2/membership#Instructor'];
const LEARNER = ['http://purl.imsglobal.org/vocab/lis/v2/membership#Learner'];
const vendorAssessments = JSON.parse(readFileSync(new URL('../../dev-vendor/data/assessments.json', import.meta.url), 'utf8'));
const st = (f) => ({ body: readFileSync(new URL(`../../dev-vendor/static/${f}`, import.meta.url), 'utf8'), type: 'text/plain' });

let lmsKeys, conn, operator, vendorApp, scores = [], outbound = [];
const steward = core.newSigningKey(), opKey = core.newSigningKey(), vendorKey = core.newSigningKey(), witness = core.newSigningKey();
let registryDoc, registryView, registryLogDir, connDb;

const route = async (req) => {
  const host = new URL(req.url).host;
  outbound.push(host);
  if (host === 'lms.test') {
    const u = new URL(req.url);
    if (u.pathname === '/jwks') return Response.json({ keys: [{ ...(await exportJWK(lmsKeys.publicKey)), kid: 'lms1', alg: 'RS256' }] });
    if (u.pathname === '/token') return Response.json({ access_token: 'tok', expires_in: 3600 });
    const m = u.pathname.match(/^\/lineitems\/(\d+)\/scores$/);
    if (m) { scores.push({ lineitem: m[1], ...(await req.json()) }); return new Response(null, { status: 204 }); }
  }
  if (host === 'operator.test') return operator(req);
  if (host === 'vendor.test') return vendorApp(req);
  if (host === 'client.test') return new Response('{"format":"pac-client-release/1"}');
  throw new Error('unrouted ' + host);
};
const baseFetch = (url, init) => route(new Request(url, init));

async function launch(claims) {
  const login = await conn.handle(new Request(`${CONN}/lti/login?iss=${encodeURIComponent(ISS)}&client_id=${CLIENT_ID}&login_hint=x&target_link_uri=${encodeURIComponent(CONN + '/lti/launch')}`));
  const auth = new URL(login.headers.get('location'));
  const idToken = await new SignJWT({ nonce: auth.searchParams.get('nonce'), 'https://purl.imsglobal.org/spec/lti/claim/version': '1.3.0', 'https://purl.imsglobal.org/spec/lti/claim/deployment_id': DEPLOY, ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'lms1' }).setIssuer(ISS).setAudience(CLIENT_ID).setIssuedAt().setExpirationTime('5m').sign(lmsKeys.privateKey);
  return conn.handle(new Request(`${CONN}/lti/launch`, { method: 'POST', body: new URLSearchParams({ id_token: idToken, state: auth.searchParams.get('state') }) }));
}
const postTo = (handler, url, body) => handler(new Request(url, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }));

beforeAll(async () => {
  lmsKeys = await generateKeyPair('RS256', { modulusLength: 2048, extractable: true });
  const today = new Date().toISOString().slice(0, 10);
  registryDoc = await signList([
    countersign(await makeEntry('operator', opKey.secret, { operator_id: 'dev-operator', name: 'Dev', course_mode_origin: CLIENT, feed_endpoint: OPS }, '2026-01-01'), steward.secret),
    countersign(await makeEntry('vendor_key', vendorKey.secret, { vendor_id: 'sample-vendor', name: 'Sample Vendor', origin: VENDOR }, '2026-01-01'), steward.secret),
  ], steward.secret, today);
  registryView = await openRegistry(registryDoc, steward.pub);
  const logFiles = buildLog(registryDoc.list.entries, { origin: 'registry.test', stewardSecret: steward.secret });
  logFiles.set('checkpoint', cosignCheckpoint(/** @type {string} */ (logFiles.get('checkpoint')), { name: 'witness.test', secret: witness.secret }));
  registryLogDir = mkdtempSync(join(tmpdir(), 'pac-log-'));
  for (const [path, body] of logFiles) { mkdirSync(dirname(join(registryLogDir, path)), { recursive: true }); writeFileSync(join(registryLogDir, path), body); }
  operator = await createOperator({ db: openStore(':memory:'), operatorId: 'dev-operator', publicUrl: OPS, courseModeOrigin: CLIENT,
    authSecret: opKey.secret, bundlesDir: '/nonexistent', checks: {},
    assessments: [{ vendor_id: 'sample-vendor', assessment_id: 'pond-quiz-1', title: 'Pond Life Quiz' }],
    registry: async () => registryView, registryDoc: () => registryDoc, registryLogDir });
  const vendor = await createVendor({ vendorId: 'sample-vendor', secret: vendorKey.secret, registry: async () => registryView, fetch: baseFetch });
  vendorApp = createVendorApp({ vendor, assessments: vendorAssessments, staticFiles: { 'frame.html': st('frame.html'), 'frame.js': st('frame.js'), 'frame.css': st('frame.css') } });
  const { privateKey, publicKey } = await generateKeyPair('RS256', { modulusLength: 2048, extractable: true });
  conn = await createConnector({
    config: {
      public_url: CONN,
      platforms: [{ id: 'lms', issuer: ISS, client_id: CLIENT_ID, deployment_ids: [DEPLOY], auth_endpoint: `${LMS}/authorize`, token_endpoint: `${LMS}/token`, jwks_url: `${LMS}/jwks` }],
      operators: [{ id: 'dev-operator', registry_url: `${OPS}/operator.json` }],
      registry: { log_url: `${OPS}/registry/log`, origin: 'registry.test', steward_key: core.toB64u(steward.pub), witnesses: [{ name: 'witness.test', key: core.toB64u(witness.pub) }] },
    },
    db: (connDb = process.env.PAC_TEST_DB ? await testDb() : fakeD1()), codeKey: await importCodeKey(core.toB64u(core.randomBytes(32))),
    toolKey: { privateJwk: { ...(await exportJWK(privateKey)), kid: 't1', alg: 'RS256' }, publicJwk: { ...(await exportJWK(publicKey)), kid: 't1', alg: 'RS256' } },
    adminPassword: 'pw', wordLists: loadWordLists('v1'), staticFiles: {}, baseFetch,
  });
});

describe('vendor assessment end to end', () => {
  let custom, code, auth, assessKeys;

  it('instructor places a graded vendor assessment', async () => {
    const r = await launch({ sub: 'teacher-1', [MT]: 'LtiDeepLinkingRequest', [ROLES]: INSTRUCTOR, [CTX]: { id: 'course-Q' },
      'https://purl.imsglobal.org/spec/lti-dl/claim/deep_linking_settings': { deep_link_return_url: `${LMS}/dl-return`, accept_types: ['ltiResourceLink'] } });
    const html = await r.text();
    expect(html).toContain('Pond Life Quiz');
    const dl = html.match(/name="dl" value="([^"]+)"/)[1];
    const sub = await conn.handle(new Request(`${CONN}/lti/deeplink/submit`, { method: 'POST', body: new URLSearchParams({ dl, item: 'assessment|sample-vendor|pond-quiz-1', graded: '1' }) }));
    const item = decodeJwt((await sub.text()).match(/name="JWT" value="([^"]+)"/)[1])['https://purl.imsglobal.org/spec/lti-dl/claim/content_items'][0];
    expect(item.custom).toEqual({ pac_kind: 'assessment', pac_vendor: 'sample-vendor', pac_assessment: 'pond-quiz-1' });
    expect(item.lineItem.resourceId).toBe('sample-vendor/pond-quiz-1');
    custom = item.custom;
  });

  it('student launch sends the code to the assessment path in the fragment only', async () => {
    const r = await launch({ sub: 'student-9', [MT]: 'LtiResourceLinkRequest', [ROLES]: LEARNER, [CTX]: { id: 'course-Q' },
      'https://purl.imsglobal.org/spec/lti/claim/resource_link': { id: 'rl-q', title: 'Quiz' },
      'https://purl.imsglobal.org/spec/lti/claim/custom': custom,
      'https://purl.imsglobal.org/spec/lti-ags/claim/endpoint': { scope: ['https://purl.imsglobal.org/spec/lti-ags/scope/score'], lineitem: `${LMS}/lineitems/31` } });
    const html = await r.text();
    expect(html.match(/data-path="([^"]+)"/)[1]).toBe('/assessment/sample-vendor/pond-quiz-1');
    code = core.normalizeCode(new URLSearchParams(html.match(/data-fragment="([^"]+)"/)[1].replace(/&amp;/g, '&')).get('c'));
  });

  it('operator issues an anonymous authorization only to the profile holder', async () => {
    const k = await core.deriveProfile(code);
    expect((await postTo(operator, `${OPS}/profiles`, { lookup_id: k.lookupId, sign_pub: core.toB64u(k.signPub), enc_pub: core.toB64u(k.encPub) })).status).toBe(201);
    assessKeys = await core.deriveAssessmentKeys(code, 'sample-vendor', 'pond-quiz-1');
    const body = { lookup_id: k.lookupId, vendor_id: 'sample-vendor', assessment_id: 'pond-quiz-1', assess_pub: core.toB64u(assessKeys.pub) };
    const forged = await postTo(operator, `${OPS}/authorizations`, { ...body, signature: core.signCanonical({ action: 'authorize', ...body }, core.newSigningKey().secret) });
    expect(forged.status).toBe(403);
    const r = await postTo(operator, `${OPS}/authorizations`, { ...body, signature: core.signCanonical({ action: 'authorize', ...body }, k.signSecret) });
    expect(r.status).toBe(201);
    auth = await r.json();
    expect(auth.frame_url).toBe(`${VENDOR}/pac/v1/frame`);
    const { claims } = core.decodeAuthorization(auth.authorization);
    expect(JSON.stringify(claims)).not.toContain(k.lookupId);
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(4 * 3600);
  });

  it('vendor frame is framable only by certified course-mode origins', async () => {
    const r = await vendorApp(new Request(`${VENDOR}/pac/v1/frame`));
    expect(r.headers.get('content-security-policy')).toContain(`frame-ancestors ${CLIENT}`);
    expect(await r.text()).toContain(`data-parents="[&quot;${CLIENT}&quot;]"`);
  });

  it('vendor shows items without answers, scores in memory and returns a sealed result once', async () => {
    const items = await (await postTo(vendorApp, `${VENDOR}/pac/v1/items`, { authorization: auth.authorization })).json();
    expect(items.items).toHaveLength(4);
    expect(JSON.stringify(items)).not.toContain('"answer"');
    const answers = [{ id: 'q1', value: 1 }, { id: 'q2', value: [3, 0, 1] }, { id: 'q3', value: 6 }, { id: 'q4', value: 'frog' }];
    const r = await postTo(vendorApp, `${VENDOR}/pac/v1/answers`, { authorization: auth.authorization, answers });
    expect(await r.json()).toEqual({ status: 'received' });
    expect((await postTo(vendorApp, `${VENDOR}/pac/v1/answers`, { authorization: auth.authorization, answers })).status).toBe(403);
  });

  it('operator stores the result without reading it, and refuses forged or replayed returns', async () => {
    const feed = await operator(new Request(`${OPS}/feed/prefix/${(await core.deriveProfile(code)).lookupId.slice(0, 3)}`));
    const rec = (await bodyText(feed)).split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((x) => x.kind === 'assessment');
    expect(rec).toMatchObject({ vendor_id: 'sample-vendor', vendor_key_id: await core.keyId(vendorKey.pub) });
    expect(rec.assessment_id).toBeUndefined();
    expect(core.openRecord(rec, assessKeys.secret, vendorKey.pub)).toMatchObject({ type: 'assessment_result', score: 3, max_score: 4 });
    const { claims } = core.decodeAuthorization(auth.authorization);
    const again = await postTo(operator, `${OPS}/results`, { handle: claims.handle, assessment_id: 'pond-quiz-1', ciphertext: rec.ciphertext, signature: rec.signature, vendor_key_id: rec.vendor_key_id });
    expect(again.status).toBe(404); // handle retired
  });

  it('connector verifies the vendor signature against the registry, decrypts and posts the grade', async () => {
    outbound = [];
    const out = await conn.syncAll();
    expect(out['dev-operator']).toMatchObject({ stored: 2, failed: 0 });
    expect(scores).toEqual([expect.objectContaining({ lineitem: '31', userId: 'student-9', scoreGiven: 75, scoreMaximum: 100 })]);
    expect(new Set(outbound)).toEqual(new Set(['operator.test', 'lms.test'])); // never the vendor
  });

  it('a vendor key registered after the connector cached the registry is picked up at once', async () => {
    await conn.syncAll(); // the registry is now cached, and fresh for an hour
    // The vendor rotates its key: the new key is added to the log and the old one revoked from today.
    const newKey = core.newSigningKey(), today = new Date().toISOString().slice(0, 10);
    const entries = [...registryDoc.list.entries,
      countersign(await makeEntry('revocation', steward.secret, { revoked_key_id: await core.keyId(vendorKey.pub), revoked_from: today, reason: 'rotated' }, today), steward.secret),
      countersign(await makeEntry('vendor_key', newKey.secret, { vendor_id: 'sample-vendor', name: 'Sample Vendor', origin: VENDOR }, today), steward.secret)];
    registryDoc = await signList(entries, steward.secret, today);
    registryView = await openRegistry(registryDoc, steward.pub);
    const logFiles = buildLog(entries, { origin: 'registry.test', stewardSecret: steward.secret });
    logFiles.set('checkpoint', cosignCheckpoint(/** @type {string} */ (logFiles.get('checkpoint')), { name: 'witness.test', secret: witness.secret }));
    for (const [path, body] of logFiles) { mkdirSync(dirname(join(registryLogDir, path)), { recursive: true }); writeFileSync(join(registryLogDir, path), body); }
    const vendor = await createVendor({ vendorId: 'sample-vendor', secret: newKey.secret, registry: async () => registryView, fetch: baseFetch });
    vendorApp = createVendorApp({ vendor, assessments: vendorAssessments, staticFiles: { 'frame.html': st('frame.html'), 'frame.js': st('frame.js'), 'frame.css': st('frame.css') } });

    const k = await core.deriveProfile(code);
    const body = { lookup_id: k.lookupId, vendor_id: 'sample-vendor', assessment_id: 'pond-quiz-1', assess_pub: core.toB64u(assessKeys.pub) };
    const a = await (await postTo(operator, `${OPS}/authorizations`, { ...body, signature: core.signCanonical({ action: 'authorize', ...body }, k.signSecret) })).json();
    const answers = [{ id: 'q1', value: 1 }, { id: 'q2', value: [3, 0, 1] }, { id: 'q3', value: 6 }, { id: 'q4', value: 'pike' }];
    expect(await (await postTo(vendorApp, `${VENDOR}/pac/v1/answers`, { authorization: a.authorization, answers })).json()).toEqual({ status: 'received' });
    const out = await conn.syncAll();
    expect(out['dev-operator']).toMatchObject({ stored: 1, failed: 0 });
  });

  it('a stored result is not checked again after its key is revoked', async () => {
    // The old vendor key, revoked from today above, signed the first result today. Read the whole feed again.
    await asyncDb(connDb).prepare('UPDATE feed_state SET since = ?').run('0000-00-00');
    const out = await conn.syncAll();
    expect(out['dev-operator']).toMatchObject({ stored: 0, failed: 0 });
    expect(out['dev-operator'].seen).toBeGreaterThan(0);
  });
});
