import { describe, expect, it } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import * as c from '../src/index.js';

const vec = (name) => JSON.parse(readFileSync(new URL(`../../../spec/vectors/v1/${name}`, import.meta.url), 'utf8'));

describe('test vectors', () => {
  it('normalization', () => {
    const v = vec('normalization.json');
    for (const x of v.valid) expect(c.normalizeCode(x.input)).toBe(x.normalized);
    for (const x of v.invalid) expect(() => c.normalizeCode(x.input)).toThrow(/invalid_code/);
  });
  it('derivation', async () => {
    for (const v of vec('derivation.json').vectors) {
      const p = await c.deriveProfile(v.code);
      expect(p.lookupId).toBe(v.lookup_id);
      expect(c.toB64u(p.signPub)).toBe(v.sign_pub);
      expect(c.toB64u(p.encPub)).toBe(v.enc_pub);
      for (const a of v.assessments) {
        const k = await c.deriveAssessmentKeys(v.code, a.vendor_id, a.assessment_id);
        expect(c.toB64u(k.pub)).toBe(a.public);
      }
    }
  });
  it('canonical json', () => {
    for (const v of vec('canonical_json.json').vectors) expect(c.canonicalJson(JSON.parse(v.input))).toBe(v.canonical);
  });
  it('records seal identically and open', async () => {
    for (const v of vec('records.json').vectors) {
      const p = await c.deriveProfile(v.code);
      const r = c.sealRecord(v.plaintext, p.encPub, p.signSecret, { ephSecret: c.fromB64u(v.eph_secret) });
      expect(r).toEqual({ ciphertext: v.ciphertext, signature: v.signature });
      expect(c.openRecord(v, p.encSecret, p.signPub)).toEqual(v.plaintext);
    }
  });
  it('code words', async () => {
    if (!existsSync(new URL('../../../spec/vectors/v1/codewords.json', import.meta.url))) return;
    const { loadWordLists } = await import('../src/wordlists-node.js');
    const lists = loadWordLists();
    for (const v of vec('codewords.json').vectors) expect((await c.codeWords(v.code, lists)).words).toEqual(v.words);
    const r = vec('codewords.json').blocklist_retry;
    expect((await c.codeWords(r.code, { ...lists, blocklist: new Set([...lists.blocklist, r.extra_blocked_phrase]) })).words).toEqual(r.words);
    const w = vec('codewords.json').blocklist_wildcard;
    expect((await c.codeWords(w.code, { ...lists, blocklist: new Set([...lists.blocklist, w.extra_blocked_entry]) })).words).toEqual(w.words);
  });
  it('blocklist entries use list words or *, and match with wildcards', async () => {
    const { loadWordLists } = await import('../src/wordlists-node.js');
    const lists = loadWordLists();
    const slots = [lists.adjectives, lists.nouns1, lists.nouns2];
    for (const e of lists.blocklist) e.split(' ').forEach((t, i) => expect(t === '*' || slots[i].includes(t), e).toBe(true));
    const b = c.parseBlocklist('# comment\nbig hippo *\n* * kite\n');
    expect(c.isBlocked(['big', 'hippo', 'boat'], b)).toBe(true);
    expect(c.isBlocked(['red', 'fox', 'kite'], b)).toBe(true);
    expect(c.isBlocked(['big', 'otter', 'boat'], b)).toBe(false);
    expect(() => c.parseBlocklist('big hippo')).toThrow(/invalid_blocklist/);
  });
});

describe('failure cases', () => {
  it('rejects a tampered ciphertext and a wrong signer', async () => {
    const a = await c.deriveProfile(c.generateCode());
    const b = await c.deriveProfile(c.generateCode());
    const r = c.sealRecord({ v: 1, type: 'chapter_complete', book: 'x', chapter: 1, date: '2026-01-01' }, a.encPub, a.signSecret);
    expect(() => c.openRecord(r, a.encSecret, b.signPub)).toThrow(/bad_signature/);
    const ct = c.fromB64u(r.ciphertext); ct[60] ^= 1;
    const t = { ciphertext: c.toB64u(ct), signature: c.signBytes(ct, a.signSecret) };
    expect(() => c.openRecord(t, a.encSecret, a.signPub)).toThrow(/invalid_ciphertext/);
    expect(() => c.openRecord(r, b.encSecret, a.signPub)).toThrow(/invalid_ciphertext/);
  });
  it('rejects unknown record types and times in dates', () => {
    const k = c.newSigningKey();
    expect(() => c.sealRecord({ v: 1, type: 'page_view' }, new Uint8Array(32), k.secret)).toThrow(/unknown type/);
    expect(() => c.sealRecord({ v: 1, type: 'chapter_complete', date: '2026-01-01T10:00' }, new Uint8Array(32), k.secret)).toThrow(/date/);
  });
  it('errors never contain the code', () => {
    const secret = 'K7QM4XRT2WPLZ3BNC5DFGHJ6V';
    try { c.normalizeCode(secret); } catch (e) { expect(String(e)).not.toContain(secret); }
  });
  it('generated codes are 26 base32 characters and distinct', () => {
    const s = new Set(Array.from({ length: 200 }, c.generateCode));
    expect(s.size).toBe(200);
    for (const x of s) expect(x).toMatch(/^[A-Z2-7]{26}$/);
  });
});

describe('vendor authorizations', () => {
  it('signs and verifies a compact EdDSA JWS with only the spec claims', async () => {
    const k = c.newSigningKey();
    const kid = await c.keyId(k.pub);
    const claims = { iss: 'op', aud: 'v', assessment_id: 'a', assess_pub: c.toB64u(new Uint8Array(32)), handle: c.newHandle(), jti: 'j1', iat: 1000, exp: 2000 };
    const jws = c.signAuthorization(claims, k.secret, kid);
    expect(c.decodeAuthorization(jws).header).toEqual({ alg: 'EdDSA', kid, typ: 'pac-authz+jwt' });
    const keyFor = (id) => (id === kid ? { public_key: c.toB64u(k.pub), operator_id: 'op' } : undefined);
    expect(c.verifyAuthorization(jws, { keyFor, audience: 'v', now: 1500 })).toEqual(claims);
    expect(() => c.verifyAuthorization(jws, { keyFor, audience: 'v', now: 2000 })).toThrow(/expired/);
    expect(() => c.verifyAuthorization(jws, { keyFor, audience: 'v', now: 1500, seen: () => true })).toThrow(/replayed/);
    expect(() => c.signAuthorization({ ...claims, lookup_id: 'x' }, k.secret, kid)).toThrow(/extra claim/);
    const parts = jws.split('.');
    const tampered = [parts[0], c.toB64u(c.utf8(JSON.stringify({ ...claims, aud: 'v2' }))), parts[2]].join('.');
    expect(() => c.verifyAuthorization(tampered, { keyFor, audience: 'v2', now: 1500 })).toThrow(/bad_signature/);
    expect(c.fromB64u(claims.handle)).toHaveLength(16);
  });
});
