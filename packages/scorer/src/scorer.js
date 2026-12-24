/**
 * A PAC scorer (spec: Scorers). It holds scoring packages, and for each authorization:
 *   1. checks it as a vendor would (a current operator key, not expired, not used before), and that its
 *      `package` claim names a package this scorer holds, registered for that assessment with this scorer allowed;
 *   2. runs the package's module on the answers with the shared runner;
 *   3. seals the result, with the package ID and the answers, to the per-assessment key and signs it;
 *   4. returns it to the operator that issued the authorization, or, for a university-hosted scorer, to its
 *      own university's connector (never to the operator).
 * It learns no identity, no lookup ID and nothing that links two assessments. Nothing here keeps
 * answers or scores; usage is counted per package and month only.
 */
import { decodeAuthorization, fromB64u, keyId, publicKeyFor, sealRecord, verifyAuthorization, PacError } from '@pacport/core';
import { runIsolated } from './runner.js';

const MAX_TEXT = 40;

/**
 * @param {{ scorerId: string, secret: Uint8Array, registry: () => Promise<any>,
 *   packages: Map<string, any>, fetch?: typeof fetch, now?: () => number, connectorUrl?: string,
 *   run?: (pkg: any, input: { answers: any[], items: any[] }) => Promise<any> }} o
 *   packages: package ID -> an opened package (openPackage). run defaults to runIsolated.
 *   connectorUrl: for a scorer registered with kind "university", its university's connector.
 */
