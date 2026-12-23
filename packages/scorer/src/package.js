/**
 * Scoring packages (spec: Scorers, Scoring packages). Five files:
 *   manifest.json  canonical JSON, format pac-scoring-package/1, with the SHA-256 of the other files
 *   manifest.sig   { key_id, signature }: Ed25519 over the manifest bytes, by a key registered for vendor_id
 *   items.json     { items }: the public items, as the item API returns them
 *   data.bin       the answer key and scoring data (the vendor's secret)
 *   module.wasm    the scoring module (pac-score/1)
 * The package ID is the lowercase hex SHA-256 of the manifest's canonical bytes.
 */
import { canonicalBytes, canonicalJson, fromUtf8, keyId, publicKeyFor, sha256, signBytes, toHex, utf8, verifyBytes, PacError } from '@pacport/core';
import { ABI, MAX_MEMORY_MIB, MAX_TIME_MS, checkModule } from './runner.js';

export const FORMAT = 'pac-scoring-package/1';
export const FILES = ['manifest.json', 'manifest.sig', 'items.json', 'data.bin', 'module.wasm'];
const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const KINDS = ['choice', 'multi_choice', 'numeric', 'short'];
const MAX_SHORT = 40;

const hex = async (bytes) => toHex(await sha256(bytes));
export const packageId = async (manifest) => hex(canonicalBytes(manifest));

/** Items as the item API allows them: kinds, choices, and short answers of at most 40 characters. */
export function checkItems(items) {
  if (!Array.isArray(items) || !items.length || items.length > 200) throw new PacError('invalid_package', 'items');
  const seen = new Set();
  for (const it of items) {
    if (!it || typeof it.id !== 'string' || !it.id || it.id.length > 64 || seen.has(it.id)) throw new PacError('invalid_package', 'item id');
    seen.add(it.id);
    if (!KINDS.includes(it.kind) || typeof it.prompt !== 'string' || !it.prompt) throw new PacError('invalid_package', `item ${it.id}`);
    if ('answer' in it || 'tolerance' in it) throw new PacError('invalid_package', 'answer keys belong in data.bin, not items.json');
    if (it.kind === 'choice' || it.kind === 'multi_choice') {
      if (!Array.isArray(it.choices) || it.choices.length < 2 || !it.choices.every((c) => typeof c === 'string' && c)) throw new PacError('invalid_package', `item ${it.id} choices`);
    }
    if (it.kind === 'short' && !(Number.isInteger(it.max_length) && it.max_length > 0 && it.max_length <= MAX_SHORT)) throw new PacError('invalid_package', `item ${it.id} max_length`);
  }
  return items;
}

/** Checks a manifest's fields (spec schema scoring-manifest.json). */
export function checkManifest(m) {
  if (!m || m.format !== FORMAT) throw new PacError('invalid_package', 'format');
  if (!ID.test(m.vendor_id ?? '') || !ID.test(m.assessment_id ?? '')) throw new PacError('invalid_package', 'vendor_id or assessment_id');
  if (typeof m.version !== 'string' || !m.version || typeof m.title !== 'string' || !m.title) throw new PacError('invalid_package', 'version or title');
  if (m.abi !== ABI) throw new PacError('invalid_package', 'abi');
  if (!['assessment', 'check'].includes(m.kind)) throw new PacError('invalid_package', 'kind');
  if (m.kind === 'check' && !(ID.test(m.book ?? '') && typeof m.edition === 'string' && Number.isInteger(m.chapter) && m.chapter >= 1)) throw new PacError('invalid_package', 'check book, edition, chapter');
  for (const f of ['items_sha256', 'data_sha256', 'module_sha256']) if (!/^[0-9a-f]{64}$/.test(m[f] ?? '')) throw new PacError('invalid_package', f);
  // Outside services are planned for a later version.
  if (!Array.isArray(m.services) || m.services.length) throw new PacError('invalid_package', 'services');
  const l = m.limits;
  if (!l || !Number.isInteger(l.memory_mib) || l.memory_mib < 1 || l.memory_mib > MAX_MEMORY_MIB || !Number.isInteger(l.time_ms) || l.time_ms < 1 || l.time_ms > MAX_TIME_MS)
    throw new PacError('invalid_package', 'limits');
  return m;
}

/**
 * Builds and signs a package. @param {{ manifest: object, items: any[], data: Uint8Array, module: Uint8Array,
 *   secret: Uint8Array }} o manifest without format, abi or hashes
 * @returns {Promise<{ id: string, files: Record<string, Uint8Array> }>}
 */
export async function makePackage(o) {
  const items = utf8(canonicalJson({ items: checkItems(o.items) }));
  const manifest = checkManifest({
    kind: 'assessment', services: [], limits: { memory_mib: 16, time_ms: 1000 }, ...o.manifest, format: FORMAT, abi: ABI,
    items_sha256: await hex(items), data_sha256: await hex(o.data), module_sha256: await hex(o.module),
  });
  checkModule(o.module, manifest.limits);
  const mbytes = canonicalBytes(manifest);
  const sig = utf8(canonicalJson({ key_id: await keyId(publicKeyFor(o.secret)), signature: signBytes(mbytes, o.secret) }));
  return { id: await hex(mbytes), files: { 'manifest.json': mbytes, 'manifest.sig': sig, 'items.json': items, 'data.bin': o.data, 'module.wasm': o.module } };
}

/**
 * Opens and checks a package: canonical manifest, signature by a key the caller trusts for its vendor,
 * every file's hash, the items, and the module.
 * @param {Record<string, Uint8Array>} files
 * @param {(keyId: string, vendorId: string) => Uint8Array | undefined} vendorKey the public key, if `keyId` is a
 *   key registered for `vendorId` and valid today
 */
export async function openPackage(files, vendorKey) {
  for (const f of FILES) if (!(files[f] instanceof Uint8Array)) throw new PacError('invalid_package', `missing ${f}`);
  let manifest, sig, items;
  try {
    manifest = JSON.parse(fromUtf8(files['manifest.json']));
    sig = JSON.parse(fromUtf8(files['manifest.sig']));
    items = JSON.parse(fromUtf8(files['items.json'])).items;
  } catch { throw new PacError('invalid_package', 'not JSON'); }
  if (canonicalJson(manifest) !== fromUtf8(files['manifest.json'])) throw new PacError('invalid_package', 'manifest not canonical');
  checkManifest(manifest);
  const pub = vendorKey(sig?.key_id, manifest.vendor_id);
  if (!pub) throw new PacError('unknown_key', 'package signer');
  if (!verifyBytes(files['manifest.json'], sig.signature, pub)) throw new PacError('bad_signature', 'package');
  if ((await hex(files['items.json'])) !== manifest.items_sha256 || (await hex(files['data.bin'])) !== manifest.data_sha256
    || (await hex(files['module.wasm'])) !== manifest.module_sha256) throw new PacError('hash_mismatch');
  checkItems(items);
  const module = checkModule(files['module.wasm'], manifest.limits);
  return { id: await hex(files['manifest.json']), manifest, items, data: files['data.bin'], moduleBytes: files['module.wasm'], module };
}
