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

/**
 * @param {any} o rerun (optional): ({ packageId, answers, vendorKey }) => the package's result on those answers,
 *   or null when the connector does not hold that package (spec: Re-run check).
 */
export function createFeed({ db, egress, codes, operators, registry, audit, today, rerun }) {
  const insert = db.prepare(`INSERT OR IGNORE INTO results (enrollment_id, lookup_id, seq, kind, type, payload, record_date, received)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const stored = db.prepare('SELECT 1 AS x FROM results WHERE lookup_id = ? AND seq = ?');
  const state = db.prepare('SELECT since FROM feed_state WHERE operator_id = ? AND prefix = ?');
  const assessmentPlacements = db.prepare(`SELECT DISTINCT assessment FROM placements
    WHERE kind = 'assessment' AND platform_id = ? AND context_id = ? AND vendor = ?`);
  const readingPlacements = db.prepare(`SELECT DISTINCT book, edition, chapter FROM placements
    WHERE kind = 'reading' AND platform_id = ? AND context_id = ?`);
  const placedEnrollments = db.prepare(`SELECT DISTINCT e.* FROM enrollments e JOIN placements p ON p.platform_id = e.platform_id AND p.context_id = e.context_id
    WHERE e.operator_id = ? AND e.retired_on IS NULL AND ((p.kind = 'assessment' AND p.vendor = ? AND p.assessment = ?) OR p.kind = 'reading')`);
  const seenScorerResult = db.prepare('SELECT 1 AS x FROM scorer_results WHERE signature = ?');
  const markScorerResult = db.prepare('INSERT INTO scorer_results (signature, received) VALUES (?, ?)');
  const lowestSeq = db.prepare('SELECT MIN(seq) AS m FROM results WHERE lookup_id = ?');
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
   * The key that signed a vendor or scorer result, checked against the registry on the record's date.
   * A scorer's result counts only if its package is registered for the assessment with that scorer
   * allowed (checked after opening, when the package ID is known). A vendor run by an operator counts
   * only through a scorer (P8).
   */
  function resultSigner(rec, reg) {
    if (!reg) throw new Error('no_registry');
    const byScorer = typeof rec.scorer_key_id === 'string';
    const v = reg.validAt((byScorer ? rec.scorer_key_id : rec.vendor_key_id) ?? '', rec.date);
    if (!v.ok) throw new Error(v.reason);
    if (byScorer) {
      if (v.entry.type !== 'scorer') throw new Error('signer_mismatch');
    } else {
      if (v.entry.type !== 'vendor_key' || v.entry.vendor_id !== rec.vendor_id) throw new Error('vendor_mismatch');
      if (reg.operatedVendor(rec.vendor_id)) throw new Error('operator_vendor_without_scorer');
    }
    const pub = fromB64u(v.entry.public_key);
    if (!verifyRecord(rec, pub)) throw new Error('bad_signature');
    return { pub, scorerId: byScorer ? v.entry.scorer_id : null };
  }
  function checkScorerPackage(p, signer, assessmentId, date, reg) {
    if (!signer.scorerId) return;
    const pk = typeof p.package === 'string' && reg.packageEntry(p.package, date);
    if (!pk || pk.vendor_id !== p.vendor_id || pk.assessment_id !== assessmentId || !pk.scorers.includes(signer.scorerId)) throw new Error('unregistered_package');
  }

  /**
   * Tries each candidate per-assessment key (the record names the vendor, not the assessment); only the
   * right one opens it. `accept` checks the plaintext against the candidate.
   */
  async function openWithCandidates(rec, e, signerPub, candidates, accept) {
    const code = await codes.codeFor(e);
    for (const cand of candidates) {
      const k = await deriveAssessmentKeys(code, rec.vendor_id, cand.id);
      let p;
      try { p = openRecord(rec, k.secret, signerPub); }
      catch { continue; }
      finally { k.secret.fill(0); }
      accept(p, cand);
      return p;
    }
    throw new Error('no_matching_assessment');
  }

  /** Vendor and scorer results for an assessment placed in the course. */
  async function decodeAssessment(rec, e, reg) {
    const signer = resultSigner(rec, reg);
    const placed = (await assessmentPlacements.all(e.platform_id, e.context_id, rec.vendor_id)).map((x) => ({ id: x.assessment }));
    const p = await openWithCandidates(rec, e, signer.pub, placed, (p, cand) => {
      if (p.type !== 'assessment_result' || p.assessment_id !== cand.id || (p.vendor_id && p.vendor_id !== rec.vendor_id)) throw new Error('invalid_record');
      checkScorerPackage({ ...p, vendor_id: rec.vendor_id }, signer, cand.id, rec.date, reg);
    });
    const key = signer.scorerId ? { scorer_key_id: rec.scorer_key_id } : { vendor_key_id: rec.vendor_key_id };
    return { type: p.type, payload: { ...p, vendor_id: rec.vendor_id, ...key } };
  }

  /** The checks of the chapters placed in the course, from the operator's catalog. */
  async function checkCandidates(e, vendorId, catalog) {
    const cat = await catalog();
    const candidates = [];
    for (const pl of await readingPlacements.all(e.platform_id, e.context_id)) {
      const b = cat?.books?.find((x) => x.book_id === pl.book && x.edition === pl.edition);
      for (const c of b?.chapters ?? []) if (c.check_id && c.check_vendor_id === vendorId && (pl.chapter == null || pl.chapter === c.chapter))
        candidates.push({ id: c.check_id, book: b.book_id, chapter: c.chapter });
    }
    return candidates;
  }
  const acceptCheck = (rec, signer, reg) => (p, cand) => {
    if (p.type !== 'check_result' || p.check_id !== cand.id || p.vendor_id !== rec.vendor_id || p.book !== cand.book || p.chapter !== cand.chapter) throw new Error('invalid_record');
    checkScorerPackage(p, signer, cand.id, rec.date, reg);
  };

  /** Comprehension checks run by a scorer: the candidates are the checks of the chapters placed in the course. */
  async function decodeScoredCheck(rec, e, reg, catalog) {
    const signer = resultSigner(rec, reg);
    const p = await openWithCandidates(rec, e, signer.pub, await checkCandidates(e, rec.vendor_id, catalog), acceptCheck(rec, signer, reg));
    return { type: p.type, payload: { ...p, scorer_key_id: rec.scorer_key_id } };
  }

  /**
   * Re-run check: when the connector holds the package, runs it again on the answers in the result and
   * marks the result with whether it gave the same score, maximum and item results. A result that differs
   * is kept, left out of grades and reported in the audit log for the university to review.
   */
  async function rerunCheck(payload, reg, enrollmentId) {
    if (!rerun || typeof payload.package !== 'string' || !Array.isArray(payload.answers)) return payload;
    const vendorKey = (kid, vendorId) => {
      const v = reg.validAt(kid ?? '', today());
      return v.ok && v.entry.type === 'vendor_key' && v.entry.vendor_id === vendorId ? fromB64u(v.entry.public_key) : undefined;
    };
    let r;
    try { r = await rerun({ packageId: payload.package, answers: payload.answers, vendorKey }); }
    catch (err) { await audit('system', 'rerun_failed', { enrollment: enrollmentId, package: payload.package, reason: err.code ?? err.message }); return payload; }
    if (!r) return payload;
    const items = (x) => JSON.stringify((x ?? []).map((i) => [i.id, i.correct]));
    const same = r.score === payload.score && r.max_score === payload.max_score && items(r.item_results) === items(payload.item_results);
    if (!same) await audit('system', 'rerun_mismatch', { enrollment: enrollmentId, package: payload.package, score: payload.score, rerun_score: r.score });
    return { ...payload, rerun: same ? 'match' : 'mismatch' };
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
      // Checks scored by the operator itself, from before scorers (no longer made: P8).
      if (!operatorKey || !verifyRecord(rec, operatorKey)) throw new Error('bad_signature');
      const p = checkPlaintext(JSON.parse(fromUtf8(open(fromB64u(rec.ciphertext), keys.encSecret))));
      if (p.type !== 'check_result') throw new Error('invalid_record');
      return { type: p.type, payload: p };
    }
    throw new Error('unsupported_kind');
  }

  const bad = (code, status) => Object.assign(new Error(code), { status });
  return {
    /**
     * A sealed result from the university's own scorer (spec: University-hosted scorers), posted to the
     * connector instead of the operator. Finds the student by trying the per-assessment keys of the
     * enrollments where the assessment, or a book with that check, is placed.
     * @returns {Promise<{ status: 'stored'|'duplicate' }>}
     */
    async acceptScorerResult(b, operatorId, scorerId) {
      const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
      if (!scorerId) throw bad('no_university_scorer', 404);
      for (const f of ['vendor_id', 'assessment_id', 'ciphertext', 'signature', 'scorer_key_id']) if (typeof b?.[f] !== 'string' || !b[f]) throw bad('invalid_result', 400);
      if (!ID.test(b.vendor_id) || !ID.test(b.assessment_id)) throw bad('invalid_result', 400);
      if (await seenScorerResult.get(b.signature)) return { status: 'duplicate' };
      const reg = registry ? await registry.load() : null;
      const rec = { vendor_id: b.vendor_id, ciphertext: b.ciphertext, signature: b.signature, scorer_key_id: b.scorer_key_id, date: today() };
      let signer;
      try { signer = resultSigner(rec, reg); } catch (err) { throw bad(err.message, 403); }
      const me = reg.validAt(rec.scorer_key_id, rec.date).entry;
      if (me.scorer_id !== scorerId || me.kind !== 'university') throw bad('not_this_university_scorer', 403);
      let cat;
      const catalog = async () => (cat ??= await operators.catalog(operatorId).catch(() => null));
      for (const e of await placedEnrollments.all(operatorId, b.vendor_id, b.assessment_id)) {
        const assessments = (await assessmentPlacements.all(e.platform_id, e.context_id, b.vendor_id))
          .filter((x) => x.assessment === b.assessment_id).map((x) => ({ id: x.assessment, kind: 'assessment' }));
        const checks = (await checkCandidates(e, b.vendor_id, catalog)).filter((c) => c.id === b.assessment_id);
        let p;
        try {
          p = await openWithCandidates(rec, e, signer.pub, [...assessments, ...checks], (p, cand) => {
            if (cand.kind !== 'assessment') return acceptCheck(rec, signer, reg)(p, cand);
            if (p.type !== 'assessment_result' || p.assessment_id !== cand.id || p.vendor_id !== rec.vendor_id) throw new Error('invalid_record');
            checkScorerPackage(p, signer, cand.id, rec.date, reg);
          });
        } catch (err) {
          if (err.message === 'no_matching_assessment') continue;
          throw bad(err.message, 400);
        }
        const payload = await rerunCheck({ ...p, scorer_key_id: rec.scorer_key_id }, reg, e.id);
        // Not from the feed, so not a feed sequence number: these count down from -1.
        const seq = Math.min(-1, ((await lowestSeq.get(e.lookup_id))?.m ?? 0) - 1);
        await insert.run(e.id, e.lookup_id, seq, p.type === 'check_result' ? 'check' : 'assessment', p.type, JSON.stringify(payload), rec.date, today());
        await markScorerResult.run(b.signature, today());
        return { status: 'stored' };
      }
      throw bad('no_matching_student', 404);
    },
    async syncOperator(operatorId) {
      const entry = await operators.entry(operatorId);
      const entryKey = entry.auth_key?.public_key ? fromB64u(entry.auth_key.public_key) : null;
      let reg = registry ? await registry.load() : null;
      let refreshed = false; // the cached registry is fetched again at most once a sync
      const enrollments = await db.prepare('SELECT * FROM enrollments WHERE operator_id = ?').all(operatorId);
      const byLookup = new Map(enrollments.map((e) => [e.lookup_id, e]));
      const prefixes = [...new Set(enrollments.map((e) => e.lookup_id.slice(0, PREFIX_LENGTH)))].sort();
      const keyCache = new Map();
      let cat; // the operator's catalog, fetched once a sync and only if a scored check needs it
      const catalog = async () => (cat ??= await operators.catalog(operatorId).catch(() => null));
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
          // A record is checked once, when it arrives. One fetched again (a failed record's prefix is read
          // again from its date) is not checked again: a key revoked since then would reject it.
          if (await stored.get(rec.lookup_id, rec.seq)) continue;
          try {
            if (!keyCache.has(e.id)) keyCache.set(e.id, await deriveProfile(await codes.codeFor(e)));
            const decodeOne = () => (rec.kind === 'assessment' ? decodeAssessment(rec, e, reg)
              : rec.kind === 'check' && rec.scorer_key_id ? decodeScoredCheck(rec, e, reg, catalog)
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
            const { type } = decoded;
            const payload = decoded.payload.scorer_key_id ? await rerunCheck(decoded.payload, reg, e.id) : decoded.payload;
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
