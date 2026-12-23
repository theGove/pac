// Generates spec/vectors/v1/*.json from @pacport/core. Deterministic: run twice, get the same bytes.
// Vectors are not authoritative until spec/crosscheck/check_vectors.py (PyNaCl, i.e. libsodium)
// reproduces every one of them.
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import * as c from '../src/index.js';
import { loadWordLists } from '../src/wordlists-node.js';

const OUT = new URL('../../../spec/vectors/v1/', import.meta.url);
mkdirSync(OUT, { recursive: true });
const write = (name, value) => writeFileSync(new URL(name, OUT), JSON.stringify(value, null, 2) + '\n');
const fixed = async (label) => c.sha256(c.utf8(`pac test vector/${label}`));

// Test codes: fixed, never issued to anyone.
const CODES = ['AAAAAAAAAAAAAAAAAAAAAAAAAA', 'K7QM4XRT2WPLZ3BNC5DFGHJ6VY', 'ZZZZZZZZZZZZZZZZZZZZZZZZZZ', '23456723456723456723456723'];

// 1. Normalization
write('normalization.json', {
  description: 'Uppercase, drop every character outside A-Z and 2-7, then require exactly 26 characters.',
  valid: [
    ['k7qm-4xrt-2wpl-z3bn-c5df-ghj6-vy', 'K7QM4XRT2WPLZ3BNC5DFGHJ6VY'],
    ['K7QM 4XRT 2WPL Z3BN C5DF GHJ6 VY', 'K7QM4XRT2WPLZ3BNC5DFGHJ6VY'],
    ['  k7qm4xrt2wplz3bnc5dfghj6vy\n', 'K7QM4XRT2WPLZ3BNC5DFGHJ6VY'],
    ['K7QM-4XRT-0189-2WPLZ3BNC5DFGHJ6VY', 'K7QM4XRT2WPLZ3BNC5DFGHJ6VY'],
  ].map(([input, normalized]) => ({ input, normalized })),
  invalid: ['', 'K7QM-4XRT', 'K7QM4XRT2WPLZ3BNC5DFGHJ6VYA', '01890189018901890189018901', 'ÄK7QM4XRT2WPLZ3BNC5DFGHJ6V'].map((input) => ({
    input,
    error: 'invalid_code',
  })),
});
// sanity: our implementation agrees
for (const v of (await import(new URL('normalization.json', OUT).href, { with: { type: 'json' } })).default.invalid) {
  try { c.normalizeCode(v.input); throw new Error('accepted invalid ' + JSON.stringify(v.input)); } catch (e) { if (e.code !== 'invalid_code') throw e; }
}

// 2. Derivation
const assess = [['vendor-a', 'quiz-3'], ['vendor-b', 'midterm']];
const derivation = [];
for (const code of CODES) {
  const p = await c.deriveProfile(code);
  const a = [];
  for (const [vendor_id, assessment_id] of assess) {
    const k = await c.deriveAssessmentKeys(code, vendor_id, assessment_id);
    a.push({ vendor_id, assessment_id, info: `pac/assess/v1/${vendor_id}/${assessment_id}`, secret: c.toB64u(k.secret), public: c.toB64u(k.pub) });
  }
  derivation.push({
    code,
    lookup_id: p.lookupId,
    sign_seed: c.toB64u(p.signSecret),
    sign_pub: c.toB64u(p.signPub),
    enc_secret: c.toB64u(p.encSecret),
    enc_pub: c.toB64u(p.encPub),
    codewords_hkdf_4: c.toHex(await c.hkdf(code, 'pac/codewords/v1', 4)),
    assessments: a,
  });
}
write('derivation.json', {
  description: 'HKDF-SHA256(ikm = 26 ASCII bytes of the normalized code, salt = empty, info = label). Ed25519 seed used as RFC 8032 private key; X25519 private key used unhashed. Bytes are base64url without padding; lookup_id is lowercase hex.',
  vectors: derivation,
});

// 3. Canonical JSON
const cj = [
  { b: 2, a: 1 },
  { type: 'chapter_complete', v: 1, book: 'intro-bio', chapter: 3, date: '2026-11-21' },
  { nested: { z: [3, 2, 1], a: null }, t: true, f: false },
  { num: [0, -0, 1.5, 1e21, 1e-7, 100, -12.25] },
  { 'é': 1, 'e': 2, '€': 3, '😀': 4, 'Z': 5 },
  { s: 'quote " backslash \\ newline \n tab \t control \u0001 line-sep  ' },
];
write('canonical_json.json', {
  description: 'RFC 8785. Inputs are given as JSON text; output is the canonical UTF-8 text.',
  vectors: cj.map((v) => ({ input: JSON.stringify(v), canonical: c.canonicalJson(v) })),
});

