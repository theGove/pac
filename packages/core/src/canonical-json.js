/**
 * RFC 8785 JSON Canonicalization Scheme. Every signed or sealed PAC payload is serialized with this.
 * Object keys are sorted by UTF-16 code units; numbers use ECMAScript's shortest form, which is what
 * JSON.stringify produces; strings use JSON.stringify's escaping, which matches RFC 8785.
 */
import { PacError } from './errors.js';
import { utf8 } from './encoding.js';

/** @param {unknown} value @returns {string} */
export function canonicalJson(value) {
  if (value === null || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new PacError('invalid_json', 'non-finite number');
    return JSON.stringify(value);
  }
  if (typeof value === 'string') {
    if (!isWellFormed(value)) throw new PacError('invalid_json', 'lone surrogate');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw new PacError('invalid_json', 'not a plain object');
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort(compareUtf16);
    return `{${keys.map((k) => `${canonicalJson(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  throw new PacError('invalid_json', `unsupported ${typeof value}`);
}

/** @param {unknown} value */
export const canonicalBytes = (value) => utf8(canonicalJson(value));

function compareUtf16(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = a.charCodeAt(i) - b.charCodeAt(i);
    if (d) return d;
  }
  return a.length - b.length;
}

function isWellFormed(s) {
  if (typeof s.isWellFormed === 'function') return s.isWellFormed();
  return !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);
}
