// Scorers end to end (spec: Scorers, P8), in one process: mock LMS, the dev operator with its own
// comprehension check and its own assessment, a scorer running their scoring packages with the stock
// module, a steward-signed registry, and the connector. The operator never sees an answer or a score.
import { describe, expect, it, beforeAll } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SignJWT, exportJWK, generateKeyPair, decodeJwt } from 'jose';
import * as core from '@pacport/core';
import { loadWordLists } from '@pacport/core/wordlists';
import { countersign, makeEntry, openRegistry, signList } from '@pacport/registry';
import { createScorer } from '@pacport/scorer';
import { createScorerApp } from '@pacport/scorer/app';
import { makePackage, openPackage } from '@pacport/scorer/package';
import { splitAnswerKey, STOCK_MODULE } from '@pacport/scorer/stock';
import { createConnector } from '../src/app.js';
import { importCodeKey } from '../src/codes.js';
import { bodyText } from '../src/feed.js';
import { fakeD1 } from './fake-d1.js';
import { testDb } from './test-db.js';
import { createOperator } from '../../dev-operator/src/app.js';
import { openStore } from '../../dev-operator/src/store.js';
import { build as buildBundle, sign as signBundle } from '../../publisher/src/index.js';

const LMS = 'https://lms.test', CONN = 'https://connector.test', OPS = 'https://operator.test', CLIENT = 'https://client.test', SCORER = 'https://scorer.test';
const ISS = 'https://canvas.instructure.com', CLIENT_ID = '10000000000001', DEPLOY = '1:abc';
const MT = 'https://purl.imsglobal.org/spec/lti/claim/message_type';
const ROLES = 'https://purl.imsglobal.org/spec/lti/claim/roles';
const CTX = 'https://purl.imsglobal.org/spec/lti/claim/context';
const INSTRUCTOR = ['http://purl.imsglobal.org/vocab/lis/v2/membership#Instructor'];
const LEARNER = ['http://purl.imsglobal.org/vocab/lis/v2/membership#Learner'];
const CHECK = 'pond-life-1.0-ch1';
const checks = JSON.parse(readFileSync(new URL('../../dev-operator/data/checks.json', import.meta.url), 'utf8'));
const st = (f) => ({ body: readFileSync(new URL(`../../scorer/static/${f}`, import.meta.url), 'utf8'), type: 'text/plain' });

let lmsKeys, conn, operator, scorerApp, scores = [], outbound = [], seenByOperator = [];
const steward = core.newSigningKey(), opKey = core.newSigningKey(), checksKey = core.newSigningKey(), scorerKey = core.newSigningKey();
let registryDoc, registryView, checkPkg, quizPkg;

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
  if (host === 'operator.test') {
    if (req.method === 'POST') seenByOperator.push(await req.clone().text());
    return operator(req);
  }
  if (host === 'scorer.test') return scorerApp(req);
  if (host === 'client.test') return new Response('{"format":"pac-client-release/1"}');
  throw new Error('unrouted ' + host);
};
const baseFetch = (url, init) => route(new Request(url, init));
const postTo = (url, body) => baseFetch(url, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });

async function launch(claims) {
  const login = await conn.handle(new Request(`${CONN}/lti/login?iss=${encodeURIComponent(ISS)}&client_id=${CLIENT_ID}&login_hint=x&target_link_uri=${encodeURIComponent(CONN + '/lti/launch')}`));
  const auth = new URL(login.headers.get('location'));
  const idToken = await new SignJWT({ nonce: auth.searchParams.get('nonce'), 'https://purl.imsglobal.org/spec/lti/claim/version': '1.3.0', 'https://purl.imsglobal.org/spec/lti/claim/deployment_id': DEPLOY, ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'lms1' }).setIssuer(ISS).setAudience(CLIENT_ID).setIssuedAt().setExpirationTime('5m').sign(lmsKeys.privateKey);
  return conn.handle(new Request(`${CONN}/lti/launch`, { method: 'POST', body: new URLSearchParams({ id_token: idToken, state: auth.searchParams.get('state') }) }));
}

