/**
 * The connector as one fetch-style handler. Platform adapters (Node container now, Workers later)
 * supply the database, egress, secrets and a scheduler.
 */
import { codeWords, formatCode, phrase, randomBytes, toB64u } from '@pacport/core';
import { createCodes } from './codes.js';
import { createEgress, hostOf } from './egress.js';
import { createFeed } from './feed.js';
import { createGrades } from './grades.js';
import { createLti, isStaff, SCOPES } from './lti.js';
import { createOperators } from './operators.js';
import { createRegistry, registryHost } from './registry.js';
import { MIGRATIONS, SCHEMA } from './schema.js';
import { asyncDb } from './db.js';
import { autoPost, errorPage, esc, interstitial, page, SECURITY_HEADERS } from './views.js';

const today = () => new Date().toISOString().slice(0, 10);
const SESSION_TTL = 3600_000;

/**
 * @param {{ config: any, db: any, codeKey: CryptoKey, toolKey: { privateJwk: any, publicJwk: any },
 *   adminPassword?: string, wordLists: any, staticFiles: Record<string, { body: string|Uint8Array, type: string }>,
 *   baseFetch?: typeof fetch, rerun?: (o: { packageId: string, answers: any[], vendorKey: Function }) => Promise<any> }} o
 *   config.university_scorer: the scorer ID of the university's own scorer, if it has one (spec: University-hosted
 *   scorers). rerun: runs a package the connector holds again on a result's answers (spec: Re-run check).
 */
