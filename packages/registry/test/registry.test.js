import { describe, expect, it } from 'vitest';
import { newSigningKey, toB64u } from '@pacport/core';
import { countersign, makeEntry, openRegistry, signList } from '../src/index.js';

describe('registry list', async () => {
  const steward = newSigningKey(), vendor = newSigningKey(), op = newSigningKey();
  const v = countersign(await makeEntry('vendor_key', vendor.secret, { vendor_id: 'vendor-a', name: 'Vendor A', origin: 'https://vendor.test' }, '2026-01-01'), steward.secret);
  const o = countersign(await makeEntry('operator', op.secret, { operator_id: 'op', name: 'Op', course_mode_origin: 'https://c.test', feed_endpoint: 'https://o.test' }, '2026-01-01'), steward.secret);
  const rev = countersign(await makeEntry('revocation', steward.secret, { revoked_key_id: v.entry.key_id, revoked_from: '2026-12-01', reason: 'rotated' }, '2026-12-01'), steward.secret);
  const doc = await signList([v, o, rev], steward.secret, '2026-12-22');

  it('verifies and answers key status by date', async () => {
    const r = await openRegistry(doc, steward.pub);
    expect(r.rejected).toEqual([]);
    expect(r.validAt(v.entry.key_id, '2026-11-30').ok).toBe(true);
    expect(r.validAt(v.entry.key_id, '2026-12-01').reason).toBe('revoked_key');
    expect(r.validAt(v.entry.key_id, '2025-12-31').reason).toBe('not_yet_valid');
    expect(r.operator('op', '2026-12-22').course_mode_origin).toBe('https://c.test');
  });
  it('rejects a list signed by another key, a tampered list and an old list', async () => {
    await expect(openRegistry(doc, newSigningKey().pub)).rejects.toThrow(/unknown_key/);
    const t = structuredClone(doc); t.list.entries[0].entry.origin = 'https://evil.test';
    await expect(openRegistry(t, steward.pub)).rejects.toThrow(/bad_signature/);
    await expect(openRegistry(doc, steward.pub, { notBefore: '2026-12-23' })).rejects.toThrow(/older/);
  });
  it('drops an entry whose subject signature is wrong', async () => {
    const bad = countersign({ entry: v.entry, subject_sig: toB64u(new Uint8Array(64)) }, steward.secret);
    const r = await openRegistry(await signList([bad], steward.secret, '2026-12-22'), steward.pub);
    expect(r.entries).toHaveLength(0);
    expect(r.rejected[0].reason).toBe('subject_sig');
  });
});
