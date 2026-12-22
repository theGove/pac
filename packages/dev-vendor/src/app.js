/**
 * Sample assessment vendor. Transport option A: the course-mode client frames /pac/v1/frame in a
 * sandbox without allow-same-origin and hands it the operator's authorization by postMessage. The
 * frame calls the item endpoints below (the same shapes as the option C item API). Answers are
 * scored in memory; only the sealed, signed result leaves, and it goes to the operator.
 * Nothing here stores answers, scores, network addresses or authorizations beyond replay checks.
 */
import { publicItems, scoreItems } from '@pacport/vendor-sdk';

/**
 * @param {{ vendor: Awaited<ReturnType<typeof import('@pacport/vendor-sdk').createVendor>>,
 *   assessments: Record<string, { title: string, items: any[] }>, staticFiles: Record<string, { body: string, type: string }> }} o
 */
export function createVendorApp(o) {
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
    try { return await o.vendor.verifyAuthorization(b.authorization, { consume }); }
    catch (e) { throw Object.assign(new Error(e.code ?? 'invalid_authorization'), { status: 403 }); }
  }

  return async function handle(req) {
    const url = new URL(req.url);
    try {
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...base, ...cors } });
      if (url.pathname === '/pac/v1/frame' && req.method === 'GET') {
        const parents = await o.vendor.parentOrigins();
        const html = o.staticFiles['frame.html'].body.replace('__PARENTS__', escapeAttr(JSON.stringify(parents)));
        return new Response(html, { headers: { ...base, 'content-type': 'text/html; charset=utf-8',
          'content-security-policy': `default-src 'none'; script-src ${url.origin}/pac/v1/frame.js; style-src ${url.origin}/pac/v1/frame.css; connect-src ${url.origin}; img-src data:; frame-ancestors ${parents.join(' ') || "'none'"}; base-uri 'none'; form-action 'none'` } });
      }
      if (url.pathname === '/pac/v1/frame.js' || url.pathname === '/pac/v1/frame.css') {
        const f = o.staticFiles[url.pathname.slice(8)];
        return new Response(f.body, { headers: { ...base, 'content-type': f.type, 'cache-control': 'public, max-age=300' } });
      }
      if (url.pathname === '/pac/v1/items' && req.method === 'POST') {
        const claims = await authorized(await body(req), false);
        const a = o.assessments[claims.assessment_id];
        if (!a) return err('not_found', 404);
        return json({ title: a.title, items: publicItems(a.items) });
      }
      if (url.pathname === '/pac/v1/answers' && req.method === 'POST') {
        const b = await body(req);
        const claims = await authorized(b, true);
        const a = o.assessments[claims.assessment_id];
        if (!a) return err('not_found', 404);
        const sealed = o.vendor.sealResult(claims, scoreItems(a.items, b.answers));
        try { await o.vendor.returnResult(claims, sealed); }
        catch (e) { o.vendor.release(claims.jti); return err('operator_unavailable', 502); }
        return json({ status: 'received' });
      }
      if (url.pathname === '/') return new Response('PacPort sample assessment vendor. Not a production service.\n', { headers: { ...base, 'content-type': 'text/plain' } });
      return err('not_found', 404);
    } catch (e) {
      return err(e.status ? e.message : 'internal', e.status ?? 500);
    }
  };
}

const escapeAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
