/** Server-rendered pages. All dynamic text goes through esc(). Scripts load only from /static. */
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const SECURITY_HEADERS = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; form-action *; base-uri 'none'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
};

export function page(title, body, { status = 200, headers = {}, scripts = [] } = {}) {
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer"><title>${esc(title)}</title><link rel="stylesheet" href="/static/connector.css">
${scripts.map((s) => `<script src="/static/${s}" defer></script>`).join('')}</head><body><main>${body}</main></body></html>`;
  return new Response(html, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...SECURITY_HEADERS, ...headers } });
}

export const errorPage = (message, status = 400) => page('Something went wrong', `<h1>Something went wrong</h1><p>${esc(message)}</p>`, { status });

/** The interstitial: code words, then Continue opens course mode in a new tab with the code in the fragment. */
/** @param {{ words: string, origin: string, path: string, fragment: string, title?: string, attribution?: string }} o */
export function interstitial({ words, origin, path, fragment, title, attribution }) {
  return page('Open your course', `
<h1>${esc(title ?? 'Your course reading')}</h1>
<p>Your code words are</p>
<p class="words">${esc(words)}</p>
<p>Course mode will show the same three words. If they don’t match, close it and tell your instructor.</p>
<p><button id="go" class="primary" data-origin="${esc(origin)}" data-path="${esc(path)}" data-fragment="${esc(fragment)}">Continue to course mode</button></p>
<p class="muted">Course mode opens in a new tab (if nothing opens, allow pop-ups for this page). It has no account and never learns your name; only your school can connect your work to you.</p>
${attribution ? `<p class="muted">${esc(attribution)}</p>` : ''}`, { scripts: ['launch.js'] });
}

export function autoPost(action, fields) {
  return page('Returning to your course', `<form id="autopost" method="post" action="${esc(action)}">
${Object.entries(fields).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('')}
<p>Returning to your course…</p><button type="submit" class="primary">Continue</button></form>`, { scripts: ['autopost.js'] });
}
