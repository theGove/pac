/**
 * Sealed, signed records (spec: Profiles and event recording, Record encoding). The plaintext is
 * RFC 8785 canonical JSON; it is sealed to an X25519 public key and the raw ciphertext bytes are
 * signed with Ed25519. On the wire both are base64url.
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { canonicalBytes } from './canonical-json.js';
import { fromB64u, fromUtf8, toB64u } from './encoding.js';
import { PacError } from './errors.js';
import { open, seal } from './sealed-box.js';

export const RECORD_TYPES = Object.freeze(['section_complete', 'chapter_complete', 'check_result', 'assessment_result']);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Checks the fields every v1 plaintext must have. @param {any} p */
export function checkPlaintext(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new PacError('invalid_record');
  if (p.v !== 1) throw new PacError('invalid_record', 'unsupported version');
  if (!RECORD_TYPES.includes(p.type)) throw new PacError('invalid_record', 'unknown type');
  if (p.date !== undefined && !DATE.test(p.date)) throw new PacError('invalid_record', 'date must be YYYY-MM-DD');
  return p;
}

/**
 * @param {object} plaintext a v1 record
 * @param {Uint8Array} encPub recipient X25519 public key
 * @param {Uint8Array} signSecret Ed25519 seed
 * @param {{ ephSecret?: Uint8Array }} [opts] a fixed ephemeral key, for test vectors only
 * @returns {{ ciphertext: string, signature: string }}
 */
export function sealRecord(plaintext, encPub, signSecret, { ephSecret } = {}) {
  const ct = seal(canonicalBytes(checkPlaintext(plaintext)), encPub, ephSecret);
  return { ciphertext: toB64u(ct), signature: toB64u(ed25519.sign(ct, signSecret)) };
}

/** Verifies an Ed25519 signature over raw ciphertext bytes. */
export function verifyRecord(record, signPub) {
  try {
    return ed25519.verify(fromB64u(record.signature), fromB64u(record.ciphertext), signPub);
  } catch {
    return false;
  }
}

/**
 * Verifies, then opens. Throws bad_signature or invalid_ciphertext.
 * @param {{ ciphertext: string, signature: string }} record
 * @param {Uint8Array} encSecret
 * @param {Uint8Array} signPub
 */
export function openRecord(record, encSecret, signPub) {
  if (!verifyRecord(record, signPub)) throw new PacError('bad_signature');
  const bytes = open(fromB64u(record.ciphertext), encSecret);
  let value;
  try {
    value = JSON.parse(fromUtf8(bytes));
  } catch {
    throw new PacError('invalid_record');
  }
  return checkPlaintext(value);
}

/** Vendor results use the same construction: sealed to the per-assessment key, signed by the vendor. */
export const sealVendorResult = (result, assessmentPub, vendorSecret, opts) => sealRecord(result, assessmentPub, vendorSecret, opts);
export const openVendorResult = (record, assessmentSecret, vendorPub) => openRecord(record, assessmentSecret, vendorPub);