export async function createScorer(o) {
  const scorerKeyId = await keyId(publicKeyFor(o.secret));
  const doFetch = o.fetch ?? fetch;
  const nowMs = () => o.now?.() ?? Date.now();
  const today = () => new Date(nowMs()).toISOString().slice(0, 10);
  const run = o.run ?? ((pkg, input) => runIsolated(pkg.moduleBytes, input, pkg.data, pkg.manifest.limits));
  const used = new Map(); // jti -> exp (seconds)
  const usage = new Map(); // `${package}|${YYYY-MM}` -> count

  function sweep() {
    const t = nowMs() / 1000;
    for (const [jti, exp] of used) if (exp <= t) used.delete(jti);
  }

  /**
   * @returns {Promise<{ claims: any, pkg: any }>}
   * consume: mark the authorization used (when answers are scored, not when items are shown).
   */
  async function verify(jws, { consume = false } = {}) {
    const reg = await o.registry();
    const date = today();
    const pkg = o.packages.get(decodeAuthorization(jws).claims?.package);
    if (!pkg) throw new PacError('unknown_package');
    const claims = verifyAuthorization(jws, {
      audience: pkg.manifest.vendor_id,
      now: Math.floor(nowMs() / 1000),
      seen: (jti) => used.has(jti),
      keyFor: (kid) => {
        const v = reg.validAt(kid, date);
        return v.ok && v.entry.type === 'operator' ? v.entry : undefined;
      },
    });
    if (claims.assessment_id !== pkg.manifest.assessment_id) throw new PacError('invalid_authorization', 'assessment_id');
    const entry = reg.packageEntry(pkg.id, date);
    if (!entry || entry.vendor_id !== pkg.manifest.vendor_id || entry.assessment_id !== pkg.manifest.assessment_id || !entry.scorers.includes(o.scorerId))
      throw new PacError('unknown_package', 'not registered for this scorer');
    const me = reg.validAt(scorerKeyId, date);
    if (!me.ok || me.entry.type !== 'scorer' || me.entry.scorer_id !== o.scorerId) throw new PacError('unknown_key', 'scorer not registered');
    if (consume) { sweep(); used.set(claims.jti, claims.exp); }
    return { claims, pkg };
  }

  /** Keeps only answers to the package's items, in the shapes the item kinds allow. */
  function cleanAnswers(pkg, answers) {
    const byId = new Map(pkg.items.map((it) => [it.id, it]));
    const out = [];
    const seen = new Set();
    for (const a of Array.isArray(answers) ? answers : []) {
      const it = byId.get(a?.id);
      if (!it || seen.has(it.id)) continue;
      const v = a.value;
      const ok = it.kind === 'choice' ? Number.isInteger(v) && v >= 0 && v < it.choices.length
        : it.kind === 'multi_choice' ? Array.isArray(v) && v.length <= it.choices.length && v.every((x) => Number.isInteger(x) && x >= 0 && x < it.choices.length)
          : it.kind === 'numeric' ? typeof v === 'number' && Number.isFinite(v)
            : typeof v === 'string' && v.length <= Math.min(it.max_length ?? MAX_TEXT, MAX_TEXT);
      if (ok) { out.push({ id: it.id, value: v }); seen.add(it.id); }
    }
    return out;
  }

  /** Runs the package and seals the result. @returns {Promise<{ sealed: any, result: any }>} */
  async function score(claims, pkg, rawAnswers) {
    const answers = cleanAnswers(pkg, rawAnswers);
    const result = await run(pkg, { answers, items: pkg.items });
    const m = pkg.manifest;
    const common = { v: 1, vendor_id: m.vendor_id, package: pkg.id, score: result.score, max_score: result.max_score,
      item_results: result.item_results, answers, date: today() };
    const plaintext = m.kind === 'check'
      ? { ...common, type: 'check_result', check_id: m.assessment_id, book: m.book, chapter: m.chapter }
      : { ...common, type: 'assessment_result', assessment_id: m.assessment_id };
    const { ciphertext, signature } = sealRecord(plaintext, fromB64u(claims.assess_pub), o.secret);
    const month = today().slice(0, 7);
    usage.set(`${pkg.id}|${month}`, (usage.get(`${pkg.id}|${month}`) ?? 0) + 1);
    return { sealed: { handle: claims.handle, assessment_id: claims.assessment_id, ciphertext, signature, scorer_key_id: scorerKeyId }, result };
  }

  /**
   * Sends a sealed result to the issuing operator's API (its registry entry's feed_endpoint), or, when this
   * scorer is registered as a university's own, to that university's connector (spec: University-hosted
   * scorers), without the return handle.
   */
  async function returnResult(claims, sealed) {
    const reg = await o.registry();
    const me = reg.validAt(scorerKeyId, today());
    if (me.ok && me.entry.kind === 'university') {
      if (!o.connectorUrl) throw new PacError('result_rejected', 'no connector configured');
      const { handle, ...rest } = sealed;
      const body = { vendor_id: claims.aud, ...rest };
      const r = await doFetch(`${o.connectorUrl.replace(/\/$/, '')}/pac/v1/scorer-results`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), referrerPolicy: 'no-referrer',
      });
      if (!r.ok) throw new PacError('result_rejected', String(r.status));
      return r.json();
    }
    const op = reg.operator(claims.iss, today());
    if (!op) throw new PacError('unknown_key', 'operator');
    const r = await doFetch(`${op.feed_endpoint.replace(/\/$/, '')}/results`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sealed), referrerPolicy: 'no-referrer',
    });
    if (!r.ok) throw new PacError('result_rejected', String(r.status));
    return r.json();
  }

  /** Course-mode origins of every certified operator: the only parents a scorer frame accepts. */
  async function parentOrigins() {
    const reg = await o.registry();
    return [...new Set(reg.entries.filter((e) => e.type === 'operator' && reg.validAt(e.key_id, today()).ok).map((e) => new URL(e.course_mode_origin).origin))];
  }

  const release = (jti) => used.delete(jti);
  /** Usage counts for vendors' billing: { package, month, count }, nothing per student or result. */
  const usageReport = () => [...usage].map(([k, count]) => ({ package: k.split('|')[0], month: k.split('|')[1], count }));

  return { scorerId: o.scorerId, scorerKeyId, verify, score, returnResult, parentOrigins, release, usageReport };
}
