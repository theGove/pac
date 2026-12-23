import { describe, expect, it } from 'vitest';
import * as core from '@pacport/core';
import { countersign, makeEntry, openRegistry, signList } from '@pacport/registry';
import { createScorer } from '../src/scorer.js';
import { createScorerApp } from '../src/app.js';
import { makePackage, openPackage } from '../src/package.js';
import { checkModule, memoryLimits, runIsolated, runScore } from '../src/runner.js';
import { splitAnswerKey, STOCK_MODULE } from '../src/stock.js';

const NOW = Date.parse('2026-12-23T12:00:00Z');
const steward = core.newSigningKey(), op = core.newSigningKey(), vendorKey = core.newSigningKey(), scorerKey = core.newSigningKey(), rogue = core.newSigningKey();
const stock = new Uint8Array(STOCK_MODULE());
const QUIZ = [
  { id: 'q1', kind: 'choice', prompt: 'Pick B', choices: ['A', 'B', 'C'], answer: 1 },
  { id: 'q2', kind: 'multi_choice', prompt: 'Pick A and C', choices: ['A', 'B', 'C'], answer: [0, 2] },
  { id: 'q3', kind: 'numeric', prompt: 'Pi to two places', answer: 3.14, tolerance: 0.005 },
  { id: 'q4', kind: 'short', prompt: 'A young frog', max_length: 20, answer: ['tadpole', 'polliwog'] },
];
const { items, key } = splitAnswerKey(QUIZ);
const data = core.utf8(core.canonicalJson(key));
const built = await makePackage({ manifest: { vendor_id: 'v1', assessment_id: 'quiz-1', version: '1', title: 'Quiz' }, items, data, module: stock, secret: vendorKey.secret });
const vendorKid = await core.keyId(vendorKey.pub);
const trust = (kid, vendorId) => (kid === vendorKid && vendorId === 'v1' ? vendorKey.pub : undefined);
const pkg = await openPackage(built.files, trust);

async function registry(extra = [], scorers = ['s1']) {
  const e = [
    await makeEntry('operator', op.secret, { operator_id: 'op-a', name: 'Op A', course_mode_origin: 'https://course.test', feed_endpoint: 'https://op.test' }, '2026-01-01'),
    await makeEntry('vendor_key', vendorKey.secret, { vendor_id: 'v1', name: 'Vendor One', origin: 'https://vendor.test' }, '2026-01-01'),
    await makeEntry('scorer', scorerKey.secret, { scorer_id: 's1', name: 'Scorer One', origin: 'https://scorer.test', kind: 'central' }, '2026-01-01'),
    await makeEntry('scoring_package', vendorKey.secret, { vendor_id: 'v1', assessment_id: 'quiz-1', package: built.id, scorers, services: [] }, '2026-01-01'),
    ...extra,
  ].map((x) => countersign(x, steward.secret));
  return openRegistry(await signList(e, steward.secret, '2026-12-23'), steward.pub);
}

async function authz(over = {}) {
  const ak = await core.deriveAssessmentKeys(core.generateCode(), 'v1', 'quiz-1');
  const iat = Math.floor(NOW / 1000);
  const claims = { iss: 'op-a', aud: 'v1', assessment_id: 'quiz-1', assess_pub: core.toB64u(ak.pub), handle: core.newHandle(), jti: core.newHandle(), iat, exp: iat + 3600, package: built.id, ...over };
  return { jws: core.signAuthorization(claims, op.secret, await core.keyId(op.pub)), ak };
}

describe('runner', () => {
  it('checks the stock module: no imports, the pac-score/1 exports, a memory maximum', () => {
    expect(memoryLimits(stock).maximum).toBe(256);
    expect(() => checkModule(stock, { memory_mib: 16 })).not.toThrow();
    expect(() => checkModule(stock, { memory_mib: 8 })).toThrow(/memory/);
  });
  it('refuses a module with imports', () => {
    // (module (import "env" "f" (func)) (memory (export "memory") 1 1))
    const withImport = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 2, 9, 1, 3, 101, 110, 118, 1, 102, 0, 0, 5, 4, 1, 1, 1, 1, 7, 10, 1, 6, 109, 101, 109, 111, 114, 121, 2, 0]);
    expect(() => checkModule(withImport)).toThrow(/imports/);
  });
  it('scores each kind with the stock module', () => {
    const r = runScore(pkg.module, { items, answers: [
      { id: 'q1', value: 1 }, { id: 'q2', value: [2, 0] }, { id: 'q3', value: 3.141 }, { id: 'q4', value: '  Polliwog ' },
    ] }, data);
    expect(r).toEqual({ score: 4, max_score: 4, item_results: items.map((it) => ({ id: it.id, correct: true })) });
    const wrong = runScore(pkg.module, { items, answers: [{ id: 'q1', value: 0 }, { id: 'q2', value: [0, 0] }, { id: 'q3', value: 3.2 }] }, data);
    expect(wrong.score).toBe(0);
    expect(wrong.max_score).toBe(4);
  });
  it('runs in a worker thread with the same result', async () => {
    const input = { items, answers: [{ id: 'q1', value: 1 }, { id: 'q4', value: 'tadpole' }] };
    expect(await runIsolated(stock, input, data, { time_ms: 1000 })).toEqual(runScore(pkg.module, input, data));
  });
});

