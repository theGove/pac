// University-hosted scorers and the re-run check (spec: Scorers), in one process: mock LMS, the dev
// operator with its comprehension check, a central scorer and the university's own scorer allowed to run
// the check's package, and the connector with that scorer configured and the package held for re-runs.
// The university scorer returns results to the connector; the operator never sees them.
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
import { runScore } from '@pacport/scorer/runner';
import { splitAnswerKey, STOCK_MODULE } from '@pacport/scorer/stock';
import { createConnector } from '../src/app.js';
import { importCodeKey } from '../src/codes.js';
import { asyncDb } from '../src/db.js';
import { bodyText } from '../src/feed.js';
import { fakeD1 } from './fake-d1.js';
import { testDb } from './test-db.js';
import { createOperator } from '../../dev-operator/src/app.js';
import { openStore } from '../../dev-operator/src/store.js';
import { build as buildBundle, sign as signBundle } from '../../publisher/src/index.js';

const LMS = 'https://lms.test', CONN = 'https://connector.test', OPS = 'https://operator.test', CLIENT = 'https://client.test';
const CENTRAL = 'https://scorer.test', UNI = 'https://uscorer.test';
const ISS = 'https://canvas.instructure.com', CLIENT_ID = '10000000000001', DEPLOY = '1:abc';
const MT = 'https://purl.imsglobal.org/spec/lti/claim/message_type';
const ROLES = 'https://purl.imsglobal.org/spec/lti/claim/roles';
const CTX = 'https://purl.imsglobal.org/spec/lti/claim/context';
const INSTRUCTOR = ['http://purl.imsglobal.org/vocab/lis/v2/membership#Instructor'];
const LEARNER = ['http://purl.imsglobal.org/vocab/lis/v2/membership#Learner'];
const CHECK = 'pond-life-1.0-ch1';
const checks = JSON.parse(readFileSync(new URL('../../dev-operator/data/checks.json', import.meta.url), 'utf8'));
const st = (f) => ({ body: readFileSync(new URL(`../../scorer/static/${f}`, import.meta.url), 'utf8'), type: 'text/plain' });

let lmsKeys, conn, connDb, operator, uniApp, scores = [], seenByOperator = [], rerunLies = false;
const steward = core.newSigningKey(), opKey = core.newSigningKey(), checksKey = core.newSigningKey();
const centralKey = core.newSigningKey(), uniKey = core.newSigningKey();
let registryView, checkPkg, opened;

