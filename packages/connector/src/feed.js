/**
 * Feed processing. Downloads the prefix buckets that cover the connector's lookup IDs (never a
 * single lookup ID), keeps only records it issued, verifies and decrypts them, and stores the
 * results. Results are education records from this point on.
 */
import { deriveAssessmentKeys, deriveProfile, fromB64u, fromUtf8, open, openRecord, toB64u, verifyRecord, checkPlaintext } from '@pacport/core';

export const PREFIX_LENGTH = 3;

/** Feed bodies are gzip. fetch() usually decodes Content-Encoding already; decode here if it did not. */
export async function bodyText(r) {
  let bytes = new Uint8Array(await r.arrayBuffer());
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  return new TextDecoder().decode(bytes);
}

export function createFeed({ db, egress, codes, operators, registry, audit, today }) {
  const insert = db.prepare(`INSERT OR IGNORE INTO results (enrollment_id, lookup_id, seq, kind, type, payload, record_date, received)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const state = db.prepare('SELECT since FROM feed_state WHERE operator_id = ? AND prefix = ?');
  const assessmentPlacements = db.prepare(`SELECT DISTINCT assessment FROM placements
    WHERE kind = 'assessment' AND platform_id = ? AND context_id = ? AND vendor = ?`);
  const setState = db.prepare(`INSERT INTO feed_state (operator_id, prefix, since) VALUES (?, ?, ?)
    ON CONFLICT(operator_id, prefix) DO UPDATE SET since = excluded.since`);

  async function* prefixRecords(endpoint, prefix, since) {
    let cursor = '';
    for (let page = 0; page < 10_000; page++) {
      const u = new URL(`${endpoint.replace(/\/$/, '')}/feed/prefix/${prefix}`);
      u.searchParams.set('since', since);
      if (cursor) u.searchParams.set('cursor', cursor);
      const r = await egress(u.toString());
      if (!r.ok) throw new Error(`feed_failed_${r.status}`);
      for (const line of (await bodyText(r)).split('\n')) if (line) yield JSON.parse(line);
      cursor = r.headers.get('pac-next');
      if (!cursor) return;
    }
  }

  /**
   * The key that signed an operator-made record: from the registry when one is configured (valid on
   * the record's date), otherwise from the operator's published entry.
   */
  function operatorKeyFor(rec, operatorId, reg, entryKey) {
    if (!reg) return entryKey;
    const v = reg.validAt(rec.signer_key_id ?? '', rec.date);
    return v.ok && v.entry.type === 'operator' && v.entry.operator_id === operatorId ? fromB64u(v.entry.public_key) : null;
  }

  /**
   * Vendor results: the vendor key must be registered for this vendor and valid on the record's date.
   * The record does not name the assessment, so each assessment of that vendor placed in the course is
   * tried; only the right per-assessment key opens it.
   */
  async function decodeAssessment(rec, e, reg) {
    if (!reg) throw new Error('no_registry');
    const v = reg.validAt(rec.vendor_key_id ?? '', rec.date);
    if (!v.ok) throw new Error(v.reason);
    if (v.entry.type !== 'vendor_key' || v.entry.vendor_id !== rec.vendor_id) throw new Error('vendor_mismatch');
    const vendorPub = fromB64u(v.entry.public_key);
    if (!verifyRecord(rec, vendorPub)) throw new Error('bad_signature');
    const code = await codes.codeFor(e);
    for (const { assessment } of await assessmentPlacements.all(e.platform_id, e.context_id, rec.vendor_id)) {
      const k = await deriveAssessmentKeys(code, rec.vendor_id, assessment);
      try {
        const p = openRecord(rec, k.secret, vendorPub);
        if (p.type !== 'assessment_result' || p.assessment_id !== assessment || (p.vendor_id && p.vendor_id !== rec.vendor_id)) throw new Error('invalid_record');
        return { type: p.type, payload: { ...p, vendor_id: rec.vendor_id, vendor_key_id: rec.vendor_key_id } };
      } catch (err) {
        if (err.message === 'invalid_record') throw err;
      } finally { k.secret.fill(0); }
    }
    throw new Error('no_matching_assessment');
  }

  /** Verifies and decrypts one record for its enrollment. Returns { type, payload } or throws. */
  function decode(rec, keys, operatorKey) {
    if (rec.kind === 'profile') {
      if (rec.sign_pub !== toB64u(keys.signPub) || rec.enc_pub !== toB64u(keys.encPub)) throw Object.assign(new Error('profile_key_mismatch'), { audit: true });
      return { type: 'profile', payload: {} };
    }
    if (rec.kind === 'event') {
      const p = openRecord(rec, keys.encSecret, keys.signPub);
      return { type: p.type, payload: p };
    }
    if (rec.kind === 'check') {
      if (!operatorKey || !verifyRecord(rec, operatorKey)) throw new Error('bad_signature');
      const p = checkPlaintext(JSON.parse(fromUtf8(open(fromB64u(rec.ciphertext), keys.encSecret))));
      if (p.type !== 'check_result') throw new Error('invalid_record');
      return { type: p.type, payload: p };
    }
    throw new Error('unsupported_kind');
  }

  return {
    async syncOperator(operatorId) {
      const entry = await operators.entry(operatorId);
      const entryKey = entry.auth_key?.public_key ? fromB64u(entry.auth_key.public_key) : null;
      let reg = registry ? await registry.load() : null;
      let refreshed = false; // the cached registry is fetched again at most once a sync
      const enrollments = await db.prepare('SELECT * FROM enrollments WHERE operator_id = ?').all(operatorId);
      const byLookup = new Map(enrollments.map((e) => [e.lookup_id, e]));
      const prefixes = [...new Set(enrollments.map((e) => e.lookup_id.slice(0, PREFIX_LENGTH)))].sort();
      const keyCache = new Map();
      const stats = { prefixes: prefixes.length, seen: 0, stored: 0, ignored: 0, failed: 0 };
      for (const prefix of prefixes) {
        const since = (await state.get(operatorId, prefix))?.since ?? '0000-00-00';
        let maxDate = since;
        let retryFrom = null; // a record that failed is fetched again next time
        for await (const rec of prefixRecords(entry.feed_endpoint, prefix, since)) {
          stats.seen++;
          const e = byLookup.get(rec.lookup_id);
          if (!e) continue; // someone else's profile: discarded unread
          if (rec.date > maxDate) maxDate = rec.date;
          if (e.retired_on && rec.date >= e.retired_on) { stats.ignored++; continue; }
          try {
            if (!keyCache.has(e.id)) keyCache.set(e.id, await deriveProfile(await codes.codeFor(e)));
            const decodeOne = () => (rec.kind === 'assessment' ? decodeAssessment(rec, e, reg)
              : decode(rec, keyCache.get(e.id), operatorKeyFor(rec, operatorId, reg, entryKey)));
            let decoded;
            try {
              decoded = await decodeOne();
            } catch (err) {
              // A key registered since the cache was fetched (a vendor's new key, say): fetch the registry and try again.
              if (err.message !== 'unknown_key' || refreshed || !registry) throw err;
              refreshed = true;
              reg = await registry.refresh();
              decoded = await decodeOne();
            }
            const { type, payload } = decoded;
            const r = await insert.run(e.id, rec.lookup_id, rec.seq, rec.kind, type, JSON.stringify(payload), rec.date, today());
            if (r.changes) stats.stored++;
          } catch (err) {
            stats.failed++;
            if (!retryFrom || rec.date < retryFrom) retryFrom = rec.date;
            await audit('system', 'feed_record_rejected', { operator: operatorId, enrollment: e.id, seq: rec.seq, reason: err.message });
          }
        }
        await setState.run(operatorId, prefix, retryFrom && retryFrom < maxDate ? retryFrom : maxDate);
      }
      for (const k of keyCache.values()) { k.signSecret.fill(0); k.encSecret.fill(0); }
      return stats;
    },
  };
}
