/**
 * Development operator. Implements the operator side of PAC that PacPort's client and connector
 * talk to: profiles, events, authorizations for assessments and comprehension checks, the open feed
 * (prefix and snapshot), the catalog and a mirror of signed release bundles. It keeps no IP addresses
 * and writes no access log. It scores nothing (P8): its comprehension checks are scoring packages that a
 * scorer runs, and so is any assessment written by a vendor that it runs.
 */
import { gzipSync } from 'node:zlib';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  canonicalJson, fromB64u, keyId, publicKeyFor, signCanonical, toB64u,
  verifyBytes, verifyCanonical, sha256, toHex, signAuthorization, newHandle, MAX_AUTHORIZATION_SECONDS,
} from '@pacport/core';

const LOOKUP = /^[0-9a-f]{64}$/;
const B64U = /^[A-Za-z0-9_-]+$/;
const MAX_RECORDS = 2000;
const MAX_CIPHERTEXT = 8192;
const MAX_RESULT_CIPHERTEXT = 65536;
const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const PAGE = 5000;
export const PREFIX_LENGTH = 3;

/**
 * @param {{ db: import('node:sqlite').DatabaseSync, operatorId: string, name?: string, publicUrl: string,
 *   courseModeOrigin: string, clientManifestUrl?: string, authSecret: Uint8Array, bundlesDir: string,
 *   checks: Record<string, { vendor_id: string, book: string, edition: string, chapter: number, title?: string }>,
 *   today?: () => string,
 *   assessments?: { vendor_id: string, assessment_id: string, title: string }[],
 *   registry?: () => Promise<any>, registryDoc?: () => any, now?: () => number, profileExpiryDays?: number,
 *   registryLogDir?: string }} o
 */