describe('scoring packages', () => {
  it('names the package by the hash of its manifest and checks every file', async () => {
    expect(pkg.id).toBe(built.id);
    expect(pkg.items.some((it) => 'answer' in it)).toBe(false);
    await expect(openPackage({ ...built.files, 'data.bin': core.utf8('{}') }, trust)).rejects.toThrow(/hash_mismatch/);
    await expect(openPackage(built.files, () => undefined)).rejects.toThrow(/unknown_key/);
    await expect(openPackage(built.files, () => rogue.pub)).rejects.toThrow(/bad_signature/);
  });
  it('keeps answer keys out of items.json', async () => {
    await expect(makePackage({ manifest: { vendor_id: 'v1', assessment_id: 'q', version: '1', title: 'Q' }, items: QUIZ, data, module: stock, secret: vendorKey.secret })).rejects.toThrow(/answer keys/);
  });
});

describe('scorer', async () => {
  const reg = await registry();
  const sent = [];
  const scorer = await createScorer({ scorerId: 's1', secret: scorerKey.secret, registry: async () => reg, packages: new Map([[pkg.id, pkg]]),
    now: () => NOW, run: async (p, input) => runScore(p.module, input, p.data),
    fetch: async (url, init) => { sent.push({ url: String(url), body: JSON.parse(init.body) }); return Response.json({ status: 'stored' }, { status: 201 }); } });

  it('accepts an authorization for a registered package once', async () => {
    const { jws } = await authz();
    const { claims } = await scorer.verify(jws, { consume: true });
    expect(claims.package).toBe(pkg.id);
    await expect(scorer.verify(jws)).rejects.toThrow(/replayed/);
  });
  it('refuses unknown packages, other assessments, and packages that do not list it', async () => {
    await expect(scorer.verify((await authz({ package: 'a'.repeat(64) })).jws)).rejects.toThrow(/unknown_package/);
    await expect(scorer.verify((await authz({ assessment_id: 'quiz-2' })).jws)).rejects.toThrow(/assessment_id/);
    const other = await createScorer({ scorerId: 's1', secret: scorerKey.secret, registry: async () => registry([], ['s2']), packages: new Map([[pkg.id, pkg]]), now: () => NOW });
    await expect(other.verify((await authz()).jws)).rejects.toThrow(/not registered/);
  });
  it('a package withdrawn by revocation is refused', async () => {
    const rev = await makeEntry('revocation', steward.secret, { revoked_key_id: pkg.id, revoked_from: '2026-12-01', reason: 'withdrawn' }, '2026-12-01');
    const s = await createScorer({ scorerId: 's1', secret: scorerKey.secret, registry: async () => registry([rev]), packages: new Map([[pkg.id, pkg]]), now: () => NOW });
    await expect(s.verify((await authz()).jws)).rejects.toThrow(/unknown_package/);
  });
  it('seals the result with the package and answers, signed by the scorer, and returns it to the operator', async () => {
    const { jws, ak } = await authz();
    const { claims, pkg: p } = await scorer.verify(jws, { consume: true });
    const { sealed, result } = await scorer.score(claims, p, [{ id: 'q1', value: 1 }, { id: 'q4', value: 'x'.repeat(41) }, { id: 'zz', value: 'name' }]);
    expect(result.score).toBe(1);
    expect(Object.keys(sealed).sort()).toEqual(['assessment_id', 'ciphertext', 'handle', 'scorer_key_id', 'signature']);
    const plain = core.openRecord(sealed, ak.secret, scorerKey.pub);
    expect(plain).toMatchObject({ type: 'assessment_result', vendor_id: 'v1', assessment_id: 'quiz-1', package: pkg.id, score: 1, max_score: 4, date: '2026-12-23' });
    expect(plain.answers).toEqual([{ id: 'q1', value: 1 }]); // unknown items and over-long text are dropped
    await scorer.returnResult(claims, sealed);
    expect(sent.at(-1).url).toBe('https://op.test/results');
    expect(scorer.usageReport()).toEqual([{ package: pkg.id, month: '2026-12', count: 1 }]);
  });
  it('serves items without answers and gives the score to the frame', async () => {
    const app = createScorerApp({ scorer, staticFiles: { 'frame.html': { body: '<body data-parents="__PARENTS__">', type: 'text/html' } } });
    const { jws } = await authz();
    const post = (path, body) => app(new Request(`https://scorer.test${path}`, { method: 'POST', body: JSON.stringify(body) }));
    const it1 = await (await post('/pac/v1/items', { authorization: jws })).json();
    expect(it1.items.map((x) => x.id)).toEqual(['q1', 'q2', 'q3', 'q4']);
    expect(JSON.stringify(it1)).not.toMatch(/tadpole|answer/);
    const r = await post('/pac/v1/answers', { authorization: jws, answers: [{ id: 'q2', value: [0, 2] }] });
    expect(await r.json()).toMatchObject({ status: 'received', score: 1, max_score: 4 });
    expect((await post('/pac/v1/items', { authorization: 'x.y.z' })).status).toBe(403);
    const frame = await app(new Request('https://scorer.test/pac/v1/frame'));
    expect(frame.headers.get('content-security-policy')).toMatch(/frame-ancestors https:\/\/course\.test/);
    expect((await app(new Request('https://scorer.test/pac/v1/usage'))).status).toBe(403);
  });
});