export async function createConnector(o) {
  const { config } = o;
  const db = asyncDb(o.db);
  await db.exec(SCHEMA);
  await db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied TEXT NOT NULL)');
  for (const m of MIGRATIONS) {
    if (await db.prepare('SELECT id FROM schema_migrations WHERE id = ?').get(m.id)) continue;
    await db.exec(m.sql);
    await db.prepare('INSERT INTO schema_migrations (id, applied) VALUES (?, ?)').run(m.id, new Date().toISOString());
  }
  const publicUrl = config.public_url.replace(/\/$/, '');
  const hosts = new Set();
  for (const p of config.platforms) for (const u of [p.jwks_url, p.token_endpoint]) hosts.add(hostOf(u));
  for (const p of config.platforms) for (const h of p.ags_hosts ?? [hostOf(p.token_endpoint)]) hosts.add(h);
  for (const op of config.operators) hosts.add(hostOf(op.registry_url));
  if (registryHost(config.registry)) hosts.add(registryHost(config.registry));
  const egress = createEgress(hosts, o.baseFetch);
  if (config.allow_http_egress) egress.allowHttp = true;

  const audit = (actor, action, detail) =>
    db.prepare('INSERT INTO audit_log (at, actor, action, detail) VALUES (?, ?, ?, ?)').run(new Date().toISOString(), actor, action, detail ? JSON.stringify(detail) : null);
  const codes = createCodes(db, o.codeKey, today);
  const lti = createLti({ db, egress, platforms: config.platforms, publicUrl, toolKey: o.toolKey });
  const registry = createRegistry({ db, egress, config: config.registry });
  const operators = createOperators({ db, egress, configured: config.operators, registry });
  const feed = createFeed({ db, egress, codes, operators, registry, audit, today, rerun: o.rerun });
  const grades = createGrades({ db, lti, platforms: config.platforms, audit });
  const operatorFor = () => config.default_operator ?? config.operators[0].id;

  async function syncAll(actor = 'system') {
    const out = {};
    for (const op of config.operators) {
      try { out[op.id] = await feed.syncOperator(op.id); } catch (e) { out[op.id] = { error: e.message }; }
    }
    out.grades = await grades.postPending().catch((e) => ({ error: e.message }));
    if (config.retention) out.purged = await purge().catch((e) => ({ error: e.message }));
    await audit(actor, 'sync', out);
    return out;
  }

  /**
   * Retention, on the university's schedule ("retention" in the configuration, in days; each optional):
   * results_days (decrypted results), rotated_codes_days (codes retired by rotation, with their results),
   * audit_days (the audit log). Run after each sync.
   */
  async function purge(now = new Date()) {
    const cut = (days) => new Date(now.getTime() - days * 86400_000).toISOString();
    const r = config.retention ?? {};
    const out = {};
    if (r.results_days) out.results = (await db.prepare('DELETE FROM results WHERE received < ?').run(cut(r.results_days).slice(0, 10))).changes;
    if (r.rotated_codes_days) {
      const before = cut(r.rotated_codes_days).slice(0, 10);
      await db.prepare('DELETE FROM results WHERE enrollment_id IN (SELECT id FROM enrollments WHERE retired_on IS NOT NULL AND retired_on < ?)').run(before);
      out.rotated_codes = (await db.prepare('DELETE FROM enrollments WHERE retired_on IS NOT NULL AND retired_on < ?').run(before)).changes;
    }
    if (r.audit_days) out.audit = (await db.prepare('DELETE FROM audit_log WHERE at < ?').run(cut(r.audit_days))).changes;
    return out;
  }

  // ---- sessions (instructor sessions travel in a form field; admin sessions in a first-party cookie)
  async function newSession(kind, fields = {}) {
    const id = toB64u(randomBytes(24));
    await db.prepare('DELETE FROM sessions WHERE created < ?').run(Date.now() - SESSION_TTL);
    await db.prepare('INSERT INTO sessions (id, kind, platform_id, context_id, subject, created) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, kind, fields.platformId ?? null, fields.contextId ?? null, fields.subject ?? null, Date.now());
    return id;
  }
  const session = async (id, kind) => {
    const s = id && await db.prepare('SELECT * FROM sessions WHERE id = ? AND kind = ?').get(id, kind);
    return s && Date.now() - s.created < SESSION_TTL ? s : null;
  };
  const cookie = (req, name) => req.headers.get('cookie')?.split(/;\s*/).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);
  const form = async (req) => Object.fromEntries(new URLSearchParams(await req.text()));

  // ---- placements
  async function upsertPlacement(l) {
    const c = l.custom;
    const kind = c.pac_kind;
    if (kind !== 'reading' && kind !== 'assessment') return null;
    const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
    if (kind === 'reading' && !/^[a-z0-9-]+$/.test(c.pac_book ?? '')) return null;
    if (kind === 'assessment' && !(ID.test(c.pac_vendor ?? '') && ID.test(c.pac_assessment ?? ''))) return null;
    await db.prepare(`INSERT INTO placements (platform_id, deployment_id, context_id, resource_link_id, title, kind, book, edition, chapter, vendor, assessment, created)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(platform_id, resource_link_id) DO UPDATE SET context_id = excluded.context_id, title = excluded.title`)
      .run(l.platform.id, l.deploymentId, l.contextId, l.resourceLink.id, l.resourceLink.title ?? null, kind, c.pac_book ?? null, c.pac_edition ?? null,
        c.pac_chapter ? Number(c.pac_chapter) : null, c.pac_vendor ?? null, c.pac_assessment ?? null, today());
    const p = await db.prepare('SELECT * FROM placements WHERE platform_id = ? AND resource_link_id = ?').get(l.platform.id, l.resourceLink.id);
    if (l.ags?.lineitem && l.ags.scope?.includes(SCOPES.score))
      await db.prepare(`INSERT INTO line_items (placement_id, lineitem_url, score_maximum) VALUES (?, ?, 100)
        ON CONFLICT(placement_id) DO UPDATE SET lineitem_url = excluded.lineitem_url`).run(p.id, l.ags.lineitem);
    return p;
  }

  // ---- launches
  async function studentLaunch(l, p) {
    const operatorId = operatorFor();
    // A client or registry that can't be reached is an outage, not a mismatch: say so, so nobody
    // goes looking for a version problem.
    let unreachable = null;
    const client = await operators.clientStatus(operatorId).catch((err) => {
      unreachable = err?.message ?? String(err);
      return { ok: false, sha256: null };
    });
    if (unreachable) {
      await audit('system', 'client_unreachable', { operator: operatorId, error: unreachable });
      return errorPage('Course mode can\'t be reached right now. Please try again in a few minutes, and tell your instructor if it keeps happening.', 503);
    }
    if (!client.ok) {
      await audit('system', 'client_pin_mismatch', { operator: operatorId, sha256: client.sha256 ?? null });
      return errorPage('Course mode is unavailable right now because its software did not match the version your school approved. Please tell your instructor.', 503);
    }
    // After the client check, which re-reads the operator's entry if its client moved.
    const entry = await operators.entry(operatorId);
    const { code } = await codes.findOrIssue({ platformId: l.platform.id, deploymentId: l.deploymentId, contextId: l.contextId, subject: l.subject, operatorId });
    const cw = await codeWords(code, o.wordLists);
    const origin = entry.course_mode_origin.replace(/\/$/, '');
    // The university's own scorer, if any, goes in the fragment, so the operator never learns it.
    const s = config.university_scorer ? { s: config.university_scorer } : {};
    if (p.kind === 'assessment') {
      const frag = new URLSearchParams({ c: formatCode(code), ...s });
      return interstitial({ words: phrase(cw.words), origin, path: `/assessment/${p.vendor}/${p.assessment}`, fragment: frag.toString(), title: p.title });
    }
    const frag = new URLSearchParams({ c: formatCode(code), e: p.edition ?? '' });
    if (p.chapter) frag.set('ch', String(p.chapter));
    if (s.s) frag.set('s', s.s);
    return interstitial({ words: phrase(cw.words), origin, path: `/book/${p.book}`, fragment: frag.toString(), title: p.title });
  }

  // ---- edition check: on first use of a reading placement in a course (for example after a course
  // copy), offer the newest edition of the book if the placement pins an older one.
  const newerEdition = (a, b) => a.localeCompare(b, undefined, { numeric: true }) > 0;
  async function editionCheck(l, p, sid) {
    if (p.kind !== 'reading' || p.edition_checked) return null;
    const cat = await operators.catalog(operatorFor()).catch(() => null);
    const editions = (cat?.books ?? []).filter((b) => b.book_id === p.book);
    const newest = editions.reduce((best, b) => (!best || newerEdition(b.edition, best.edition) ? b : best), null);
    const pending = (await db.prepare(`SELECT * FROM placements WHERE platform_id = ? AND context_id = ? AND kind = 'reading' AND edition_checked = 0`)
      .all(l.platform.id, l.contextId)).filter((x) => newest && x.book === p.book && newerEdition(newest.edition, x.edition));
    if (!pending.length) {
      await db.prepare('UPDATE placements SET edition_checked = 1 WHERE id = ?').run(p.id);
      return null;
    }
    const has = (x) => x.chapter == null || newest.chapters.some((c) => c.chapter === x.chapter);
    return page('Choose an edition', `<h1>A newer edition is available</h1>
<p>${esc(newest.title ?? p.book)} edition ${esc(newest.edition)} is available. These readings in this course use an older edition:</p>
<table><tr><th>Reading</th><th>Now</th><th>If you move</th></tr>
${pending.map((x) => `<tr><td>${esc(x.title ?? x.book)}${x.chapter ? `, chapter ${esc(x.chapter)}` : ''}</td><td>${esc(x.edition)}</td><td>${has(x) ? esc(newest.edition) : `stays on ${esc(x.edition)} (no chapter ${esc(x.chapter)} in the new edition)`}</td></tr>`).join('')}</table>
<form method="post" action="/staff/edition"><input type="hidden" name="session" value="${sid}"><input type="hidden" name="book" value="${esc(p.book)}"><input type="hidden" name="edition" value="${esc(newest.edition)}">
<button class="primary" name="choice" value="move">Move to edition ${esc(newest.edition)}</button> <button name="choice" value="keep">Keep the current edition</button></form>
<p class="muted">Students' codes and earlier results are not affected. You are asked once per course.</p>`);
  }

  async function staffView(l, p) {
    const sid = await newSession('staff', { platformId: l.platform.id, contextId: l.contextId, subject: l.subject });
    const prompt = await editionCheck(l, p, sid);
    if (prompt) return prompt;
    const enrolled = (await db.prepare('SELECT COUNT(*) n FROM enrollments WHERE platform_id = ? AND context_id = ? AND retired_on IS NULL').get(l.platform.id, l.contextId)).n;
    const all = (await db.prepare(`SELECT r.type, r.payload FROM results r JOIN enrollments e ON e.id = r.enrollment_id WHERE e.platform_id = ? AND e.context_id = ?`).all(l.platform.id, l.contextId))
      .map((r) => JSON.parse(r.payload));
    const li = await db.prepare('SELECT * FROM line_items WHERE placement_id = ?').get(p.id);
    // Re-run check: results whose re-run differed are held out of grades for the university to review.
    const rerunRow = (rs) => {
      const ran = rs.filter((x) => x.rerun).length, held = rs.filter((x) => x.rerun === 'mismatch').length;
      return ran ? `<tr><th>Re-run check</th><td>${ran} re-run${held ? `, <strong>${held} differed</strong> (held out of grades; see the audit log)` : ', all matched'}</td></tr>` : '';
    };
    const sync = `<form method="post" action="/staff/sync"><input type="hidden" name="session" value="${sid}"><button class="primary">Sync results now</button></form>`;
    if (p.kind === 'assessment') {
      const results = all.filter((x) => x.type === 'assessment_result' && x.vendor_id === p.vendor && x.assessment_id === p.assessment && x.max_score > 0);
      const avg = results.length ? Math.round((results.reduce((s, c) => s + c.score / c.max_score, 0) / results.length) * 100) : null;
      return page('PAC assessment', `<h1>${esc(p.title ?? 'PAC assessment')}</h1>
<p>Assessment ${esc(p.assessment)} from ${esc(p.vendor)}.</p>
<table><tr><th>Students with a code in this course</th><td>${enrolled}</td></tr>
<tr><th>Results received</th><td>${results.length}${avg != null ? ` (average ${avg}%)` : ''}</td></tr>
${rerunRow(results)}<tr><th>Gradebook</th><td>${li ? 'Scores are posted automatically after each feed sync. Students may retake; the best score counts.' : 'Not graded.'}</td></tr></table>
${sync}
<p class="muted">Each result is signed by the vendor, or by the scorer that ran the vendor's scoring package, and checked against the registry. Neither learns who the student is.</p>`);
    }
    const rows = all.filter((x) => x.book === p.book && (p.chapter == null || x.chapter === p.chapter));
    const completed = rows.filter((r) => r.type === 'chapter_complete').length;
    const checks = rows.filter((r) => r.type === 'check_result');
    const avg = checks.length ? Math.round((checks.reduce((s, c) => s + c.score / c.max_score, 0) / checks.length) * 100) : null;
    return page('PAC placement', `<h1>${esc(p.title ?? 'PAC reading')}</h1>
<p>${esc(p.book)} edition ${esc(p.edition)}${p.chapter ? `, chapter ${esc(p.chapter)}` : ' (whole book)'}.</p>
<table><tr><th>Students with a code in this course</th><td>${enrolled}</td></tr>
<tr><th>Chapter completions received</th><td>${completed}</td></tr>
<tr><th>Comprehension checks received</th><td>${checks.length}${avg != null ? ` (average ${avg}%)` : ''}</td></tr>
${rerunRow(checks)}<tr><th>Gradebook</th><td>${li ? 'Scores are posted automatically after each feed sync. Students may retake; the best score counts.' : 'Not graded.'}</td></tr></table>
${sync}
<p class="muted">Results arrive from the operator's encrypted feed${config.university_scorer ? ', and from the university\'s own scorer' : ''}. Students see the same reading in course mode; this page shows only totals.</p>`);
  }

  async function deepLinkPicker(l) {
    const settings = l.deepLinking;
    const id = toB64u(randomBytes(24));
    await db.prepare('DELETE FROM deep_link_sessions WHERE created < ?').run(Date.now() - SESSION_TTL);
    await db.prepare(`INSERT INTO deep_link_sessions (id, platform_id, deployment_id, context_id, return_url, data, accept_line_item, created)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, l.platform.id, l.deploymentId, l.contextId ?? null, settings.deep_link_return_url, settings.data ?? null,
      settings.accept_lineitem === false ? 0 : 1, Date.now());
    const cat = await operators.catalog(operatorFor());
    const multiple = settings.accept_multiple !== false;
    const type = multiple ? 'checkbox' : 'radio';
    const opts = cat.books.map((b) => `<fieldset><legend>${esc(b.title)} <span class="muted">(${esc(b.book_id)} edition ${esc(b.edition)})</span></legend>
<label><input type="${type}" name="item" value="${esc(`${b.book_id}|${b.edition}|`)}"> Whole book</label>
${b.chapters.map((c) => `<label><input type="${type}" name="item" value="${esc(`${b.book_id}|${b.edition}|${c.chapter}`)}"> Chapter ${esc(c.chapter)}: ${esc(c.title)}${c.check_id ? ' <span class="muted">(has a comprehension check)</span>' : ''}</label>`).join('')}
</fieldset>`).join('');
    const assessments = (cat.assessments ?? []).length ? `<fieldset><legend>Assessments</legend>
${cat.assessments.map((a) => `<label><input type="${type}" name="item" value="${esc(`assessment|${a.vendor_id}|${a.assessment_id}`)}"> ${esc(a.title)} <span class="muted">(${esc(a.vendor_name ?? a.vendor_id)})</span></label>`).join('')}
</fieldset>` : '';
    return page('Add a PAC reading', `<h1>Add a reading or assessment</h1>
<form method="post" action="/lti/deeplink/submit"><input type="hidden" name="dl" value="${id}">${opts}${assessments}
<label><input type="checkbox" name="graded" value="1"${settings.accept_lineitem === false ? ' disabled' : ' checked'}> Graded: the comprehension check score, or completion if the chapter has no check; for assessments, the vendor's score. Students may retake as often as they like, and the best score counts.</label>
<p><button class="primary">Add to course</button></p></form>
<p class="muted">A placement names only the book, edition and chapter, or the vendor and assessment. It holds no codes or student data, and it keeps working if your school changes operators.</p>`);
  }

  async function deepLinkSubmit(req) {
    const f = new URLSearchParams(await req.text());
    const s = await db.prepare('SELECT * FROM deep_link_sessions WHERE id = ?').get(f.get('dl') ?? '');
    if (!s || Date.now() - s.created > SESSION_TTL) return errorPage('This page has expired. Please start again from your course.', 401);
    await db.prepare('DELETE FROM deep_link_sessions WHERE id = ?').run(s.id);
    const platform = config.platforms.find((p) => p.id === s.platform_id);
    const cat = await operators.catalog(operatorFor());
    const graded = f.get('graded') === '1' && s.accept_line_item;
    const items = f.getAll('item').map((v) => {
      if (v.startsWith('assessment|')) {
        const [, vendor, assessment] = v.split('|');
        const a = (cat.assessments ?? []).find((x) => x.vendor_id === vendor && x.assessment_id === assessment);
        if (!a) return null;
        return {
          type: 'ltiResourceLink', title: a.title, url: `${publicUrl}/lti/launch`, custom: { pac_kind: 'assessment', pac_vendor: vendor, pac_assessment: assessment },
          ...(graded ? { lineItem: { scoreMaximum: 100, label: a.title, resourceId: `${vendor}/${assessment}`, tag: 'pac' } } : {}),
        };
      }
      const [book, edition, chapter] = v.split('|');
      const b = cat.books.find((x) => x.book_id === book && x.edition === edition);
      if (!b) return null;
      const ch = chapter ? b.chapters.find((c) => String(c.chapter) === chapter) : null;
      const title = ch ? `${b.title}: ${ch.title}` : b.title;
      const custom = { pac_kind: 'reading', pac_book: book, pac_edition: edition, ...(ch ? { pac_chapter: String(ch.chapter) } : {}) };
      return {
        type: 'ltiResourceLink', title, url: `${publicUrl}/lti/launch`, custom,
        ...(graded && ch ? { lineItem: { scoreMaximum: 100, label: title, resourceId: `${book}/${edition}/${ch.chapter}`, tag: 'pac' } } : {}),
      };
    }).filter(Boolean);
    const jwt = await lti.deepLinkResponse(platform, s.deployment_id, s.data, items);
    await audit('staff', 'deep_link', { platform: s.platform_id, context: s.context_id, items: items.map((i) => i.custom) });
    return autoPost(s.return_url, { JWT: jwt });
  }

  // ---- admin
  function adminGuard(req) {
    return session(cookie(req, 'pac_admin'), 'admin');
  }
  function adminPage(title, body) {
    return page(title, `<p><a href="/admin">Overview</a> · <a href="/admin/audit">Audit log</a></p>${body}`);
  }
  async function adminOverview() {
    const ops = [];
    for (const op of config.operators) {
      /** @type {any} */ let st;
      let entry;
      try { entry = await operators.entry(op.id); st = await operators.clientStatus(op.id); } catch (e) { st = { error: e.message }; }
      ops.push(`<tr><td>${esc(op.id)}</td><td>${esc(entry?.course_mode_origin ?? '')}</td><td>${st.error ? `<span class="bad">${esc(st.error)}</span>`
        : st.ok ? `<span class="ok">ok</span>${st.pinned ? ' (pinned)' : ' <span class="bad">(not pinned)</span>'}` : '<span class="bad">does not match pin</span>'}<br><code>${esc(st.sha256 ?? '')}</code></td></tr>`);
    }
    const ctx = await db.prepare(`SELECT platform_id, context_id, COUNT(*) n, SUM(CASE WHEN retired_on IS NULL THEN 1 ELSE 0 END) active FROM enrollments GROUP BY platform_id, context_id`).all();
    const lastSync = await db.prepare(`SELECT at, detail FROM audit_log WHERE action = 'sync' ORDER BY id DESC LIMIT 1`).get();
    return adminPage('PAC connector', `<h1>PAC connector</h1>
<h2>Operators</h2><table><tr><th>Operator</th><th>Course mode</th><th>Client release</th></tr>${ops.join('')}</table>
<h2>Courses</h2><table><tr><th>Platform</th><th>Course context</th><th>Codes</th></tr>
${ctx.map((c) => `<tr><td>${esc(c.platform_id)}</td><td><a href="/admin/context?platform=${encodeURIComponent(c.platform_id)}&context=${encodeURIComponent(c.context_id)}">${esc(c.context_id)}</a></td><td>${c.active} active, ${c.n - c.active} rotated</td></tr>`).join('')}</table>
<h2>Feed</h2><p>Last sync: ${esc(lastSync?.at ?? 'never')}</p>${lastSync ? `<pre>${esc(JSON.stringify(JSON.parse(lastSync.detail), null, 1))}</pre>` : ''}
<form method="post" action="/admin/sync"><button class="primary">Sync now</button></form>
<h2>Outbound hosts allowed</h2><p>${egress.hosts().map((h) => `<code>${esc(h)}</code>`).join(' ')}</p>`);
  }
  async function adminContext(platformId, contextId, actor) {
    const rows = await db.prepare(`SELECT e.*, (SELECT COUNT(*) FROM results r WHERE r.enrollment_id = e.id AND r.kind != 'profile') results
      FROM enrollments e WHERE platform_id = ? AND context_id = ? ORDER BY subject, id`).all(platformId, contextId);
    await audit(actor, 'read_mapping', { platform: platformId, context: contextId, rows: rows.length });
    return adminPage('Course codes', `<h1>Course ${esc(contextId)}</h1>
<p class="muted">Reading this page is recorded in the audit log, because it links LMS users to their codes.</p>
<table><tr><th>LMS user (subject)</th><th>Lookup ID</th><th>Issued</th><th>Status</th><th>Results</th><th></th></tr>
${rows.map((r) => `<tr><td><code>${esc(r.subject)}</code></td><td><code>${esc(r.lookup_id.slice(0, 12))}…</code></td><td>${esc(r.issued)}</td>
<td>${r.retired_on ? `rotated ${esc(r.retired_on)}` : 'active'}</td><td><a href="/admin/student?enrollment=${r.id}">${r.results}</a></td>
<td>${r.retired_on ? '' : `<form method="post" action="/admin/rotate"><input type="hidden" name="enrollment" value="${r.id}"><button>Rotate code</button></form>`}</td></tr>`).join('')}</table>`);
  }
  async function adminStudent(enrollmentId, actor) {
    const e = await db.prepare('SELECT * FROM enrollments WHERE id = ?').get(enrollmentId);
    if (!e) return errorPage('No such enrollment', 404);
    const rows = await db.prepare(`SELECT * FROM results WHERE enrollment_id = ? ORDER BY seq`).all(enrollmentId);
    await audit(actor, 'inspect_results', { enrollment: e.id });
    return adminPage('Student record', `<h1>Record for <code>${esc(e.subject)}</code></h1>
<p class="muted">For inspection and amendment requests. This read is recorded in the audit log.</p>
<table><tr><th>#</th><th>Date</th><th>Type</th><th>Content</th></tr>
${rows.map((r) => `<tr><td>${r.seq}</td><td>${esc(r.record_date)}</td><td>${esc(r.type)}</td><td><code>${esc(r.payload)}</code></td></tr>`).join('')}</table>`);
  }

  // ---- router
  return {
    syncAll,
    purge,
    egress,
    async handle(req) {
      const url = new URL(req.url);
      const path = url.pathname;
      try {
        if (path === '/') return new Response('PAC university connector (PacPort)\n', { headers: { 'content-type': 'text/plain', ...SECURITY_HEADERS } });
        if (path.startsWith('/static/')) {
          const f = o.staticFiles[path.slice(8)];
          return f ? new Response(/** @type {any} */ (f.body), { headers: { 'content-type': f.type, ...SECURITY_HEADERS, 'cache-control': 'public, max-age=300' } }) : new Response('not found', { status: 404 });
        }
        if (path === '/lti/jwks') return Response.json({ keys: [o.toolKey.publicJwk] });
        if (path === '/pac/v1/scorer-results' && req.method === 'POST') {
          // From the university's own scorer only; the signature and registry entry decide, not the caller.
          const t = await req.text();
          let b;
          try { if (t.length > 65_536) throw new Error(); b = JSON.parse(t); } catch { return Response.json({ error: 'invalid_result' }, { status: 400, headers: SECURITY_HEADERS }); }
          try {
            return Response.json(await feed.acceptScorerResult(b, operatorFor(), config.university_scorer), { headers: SECURITY_HEADERS });
          } catch (e) {
            await audit('system', 'scorer_result_rejected', { reason: e.message });
            return Response.json({ error: e.status ? e.message : 'internal' }, { status: e.status ?? 500, headers: SECURITY_HEADERS });
          }
        }
        if (path === '/lti/config.json') return Response.json(canvasConfig(publicUrl, o.toolKey.publicJwk));
        if (path === '/lti/login') {
          const params = req.method === 'POST' ? await form(req) : Object.fromEntries(url.searchParams);
          const r = await lti.loginRedirect(params);
          if (r.error) return errorPage('This learning system is not registered with the connector.', 400);
          return new Response(null, { status: 302, headers: { location: r.redirect, ...SECURITY_HEADERS } });
        }
        if (path === '/lti/launch' && req.method === 'POST') {
          const f = await form(req);
          if (f.error) return errorPage('Your learning system could not complete the launch.', 400);
          const l = await lti.validateLaunch(f.id_token, f.state);
          if (l.messageType === 'LtiDeepLinkingRequest') {
            if (!isStaff(l.roles)) return errorPage('Only instructors can add readings and assessments.', 403);
            return await deepLinkPicker(l);
          }
          if (l.messageType !== 'LtiResourceLinkRequest') return errorPage('Unsupported launch.', 400);
          if (!l.contextId) return errorPage('PAC readings and assessments must be launched from a course.', 400);
          const p = await upsertPlacement(l);
          if (!p) return errorPage('This link is not a PAC placement.', 400);
          return isStaff(l.roles) ? await staffView(l, p) : await studentLaunch(l, p);
        }
        if (path === '/lti/deeplink/submit' && req.method === 'POST') return await deepLinkSubmit(req);
        if (path === '/staff/edition' && req.method === 'POST') {
          const f = await form(req);
          const s = await session(f.session, 'staff');
          if (!s) return errorPage('This page has expired. Please open the reading again from your course.', 401);
          const rows = (await db.prepare(`SELECT * FROM placements WHERE platform_id = ? AND context_id = ? AND kind = 'reading' AND book = ? AND edition_checked = 0`)
            .all(s.platform_id, s.context_id, f.book ?? '')).filter((x) => f.edition && newerEdition(f.edition, x.edition));
          const cat = f.choice === 'move' ? await operators.catalog(operatorFor()) : null;
          const target = cat?.books.find((b) => b.book_id === f.book && b.edition === f.edition);
          if (f.choice === 'move' && !target) return errorPage('That edition is no longer offered.', 409);
          let moved = 0;
          for (const x of rows) {
            if (target && (x.chapter == null || target.chapters.some((c) => c.chapter === x.chapter))) {
              await db.prepare('UPDATE placements SET edition = ? WHERE id = ?').run(target.edition, x.id);
              moved++;
            }
          }
          await db.prepare(`UPDATE placements SET edition_checked = 1 WHERE platform_id = ? AND context_id = ? AND kind = 'reading' AND book = ?`).run(s.platform_id, s.context_id, f.book ?? '');
          await audit(`staff:${s.platform_id}:${s.subject}`, 'edition_choice', { context: s.context_id, book: f.book, choice: f.choice, edition: f.edition, moved });
          return page('Edition saved', `<h1>${f.choice === 'move' ? `Moved ${moved} reading${moved === 1 ? '' : 's'} to edition ${esc(f.edition)}` : 'Kept the current edition'}</h1><p class="muted">Open the item again from your course to continue.</p>`);
        }
        if (path === '/staff/sync' && req.method === 'POST') {
          const f = await form(req);
          const s = await session(f.session, 'staff');
          if (!s) return errorPage('This page has expired. Please open the reading again from your course.', 401);
          const r = await syncAll(`staff:${s.platform_id}:${s.subject}`);
          return page('Sync complete', `<h1>Sync complete</h1><pre>${esc(JSON.stringify(r, null, 1))}</pre><p class="muted">Open the item again from your course to see updated totals.</p>`);
        }
        // admin
        if (path === '/admin/login' && req.method === 'POST') {
          const f = await form(req);
          if (!o.adminPassword || !timingSafeEqual(f.password ?? '', o.adminPassword)) return page('Sign in', loginForm('Wrong password.'), { status: 401 });
          const id = await newSession('admin');
          await audit('admin', 'sign_in', null);
          return new Response(null, { status: 303, headers: { location: '/admin', 'set-cookie': `pac_admin=${id}; Path=/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=3600`, ...SECURITY_HEADERS } });
        }
        if (path.startsWith('/admin')) {
          if (!(await adminGuard(req))) return page('Sign in', loginForm(o.adminPassword ? '' : 'Admin sign-in is off: set ADMIN_PASSWORD.'), { status: 401 });
          if (path === '/admin') return await adminOverview();
          if (path === '/admin/sync' && req.method === 'POST') { await syncAll('admin'); return new Response(null, { status: 303, headers: { location: '/admin' } }); }
          if (path === '/admin/context') return await adminContext(url.searchParams.get('platform'), url.searchParams.get('context'), 'admin');
          if (path === '/admin/student') return await adminStudent(Number(url.searchParams.get('enrollment')), 'admin');
          if (path === '/admin/rotate' && req.method === 'POST') {
            const f = await form(req);
            const e = await db.prepare('SELECT * FROM enrollments WHERE id = ?').get(Number(f.enrollment));
            await codes.rotate(Number(f.enrollment));
            await audit('admin', 'rotate_code', { enrollment: Number(f.enrollment) });
            return new Response(null, { status: 303, headers: { location: `/admin/context?platform=${encodeURIComponent(e.platform_id)}&context=${encodeURIComponent(e.context_id)}` } });
          }
          if (path === '/admin/audit') {
            const rows = await db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT 300').all();
            return adminPage('Audit log', `<h1>Audit log</h1><table><tr><th>When</th><th>Who</th><th>What</th><th>Detail</th></tr>
${rows.map((r) => `<tr><td>${esc(r.at)}</td><td>${esc(r.actor)}</td><td>${esc(r.action)}</td><td><code>${esc(r.detail ?? '')}</code></td></tr>`).join('')}</table>`);
          }
        }
        return new Response('not found', { status: 404, headers: SECURITY_HEADERS });
      } catch (e) {
        if (e.status) return errorPage(`The launch could not be verified (${e.message}).`, e.status);
        console.error('connector error:', e.code ?? e.message);
        return errorPage('The connector hit an error. Please try again.', 500);
      }
    },
  };
}

function loginForm(msg) {
  return `<h1>Connector admin</h1>${msg ? `<p class="bad">${esc(msg)}</p>` : ''}
<form method="post" action="/admin/login"><label>Password <input type="password" name="password" autocomplete="current-password"></label><p><button class="primary">Sign in</button></p></form>`;
}

function timingSafeEqual(a, b) {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return d === 0;
}

/** Canvas developer key configuration (JSON URL format). Privacy level "anonymous": Canvas sends no names or emails. */
export function canvasConfig(publicUrl, publicJwk) {
  const target = `${publicUrl}/lti/launch`;
  return {
    title: 'PAC Course Readings',
    description: 'Accountless course readings and checks through PAC. Students get a private course code; no outside party learns who they are.',
    oidc_initiation_url: `${publicUrl}/lti/login`,
    target_link_uri: target,
    scopes: [SCOPES.lineitem, SCOPES.score],
    public_jwk: publicJwk,
    extensions: [{
      domain: new URL(publicUrl).host, tool_id: 'pacport', platform: 'canvas.instructure.com', privacy_level: 'anonymous',
      settings: {
        text: 'PAC Course Readings',
        placements: [
          { placement: 'link_selection', message_type: 'LtiDeepLinkingRequest', target_link_uri: target },
          { placement: 'assignment_selection', message_type: 'LtiDeepLinkingRequest', target_link_uri: target },
        ],
      },
    }],
    custom_fields: {},
  };
}
