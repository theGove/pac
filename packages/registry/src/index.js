/**
 * Registry entries (spec: Registry log format). Each entry is canonical JSON
 * { entry, subject_sig, steward_sig }: subject_sig is made with the key being registered (proving its
 * holder controls it), steward_sig with the steward's registry key, both Ed25519 over the canonical
 * bytes of `entry`.
 *
 * Until the C2SP tlog-tiles log exists, the steward publishes every entry in one signed list:
 * { list: { format: "pac-registry-list/1", issued, entries: [...] }, key_id, signature }.
 * Verifiers pin the steward key and reject a list whose `issued` date goes backwards.
 */
import { canonicalJson, fromB64u, keyId, publicKeyFor, signCanonical, toB64u, verifyCanonical, PacError } from '@pacport/core';

export const TYPES = ['vendor_key', 'operator', 'publisher_key', 'revocation'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const REQUIRED = {
  vendor_key: ['vendor_id', 'name', 'origin'],
  operator: ['operator_id', 'name', 'course_mode_origin', 'feed_endpoint'],
  publisher_key: ['publisher_id', 'name'],
  revocation: ['revoked_key_id', 'revoked_from', 'reason'],
};

/**
 * Builds an entry for a key. For revocations, `secret` is the steward key (the revoked key's holder may be gone).
 * @param {string} type @param {Uint8Array} secret Ed25519 seed of the key being registered @param {object} fields
 */
export async function makeEntry(type, secret, fields, validFrom) {
  if (!TYPES.includes(type)) throw new PacError('invalid_entry', 'type');
  const pub = publicKeyFor(secret);
  const kid = await keyId(pub);
  const idPart = fields.vendor_id ?? fields.operator_id ?? fields.publisher_id ?? fields.revoked_key_id;
  const entry = { type, id: `${type}:${idPart}:${kid.slice(0, 16)}`, public_key: toB64u(pub), key_id: kid, valid_from: validFrom, ...fields };
  checkEntry(entry);
  return { entry, subject_sig: signCanonical(entry, secret) };
}

export function checkEntry(e) {
  if (!e || !TYPES.includes(e.type)) throw new PacError('invalid_entry', 'type');
  for (const f of ['id', 'public_key', 'key_id', 'valid_from']) if (typeof e[f] !== 'string' || !e[f]) throw new PacError('invalid_entry', f);
  if (!DATE.test(e.valid_from)) throw new PacError('invalid_entry', 'valid_from');
  for (const f of REQUIRED[e.type]) if (typeof e[f] !== 'string' || !e[f]) throw new PacError('invalid_entry', f);
  if (e.type === 'revocation' && !DATE.test(e.revoked_from)) throw new PacError('invalid_entry', 'revoked_from');
  for (const f of ['origin', 'course_mode_origin', 'feed_endpoint', 'item_api_url', 'client_manifest_url', 'catalog_url'])
    if (e[f] !== undefined && !/^https:\/\/[^\s/]+(\/[^\s]*)?$/.test(e[f])) throw new PacError('invalid_entry', f);
  return e;
}

/** @param {{ entry: object, subject_sig: string }} signed @param {Uint8Array} stewardSecret */
export const countersign = (signed, stewardSecret) => ({ ...signed, steward_sig: signCanonical(signed.entry, stewardSecret) });

/** @param {object[]} entries countersigned entries @param {Uint8Array} stewardSecret @param {string} issued YYYY-MM-DD */
export async function signList(entries, stewardSecret, issued) {
  const list = { format: 'pac-registry-list/1', issued, entries };
  return { list, key_id: await keyId(publicKeyFor(stewardSecret)), signature: signCanonical(list, stewardSecret) };
}

/**
 * Verifies a published list against the pinned steward key and returns a queryable registry.
 * Entries whose signatures fail are dropped, never trusted.
 * @param {any} doc @param {Uint8Array} stewardPub @param {{ notBefore?: string }} [o] reject lists issued before this date
 */
export async function openRegistry(doc, stewardPub, o = {}) {
  if (doc?.list?.format !== 'pac-registry-list/1') throw new PacError('invalid_registry', 'format');
  if (doc.key_id !== (await keyId(stewardPub))) throw new PacError('unknown_key', 'steward');
  if (!verifyCanonical(doc.list, doc.signature, stewardPub)) throw new PacError('bad_signature', 'registry list');
  if (o.notBefore && doc.list.issued < o.notBefore) throw new PacError('invalid_registry', 'older than the last list seen');
  return openEntries(doc.list.entries, stewardPub, doc.list.issued);
}

/**
 * Checks each countersigned entry (steward signature, and the subject's own signature except for
 * revocations) and returns a queryable view. Entries that fail are dropped and listed in `rejected`.
 */
export async function openEntries(signedEntries, stewardPub, issued) {
  const entries = [];
  const verified = [];
  const rejected = [];
  for (const s of signedEntries) {
    try {
      const e = checkEntry(s.entry);
      if (!verifyCanonical(e, s.steward_sig, stewardPub)) throw new Error('steward_sig');
      // A revocation is the steward's statement; the subject signature is not required for it.
      if (e.type !== 'revocation') {
        const pub = fromB64u(e.public_key);
        if ((await keyId(pub)) !== e.key_id) throw new Error('key_id');
        if (!verifyCanonical(e, s.subject_sig, pub)) throw new Error('subject_sig');
      }
      entries.push(e);
      verified.push(s);
    } catch (err) {
      rejected.push({ id: s?.entry?.id ?? null, reason: err.message });
    }
  }
  return { ...registryView(entries, issued, rejected), signedEntries: verified };
}

function registryView(entries, issued, rejected) {
  const revokedFrom = new Map();
  for (const e of entries) if (e.type === 'revocation') {
    const prev = revokedFrom.get(e.revoked_key_id);
    if (!prev || e.revoked_from < prev) revokedFrom.set(e.revoked_key_id, e.revoked_from);
  }
  const byKey = new Map(entries.filter((e) => e.type !== 'revocation').map((e) => [e.key_id, e]));
  /** Is this key valid for a record dated `date`? valid_from <= date < revoked_from. */
  const validAt = (kid, date) => {
    const e = byKey.get(kid);
    if (!e) return { ok: false, reason: 'unknown_key' };
    if (date < e.valid_from) return { ok: false, reason: 'not_yet_valid', entry: e };
    const r = revokedFrom.get(kid);
    if (r && date >= r) return { ok: false, reason: 'revoked_key', entry: e };
    return { ok: true, entry: e };
  };
  return {
    issued, entries, rejected,
    entry: (kid) => byKey.get(kid),
    validAt,
    operator: (operatorId, date) => entries.filter((e) => e.type === 'operator' && e.operator_id === operatorId && validAt(e.key_id, date).ok)
      .sort((a, b) => (a.valid_from < b.valid_from ? 1 : -1))[0],
    operatorKeys: (operatorId, date) => entries.filter((e) => e.type === 'operator' && e.operator_id === operatorId && validAt(e.key_id, date).ok),
    vendorKeys: (vendorId, date) => entries.filter((e) => e.type === 'vendor_key' && e.vendor_id === vendorId && validAt(e.key_id, date).ok),
    vendors: (date) => entries.filter((e) => e.type === 'vendor_key' && validAt(e.key_id, date).ok),
    publisherKeys: (date) => entries.filter((e) => e.type === 'publisher_key' && validAt(e.key_id, date).ok).map((e) => fromB64u(e.public_key)),
  };
}

export { canonicalJson };
