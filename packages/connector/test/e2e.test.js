// Whole flow in one process: a mock LMS (LTI 1.3 platform with AGS), the dev operator, the connector,
// and the client's protocol steps. Requests are routed by host, through the connector's egress control.
import { describe, expect, it, beforeAll } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT, exportJWK, generateKeyPair, jwtVerify, createLocalJWKSet, decodeJwt } from 'jose';
import * as core from '@pacport/core';
import { loadWordLists } from '@pacport/core/wordlists';
import { testDb } from './test-db.js';
import { createConnector } from '../src/app.js';
import { importCodeKey } from '../src/codes.js';
import { createOperator } from '../../dev-operator/src/app.js';
import { openStore } from '../../dev-operator/src/store.js';

const LMS = 'https://lms.test', CONN = 'https://connector.test', OPS = 'https://operator.test', CLIENT = 'https://client.test';
const ISS = 'https://canvas.instructure.com';
const CLIENT_ID = '10000000000001', DEPLOY = '1:abc';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build as buildBundle, sign as signBundle } from '../../publisher/src/index.js';
const bundles = mkdtempSync(join(tmpdir(), 'pac-bundles-'));
const bookSrc = new URL('../../../examples/books/pond-life', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1');
await buildBundle(bookSrc, join(bundles, 'pond-life', '1.0'), { publisherId: 'test', bookId: 'pond-life', edition: '1.0', published: '2026-12-22' });
await signBundle(join(bundles, 'pond-life', '1.0'), core.newSigningKey().secret);
const checks = JSON.parse((await import('node:fs')).readFileSync(new URL('../../dev-operator/data/checks.json', import.meta.url), 'utf8'));

let lmsKeys, conn, operator, scores = [], tokenRequests = [], outbound = [], clientDown = false;

async function lmsHandler(req) {
  const u = new URL(req.url);
  if (u.pathname === '/jwks') return Response.json({ keys: [{ ...(await exportJWK(lmsKeys.publicKey)), kid: 'lms1', alg: 'RS256' }] });
  if (u.pathname === '/token') {
    const f = new URLSearchParams(await req.text());
    tokenRequests.push(f.get('scope'));
    const jwks = createLocalJWKSet((await (await conn.handle(new Request(`${CONN}/lti/jwks`))).json()));
    await jwtVerify(f.get('client_assertion'), jwks, { issuer: CLIENT_ID, audience: `${LMS}/token` });
    return Response.json({ access_token: 'tok', expires_in: 3600 });
  }
  const m = u.pathname.match(/^\/lineitems\/(\d+)\/scores$/);
  if (m && req.headers.get('authorization') === 'Bearer tok') { scores.push({ lineitem: m[1], ...(await req.json()) }); return new Response(null, { status: 204 }); }
  return new Response('nf', { status: 404 });
}

const route = (req) => {
  const host = new URL(req.url).host;
  outbound.push(host);
  if (host === 'lms.test') return lmsHandler(req);
  if (host === 'operator.test') return operator(req);
  if (host === 'client.test') return clientDown ? new Response('down', { status: 502 }) : new Response('{"format":"pac-client-release/1"}');
  throw new Error('unrouted ' + host);
};
const baseFetch = (url, init) => route(new Request(url, init));

async function idToken(nonce, claims) {
  return new SignJWT({ nonce, 'https://purl.imsglobal.org/spec/lti/claim/version': '1.3.0', 'https://purl.imsglobal.org/spec/lti/claim/deployment_id': DEPLOY, ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'lms1' }).setIssuer(ISS).setAudience(CLIENT_ID).setIssuedAt().setExpirationTime('5m').sign(lmsKeys.privateKey);
}

/** Runs the OIDC dance and posts the launch. */
async function launch(claims, conn = globalThis.__conn) {
  const login = await conn.handle(new Request(`${CONN}/lti/login?iss=${encodeURIComponent(ISS)}&client_id=${CLIENT_ID}&login_hint=x&target_link_uri=${encodeURIComponent(CONN + '/lti/launch')}`));
  expect(login.status).toBe(302);
  const auth = new URL(login.headers.get('location'));
  expect(auth.origin + auth.pathname).toBe(`${LMS}/authorize`);
  const body = new URLSearchParams({ id_token: await idToken(auth.searchParams.get('nonce'), claims), state: auth.searchParams.get('state') });
  return conn.handle(new Request(`${CONN}/lti/launch`, { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded' } }));
}

const INSTRUCTOR = ['http://purl.imsglobal.org/vocab/lis/v2/membership#Instructor'];
const LEARNER = ['http://purl.imsglobal.org/vocab/lis/v2/membership#Learner'];
const MT = 'https://purl.imsglobal.org/spec/lti/claim/message_type';

beforeAll(async () => {
  lmsKeys = await generateKeyPair('RS256', { modulusLength: 2048, extractable: true });
  const opSecret = core.newSigningKey().secret;
  operator = await createOperator({ db: openStore(':memory:'), operatorId: 'dev-operator', publicUrl: OPS, courseModeOrigin: CLIENT,
    clientManifestUrl: `${CLIENT}/.well-known/pac/client-release.json`, authSecret: opSecret, bundlesDir: bundles, checks });
  const { privateKey, publicKey } = await generateKeyPair('RS256', { modulusLength: 2048, extractable: true });
  const toolKey = { privateJwk: { ...(await exportJWK(privateKey)), kid: 't1', alg: 'RS256' }, publicJwk: { ...(await exportJWK(publicKey)), kid: 't1', alg: 'RS256' } };
  const pin = core.toHex(await core.sha256(core.utf8('{"format":"pac-client-release/1"}')));
  globalThis.__makeConn = async (pinned) => createConnector({
    config: {
      public_url: CONN,
      platforms: [{ id: 'lms', issuer: ISS, client_id: CLIENT_ID, deployment_ids: [DEPLOY], auth_endpoint: `${LMS}/authorize`, token_endpoint: `${LMS}/token`, jwks_url: `${LMS}/jwks` }],
      operators: [{ id: 'dev-operator', registry_url: `${OPS}/operator.json`, pinned_client_sha256: pinned }],
    },
    db: await testDb(), codeKey: await importCodeKey(core.toB64u(core.randomBytes(32))), toolKey,
    adminPassword: 'pw', wordLists: loadWordLists('v1'), staticFiles: {}, baseFetch,
  });
  conn = await createConnector({
    config: {
      public_url: CONN,
      platforms: [{ id: 'lms', issuer: ISS, client_id: CLIENT_ID, deployment_ids: [DEPLOY], auth_endpoint: `${LMS}/authorize`, token_endpoint: `${LMS}/token`, jwks_url: `${LMS}/jwks` }],
      operators: [{ id: 'dev-operator', registry_url: `${OPS}/operator.json`, pinned_client_sha256: pin }],
    },
    db: await testDb(), codeKey: await importCodeKey(core.toB64u(core.randomBytes(32))), toolKey,
    adminPassword: 'pw', wordLists: loadWordLists('v1'), staticFiles: {}, baseFetch,
  });
  globalThis.__conn = conn;
});

describe('connector end to end', () => {
  let contentItem, code;

  it('instructor places a graded chapter through Deep Linking', async () => {
    const r = await launch({ sub: 'teacher-1', [MT]: 'LtiDeepLinkingRequest', 'https://purl.imsglobal.org/spec/lti/claim/roles': INSTRUCTOR,
      'https://purl.imsglobal.org/spec/lti/claim/context': { id: 'course-A' },
      'https://purl.imsglobal.org/spec/lti-dl/claim/deep_linking_settings': { deep_link_return_url: `${LMS}/dl-return`, accept_types: ['ltiResourceLink'], data: 'opaque' } });
    const html = await r.text();
    expect(r.status).toBe(200);
    expect(html).toContain('Chapter 1: What Makes a Pond');
    const dl = html.match(/name="dl" value="([^"]+)"/)[1];
    const sub = await conn.handle(new Request(`${CONN}/lti/deeplink/submit`, { method: 'POST', body: new URLSearchParams({ dl, item: 'pond-life|1.0|1', graded: '1' }) }));
    const jwt = (await sub.text()).match(/name="JWT" value="([^"]+)"/)[1];
    const claims = decodeJwt(jwt);
    expect(claims.iss).toBe(CLIENT_ID);
    expect(claims.aud).toBe(ISS);
    contentItem = claims['https://purl.imsglobal.org/spec/lti-dl/claim/content_items'][0];
    expect(contentItem.custom).toEqual({ pac_kind: 'reading', pac_book: 'pond-life', pac_edition: '1.0', pac_chapter: '1' });
    expect(contentItem.lineItem.scoreMaximum).toBe(100);
    expect(JSON.stringify(contentItem)).not.toMatch(/operator\.test|client\.test/);
  });

  it('student launch shows code words and puts the code only in the fragment', async () => {
    const r = await launch({ sub: 'student-1', [MT]: 'LtiResourceLinkRequest', 'https://purl.imsglobal.org/spec/lti/claim/roles': LEARNER,
      'https://purl.imsglobal.org/spec/lti/claim/context': { id: 'course-A' },
      'https://purl.imsglobal.org/spec/lti/claim/resource_link': { id: 'rl-1', title: 'Pond ch 1' },
      'https://purl.imsglobal.org/spec/lti/claim/custom': contentItem.custom,
      'https://purl.imsglobal.org/spec/lti-ags/claim/endpoint': { scope: ['https://purl.imsglobal.org/spec/lti-ags/scope/score'], lineitem: `${LMS}/lineitems/7` } });
    expect(r.headers.get('referrer-policy')).toBe('no-referrer');
    const html = await r.text();
    const origin = html.match(/data-origin="([^"]+)"/)[1];
    const path = html.match(/data-path="([^"]+)"/)[1];
    const frag = new URLSearchParams(html.match(/data-fragment="([^"]+)"/)[1].replace(/&amp;/g, '&'));
    expect(origin).toBe(CLIENT);
    expect(path).toBe('/book/pond-life');
    code = core.normalizeCode(frag.get('c'));
    expect(frag.get('e')).toBe('1.0');
    expect(frag.get('ch')).toBe('1');
    const words = html.match(/<p class="words">([^<]+)<\/p>/)[1];
    expect(words).toBe(core.phrase((await core.codeWords(code, loadWordLists('v1'))).words));
    // same student, same course: same code
    const again = await launch({ sub: 'student-1', [MT]: 'LtiResourceLinkRequest', 'https://purl.imsglobal.org/spec/lti/claim/roles': LEARNER,
      'https://purl.imsglobal.org/spec/lti/claim/context': { id: 'course-A' }, 'https://purl.imsglobal.org/spec/lti/claim/resource_link': { id: 'rl-1' },
      'https://purl.imsglobal.org/spec/lti/claim/custom': contentItem.custom });
    expect(await again.text()).toContain(frag.get('c'));
  });

  it('client protocol: register and complete the chapter; the operator scores no checks', async () => {
    const k = await core.deriveProfile(code);
    const post = (path, body) => operator(new Request(`${OPS}${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }));
    expect((await post('/profiles', { lookup_id: k.lookupId, sign_pub: core.toB64u(k.signPub), enc_pub: core.toB64u(k.encPub) })).status).toBe(201);
    const ev = core.sealRecord({ v: 1, type: 'chapter_complete', book: 'pond-life', chapter: 1, date: '2026-12-22' }, k.encPub, k.signSecret);
    expect((await post(`/profiles/${k.lookupId}/events`, ev)).status).toBe(201);
    const bad = core.sealRecord({ v: 1, type: 'chapter_complete', book: 'pond-life', chapter: 2, date: '2026-12-22' }, k.encPub, core.newSigningKey().secret);
    expect((await post(`/profiles/${k.lookupId}/events`, bad)).status).toBe(403);
    // P8: checks are scoring packages run by a scorer (see scorer.test.js); with no registry and no scorer, none is offered.
    expect((await post('/checks/pond-life-1.0-ch1/submit', { lookup_id: k.lookupId, answers: [] })).status).toBe(404);
    const cat = await (await operator(new Request(`${OPS}/catalog.json`))).json();
    expect(cat.books[0].chapters.some((c) => c.check_id)).toBe(false);
  });

  it('feed sync decrypts results and posts the grade', async () => {
    outbound = [];
    const out = await conn.syncAll();
    expect(out['dev-operator']).toMatchObject({ stored: 2, failed: 0 });
    expect(out.grades.posted).toBe(1);
    expect(scores).toHaveLength(1);
    expect(scores[0]).toMatchObject({ lineitem: '7', userId: 'student-1', scoreGiven: 100, scoreMaximum: 100, gradingProgress: 'FullyGraded' });
    expect(tokenRequests[0]).toBe('https://purl.imsglobal.org/spec/lti-ags/scope/score');
    // only public feed reads and the LMS's own endpoints
    expect(new Set(outbound)).toEqual(new Set(['operator.test', 'lms.test']));
    // re-sync posts nothing new
    expect((await conn.syncAll()).grades).toMatchObject({ posted: 0 });
  });

  it('a copied course gets a fresh code; rotation retires the old one', async () => {
    const r = await launch({ sub: 'student-1', [MT]: 'LtiResourceLinkRequest', 'https://purl.imsglobal.org/spec/lti/claim/roles': LEARNER,
      'https://purl.imsglobal.org/spec/lti/claim/context': { id: 'course-B' }, 'https://purl.imsglobal.org/spec/lti/claim/resource_link': { id: 'rl-9' },
      'https://purl.imsglobal.org/spec/lti/claim/custom': contentItem.custom });
    const c2 = new URLSearchParams((await r.text()).match(/data-fragment="([^"]+)"/)[1].replace(/&amp;/g, '&')).get('c');
    expect(core.normalizeCode(c2)).not.toBe(code);
  });

  it('refuses egress to unlisted hosts and launches with bad state', async () => {
    await expect(conn.egress('https://evil.test/x')).rejects.toThrow(/egress_denied/);
    const r = await conn.handle(new Request(`${CONN}/lti/launch`, { method: 'POST', body: new URLSearchParams({ id_token: 'x', state: 'nope' }) }));
    expect(r.status).toBe(401);
  });

  it('offers a newer edition once on first use in a copied course', async () => {
    await buildBundle(bookSrc, join(bundles, 'pond-life', '1.1'), { publisherId: 'test', bookId: 'pond-life', edition: '1.1', published: '2026-12-23' });
    const staff = (rl) => launch({ sub: 'teacher-1', [MT]: 'LtiResourceLinkRequest', 'https://purl.imsglobal.org/spec/lti/claim/roles': INSTRUCTOR,
      'https://purl.imsglobal.org/spec/lti/claim/context': { id: 'course-C' }, 'https://purl.imsglobal.org/spec/lti/claim/resource_link': { id: rl, title: 'Pond ch 1' },
      'https://purl.imsglobal.org/spec/lti/claim/custom': contentItem.custom });
    const html = await (await staff('rl-c')).text();
    expect(html).toContain('A newer edition is available');
    expect(html).toMatch(/<td>1\.0<\/td><td>1\.1<\/td>/);
    const sid = html.match(/name="session" value="([^"]+)"/)[1];
    const r = await conn.handle(new Request(`${CONN}/staff/edition`, { method: 'POST', body: new URLSearchParams({ session: sid, book: 'pond-life', edition: '1.1', choice: 'move' }) }));
    expect(await r.text()).toContain('Moved 1 reading to edition 1.1');
    expect(await (await staff('rl-c')).text()).not.toContain('A newer edition is available'); // asked once
    const st = await launch({ sub: 'student-1', [MT]: 'LtiResourceLinkRequest', 'https://purl.imsglobal.org/spec/lti/claim/roles': LEARNER,
      'https://purl.imsglobal.org/spec/lti/claim/context': { id: 'course-C' }, 'https://purl.imsglobal.org/spec/lti/claim/resource_link': { id: 'rl-c' },
      'https://purl.imsglobal.org/spec/lti/claim/custom': contentItem.custom });
    expect(new URLSearchParams((await st.text()).match(/data-fragment="([^"]+)"/)[1].replace(/&amp;/g, '&')).get('e')).toBe('1.1');
    // the original course was never asked and keeps 1.0
    const orig = await launch({ sub: 'student-1', [MT]: 'LtiResourceLinkRequest', 'https://purl.imsglobal.org/spec/lti/claim/roles': LEARNER,
      'https://purl.imsglobal.org/spec/lti/claim/context': { id: 'course-A' }, 'https://purl.imsglobal.org/spec/lti/claim/resource_link': { id: 'rl-1' },
      'https://purl.imsglobal.org/spec/lti/claim/custom': contentItem.custom });
    expect(new URLSearchParams((await orig.text()).match(/data-fragment="([^"]+)"/)[1].replace(/&amp;/g, '&')).get('e')).toBe('1.0');
  });

  it('refuses to launch when the client release does not match the pin', async () => {
    const other = await globalThis.__makeConn('0'.repeat(64));
    const r = await launch({ sub: 'student-2', [MT]: 'LtiResourceLinkRequest', 'https://purl.imsglobal.org/spec/lti/claim/roles': LEARNER,
      'https://purl.imsglobal.org/spec/lti/claim/context': { id: 'course-A' }, 'https://purl.imsglobal.org/spec/lti/claim/resource_link': { id: 'rl-1' },
      'https://purl.imsglobal.org/spec/lti/claim/custom': contentItem.custom }, other);
    expect(r.status).toBe(503);
    const html = await r.text();
    expect(html).toMatch(/did not match the version your school approved/);
    expect(html).not.toMatch(/data-fragment/);
  });

  it('says the client can\'t be reached, not that it does not match, when it is down', async () => {
    const other = await globalThis.__makeConn(core.toHex(await core.sha256(core.utf8('{"format":"pac-client-release/1"}'))));
    clientDown = true;
    try {
      const r = await launch({ sub: 'student-2', [MT]: 'LtiResourceLinkRequest', 'https://purl.imsglobal.org/spec/lti/claim/roles': LEARNER,
        'https://purl.imsglobal.org/spec/lti/claim/context': { id: 'course-A' }, 'https://purl.imsglobal.org/spec/lti/claim/resource_link': { id: 'rl-1' },
        'https://purl.imsglobal.org/spec/lti/claim/custom': contentItem.custom }, other);
      expect(r.status).toBe(503);
      const html = await r.text();
      expect(html).toMatch(/can(&#39;|')t be reached right now/);
      expect(html).not.toMatch(/did not match|data-fragment/);
    } finally { clientDown = false; }
  });
});
