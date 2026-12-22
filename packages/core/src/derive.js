/**
 * Key derivation (spec: Course codes and key derivation). HKDF-SHA256 over the normalized code's
 * 26 ASCII bytes, empty salt, ASCII info label, 32 bytes unless stated.
 */
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { normalizeCode } from './code.js';
import { toHex, utf8 } from './encoding.js';

export const LABELS = Object.freeze({
  lookup: 'pac/lookup/v1',
  sign: 'pac/sign/v1',
  enc: 'pac/enc/v1',
  assess: 'pac/assess/v1',
  codewords: 'pac/codewords/v1',
});

/**
 * @param {string} code a code (normalized here)
 * @param {string} info
 * @param {number} [length]
 * @returns {Promise<Uint8Array>}
 */
export async function hkdf(code, info, length = 32) {
  const ikm = utf8(normalizeCode(code));
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  ikm.fill(0);
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: utf8(info) },
    key,
    length * 8,
  );
  return new Uint8Array(bits);
}

/**
 * Everything a profile needs. Private keys stay with the caller; only lookupId, signPub and encPub
 * ever go to an operator.
 * @param {string} code
 */
export async function deriveProfile(code) {
  const [lookup, signSecret, encSecret] = await Promise.all([
    hkdf(code, LABELS.lookup),
    hkdf(code, LABELS.sign),
    hkdf(code, LABELS.enc),
  ]);
  return {
    lookupId: toHex(lookup),
    signSecret, // RFC 8032 seed (libsodium crypto_sign_seed_keypair)
    signPub: ed25519.getPublicKey(signSecret),
    encSecret, // RFC 7748 private key, used unhashed (libsodium crypto_scalarmult_base)
    encPub: x25519.getPublicKey(encSecret),
  };
}

/** @param {string} id */
function checkId(id, what) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(id)) throw new Error(`invalid ${what}`);
}

/**
 * The per-assessment X25519 keypair, info pac/assess/v1/<vendor-id>/<assessment-id>.
 * @param {string} code @param {string} vendorId @param {string} assessmentId
 */
export async function deriveAssessmentKeys(code, vendorId, assessmentId) {
  checkId(vendorId, 'vendor id');
  checkId(assessmentId, 'assessment id');
  const secret = await hkdf(code, `${LABELS.assess}/${vendorId}/${assessmentId}`);
  return { secret, pub: x25519.getPublicKey(secret) };
}
