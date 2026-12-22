import { describe, expect, it } from 'vitest';
import * as core from '@pacport/core';
import { createOperator } from '../src/app.js';
import { openStore } from '../src/store.js';

describe('profile expiry', () => {
  it('removes a profile and its records a set number of days after its last activity', async () => {
    let day = '2026-01-10';
    const op = await createOperator({ db: openStore(':memory:'), operatorId: 'op', publicUrl: 'https://op.test', courseModeOrigin: 'https://c.test',
      authSecret: core.newSigningKey().secret, bundlesDir: '/nonexistent', checks: {}, today: () => day, profileExpiryDays: 30 });
    const k = await core.deriveProfile(core.generateCode());
    const post = (p, b) => op(new Request(`https://op.test${p}`, { method: 'POST', body: JSON.stringify(b) }));
    await post('/profiles', { lookup_id: k.lookupId, sign_pub: core.toB64u(k.signPub), enc_pub: core.toB64u(k.encPub) });
    day = '2026-02-08';
    expect(op.expireProfiles()).toBe(0); // 29 days
    expect((await (await op(new Request('https://op.test/operator.json'))).json()).profile_expiry_days).toBe(30);
    day = '2026-02-10';
    expect(op.expireProfiles()).toBe(1);
    expect((await post(`/profiles/${k.lookupId}/events`, core.sealRecord({ v: 1, type: 'chapter_complete', book: 'b', chapter: 1, date: day }, k.encPub, k.signSecret))).status).toBe(404);
  });
});