// 4. Sealed, signed records
const records = [];
const plains = [
  { v: 1, type: 'chapter_complete', book: 'intro-bio', chapter: 3, date: '2026-11-21' },
  { v: 1, type: 'section_complete', book: 'intro-bio', chapter: 3, section: '3.2', date: '2026-11-21' },
  { v: 1, type: 'check_result', vendor_id: 'operator-checks', check_id: 'intro-bio-1e-ch3', package: 'a3'.repeat(32), book: 'intro-bio', chapter: 3, score: 1, max_score: 2,
    item_results: [{ id: 'q1', correct: true }, { id: 'q2', correct: false }], answers: [{ id: 'q1', value: 2 }, { id: 'q2', value: 'frog' }], date: '2026-11-22' },
];
for (let i = 0; i < plains.length; i++) {
  const code = CODES[i % CODES.length];
  const p = await c.deriveProfile(code);
  const eph = await fixed(`record/${i}/eph`);
  const ephCopy = eph.slice();
  const r = c.sealRecord(plains[i], p.encPub, p.signSecret, { ephSecret: eph });
  records.push({
    code,
    plaintext: plains[i],
    canonical: c.canonicalJson(plains[i]),
    eph_secret: c.toB64u(ephCopy),
    eph_pub: c.toB64u(x25519.getPublicKey(ephCopy)),
    ciphertext: r.ciphertext,
    signature: r.signature,
  });
  const back = c.openRecord(r, p.encSecret, p.signPub);
  if (c.canonicalJson(back) !== c.canonicalJson(plains[i])) throw new Error('round trip');
}
write('records.json', {
  description: 'ciphertext = crypto_box_seal(canonical, enc_pub) with the given ephemeral secret: eph_pub || crypto_box(canonical, nonce = BLAKE2b-192(eph_pub || enc_pub), enc_pub, eph_secret). signature = Ed25519(sign_seed) over the raw ciphertext bytes. Keys come from derivation.json for the same code.',
  vectors: records,
});

// 5. Vendor results, including one under a revoked key and one with a tampered signature
const vendorSeed = await fixed('vendor-a/result-key');
const vendorPub = ed25519.getPublicKey(vendorSeed);
const vendorKeyId = await c.keyId(vendorPub);
const vr = [];
{
  const code = CODES[1];
  const k = await c.deriveAssessmentKeys(code, 'vendor-a', 'quiz-3');
  const plaintext = { v: 1, type: 'assessment_result', vendor_id: 'vendor-a', assessment_id: 'quiz-3', score: 8, max_score: 10, item_results: [{ id: 'i1', correct: true }], date: '2026-11-23' };
  const eph = await fixed('vendor/0/eph');
  const ephB = c.toB64u(eph);
  const r = c.sealVendorResult(plaintext, k.pub, vendorSeed, { ephSecret: eph });
  vr.push({ case: 'valid', code, vendor_id: 'vendor-a', assessment_id: 'quiz-3', plaintext, eph_secret: ephB, ...r, vendor_key_id: vendorKeyId, record_date: '2026-11-23', expect: 'ok' });
  vr.push({ case: 'revoked_key', code, vendor_id: 'vendor-a', assessment_id: 'quiz-3', plaintext, eph_secret: ephB, ...r, vendor_key_id: vendorKeyId, record_date: '2026-12-02', expect: 'revoked_key' });
  const bad = c.fromB64u(r.signature); bad[0] ^= 1;
  vr.push({ case: 'tampered_signature', code, vendor_id: 'vendor-a', assessment_id: 'quiz-3', plaintext, eph_secret: ephB, ciphertext: r.ciphertext, signature: c.toB64u(bad), vendor_key_id: vendorKeyId, record_date: '2026-11-23', expect: 'bad_signature' });
}
write('vendor_results.json', {
  description: 'A key is valid for a record when record_date >= valid_from and record_date < revoked_from.',
  registry: [{ type: 'vendor_key', vendor_id: 'vendor-a', key_id: vendorKeyId, public_key: c.toB64u(vendorPub), valid_from: '2026-01-01', revoked_from: '2026-12-01' }],
  vendor_seed_for_tests_only: c.toB64u(vendorSeed),
  vectors: vr,
});

// 6. Code words (needs the word lists)
if (existsSync(new URL('../../../spec/wordlists/v1/blocklist.txt', import.meta.url))) {
  const lists = loadWordLists('v1');
  const cw = [];
  for (const code of CODES) {
    const r = await c.codeWords(code, lists);
    cw.push({ code, n: r.n, attempt: r.attempt, words: r.words, phrase: c.phrase(r.words) });
  }
  // Blocklist retry: block the first phrase of CODES[1] and show the retry.
  const blockedFirst = (await c.codeWords(CODES[1], lists)).words.join(' ');
  const withBlock = { ...lists, blocklist: new Set([...lists.blocklist, blockedFirst]) };
  const retry = await c.codeWords(CODES[1], withBlock);
  // Wildcard: block "<its adjective> * *" for CODES[2], so every phrase with that adjective is skipped.
  const first2 = (await c.codeWords(CODES[2], lists)).words;
  const wildEntry = `${first2[0]} * *`;
  const wild = await c.codeWords(CODES[2], { ...lists, blocklist: new Set([...lists.blocklist, wildEntry]) });
  write('codewords.json', {
    description: 'n = big-endian uint32 of HKDF(code, "pac/codewords/v1", 4); words = adjectives[(n>>22)&1023], nouns1[(n>>12)&1023], nouns2[(n>>2)&1023]. A phrase matching a blocklist entry (three tokens, * matches any word) retries with info "pac/codewords/v1/<attempt>".',
    list_version: 'v1',
    vectors: cw,
    blocklist_retry: { code: CODES[1], extra_blocked_phrase: blockedFirst, attempt: retry.attempt, words: retry.words },
    blocklist_wildcard: { code: CODES[2], extra_blocked_entry: wildEntry, attempt: wild.attempt, words: wild.words },
  });
} else {
  console.warn('word lists missing: codewords.json not written');
}
console.log('vectors written');
