/** Byte and text encodings used across PAC. Keys and ciphertexts are base64url without padding; lookup IDs are lowercase hex. */
import { PacError } from './errors.js';

const te = new TextEncoder();
const td = new TextDecoder('utf-8', { fatal: true });

/** @param {string} s */
export const utf8 = (s) => te.encode(s);
/** @param {Uint8Array} b */
export const fromUtf8 = (b) => td.decode(b);

/** @param {Uint8Array} b */
export function toHex(b) {
  let s = '';
  for (const x of b) s += x.toString(16).padStart(2, '0');
  return s;
}

/** @param {string} h */
export function fromHex(h) {
  if (typeof h !== 'string' || h.length % 2 || /[^0-9a-f]/.test(h)) throw new PacError('invalid_hex');
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** @param {Uint8Array} b */
export function toB64u(b) {
  let bin = '';
  for (const x of b) bin += String.fromCharCode(x);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** @param {string} s */
export function fromB64u(s) {
  if (typeof s !== 'string' || /[^A-Za-z0-9_-]/.test(s) || s.length % 4 === 1) throw new PacError('invalid_base64url');
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** @param {...Uint8Array} parts */
export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** @param {Uint8Array} a @param {Uint8Array} b */
export function equalBytes(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

/** Overwrites a buffer with zeros where the runtime allows it. @param {...Uint8Array} bufs */
export function wipe(...bufs) {
  for (const b of bufs) if (b) b.fill(0);
}

export function randomBytes(n) {
  return crypto.getRandomValues(new Uint8Array(n));
}

/** SHA-256 through WebCrypto. @param {Uint8Array} data @returns {Promise<Uint8Array>} */
export async function sha256(data) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', /** @type {Uint8Array<ArrayBuffer>} */ (data)));
}
