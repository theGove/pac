/** Publisher release bundles (spec: Content publishers, Manifest format). */
import { canonicalJson } from './canonical-json.js';
import { fromUtf8, sha256, toHex } from './encoding.js';
import { PacError } from './errors.js';
import { keyId, verifyBytes } from './signing.js';

/**
 * Checks a manifest and its detached signature against trusted publisher keys.
 * @param {Uint8Array} manifestBytes the served manifest.json bytes
 * @param {{ key_id: string, signature: string }} sig the parsed manifest.sig
 * @param {Uint8Array[]} publisherKeys current publisher_key public keys
 * @returns {Promise<any>} the manifest
 */
export async function verifyBundleManifest(manifestBytes, sig, publisherKeys) {
  let manifest;
  try {
    manifest = JSON.parse(fromUtf8(manifestBytes));
  } catch {
    throw new PacError('invalid_manifest');
  }
  if (canonicalJson(manifest) !== fromUtf8(manifestBytes)) throw new PacError('invalid_manifest', 'not canonical');
  let key;
  for (const k of publisherKeys) if ((await keyId(k)) === sig?.key_id) key = k;
  if (!key) throw new PacError('unknown_key');
  if (!verifyBytes(manifestBytes, sig.signature, key)) throw new PacError('bad_signature');
  checkManifest(manifest);
  return manifest;
}

export function checkManifest(m) {
  if (m.format !== 'pac-bundle/1') throw new PacError('invalid_manifest', 'format');
  for (const f of ['publisher_id', 'book_id', 'edition', 'published', 'license', 'attribution'])
    if (typeof m[f] !== 'string' || !m[f]) throw new PacError('invalid_manifest', `missing ${f}`);
  if (m.free_url !== undefined && !/^https:\/\/[^\s]+$/.test(m.free_url)) throw new PacError('invalid_manifest', 'free_url must be https');
  if (!Array.isArray(m.files) || !Array.isArray(m.toc)) throw new PacError('invalid_manifest', 'files and toc');
  for (const f of m.files)
    if (typeof f.path !== 'string' || !/^[0-9a-f]{64}$/.test(f.sha256)) throw new PacError('invalid_manifest', 'file entry');
  return m;
}

/** Returns bytes only if their SHA-256 matches. @param {Uint8Array} bytes @param {string} expectedHex */
export async function checkFileHash(bytes, expectedHex) {
  if (toHex(await sha256(bytes)) !== expectedHex) throw new PacError('hash_mismatch');
  return bytes;
}
