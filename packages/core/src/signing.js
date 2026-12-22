/** Detached Ed25519 signatures over canonical JSON, and key IDs (SHA-256 of the public key, hex). */
import { ed25519 } from '@noble/curves/ed25519.js';
import { canonicalBytes } from './canonical-json.js';
import { fromB64u, randomBytes, sha256, toB64u, toHex } from './encoding.js';

export function newSigningKey() {
  const secret = randomBytes(32);
  return { secret, pub: ed25519.getPublicKey(secret) };
}

export const publicKeyFor = (secret) => ed25519.getPublicKey(secret);

/** @param {Uint8Array} pub */
export async function keyId(pub) {
  return toHex(await sha256(pub));
}

/** @param {unknown} value @param {Uint8Array} secret @returns {string} base64url signature */
export function signCanonical(value, secret) {
  return toB64u(ed25519.sign(canonicalBytes(value), secret));
}

/** @param {unknown} value @param {string} signature @param {Uint8Array} pub */
export function verifyCanonical(value, signature, pub) {
  try {
    return ed25519.verify(fromB64u(signature), canonicalBytes(value), pub);
  } catch {
    return false;
  }
}

/** @param {Uint8Array} bytes @param {Uint8Array} secret */
export const signBytes = (bytes, secret) => toB64u(ed25519.sign(bytes, secret));
/** @param {Uint8Array} bytes @param {string} signature @param {Uint8Array} pub */
export function verifyBytes(bytes, signature, pub) {
  try {
    return ed25519.verify(fromB64u(signature), bytes, pub);
  } catch {
    return false;
  }
}
