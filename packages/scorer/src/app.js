/**
 * Scorer HTTP app. Transport option A, as for vendors: the course-mode client frames /pac/v1/frame in
 * a sandbox without allow-same-origin and hands it the operator's authorization by postMessage. The
 * frame calls the item endpoints below. The score goes back to the frame, for the student to see at
 * once, and sealed to the operator; nothing here stores answers, scores or network addresses.
 */
import { PacError } from '@pacport/core';

/**
 * @param {{ scorer: Awaited<ReturnType<typeof import('./scorer.js').createScorer>>,
 *   staticFiles: Record<string, { body: string, type: string }>, usageToken?: string }} o
 *   usageToken: a bearer token for GET /pac/v1/usage (usage counts for vendors' billing); without one it is off.
 */
export function createScorerApp(o) {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '600' };
  const base = { 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' };
  const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { ...base, ...cors, 'content-type': 'application/json' } });
  const err = (code, status = 400) => json({ error: code }, status);

  async function body(req) {
    const t = await req.text();
    if (t.length > 65_536) throw Object.assign(new Error('too_large'), { status: 413 });
    try { return JSON.parse(t); } catch { throw Object.assign(new Error('invalid_json'), { status: 400 }); }
  }
  async function authorized(b, consume) {
    try { return await o.scorer.verify(b.authorization, { consume }); }
    catch (e) { throw Object.assign(new Error(e.code ?? 'invalid_authorization'), { status: 403 }); }
  }

  return async function handle(req) {
    const url = new URL(req.url);
    try {
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...base, ...cors } });
      if (url.pathname === '/pac/v1/frame' && req.method === 'GET') {
        const parents = await o.scorer.parentOrigins();
        const html = o.staticFiles['frame.html'].body.replace('__PARENTS__', escapeAttr(JSON.stringify(parents)));
        return new Response(html, { headers: { ...base, 'content-type': 'text/html; charset=utf-8',
          'content-security-policy': `default-src 'none'; script-src ${url.origin}/pac/v1/frame.js; style-src ${url.origin}/pac/v1/frame.css; connect-src ${url.origin}; img-src data:; frame-ancestors ${parents.join(' ') || "'none'"}; base-uri 'none'; form-action 'none'` } });
      }
      if (url.pathname === '/pac/v1/frame.js' || url.pathname === '/pac/v1/frame.css') {
        const f = o.staticFiles[url.pathname.slice(8)];
        return new Response(f.body, { headers: { ...base, 'content-type': f.type, 'cache-control': 'public, max-age=300' } });
      }
      if (url.pathname === '/pac/v1/items' && req.method === 'POST') {
        const { pkg } = await authorized(await body(req), false);
        return json({ title: pkg.manifest.title, items: pkg.items });
      }
      if (url.pathname === '/pac/v1/answers' && req.method === 'POST') {
        const b = await body(req);
        const { claims, pkg } = await authorized(b, true);
        let out;
        try { out = await o.scorer.score(claims, pkg, b.answers); }
        catch (e) { o.scorer.release(claims.jti); return err(e instanceof PacError ? e.code : 'scoring_failed', 500); }
        try { await o.scorer.returnResult(claims, out.sealed); }
        catch { o.scorer.release(claims.jti); return err('operator_unavailable', 502); }
        // The score goes to the frame only (spec: Scoring flow, step 6).
        return json({ status: 'received', score: out.result.score, max_score: out.result.max_score, item_results: out.result.item_results });
      }
      if (url.pathname === '/pac/v1/usage' && req.method === 'GET') {
        if (!o.usageToken || req.headers.get('authorization') !== `Bearer ${o.usageToken}`) return err('forbidden', 403);
        return json({ scorer_id: o.scorer.scorerId, usage: o.scorer.usageReport() });
      }
      if (url.pathname === '/') return new Response('PacPort scorer. Not a production service.\n', { headers: { ...base, 'content-type': 'text/plain' } });
      return err('not_found', 404);
    } catch (e) {
      return err(e.status ? e.message : 'internal', e.status ?? 500);
    }
  };
}

const escapeAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
