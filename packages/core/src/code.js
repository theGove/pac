/** Course codes: 26 characters of RFC 4648 base32 (A–Z, 2–7), 130 random bits, no structure. */
import { PacError } from './errors.js';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const CODE_LENGTH = 26;

/** A fresh code from crypto.getRandomValues. Each byte's low 5 bits are uniform because 256 is a multiple of 32. */
export function generateCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
  let s = '';
  for (const b of bytes) s += ALPHABET[b & 31];
  bytes.fill(0);
  return s;
}

/**
 * The spec's one normalization rule: uppercase, then drop every character outside A–Z and 2–7.
 * Throws invalid_code (without the value) unless exactly 26 characters remain.
 * @param {string} input
 */
export function normalizeCode(input) {
  if (typeof input !== 'string') throw new PacError('invalid_code');
  const s = input.toUpperCase().replace(/[^A-Z2-7]/g, '');
  if (s.length !== CODE_LENGTH) throw new PacError('invalid_code');
  return s;
}

/** Display form: groups of four joined by hyphens. @param {string} code */
export function formatCode(code) {
  return normalizeCode(code).match(/.{1,4}/g).join('-');
}