async function pack(src, vendorId, assessmentId, extra = {}) {
  const { items, key } = splitAnswerKey(src.items);
  return makePackage({ manifest: { vendor_id: vendorId, assessment_id: assessmentId, version: '1', title: src.manifest?.title ?? assessmentId, ...src.manifest, ...extra },
    items, data: core.utf8(core.canonicalJson(key)), module: new Uint8Array(STOCK_MODULE()), secret: checksKey.secret });
}

beforeAll(async () => {
  lmsKeys = await generateKeyPair('RS256', { modulusLength: 2048, extractable: true });
  const today = new Date().toISOString().slice(0, 10);
  const bundles = mkdtempSync(join(tmpdir(), 'pac-bundles-'));
  const bookSrc = new URL('../../../examples/books/pond-life', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1');
  await buildBundle(bookSrc, join(bundles, 'pond-life', '1.0'), { publisherId: 'test', bookId: 'pond-life', edition: '1.0', published: '2026-12-22' });
  await signBundle(join(bundles, 'pond-life', '1.0'), core.newSigningKey().secret);

  // The operator writes a check and a quiz under its own vendor ID; a separate scorer runs them.
  checkPkg = await pack(JSON.parse(readFileSync(new URL(`../../../examples/scoring/${CHECK}.json`, import.meta.url), 'utf8')), 'pacport-dev-checks', CHECK);
  quizPkg = await pack({ manifest: { title: 'Operator quiz' }, items: [
    { id: 'a', kind: 'choice', prompt: 'Two plus two?', choices: ['3', '4'], answer: 1 },
    { id: 'b', kind: 'short', prompt: 'Opposite of up', max_length: 10, answer: 'down' },
  ] }, 'pacport-dev-checks', 'op-quiz-1');
  const entry = (type, key, f) => makeEntry(type, key.secret, f, '2026-01-01').then((e) => countersign(e, steward.secret));
  registryDoc = await signList([
    await entry('operator', opKey, { operator_id: 'dev-operator', name: 'Dev', course_mode_origin: CLIENT, feed_endpoint: OPS }),
    await entry('vendor_key', checksKey, { vendor_id: 'pacport-dev-checks', name: 'Dev operator checks', origin: 'https://checks.test', operator_id: 'dev-operator' }),
    await entry('scorer', scorerKey, { scorer_id: 'test-scorer', name: 'Test scorer', origin: SCORER, kind: 'central' }),
    await entry('scoring_package', checksKey, { vendor_id: 'pacport-dev-checks', assessment_id: CHECK, package: checkPkg.id, scorers: ['test-scorer'], services: [] }),
    await entry('scoring_package', checksKey, { vendor_id: 'pacport-dev-checks', assessment_id: 'op-quiz-1', package: quizPkg.id, scorers: ['test-scorer'], services: [] }),
  ], steward.secret, today);
  registryView = await openRegistry(registryDoc, steward.pub);

  operator = await createOperator({ db: openStore(':memory:'), operatorId: 'dev-operator', publicUrl: OPS, courseModeOrigin: CLIENT,
    authSecret: opKey.secret, bundlesDir: bundles, checks,
    assessments: [{ vendor_id: 'pacport-dev-checks', assessment_id: 'op-quiz-1', title: 'Operator quiz' }, { vendor_id: 'pacport-dev-checks', assessment_id: 'op-quiz-2', title: 'No package' }],
    registry: async () => registryView, registryDoc: () => registryDoc });
  const trust = (kid, vendorId) => { const v = registryView.validAt(kid, today); return v.ok && v.entry.vendor_id === vendorId ? core.fromB64u(v.entry.public_key) : undefined; };
  const packages = new Map();
  for (const p of [checkPkg, quizPkg]) { const o = await openPackage(p.files, trust); packages.set(o.id, o); }
  const scorer = await createScorer({ scorerId: 'test-scorer', secret: scorerKey.secret, registry: async () => registryView, packages, fetch: baseFetch });
  scorerApp = createScorerApp({ scorer, staticFiles: { 'frame.html': st('frame.html') } });

  const { privateKey, publicKey } = await generateKeyPair('RS256', { modulusLength: 2048, extractable: true });
  conn = await createConnector({
    config: {
      public_url: CONN,
      platforms: [{ id: 'lms', issuer: ISS, client_id: CLIENT_ID, deployment_ids: [DEPLOY], auth_endpoint: `${LMS}/authorize`, token_endpoint: `${LMS}/token`, jwks_url: `${LMS}/jwks` }],
      operators: [{ id: 'dev-operator', registry_url: `${OPS}/operator.json` }],
      registry: { url: `${OPS}/registry/vendors`, steward_key: core.toB64u(steward.pub) },
    },
    db: process.env.PAC_TEST_DB ? await testDb() : fakeD1(), codeKey: await importCodeKey(core.toB64u(core.randomBytes(32))),
    toolKey: { privateJwk: { ...(await exportJWK(privateKey)), kid: 't1', alg: 'RS256' }, publicJwk: { ...(await exportJWK(publicKey)), kid: 't1', alg: 'RS256' } },
    adminPassword: 'pw', wordLists: loadWordLists('v1'), staticFiles: {}, baseFetch,
  });
});

describe('scorers end to end', () => {
  const placed = {};
  let code, keys;

  it('the catalog offers the check and the quiz through the scorer, and nothing the operator wrote without a package', async () => {
    const cat = await (await baseFetch(`${OPS}/catalog.json`)).json();
    expect(cat.books[0].chapters.find((c) => c.chapter === 1)).toMatchObject({ check_id: CHECK, check_vendor_id: 'pacport-dev-checks' });
    expect(cat.assessments).toEqual([{ vendor_id: 'pacport-dev-checks', assessment_id: 'op-quiz-1', title: 'Operator quiz', vendor_name: 'Test scorer', frame_url: `${SCORER}/pac/v1/frame` }]);
  });

  it('instructor places the graded chapter and the graded quiz', async () => {
    for (const [item, rl] of [['pond-life|1.0|1', 'rl-read'], ['assessment|pacport-dev-checks|op-quiz-1', 'rl-quiz']]) {
      const r = await launch({ sub: 'teacher-1', [MT]: 'LtiDeepLinkingRequest', [ROLES]: INSTRUCTOR, [CTX]: { id: 'course-S' },
        'https://purl.imsglobal.org/spec/lti-dl/claim/deep_linking_settings': { deep_link_return_url: `${LMS}/dl-return`, accept_types: ['ltiResourceLink'] } });
      const dl = (await r.text()).match(/name="dl" value="([^"]+)"/)[1];
      const sub = await conn.handle(new Request(`${CONN}/lti/deeplink/submit`, { method: 'POST', body: new URLSearchParams({ dl, item, graded: '1' }) }));
      placed[rl] = decodeJwt((await sub.text()).match(/name="JWT" value="([^"]+)"/)[1])['https://purl.imsglobal.org/spec/lti-dl/claim/content_items'][0].custom;
    }
    for (const [rl, line] of [['rl-read', 41], ['rl-quiz', 42]]) {
      const r = await launch({ sub: 'student-s', [MT]: 'LtiResourceLinkRequest', [ROLES]: LEARNER, [CTX]: { id: 'course-S' },
        'https://purl.imsglobal.org/spec/lti/claim/resource_link': { id: rl, title: rl }, 'https://purl.imsglobal.org/spec/lti/claim/custom': placed[rl],
        'https://purl.imsglobal.org/spec/lti-ags/claim/endpoint': { scope: ['https://purl.imsglobal.org/spec/lti-ags/scope/score'], lineitem: `${LMS}/lineitems/${line}` } });
      code = core.normalizeCode(new URLSearchParams((await r.text()).match(/data-fragment="([^"]+)"/)[1].replace(/&amp;/g, '&')).get('c'));
    }
    keys = await core.deriveProfile(code);
    expect((await postTo(`${OPS}/profiles`, { lookup_id: keys.lookupId, sign_pub: core.toB64u(keys.signPub), enc_pub: core.toB64u(keys.encPub) })).status).toBe(201);
  });

  /** The client's steps: an authorization naming the package, then the scorer frame's two calls. */
  async function take(vendorId, assessmentId, answers) {
    const ak = await core.deriveAssessmentKeys(code, vendorId, assessmentId);
    const body = { lookup_id: keys.lookupId, vendor_id: vendorId, assessment_id: assessmentId, assess_pub: core.toB64u(ak.pub) };
    const r = await postTo(`${OPS}/authorizations`, { ...body, signature: core.signCanonical({ action: 'authorize', ...body }, keys.signSecret) });
    expect(r.status).toBe(201);
    const a = await r.json();
    expect(a.frame_url).toBe(`${SCORER}/pac/v1/frame`);
    const claims = core.decodeAuthorization(a.authorization).claims;
    expect(claims).not.toHaveProperty('lookup_id');
    const items = await (await postTo(`${SCORER}/pac/v1/items`, { authorization: a.authorization })).json();
    expect(JSON.stringify(items)).not.toMatch(/"answer"/);
    const done = await (await postTo(`${SCORER}/pac/v1/answers`, { authorization: a.authorization, answers })).json();
    return { claims, done, items };
  }

  it('a comprehension check is scored by the scorer; the score goes to the frame and, sealed, to the operator', async () => {
    seenByOperator = [];
    const { claims, done } = await take('pacport-dev-checks', CHECK, [{ id: 'q1', value: 1 }, { id: 'q2', value: 0 }, { id: 'q3', value: 3 }]);
    expect(claims.package).toBe(checkPkg.id);
    expect(done).toMatchObject({ status: 'received', score: 2, max_score: 3 });
    // The operator received the authorization request and the sealed result: no answer, no score.
    expect(seenByOperator.join('\n')).not.toMatch(/"answers"|"score"|"value"/);
  });

  it('the operator\'s own quiz goes through the scorer too', async () => {
    const { done } = await take('pacport-dev-checks', 'op-quiz-1', [{ id: 'a', value: 1 }, { id: 'b', value: 'Down' }]);
    expect(done).toMatchObject({ score: 2, max_score: 2 });
  });

  it('P8: no authorization for the operator\'s work without a package, and no vendor-signed result for a package', async () => {
    const ak = await core.deriveAssessmentKeys(code, 'pacport-dev-checks', 'op-quiz-2');
    const body = { lookup_id: keys.lookupId, vendor_id: 'pacport-dev-checks', assessment_id: 'op-quiz-2', assess_pub: core.toB64u(ak.pub) };
    expect((await postTo(`${OPS}/authorizations`, { ...body, signature: core.signCanonical({ action: 'authorize', ...body }, keys.signSecret) })).status).toBe(404);
    // The operator signing its own result with its vendor key is refused.
    const qk = await core.deriveAssessmentKeys(code, 'pacport-dev-checks', 'op-quiz-1');
    const qb = { lookup_id: keys.lookupId, vendor_id: 'pacport-dev-checks', assessment_id: 'op-quiz-1', assess_pub: core.toB64u(qk.pub) };
    const a = await (await postTo(`${OPS}/authorizations`, { ...qb, signature: core.signCanonical({ action: 'authorize', ...qb }, keys.signSecret) })).json();
    const claims = core.decodeAuthorization(a.authorization).claims;
    const forged = core.sealRecord({ v: 1, type: 'assessment_result', vendor_id: 'pacport-dev-checks', assessment_id: 'op-quiz-1', score: 2, max_score: 2, item_results: [], date: '2026-12-23' }, qk.pub, checksKey.secret);
    const r = await postTo(`${OPS}/results`, { handle: claims.handle, assessment_id: 'op-quiz-1', ...forged, vendor_key_id: await core.keyId(checksKey.pub) });
    expect(r.status).toBe(403);
  });

  it('the connector opens both results with per-assessment keys, checks the scorer and package, and grades them', async () => {
    const feed = (await bodyText(await baseFetch(`${OPS}/feed/prefix/${keys.lookupId.slice(0, 3)}`))).split('\n').filter(Boolean).map(JSON.parse).filter((x) => x.lookup_id === keys.lookupId);
    expect(feed.map((x) => x.kind)).toEqual(['profile', 'check', 'assessment']);
    expect(feed[1]).toMatchObject({ vendor_id: 'pacport-dev-checks', scorer_key_id: await core.keyId(scorerKey.pub) });
    expect(feed[1]).not.toHaveProperty('vendor_key_id');
    outbound = [];
    const out = await conn.syncAll();
    expect(out['dev-operator']).toMatchObject({ stored: 3, failed: 0 });
    expect(new Set(outbound)).toEqual(new Set(['operator.test', 'lms.test'])); // never the scorer
    expect(scores.map((s) => [s.lineitem, s.scoreGiven]).sort()).toEqual([['41', 66.67], ['42', 100]]);
  });
});
