/**
 * PAC vendor SDK (spec: Assessment vendor integration). A vendor:
 *   1. receives an operator authorization (a compact JWS) with the student's per-assessment public key;
 *   2. checks it against the steward's operator registry (verifyAuthorization);
 *   3. scores the answers, seals the result to the per-assessment key and signs it (sealResult);
 *   4. sends it to the operator that issued the authorization (returnResult).
 * The vendor never learns who the student is, and nothing here can link two assessments.
 */
import { fromB64u, keyId, publicKeyFor, sealRecord, verifyAuthorization, PacError } from '@pacport/core';

/**
 * @param {{ vendorId: string, secret: Uint8Array, registry: () => Promise<any>,
 *   fetch?: typeof fetch, now?: () => number }} o
 *   registry() returns a verified view from @pacport/registry's openRegistry (refresh it as you like).
 */
export async function createVendor(o) {
  const vendorKeyId = await keyId(publicKeyFor(o.secret));
  const doFetch = o.fetch ?? fetch;
  const nowMs = () => o.now?.() ?? Date.now();
  const today = () => new Date(nowMs()).toISOString().slice(0, 10);
  const used = new Map(); // jti -> exp (seconds); entries go when the authorization expires

  function sweep() {
    const t = nowMs() / 1000;
    for (const [jti, exp] of used) if (exp <= t) used.delete(jti);
  }

  /**
   * Checks signature, kid (a current operator key in the registry), aud, lifetime and replay.
   * consume: mark the authorization used (do this when the answers are scored, not when items are shown).
   */
  async function verify(jws, { consume = false } = {}) {
    const reg = await o.registry();
    const date = today();
    const claims = verifyAuthorization(jws, {
      audience: o.vendorId,
      now: Math.floor(nowMs() / 1000),
      seen: (jti) => used.has(jti),
      keyFor: (kid) => {
        const v = reg.validAt(kid, date);
        return v.ok && v.entry.type === 'operator' ? v.entry : undefined;
      },
    });
    if (consume) { sweep(); used.set(claims.jti, claims.exp); }
    return claims;
  }

  /**
   * @param {any} claims verified authorization claims
   * @param {{ score: number, max_score: number, item_results?: any[] }} result
   */
  function sealResult(claims, result) {
    if (typeof result.score !== 'number' || typeof result.max_score !== 'number') throw new PacError('invalid_result');
    const plaintext = {
      v: 1, type: 'assessment_result', vendor_id: o.vendorId, assessment_id: claims.assessment_id,
      score: result.score, max_score: result.max_score, item_results: result.item_results ?? [], date: today(),
    };
    const { ciphertext, signature } = sealRecord(plaintext, fromB64u(claims.assess_pub), o.secret);
    return { handle: claims.handle, assessment_id: claims.assessment_id, ciphertext, signature, vendor_key_id: vendorKeyId };
  }

  /** Sends a sealed result to the issuing operator's API (its registry entry's feed_endpoint). */
  async function returnResult(claims, sealed) {
    const reg = await o.registry();
    const op = reg.operator(claims.iss, today());
    if (!op) throw new PacError('unknown_key', 'operator');
    const r = await doFetch(`${op.feed_endpoint.replace(/\/$/, '')}/results`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sealed), referrerPolicy: 'no-referrer',
    });
    if (!r.ok) throw new PacError('result_rejected', String(r.status));
    return r.json();
  }

  /** Course-mode origins of every certified operator: the only parents a vendor frame should accept. */
  async function parentOrigins() {
    const reg = await o.registry();
    return [...new Set(reg.entries.filter((e) => e.type === 'operator' && reg.validAt(e.key_id, today()).ok).map((e) => new URL(e.course_mode_origin).origin))];
  }

  /** Un-marks an authorization, so the student can retry when returning the result failed. */
  const release = (jti) => used.delete(jti);

  return { vendorKeyId, verifyAuthorization: verify, sealResult, returnResult, parentOrigins, release };
}

/**
 * Scores items of the kinds the item API defines (choice, multi_choice, numeric, short).
 * Each item carries its answer key: { id, kind, answer, tolerance? }.
 */
export function scoreItems(items, answers) {
  const given = new Map((Array.isArray(answers) ? answers : []).map((a) => [String(a?.id), a?.value]));
  const item_results = items.map((it) => {
    const v = given.get(it.id);
    let correct = false;
    if (it.kind === 'choice') correct = v === it.answer;
    else if (it.kind === 'multi_choice') correct = Array.isArray(v) && [...v].sort().join() === [...it.answer].sort().join();
    else if (it.kind === 'numeric') correct = typeof v === 'number' && Math.abs(v - it.answer) <= (it.tolerance ?? 0);
    else if (it.kind === 'short') correct = typeof v === 'string' && v.trim().toLowerCase() === String(it.answer).toLowerCase();
    return { id: it.id, correct };
  });
  return { score: item_results.filter((r) => r.correct).length, max_score: items.length, item_results };
}

/** The public form of items (answer keys removed), as POST /pac/v1/items returns them. */
export const publicItems = (items) => items.map(({ answer, tolerance, ...it }) => it);
