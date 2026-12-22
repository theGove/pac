/**
 * libsodium's sealed box (crypto_box_seal), assembled from noble primitives exactly as the spec
 * defines it: an ephemeral X25519 key, crypto_box (HSalsa20 key + XSalsa20-Poly1305), and a nonce
 * of BLAKE2b-192 over the ephemeral public key followed by the recipient public key.
 * Output: ephemeral public key (32) || Poly1305 tag (16) || ciphertext.
 */
import { x25519 } from '@noble/curves/ed25519.js';
import { hsalsa, xsalsa20poly1305 } from '@noble/ciphers/salsa.js';
import { blake2b } from '@noble/hashes/blake2.js';
import { PacError } from './errors.js';
import { concat, randomBytes, wipe } from './encoding.js';

const SIGMA = new Uint32Array([0x61707865, 0x3320646e, 0x79622d32, 0x6b206574]);
export const SEAL_OVERHEAD = 48;

const u32le = (b) => {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out = new Uint32Array(b.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = v.getUint32(i * 4, true);
  return out;
};

/** crypto_box_beforenm: HSalsa20 over the X25519 shared secret with a zero nonce. */
function boxKey(secret, pub) {
  const shared = x25519.getSharedSecret(secret, pub);
  const out = new Uint32Array(8);
  hsalsa(SIGMA, u32le(shared), new Uint32Array(4), out);
  wipe(shared);
  const k = new Uint8Array(32);
  const v = new DataView(k.buffer);
  for (let i = 0; i < 8; i++) v.setUint32(i * 4, out[i], true);
  out.fill(0);
  return k;
}

const sealNonce = (ephPub, recipientPub) => blake2b(concat(ephPub, recipientPub), { dkLen: 24 });

/** @param {Uint8Array} message @param {Uint8Array} recipientPub @param {Uint8Array} [ephSecret] for test vectors only */
export function seal(message, recipientPub, ephSecret = randomBytes(32)) {
  const ephPub = x25519.getPublicKey(ephSecret);
  const key = boxKey(ephSecret, recipientPub);
  const boxed = xsalsa20poly1305(key, sealNonce(ephPub, recipientPub)).encrypt(message);
  wipe(key, ephSecret);
  return concat(ephPub, boxed);
}

/** @param {Uint8Array} sealed @param {Uint8Array} recipientSecret */
export function open(sealed, recipientSecret) {
  if (!(sealed instanceof Uint8Array) || sealed.length < SEAL_OVERHEAD) throw new PacError('invalid_ciphertext');
  const ephPub = sealed.subarray(0, 32);
  const recipientPub = x25519.getPublicKey(recipientSecret);
  const key = boxKey(recipientSecret, ephPub);
  try {
    return xsalsa20poly1305(key, sealNonce(ephPub, recipientPub)).decrypt(sealed.subarray(32));
  } catch {
    throw new PacError('invalid_ciphertext');
  } finally {
    wipe(key);
  }
}