const route = async (req) => {
  const host = new URL(req.url).host;
  if (host === 'lms.test') {
    const u = new URL(req.url);
    if (u.pathname === '/jwks') return Response.json({ keys: [{ ...(await exportJWK(lmsKeys.publicKey)), kid: 'lms1', alg: 'RS256' }] });
    if (u.pathname === '/token') return Response.json({ access_token: 'tok', expires_in: 3600 });
    const m = u.pathname.match(/^\/lineitems\/(\d+)\/scores$/);
    if (m) { scores.push({ lineitem: m[1], ...(await req.json()) }); return new Response(null, { status: 204 }); }
  }
  if (host === 'operator.test') {
    if (req.method === 'POST') seenByOperator.push(new URL(req.url).pathname);
    return operator(req);
  }
  if (host === 'uscorer.test') return uniApp(req);
  if (host === 'connector.test') return conn.handle(req);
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

beforeAll(async () => {
  lmsKeys = await generateKeyPair('RS256', { modulusLength: 2048, extractable: true });
  const today = new Date().toISOString().slice(0, 10);
  const bundles = mkdtempSync(join(tmpdir(), 'pac-bundles-'));
  const bookSrc = new URL('../../../examples/books/pond-life', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1');
  await buildBundle(bookSrc, join(bundles, 'pond-life', '1.0'), { publisherId: 'test', bookId: 'pond-life', edition: '1.0', published: '2026-12-22' });
  await signBundle(join(bundles, 'pond-life', '1.0'), core.newSigningKey().secret);

  const src = JSON.parse(readFileSync(new URL(`../../../examples/scoring/${CHECK}.json`, import.meta.url), 'utf8'));
  const { items, key } = splitAnswerKey(src.items);
  checkPkg = await makePackage({ manifest: { vendor_id: 'pacport-dev-checks', assessment_id: CHECK, ...src.manifest },
    items, data: core.utf8(core.canonicalJson(key)), module: new Uint8Array(STOCK_MODULE()), secret: checksKey.secret });
  const entry = (type, k, f) => makeEntry(type, k.secret, f, '2026-01-01').then((e) => countersign(e, steward.secret));
  const registryDoc = await signList([
    await entry('operator', opKey, { operator_id: 'dev-operator', name: 'Dev', course_mode_origin: CLIENT, feed_endpoint: OPS }),
    await entry('vendor_key', checksKey, { vendor_id: 'pacport-dev-checks', name: 'Dev operator checks', origin: 'https://checks.test', operator_id: 'dev-operator' }),
    await entry('scorer', centralKey, { scorer_id: 'test-scorer', name: 'Central scorer', origin: CENTRAL, kind: 'central' }),
    await entry('scorer', uniKey, { scorer_id: 'uni-scorer', name: 'University scorer', origin: UNI, kind: 'university' }),
    // Listing the university scorer is the vendor's licence for that university to hold the package.
    await entry('scoring_package', checksKey, { vendor_id: 'pacport-dev-checks', assessment_id: CHECK, package: checkPkg.id, scorers: ['test-scorer', 'uni-scorer'], services: [] }),
  ], steward.secret, today);
  registryView = await openRegistry(registryDoc, steward.pub);

  operator = await createOperator({ db: openStore(':memory:'), operatorId: 'dev-operator', publicUrl: OPS, courseModeOrigin: CLIENT,
    authSecret: opKey.secret, bundlesDir: bundles, checks, registry: async () => registryView, registryDoc: () => registryDoc });
  const trust = (kid, vendorId) => { const v = registryView.validAt(kid, today); return v.ok && v.entry.vendor_id === vendorId ? core.fromB64u(v.entry.public_key) : undefined; };
  opened = await openPackage(checkPkg.files, trust);
  const uni = await createScorer({ scorerId: 'uni-scorer', secret: uniKey.secret, registry: async () => registryView,
    packages: new Map([[opened.id, opened]]), fetch: baseFetch, connectorUrl: CONN });
  uniApp = createScorerApp({ scorer: uni, staticFiles: { 'frame.html': st('frame.html') } });

  const { privateKey, publicKey } = await generateKeyPair('RS256', { modulusLength: 2048, extractable: true });
  connDb = process.env.PAC_TEST_DB ? await testDb() : fakeD1();
  conn = await createConnector({
    config: {
      public_url: CONN, university_scorer: 'uni-scorer',
      platforms: [{ id: 'lms', issuer: ISS, client_id: CLIENT_ID, deployment_ids: [DEPLOY], auth_endpoint: `${LMS}/authorize`, token_endpoint: `${LMS}/token`, jwks_url: `${LMS}/jwks` }],
      operators: [{ id: 'dev-operator', registry_url: `${OPS}/operator.json` }],
      registry: { url: `${OPS}/registry/vendors`, steward_key: core.toB64u(steward.pub) },
    },
    db: connDb, codeKey: await importCodeKey(core.toB64u(core.randomBytes(32))),
    toolKey: { privateJwk: { ...(await exportJWK(privateKey)), kid: 't1', alg: 'RS256' }, publicJwk: { ...(await exportJWK(publicKey)), kid: 't1', alg: 'RS256' } },
    adminPassword: 'pw', wordLists: loadWordLists('v1'), staticFiles: {}, baseFetch,
    // The re-run: the same shared runner. rerunLies stands in for a scorer that changed a score.
    rerun: async ({ packageId, answers }) => {
      if (packageId !== opened.id) return null;
      const r = runScore(await WebAssembly.compile(opened.moduleBytes), { answers, items: opened.items }, opened.data);
      return rerunLies ? { ...r, score: r.max_score } : r;
    },
  });
});

describe('university-hosted scorer', () => {
  let code, keys, fragment;

  it('the student launch names the university scorer in the fragment', async () => {
    const r = await launch({ sub: 'teacher-1', [MT]: 'LtiDeepLinkingRequest', [ROLES]: INSTRUCTOR, [CTX]: { id: 'course-U' },
      'https://purl.imsglobal.org/spec/lti-dl/claim/deep_linking_settings': { deep_link_return_url: `${LMS}/dl-return`, accept_types: ['ltiResourceLink'] } });
    const dl = (await r.text()).match(/name="dl" value="([^"]+)"/)[1];
    const sub = await conn.handle(new Request(`${CONN}/lti/deeplink/submit`, { method: 'POST', body: new URLSearchParams({ dl, item: 'pond-life|1.0|1', graded: '1' }) }));
    const custom = decodeJwt((await sub.text()).match(/name="JWT" value="([^"]+)"/)[1])['https://purl.imsglobal.org/spec/lti-dl/claim/content_items'][0].custom;
    const s = await launch({ sub: 'student-u', [MT]: 'LtiResourceLinkRequest', [ROLES]: LEARNER, [CTX]: { id: 'course-U' },
      'https://purl.imsglobal.org/spec/lti/claim/resource_link': { id: 'rl-u', title: 'Ch 1' }, 'https://purl.imsglobal.org/spec/lti/claim/custom': custom,
      'https://purl.imsglobal.org/spec/lti-ags/claim/endpoint': { scope: ['https://purl.imsglobal.org/spec/lti-ags/scope/score'], lineitem: `${LMS}/lineitems/51` } });
    fragment = new URLSearchParams((await s.text()).match(/data-fragment="([^"]+)"/)[1].replace(/&amp;/g, '&'));
    expect(fragment.get('s')).toBe('uni-scorer');
    code = core.normalizeCode(fragment.get('c'));
    keys = await core.deriveProfile(code);
    expect((await postTo(`${OPS}/profiles`, { lookup_id: keys.lookupId, sign_pub: core.toB64u(keys.signPub), enc_pub: core.toB64u(keys.encPub) })).status).toBe(201);
  });

  /** The client's steps with s= set: the operator's authorization, then the university scorer's frame calls. */
  async function take(answers) {
    const ak = await core.deriveAssessmentKeys(code, 'pacport-dev-checks', CHECK);
    const body = { lookup_id: keys.lookupId, vendor_id: 'pacport-dev-checks', assessment_id: CHECK, assess_pub: core.toB64u(ak.pub) };
    const a = await (await postTo(`${OPS}/authorizations`, { ...body, signature: core.signCanonical({ action: 'authorize', ...body }, keys.signSecret) })).json();
    // The operator offers the central scorer; it is not told the client will use the university's.
    expect(a.frame_url).toBe(`${CENTRAL}/pac/v1/frame`);
    const pkg = core.decodeAuthorization(a.authorization).claims.package;
    expect(registryView.packageEntry(pkg, new Date().toISOString().slice(0, 10)).scorers).toContain(fragment.get('s'));
    return (await postTo(`${UNI}/pac/v1/answers`, { authorization: a.authorization, answers })).json();
  }

  it('the university scorer scores the check and returns it to the connector, not the operator', async () => {
    seenByOperator = [];
    expect(await take([{ id: 'q1', value: 1 }, { id: 'q2', value: 0 }, { id: 'q3', value: 3 }])).toMatchObject({ status: 'received', score: 2, max_score: 3 });
    expect(seenByOperator).toEqual(['/authorizations']);
    const feed = (await bodyText(await baseFetch(`${OPS}/feed/prefix/${keys.lookupId.slice(0, 3)}`))).split('\n').filter(Boolean).map(JSON.parse);
    expect(feed.filter((x) => x.lookup_id === keys.lookupId).map((x) => x.kind)).toEqual(['profile']);
    const rows = await asyncDb(connDb).prepare("SELECT seq, type, payload FROM results WHERE type = 'check_result'").all();
    expect(rows).toHaveLength(1);
    expect(rows[0].seq).toBe(-1);
    expect(JSON.parse(rows[0].payload)).toMatchObject({ check_id: CHECK, score: 2, max_score: 3, rerun: 'match' });
  });

  it('grades the university scorer\'s result', async () => {
    await conn.syncAll();
    expect(scores.map((s) => [s.lineitem, s.scoreGiven])).toEqual([['51', 66.67]]);
  });

  it('refuses a result from another scorer, and ignores one it has already stored', async () => {
    const ak = await core.deriveAssessmentKeys(code, 'pacport-dev-checks', CHECK);
    const plain = { v: 1, type: 'check_result', vendor_id: 'pacport-dev-checks', package: opened.id, check_id: CHECK, book: 'pond-life', chapter: 1,
      score: 3, max_score: 3, item_results: [], answers: [], date: new Date().toISOString().slice(0, 10) };
    const byCentral = core.sealRecord(plain, ak.pub, centralKey.secret);
    const post = (sealed, key) => postTo(`${CONN}/pac/v1/scorer-results`, { vendor_id: 'pacport-dev-checks', assessment_id: CHECK, ...sealed, scorer_key_id: key });
    const r = await post(byCentral, await core.keyId(centralKey.pub));
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: 'not_this_university_scorer' });
    const byUni = core.sealRecord(plain, ak.pub, uniKey.secret);
    expect(await (await post(byUni, await core.keyId(uniKey.pub))).json()).toEqual({ status: 'stored' });
    expect(await (await post(byUni, await core.keyId(uniKey.pub))).json()).toEqual({ status: 'duplicate' });
  });

  it('re-run check: a result whose re-run differs is kept but held out of grades', async () => {
    // The direct post above claimed 3 of 3 with answers that score 0: its re-run differed.
    const rows = (await asyncDb(connDb).prepare("SELECT payload FROM results WHERE type = 'check_result' ORDER BY seq DESC").all()).map((r) => JSON.parse(r.payload));
    expect(rows.map((x) => [x.score, x.rerun])).toEqual([[2, 'match'], [3, 'mismatch']]);
    await conn.syncAll();
    expect(scores.map((s) => s.scoreGiven)).toEqual([66.67]); // not raised to 100
    const audit = await asyncDb(connDb).prepare("SELECT action FROM audit_log WHERE action = 'rerun_mismatch'").all();
    expect(audit).toHaveLength(1);
    // The same when the scorer itself is honest but the re-run disagrees.
    rerunLies = true;
    expect(await take([{ id: 'q1', value: 1 }, { id: 'q2', value: 0 }, { id: 'q3', value: 3 }])).toMatchObject({ score: 2 });
    rerunLies = false;
    expect((await asyncDb(connDb).prepare("SELECT action FROM audit_log WHERE action = 'rerun_mismatch'").all())).toHaveLength(2);
  });
});