export async function createOperator(o) {
  const { db } = o;
  const today = o.today ?? (() => new Date().toISOString().slice(0, 10));
  const authPub = publicKeyFor(o.authSecret);
  const authKeyId = await keyId(authPub);
  const limiter = rateLimiter(120, 60_000);
  const nowSec = () => Math.floor((o.now?.() ?? Date.now()) / 1000);
  const assessments_ = o.assessments ?? [];

  /** @type {Record<string, any>} node:sqlite statements; rows are plain objects */
  const q = {
    profile: db.prepare('SELECT * FROM profiles WHERE lookup_id = ?'),
    insertProfile: db.prepare('INSERT INTO profiles (lookup_id, sign_pub, enc_pub, created, last_active) VALUES (?, ?, ?, ?, ?)'),
    touch: db.prepare('UPDATE profiles SET last_active = ?, record_count = record_count + 1 WHERE lookup_id = ?'),
    nextSeq: db.prepare('SELECT COALESCE(MAX(seq), -1) + 1 AS n FROM records WHERE lookup_id = ?'),
    insertRecord: db.prepare('INSERT INTO records (lookup_id, seq, kind, date, body) VALUES (?, ?, ?, ?, ?)'),
    prefix: db.prepare(`SELECT body FROM records WHERE lookup_id >= ? AND lookup_id < ? AND date >= ?
      ORDER BY lookup_id, seq LIMIT ? OFFSET ?`),
    upTo: db.prepare('SELECT body FROM records WHERE date <= ? ORDER BY lookup_id, seq'),
    del: db.prepare('DELETE FROM profiles WHERE lookup_id = ?'),
    delRecords: db.prepare('DELETE FROM records WHERE lookup_id = ?'),
    insertHandle: db.prepare('INSERT INTO handles (handle, lookup_id, vendor_id, assessment_id, exp, package, kind) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    handle: db.prepare('SELECT * FROM handles WHERE handle = ?'),
    retireHandle: db.prepare('DELETE FROM handles WHERE handle = ?'),
    purgeHandles: db.prepare('DELETE FROM handles WHERE exp <= ?'),
    expired: db.prepare('SELECT lookup_id FROM profiles WHERE last_active < ?'),
    delHandles: db.prepare('DELETE FROM handles WHERE lookup_id = ?'),
    count: db.prepare(`INSERT INTO authorization_counts (vendor_id, month, n) VALUES (?, ?, 1)
      ON CONFLICT(vendor_id, month) DO UPDATE SET n = n + 1`),
  };

  function append(lookupId, kind, fields) {
    const seq = q.nextSeq.get(lookupId).n;
    const date = today();
    const record = { lookup_id: lookupId, seq, kind, date, ...fields };
    q.insertRecord.run(lookupId, seq, kind, date, canonicalJson(record));
    q.touch.run(date, lookupId);
    return record;
  }

  const cors = (extra = {}) => ({
    'access-control-allow-origin': o.courseModeOrigin,
    'access-control-allow-methods': 'GET, POST, DELETE',
    'access-control-allow-headers': 'content-type',
    'access-control-max-age': '600',
    vary: 'origin',
    'referrer-policy': 'no-referrer',
    'cache-control': 'no-store',
    ...extra,
  });
  const json = (v, status = 200, h = {}) => new Response(JSON.stringify(v), { status, headers: cors({ 'content-type': 'application/json', ...h }) });
  const err = (code, status = 400) => json({ error: code }, status);
  const publicHeaders = { 'access-control-allow-origin': '*', 'referrer-policy': 'no-referrer' };

  async function readJson(request, max = 32_768) {
    const text = await request.text();
    if (text.length > max) throw Object.assign(new Error('too_large'), { status: 413 });
    try { return JSON.parse(text); } catch { throw Object.assign(new Error('invalid_json'), { status: 400 }); }
  }

  /**
   * Who scores an assessment (spec: Scoring flow): a scorer, when the registry has a scoring package for it
   * with a central or enclave scorer allowed; otherwise the vendor itself, unless the vendor is this
   * operator's own (P8), in which case it is not offered at all.
   */
  const checkVendors = new Set(Object.values(o.checks).map((c) => c.vendor_id));
  function offerFor(reg, vendorId, assessmentId) {
    if (!reg) return null;
    const date = today();
    for (const pk of reg.packagesFor(vendorId, assessmentId, date)) {
      for (const sid of pk.scorers) {
        const sc = reg.scorer(sid, date);
        if (sc && sc.kind !== 'university') return { frame_url: `${sc.origin.replace(/\/$/, '')}/pac/v1/frame`, package: pk.package, scorer_name: sc.name };
      }
    }
    if (checkVendors.has(vendorId) || reg.entries.some((e) => e.type === 'vendor_key' && e.vendor_id === vendorId && e.operator_id === o.operatorId)) return null;
    const v = reg.vendors(date).find((e) => e.vendor_id === vendorId);
    return v && !reg.operatedVendor(vendorId) ? { frame_url: `${v.origin.replace(/\/$/, '')}/pac/v1/frame`, vendor_name: v.name } : null;
  }

  async function catalog() {
    const reg = o.registry ? await o.registry() : null;
    const checkFor = (book, edition, chapter) => Object.entries(o.checks).find(([id, c]) => c.book === book && c.edition === edition && c.chapter === chapter && offerFor(reg, c.vendor_id, id));
    const books = [];
    if (existsSync(o.bundlesDir)) for (const book of readdirSync(o.bundlesDir)) {
      for (const edition of readdirSync(join(o.bundlesDir, book))) {
        const mf = join(o.bundlesDir, book, edition, 'manifest.json');
        if (!existsSync(mf)) continue;
        const m = JSON.parse(readFileSync(mf, 'utf8'));
        books.push({
          book_id: m.book_id, edition: m.edition, title: m.title, publisher_id: m.publisher_id,
          chapters: m.toc.map((c) => {
            const ch = checkFor(m.book_id, m.edition, c.chapter);
            return { chapter: c.chapter, title: c.title, ...(ch ? { check_id: ch[0], check_vendor_id: ch[1].vendor_id } : {}) };
          }),
        });
      }
    }
    const assessments = [];
    for (const a of assessments_) {
      const offer = offerFor(reg, a.vendor_id, a.assessment_id);
      if (offer) assessments.push({ vendor_id: a.vendor_id, assessment_id: a.assessment_id, title: a.title, vendor_name: offer.vendor_name ?? offer.scorer_name, frame_url: offer.frame_url });
    }
    return { operator_id: o.operatorId, books, assessments };
  }

  const snapshots = new Map();
  function snapshot(date) {
    if (snapshots.has(date)) return snapshots.get(date);
    const lines = q.upTo.all(date).map((r) => r.body);
    const parts = [];
    for (let i = 0; i < Math.max(lines.length, 1); i += 100_000) parts.push(gzipSync(lines.slice(i, i + 100_000).map((l) => l + '\n').join('')));
    const s = { parts, count: lines.length };
    if (date < today()) snapshots.set(date, s); // today's snapshot is still growing
    return s;
  }

  /** Profiles expire a published number of days after their last activity, with all their records. */
  const expiryDays = o.profileExpiryDays ?? 180;
  // Spec (Deletion and expiry): profiles expire at most 400 days after last activity.
  if (!(expiryDays > 0 && expiryDays <= 400)) throw new Error('profileExpiryDays must be between 1 and 400');
  function expireProfiles() {
    const before = new Date(Date.parse(today()) - expiryDays * 86400_000).toISOString().slice(0, 10);
    const gone = q.expired.all(before);
    for (const { lookup_id } of gone) { q.delRecords.run(lookup_id); q.delHandles.run(lookup_id); q.del.run(lookup_id); }
    if (gone.length) snapshots.clear();
    return gone.length;
  }

  const handle = async function handle(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const m = (re) => path.match(re);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors() });
    if (request.method !== 'GET' && !limiter(request.clientAddress)) return err('rate_limited', 429);
    try {
      let r;
      // ---- registry-style operator entry and catalog
      if (path === '/operator.json')
        return json({
          operator_id: o.operatorId, name: o.name ?? o.operatorId, course_mode_origin: o.courseModeOrigin,
          feed_endpoint: o.publicUrl, catalog_url: `${o.publicUrl}/catalog.json`, client_manifest_url: o.clientManifestUrl,
          auth_key: { key_id: authKeyId, public_key: toB64u(authPub) }, profile_expiry_days: expiryDays,
        }, 200, publicHeaders);
      if (path === '/catalog.json') return json(await catalog(), 200, publicHeaders);
      if ((r = m(/^\/registry\/log\/(checkpoint|tile\/(?:entries|\d+)\/(?:x\d{3}\/)*\d{3}(?:\.p\/\d+)?)$/)) && o.registryLogDir) {
        const file = join(o.registryLogDir, r[1]);
        if (!existsSync(file)) return err('not_found', 404);
        const immutable = r[1] !== 'checkpoint' && !r[1].includes('.p/');
        return new Response(readFileSync(file), { headers: { ...publicHeaders, 'content-type': r[1] === 'checkpoint' ? 'text/plain; charset=utf-8' : 'application/octet-stream',
          'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-store' } });
      }
      if (path === '/registry/vendors') {
        const doc = o.registryDoc?.();
        return doc ? json(doc, 200, publicHeaders) : err('not_found', 404);
      }

      // ---- bundle mirror
      if ((r = m(/^\/books\/([a-z0-9-]+)\/([0-9A-Za-z.-]+)\/(manifest\.json|manifest\.sig|files\/[0-9a-f]{64})$/))) {
        const file = join(o.bundlesDir, r[1], r[2], r[3]);
        if (!existsSync(file)) return err('not_found', 404);
        return new Response(readFileSync(file), { headers: cors({ 'content-type': 'application/octet-stream', 'cache-control': 'public, max-age=31536000, immutable' }) });
      }

      // ---- profiles
      if (path === '/profiles' && request.method === 'POST') {
        const b = await readJson(request);
        if (!LOOKUP.test(b.lookup_id) || !B64U.test(b.sign_pub) || !B64U.test(b.enc_pub)) return err('invalid_profile');
        if (fromB64u(b.sign_pub).length !== 32 || fromB64u(b.enc_pub).length !== 32) return err('invalid_profile');
        const existing = q.profile.get(b.lookup_id);
        if (existing) {
          if (existing.sign_pub !== b.sign_pub || existing.enc_pub !== b.enc_pub) return err('profile_conflict', 409);
          return json({ status: 'exists' });
        }
        q.insertProfile.run(b.lookup_id, b.sign_pub, b.enc_pub, today(), today());
        append(b.lookup_id, 'profile', { sign_pub: b.sign_pub, enc_pub: b.enc_pub });
        return json({ status: 'created' }, 201);
      }
      if ((r = m(/^\/profiles\/([0-9a-f]{64})\/events$/)) && request.method === 'POST') {
        const p = q.profile.get(r[1]);
        if (!p) return err('unknown_profile', 404);
        if (p.record_count >= MAX_RECORDS) return err('storage_full', 507);
        const b = await readJson(request);
        if (typeof b.ciphertext !== 'string' || b.ciphertext.length > MAX_CIPHERTEXT || !B64U.test(b.ciphertext)) return err('invalid_event');
        if (!verifyBytes(fromB64u(b.ciphertext), b.signature, fromB64u(p.sign_pub))) return err('bad_signature', 403);
        const rec = append(r[1], 'event', { ciphertext: b.ciphertext, signature: b.signature });
        return json({ seq: rec.seq }, 201);
      }
      if ((r = m(/^\/profiles\/([0-9a-f]{64})$/)) && request.method === 'DELETE') {
        const p = q.profile.get(r[1]);
        if (!p) return err('unknown_profile', 404);
        const b = await readJson(request);
        if (!verifyCanonical({ action: 'delete_profile', lookup_id: r[1] }, b.signature, fromB64u(p.sign_pub))) return err('bad_signature', 403);
        q.delRecords.run(r[1]);
        q.delHandles.run(r[1]);
        q.del.run(r[1]);
        return json({ status: 'deleted' });
      }

      // ---- vendor assessments (spec: Authorization and return handle)
      if (path === '/authorizations' && request.method === 'POST') {
        const b = await readJson(request);
        const p = LOOKUP.test(b.lookup_id) && q.profile.get(b.lookup_id);
        if (!p) return err('unknown_profile', 404);
        if (!ID.test(b.vendor_id ?? '') || !ID.test(b.assessment_id ?? '') || !B64U.test(b.assess_pub ?? '') || fromB64u(b.assess_pub).length !== 32) return err('invalid_request');
        const signed = { action: 'authorize', lookup_id: b.lookup_id, vendor_id: b.vendor_id, assessment_id: b.assessment_id, assess_pub: b.assess_pub };
        if (!verifyCanonical(signed, b.signature, fromB64u(p.sign_pub))) return err('bad_signature', 403);
        // An assessment this operator offers, or one of its comprehension checks.
        const check = o.checks[b.assessment_id]?.vendor_id === b.vendor_id ? o.checks[b.assessment_id] : null;
        const listed = check || assessments_.some((a) => a.vendor_id === b.vendor_id && a.assessment_id === b.assessment_id);
        const offered = listed && offerFor(o.registry ? await o.registry() : null, b.vendor_id, b.assessment_id);
        if (!offered) return err('not_found', 404);
        const iat = nowSec();
        const exp = iat + MAX_AUTHORIZATION_SECONDS;
        q.purgeHandles.run(iat);
        const handle = newHandle();
        q.insertHandle.run(handle, b.lookup_id, b.vendor_id, b.assessment_id, exp, offered.package ?? null, check ? 'check' : 'assessment');
        q.count.run(b.vendor_id, today().slice(0, 7));
        const authorization = signAuthorization({
          iss: o.operatorId, aud: b.vendor_id, assessment_id: b.assessment_id, assess_pub: b.assess_pub,
          handle, jti: toB64u(crypto.getRandomValues(new Uint8Array(16))), iat, exp, ...(offered.package ? { package: offered.package } : {}),
        }, o.authSecret, authKeyId);
        return json({ authorization, frame_url: offered.frame_url, exp }, 201);
      }
      if (path === '/results' && request.method === 'POST') {
        const b = await readJson(request, 131_072);
        const h = typeof b.handle === 'string' && q.handle.get(b.handle);
        if (!h || h.exp <= nowSec()) return err('unknown_handle', 404);
        if (b.assessment_id !== h.assessment_id) return err('invalid_result');
        if (typeof b.ciphertext !== 'string' || b.ciphertext.length > MAX_RESULT_CIPHERTEXT || !B64U.test(b.ciphertext)) return err('invalid_result');
        const byScorer = typeof b.scorer_key_id === 'string';
        if (byScorer === (typeof b.vendor_key_id === 'string')) return err('invalid_result');
        // A result for a package must come from a scorer the package's registry entry allows; otherwise from the vendor.
        if (byScorer !== !!h.package) return err('unknown_key', 403);
        const reg = o.registry ? await o.registry() : null;
        const date = today();
        const v = reg?.validAt(byScorer ? b.scorer_key_id : b.vendor_key_id, date);
        if (!v?.ok) return err('unknown_key', 403);
        if (byScorer) {
          const pk = reg.packageEntry(h.package, date);
          if (v.entry.type !== 'scorer' || !pk || pk.vendor_id !== h.vendor_id || pk.assessment_id !== h.assessment_id || !pk.scorers.includes(v.entry.scorer_id)) return err('unknown_key', 403);
        } else if (v.entry.type !== 'vendor_key' || v.entry.vendor_id !== h.vendor_id) return err('unknown_key', 403);
        if (!verifyBytes(fromB64u(b.ciphertext), b.signature, fromB64u(v.entry.public_key))) return err('bad_signature', 403);
        if (!q.profile.get(h.lookup_id)) { q.retireHandle.run(b.handle); return err('unknown_profile', 404); }
        q.retireHandle.run(b.handle);
        append(h.lookup_id, h.kind === 'check' ? 'check' : 'assessment', { ciphertext: b.ciphertext, signature: b.signature, vendor_id: h.vendor_id,
          ...(byScorer ? { scorer_key_id: b.scorer_key_id } : { vendor_key_id: b.vendor_key_id }) });
        return json({ status: 'stored' }, 201);
      }

      // ---- open feed
      if ((r = m(/^\/feed\/prefix\/([0-9a-f]+)$/)) && request.method === 'GET') {
        if (r[1].length !== PREFIX_LENGTH) return err('prefix_length', 400);
        const since = url.searchParams.get('since') ?? '0000-00-00';
        if (!/^\d{4}-\d{2}-\d{2}$/.test(since) && since !== '0000-00-00') return err('invalid_since');
        const offset = Number(url.searchParams.get('cursor') ?? 0) | 0;
        const hi = (parseInt(r[1], 16) + 1).toString(16).padStart(PREFIX_LENGTH, '0');
        const rows = q.prefix.all(r[1], hi.length > PREFIX_LENGTH ? 'g' : hi, since, PAGE + 1, offset);
        const more = rows.length > PAGE;
        const body = rows.slice(0, PAGE).map((x) => x.body + '\n').join('');
        return new Response(gzipSync(body), {
          headers: { ...publicHeaders, 'access-control-allow-origin': '*', 'access-control-expose-headers': 'pac-next',
            'content-type': 'application/jsonl', 'content-encoding': 'gzip', 'cache-control': 'no-store',
            ...(more ? { 'pac-next': String(offset + PAGE) } : {}) },
        });
      }
      if ((r = m(/^\/feed\/snapshots\/(\d{4}-\d{2}-\d{2})$/))) {
        if (r[1] > today()) return err('not_found', 404);
        const s = snapshot(r[1]);
        const parts = [];
        for (let i = 0; i < s.parts.length; i++)
          parts.push({ url: `${o.publicUrl}/feed/snapshots/${r[1]}/parts/${i}`, records: Math.min(100_000, s.count - i * 100_000), sha256: toHex(await sha256(s.parts[i])) });
        const index = { format: 'pac-snapshot/1', operator_id: o.operatorId, date: r[1], parts };
        return json({ index, key_id: authKeyId, signature: signCanonical(index, o.authSecret) }, 200, publicHeaders);
      }
      if ((r = m(/^\/feed\/snapshots\/(\d{4}-\d{2}-\d{2})\/parts\/(\d+)$/))) {
        const part = snapshot(r[1]).parts[Number(r[2])];
        if (!part) return err('not_found', 404);
        return new Response(part, { headers: { ...publicHeaders, 'content-type': 'application/gzip' } });
      }
      if (path === '/') return new Response('PAC development operator. Not a production service.\n', { headers: { 'content-type': 'text/plain' } });
      return err('not_found', 404);
    } catch (e) {
      return err(e.status ? e.message : 'internal', e.status ?? 500);
    }
  };
  return Object.assign(handle, { expireProfiles });
}

/** Per-address limits kept in memory only; addresses are never written anywhere. */
function rateLimiter(max, windowMs) {
  const hits = new Map();
  return (addr = 'unknown') => {
    const now = Date.now();
    const h = hits.get(addr);
    if (!h || now - h.start > windowMs) { hits.set(addr, { start: now, n: 1 }); if (hits.size > 10000) hits.clear(); return true; }
    return ++h.n <= max;
  };
}
