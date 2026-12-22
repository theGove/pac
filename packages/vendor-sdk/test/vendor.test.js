import { describe, expect, it } from 'vitest';
import * as core from '@pacport/core';
import { countersign, makeEntry, openRegistry, signList } from '@pacport/registry';
import { createVendor, scoreItems } from '../src/index.js';

const NOW = Date.parse('2026-12-22T12:00:00Z');
const steward = core.newSigningKey(), op = core.newSigningKey(), vendorKey = core.newSigningKey(), rogue = core.newSigningKey();
const opEntry = countersign(await makeEntry('operator', op.secret, { operator_id: 'op-a', name: 'Op A', course_mode_origin: 'https://course.test', feed_endpoint: 'https://op.test' }, '2026-01-01'), steward.secret);
const vEntry = countersign(await makeEntry('vendor_key', vendorKey.secret, { vendor_id: 'v1', name: 'Vendor One', origin: 'https://vendor.test' }, '2026-01-01'), steward.secret);
const reg = await openRegistry(await signList([opEntry, vEntry], steward.secret, '2026-12-22'), steward.pub);
const opKid = await core.keyId(op.pub);

async function authz(over = {}, secret = op.secret, kid = opKid) {
  const ak = await core.deriveAssessmentKeys(core.generateCode(), 'v1', 'quiz-1');
  const iat = Math.floor(NOW / 1000);
  const claims = { iss: 'op-a', aud: 'v1', assessment_id: 'quiz-1', assess_pub: core.toB64u(ak.pub), handle: core.newHandle(), jti: core.newHandle(), iat, exp: iat + 3600, ...over };
  return { jws: core.signAuthorization(claims, secret, kid), ak };
}

describe('vendor SDK', async () => {
  const sent = [];
  const vendor = await createVendor({ vendorId: 'v1', secret: vendorKey.secret, registry: async () => reg, now: () => NOW,
    fetch: async (url, init) => { sent.push({ url: String(url), body: JSON.parse(init.body) }); return Response.json({ status: 'stored' }, { status: 201 }); } });

  it('accepts a good authorization once', async () => {
    const { jws } = await authz();
    const c = await vendor.verifyAuthorization(jws, { consume: true });
    expect(c.assessment_id).toBe('quiz-1');
    expect(Object.keys(c).sort()).toEqual(['assess_pub', 'assessment_id', 'aud', 'exp', 'handle', 'iat', 'iss', 'jti']);
    await expect(vendor.verifyAuthorization(jws)).rejects.toThrow(/replayed/);
    vendor.release(c.jti);
    await expect(vendor.verifyAuthorization(jws)).resolves.toBeTruthy();
  });
  it('rejects wrong audience, expiry, unknown kid, a forged signature and a long lifetime', async () => {
    await expect(vendor.verifyAuthorization((await authz({ aud: 'v2' })).jws)).rejects.toThrow(/aud/);
    const iat = Math.floor(NOW / 1000) - 7200;
    await expect(vendor.verifyAuthorization((await authz({ iat, exp: iat + 3600 })).jws)).rejects.toThrow(/expired/);
    await expect(vendor.verifyAuthorization((await authz({}, rogue.secret, await core.keyId(rogue.pub))).jws)).rejects.toThrow(/unknown_key/);
    await expect(vendor.verifyAuthorization((await authz({}, rogue.secret)).jws)).rejects.toThrow(/bad_signature/);
    await expect(authz({ exp: Math.floor(NOW / 1000) + 5 * 3600 })).rejects.toThrow(/lifetime/);
  });
  it('seals a result only the per-assessment key opens, signed by the vendor key', async () => {
    const { jws, ak } = await authz();
    const c = await vendor.verifyAuthorization(jws, { consume: true });
    const sealed = vendor.sealResult(c, scoreItems([{ id: 'a', kind: 'choice', answer: 1 }, { id: 'b', kind: 'multi_choice', answer: [0, 2] }], [{ id: 'a', value: 1 }, { id: 'b', value: [2, 0] }]));
    expect(sealed.vendor_key_id).toBe(await core.keyId(vendorKey.pub));
    const p = core.openRecord(sealed, ak.secret, vendorKey.pub);
    expect(p).toMatchObject({ type: 'assessment_result', assessment_id: 'quiz-1', score: 2, max_score: 2, date: '2026-12-22' });
    await vendor.returnResult(c, sealed);
    expect(sent.at(-1).url).toBe('https://op.test/results');
    expect(Object.keys(sent.at(-1).body).sort()).toEqual(['assessment_id', 'ciphertext', 'handle', 'signature', 'vendor_key_id']);
  });
  it('lists certified course-mode origins as frame parents', async () => {
    expect(await vendor.parentOrigins()).toEqual(['https://course.test']);
  });
});
