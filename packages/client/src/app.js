/**
 * PAC reference course-mode client. Launch links: /book/<book-id>#c=<code>&e=<edition>&ch=<chapter>
 * and /assessment/<vendor-id>/<assessment-id>#c=<code>, with s=<scorer-id> when the university runs its own scorer.
 * The fragment is read and removed before anything else runs. The code, keys and the student's name
 * never leave this browser.
 */
import {
  codeWords, deriveProfile, fromB64u, normalizeCode, openRecord, parseBlocklist, parseWordList, phrase, sealRecord,
  signCanonical, toB64u, verifyRecord, open as openSealed, fromUtf8, checkPlaintext, deriveAssessmentKeys, decodeAuthorization,
} from '@pacport/core';
import { registry as vendorRegistry } from './registry.js';
import adjectives from '../../../spec/wordlists/v1/adjectives.txt';
import nouns1 from '../../../spec/wordlists/v1/nouns1.txt';
import nouns2 from '../../../spec/wordlists/v1/nouns2.txt';
import blocklist from '../../../spec/wordlists/v1/blocklist.txt';
import { api } from './api.js';
import { h, mount } from './dom.js';
import { chapterFrame, loadManifest } from './reader.js';
import { courses, deviceMode, displayName, forgetEverything } from './storage.js';
import { S } from './strings.js';

const LISTS = { version: 'v1', adjectives: parseWordList(adjectives), nouns1: parseWordList(nouns1), nouns2: parseWordList(nouns2), blocklist: parseBlocklist(blocklist) };
const today = () => new Date().toISOString().slice(0, 10);

// ---- 1. Take the code out of the address bar before anything else.
const launch = (() => {
  const frag = new URLSearchParams(location.hash.slice(1));
  const book = location.pathname.match(/^\/book\/([a-z0-9-]+)/)?.[1];
  const a = location.pathname.match(/^\/assessment\/([a-z0-9][a-z0-9._-]*)\/([a-z0-9][a-z0-9._-]*)$/);
  if (location.hash) history.replaceState(null, '', location.pathname);
  if (!frag.get('c')) return null;
  const s = frag.get('s');
  return { code: frag.get('c'), book, edition: frag.get('e'), chapter: Number(frag.get('ch')) || null, seat: frag.get('t'),
    scorer: s && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(s) ? s : null, assessment: a ? { vendor: a[1], id: a[2] } : null };
})();

const keysCache = new Map();
async function keysFor(course) {
  if (!keysCache.has(course.lookupId)) keysCache.set(course.lookupId, await deriveProfile(course.code));
  return keysCache.get(course.lookupId);
}

function header(course) {
  return h('header', { class: 'bar' },
    h('a', { href: '/', class: 'brand' }, S.product),
    course && h('span', { class: 'words', title: 'Your code words' }, course.phrase),
    h('a', { href: '#', onclick: (e) => { e.preventDefault(); settings(course); } }, S.settings));
}

function fail(message) {
  mount(header(), h('main', {}, h('h1', {}, S.error), h('p', {}, message), h('p', {}, h('a', { href: '/' }, S.back))));
}

// ---- 2. First visit
async function start() {
  if (!launch) return home();
  let code;
  try { code = normalizeCode(launch.code); } catch { return fail(S.badCode); }
  if (!launch.assessment && (!launch.book || !launch.edition)) return fail(S.badCode);
  if (!deviceMode.get()) await askDevice();
  const keys = await deriveProfile(code);
  const existing = await courses.get(keys.lookupId);
  const cw = await codeWords(code, LISTS);
  let course = existing ?? {
    lookupId: keys.lookupId, code, book: launch.book ?? null, edition: launch.edition ?? null, phrase: phrase(cw.words),
    listVersion: cw.listVersion, label: '', added: today(), completed: [], checks: {}, assessments: {},
  };
  if (!existing) {
    if (!(await confirmWords(course.phrase))) return;
    if (!displayName.get()) await askName();
    try {
      await api.register({ lookup_id: keys.lookupId, sign_pub: toB64u(keys.signPub), enc_pub: toB64u(keys.encPub) });
    } catch { return fail(S.offline); }
    await courses.put(course);
  }
  keysCache.set(keys.lookupId, keys);
  if (existing && !existing.book && launch.book) {
    course = { ...existing, book: launch.book, edition: launch.edition };
    await courses.put(course);
  }
  // The university's own scorer, if it has one: kept with the course, and named again at every launch.
  if ((course.scorer ?? null) !== launch.scorer) {
    course = { ...course, scorer: launch.scorer };
    await courses.put(course);
  }
  if (launch.assessment) return assessment(course, launch.assessment.vendor, launch.assessment.id);
  if (launch.chapter) return chapter(course, launch.chapter);
  return courseView(course);
}

const choice = (title, body, buttons) => new Promise((resolve) => {
  mount(header(), h('main', {}, h('h1', {}, title), body && (body instanceof Node ? body : h('p', {}, body)),
    h('div', { class: 'actions' }, buttons.map(([label, value, cls]) => h('button', { class: cls ?? '', onclick: () => resolve(value) }, label)))));
});

async function askDevice() {
  const own = await choice(S.deviceQ, S.welcomeBody, [[S.deviceOwn, true, 'primary'], [S.deviceShared, false]]);
  deviceMode.set(own ? 'own' : 'shared');
}

async function confirmWords(p) {
  const body = h('div', {}, h('p', {}, S.wordsBody), h('p', { class: 'big-words' }, p));
  const ok = await choice(S.wordsTitle, body, [[S.wordsYes, true, 'primary'], [S.wordsNo, false]]);
  if (!ok) fail(S.wordsMismatch);
  return ok;
}

function askName() {
  return new Promise((resolve) => {
    const input = h('input', { id: 'name', autocomplete: 'off', maxlength: '60' });
    mount(header(), h('main', {}, h('h1', {}, S.nameTitle), h('p', {}, S.nameBody),
      h('form', { onsubmit: (e) => { e.preventDefault(); displayName.set(input.value.trim()); resolve(); } },
        h('label', { for: 'name' }, S.nameLabel), input,
        h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'submit' }, S.save), h('button', { type: 'button', onclick: () => resolve() }, S.skip)))));
  });
}

// ---- 3. Home: the course switcher
async function home() {
  const list = await courses.all();
  mount(header(), h('main', {},
    h('h1', {}, S.hello(displayName.get())),
    list.length ? [h('h2', {}, S.yourCourses), h('ul', { class: 'courses' }, list.map((c) =>
      h('li', {}, h('a', { href: '#', onclick: (e) => { e.preventDefault(); courseView(c); } }, c.label || (c.book ? `${c.book} ${c.edition}` : S.course)), ' ', h('span', { class: 'words' }, c.phrase))))]
      : h('p', {}, S.noCourse)));
}

// ---- 4. Course view, with progress rebuilt from this profile's own encrypted records
async function syncProgress(course) {
  const keys = await keysFor(course);
  let operatorKey;
  try { operatorKey = fromB64u((await api.operator()).auth_key.public_key); } catch { return course; }
  const records = (await api.prefix(course.lookupId.slice(0, 3))).filter((r) => r.lookup_id === course.lookupId);
  const completed = new Set(course.completed);
  const checks = { ...course.checks };
  const assessments = structuredClone(course.assessments ?? {});
  const registry = records.some((r) => r.kind === 'assessment' || r.scorer_key_id) ? await vendorRegistry() : null;
  /** The key that signed a vendor or scorer result, if the registry lists it for that record. */
  const signerKey = (r) => {
    const v = registry?.validAt(r.scorer_key_id ?? r.vendor_key_id ?? '', r.date);
    if (!v?.ok) return null;
    if (r.scorer_key_id ? v.entry.type !== 'scorer' : v.entry.type !== 'vendor_key' || v.entry.vendor_id !== r.vendor_id) return null;
    return fromB64u(v.entry.public_key);
  };
  // Checks run by a scorer are sealed to per-check keys: try those of this book's chapters.
  let bookChecks = [];
  if (course.book && records.some((r) => r.kind === 'check' && r.scorer_key_id)) {
    try {
      const entry = (await api.catalog()).books.find((b) => b.book_id === course.book && b.edition === course.edition);
      bookChecks = (entry?.chapters ?? []).filter((c) => c.check_id && c.check_vendor_id);
    } catch { /* offline: show what this device knows */ }
  }
  for (const r of records) {
    try {
      if (r.kind === 'event') {
        const p = openRecord(r, keys.encSecret, keys.signPub);
        if (p.type === 'chapter_complete' && p.book === course.book) completed.add(p.chapter);
      } else if (r.kind === 'check' && r.scorer_key_id) {
        const pub = signerKey(r);
        if (!pub) continue;
        for (const c of bookChecks.filter((x) => x.check_vendor_id === r.vendor_id)) {
          const ck = await deriveAssessmentKeys(course.code, r.vendor_id, c.check_id);
          let p;
          try { p = openRecord(r, ck.secret, pub); } catch { continue; } finally { ck.secret.fill(0); }
          if (p.type !== 'check_result' || p.check_id !== c.check_id) continue;
          const prev = checks[p.check_id];
          if (!prev || p.score >= prev.score) checks[p.check_id] = { score: p.score, max_score: p.max_score };
        }
      } else if (r.kind === 'check' && verifyRecord(r, operatorKey)) {
        // A check the operator scored itself, from before scorers.
        const p = checkPlaintext(JSON.parse(fromUtf8(openSealed(fromB64u(r.ciphertext), keys.encSecret))));
        const prev = checks[p.check_id];
        if (!prev || p.score >= prev.score) checks[p.check_id] = { score: p.score, max_score: p.max_score };
      } else if (r.kind === 'assessment' && registry) {
        const pub = signerKey(r);
        if (!pub) continue;
        for (const key of Object.keys(assessments).filter((k) => k.startsWith(`${r.vendor_id}/`))) {
          const id = key.slice(r.vendor_id.length + 1);
          const ak = await deriveAssessmentKeys(course.code, r.vendor_id, id);
          let p;
          try { p = openRecord(r, ak.secret, pub); } catch { continue; } finally { ak.secret.fill(0); }
          if (p.type === 'assessment_result' && p.assessment_id === id) assessments[key] = { ...assessments[key], score: p.score, max_score: p.max_score, seq: r.seq };
        }
      }
    } catch { /* a record that fails its checks is ignored */ }
  }
  course = { ...course, completed: [...completed].sort((a, b) => a - b), checks, assessments };
  await courses.put(course);
  return course;
}

function assessmentList(course) {
  const list = Object.entries(course.assessments ?? {});
  if (!list.length) return null;
  return [h('h2', {}, S.assessments), h('ul', { class: 'chapters' }, list.map(([key, a]) => {
    const [vendor, id] = [key.slice(0, key.indexOf('/')), key.slice(key.indexOf('/') + 1)];
    return h('li', {}, a.title,
      a.score != null ? h('span', { class: 'score' }, ` · ${S.checkScore(a.score, a.max_score)}`)
        : a.submitted ? h('span', { class: 'muted' }, ` · ${S.submittedShort}`)
        : h('button', { class: 'link', onclick: () => assessment(course, vendor, id) }, ` ${S.start}`));
  }))];
}

async function courseView(course) {
  mount(header(course), h('main', {}, h('p', {}, '…')));
  if (!course.book) {
    try { course = await syncProgress(course); } catch { /* show what this device knows */ }
    return mount(header(course), h('main', {}, h('h1', {}, course.label || S.course), h('p', { class: 'muted' }, S.hello(displayName.get())), assessmentList(course)));
  }
  let m, cat;
  try {
    [m, cat] = await Promise.all([loadManifest(course.book, course.edition), api.catalog()]);
    course = await syncProgress(course);
  } catch (e) { return fail(e.message === 'hash_mismatch' || e.code ? S.tampered : S.offline); }
  const entry = cat.books.find((b) => b.book_id === course.book && b.edition === course.edition);
  mount(header(course), h('main', {},
    h('h1', {}, m.title ?? m.book_id),
    h('p', { class: 'muted' }, S.hello(displayName.get())),
    h('p', { class: 'attribution' }, m.attribution, m.free_url ? [' ', h('a', { href: m.free_url, target: '_blank', rel: 'noreferrer noopener' }, S.freeVersion)] : null),
    h('h2', {}, S.chapters),
    h('ol', { class: 'chapters' }, m.toc.map((c) => {
      const checkId = entry?.chapters.find((x) => x.chapter === c.chapter)?.check_id;
      const score = checkId && course.checks[checkId];
      return h('li', {},
        h('a', { href: '#', onclick: (e) => { e.preventDefault(); chapter(course, c.chapter); } }, c.title),
        course.completed.includes(c.chapter) && h('span', { class: 'done' }, ` ✓ ${S.done}`),
        score && h('span', { class: 'score' }, ` · ${S.checkScore(score.score, score.max_score)}`));
    })),
    assessmentList(course)));
}

// ---- 5. Reader
async function chapter(course, n) {
  let m, cat, frame;
  try {
    [m, cat] = await Promise.all([loadManifest(course.book, course.edition), api.catalog()]);
    const t = m.toc.find((c) => c.chapter === n) ?? m.toc[0];
    n = t.chapter;
    frame = await chapterFrame(m, n, t.title);
  } catch (e) { return fail(e.message === 'hash_mismatch' || e.code ? S.tampered : S.offline); }
  const chk = cat.books.find((b) => b.book_id === course.book && b.edition === course.edition)?.chapters.find((c) => c.chapter === n);
  const checkId = chk?.check_id && chk.check_vendor_id ? chk.check_id : null;
  const status = h('p', { role: 'status', class: 'status' });
  const markBtn = h('button', { class: 'primary', onclick: async () => {
    markBtn.disabled = true;
    try {
      const keys = await keysFor(course);
      await api.event(course.lookupId, sealRecord({ v: 1, type: 'chapter_complete', book: course.book, chapter: n, date: today() }, keys.encPub, keys.signSecret));
      course = { ...course, completed: [...new Set([...course.completed, n])] };
      await courses.put(course);
      status.textContent = S.markedDone;
    } catch { status.textContent = S.offline; markBtn.disabled = false; }
  } }, S.markDone);
  if (course.completed.includes(n)) { markBtn.disabled = true; status.textContent = S.markedDone; }
  const idx = m.toc.findIndex((c) => c.chapter === n);
  mount(header(course), h('main', { class: 'reader' },
    h('nav', { class: 'crumbs' }, h('a', { href: '#', onclick: (e) => { e.preventDefault(); courseView(course); } }, `← ${m.title ?? m.book_id}`),
      h('span', { class: 'attribution' }, ' · ', m.attribution, m.free_url ? [' · ', h('a', { href: m.free_url, target: '_blank', rel: 'noreferrer noopener' }, S.freeVersion)] : null)),
    h('h1', { class: 'visually-hidden' }, m.toc[idx].title),
    frame,
    h('div', { class: 'actions' }, markBtn,
      checkId && h('button', { onclick: () => check(course, n, chk.check_vendor_id, checkId) }, S.takeCheck),
      idx > 0 && h('button', { onclick: () => chapter(course, m.toc[idx - 1].chapter) }, '← Previous'),
      idx < m.toc.length - 1 && h('button', { onclick: () => chapter(course, m.toc[idx + 1].chapter) }, 'Next →')),
    status));
}

// ---- 6. Comprehension check: a scoring package, run by a scorer in a sandboxed frame like a vendor
// assessment (P8: the operator never sees the answers or the score). The frame shows the score at
// once; it reaches the university only through the feed.
async function check(course, n, vendorId, checkId) {
  let m;
  try { m = await loadManifest(course.book, course.edition); } catch { return fail(S.offline); }
  const t = m.toc.find((c) => c.chapter === n);
  await scoredFrame(course, { vendorId, assessmentId: checkId, title: t ? S.checkFor(t.title) : S.takeCheck, back: () => chapter(course, n), backLabel: S.backToChapter,
    onSubmitted: async (score) => {
      if (!score) return;
      const prev = course.checks[checkId];
      if (!prev || score.score >= prev.score) course = { ...course, checks: { ...course.checks, [checkId]: score } };
      await courses.put(course);
    } });
}

// ---- 7. Vendor assessment, transport option A: the vendor's (or scorer's) page in a sandboxed frame
// (opaque origin, no cookies or storage). The operator signs an anonymous authorization; the frame gets
// the per-assessment public key and never the lookup ID. The score reaches the school only through the feed.
async function assessment(course, vendorId, assessmentId) {
  const key = `${vendorId}/${assessmentId}`;
  let a;
  try {
    a = (await api.catalog()).assessments?.find((x) => x.vendor_id === vendorId && x.assessment_id === assessmentId);
  } catch { return fail(S.offline); }
  if (!a) return fail(S.assessmentUnavailable);
  course = { ...course, assessments: { ...course.assessments, [key]: { title: a.title, ...(course.assessments?.[key] ?? {}) } } };
  await courses.put(course);
  await scoredFrame(course, { vendorId, assessmentId, title: a.title, byline: S.byVendor(a.vendor_name), back: () => courseView(course),
    onSubmitted: async () => {
      course = { ...course, assessments: { ...course.assessments, [key]: { ...course.assessments[key], submitted: today() } } };
      await courses.put(course);
    } });
}

/**
 * The frame for an authorization: the university's own scorer when the course names one and the registry
 * lets it run this package (spec: University-hosted scorers), otherwise the one the operator returned. The
 * operator never learns which.
 */
async function frameUrl(course, auth) {
  if (!course.scorer) return auth.frame_url;
  try {
    const pkg = decodeAuthorization(auth.authorization).claims?.package;
    const reg = pkg && await vendorRegistry();
    const date = today();
    const entry = reg?.packageEntry(pkg, date);
    const scorer = entry?.scorers?.includes(course.scorer) && reg.scorer(course.scorer, date);
    if (scorer?.kind === 'university') return `${new URL(scorer.origin).origin}/pac/v1/frame`;
  } catch { /* fall back to the operator's frame */ }
  return auth.frame_url;
}

/** Gets an authorization and shows the frame it names, handing the authorization over by postMessage. */
async function scoredFrame(course, o) {
  let auth;
  try {
    const keys = await keysFor(course);
    const ak = await deriveAssessmentKeys(course.code, o.vendorId, o.assessmentId);
    const body = { lookup_id: course.lookupId, vendor_id: o.vendorId, assessment_id: o.assessmentId, assess_pub: toB64u(ak.pub) };
    ak.secret.fill(0);
    auth = await api.authorize({ ...body, signature: signCanonical({ action: 'authorize', ...body }, keys.signSecret) });
  } catch (e) { return fail(e.status === 404 ? S.assessmentUnavailable : S.offline); }
  const status = h('p', { role: 'status', class: 'status' });
  const frame = h('iframe', { src: await frameUrl(course, auth), sandbox: 'allow-scripts allow-forms', referrerpolicy: 'no-referrer', title: o.title, class: 'vendor-frame' });
  let sent = false;
  const onMessage = async (ev) => {
    if (!frame.isConnected) return removeEventListener('message', onMessage);
    if (ev.source !== frame.contentWindow || typeof ev.data?.type !== 'string') return;
    if (ev.data.type === 'pac-frame-ready' && !sent) {
      sent = true;
      // The frame's origin is opaque because of the sandbox, so no named target origin can match it.
      // The message goes only to the frame this page created, after it said it was ready.
      frame.contentWindow.postMessage({ type: 'pac-authorization', authorization: auth.authorization }, '*');
    } else if (ev.data.type === 'pac-assessment-submitted') {
      // A scorer's frame also passes the score, for this device to show; the school gets it from the feed.
      const { score, max_score } = ev.data;
      const shown = Number.isFinite(score) && Number.isFinite(max_score) && score >= 0 && score <= max_score ? { score, max_score } : null;
      await o.onSubmitted(shown);
      status.textContent = shown ? S.scored : S.submitted;
    }
  };
  addEventListener('message', onMessage);
  mount(header(course), h('main', { class: 'reader' },
    h('nav', { class: 'crumbs' }, h('a', { href: '#', onclick: (e) => { e.preventDefault(); removeEventListener('message', onMessage); o.back(); } }, `← ${o.backLabel ?? S.back}`)),
    h('h1', {}, o.title),
    o.byline && h('p', { class: 'muted' }, o.byline),
    frame, status));
}

// ---- 8. Settings and "Not you?"
async function settings(course) {
  const name = h('input', { id: 'nm', value: displayName.get(), maxlength: '60', autocomplete: 'off' });
  const label = course && h('input', { id: 'lb', value: course.label ?? '', maxlength: '60', autocomplete: 'off' });
  mount(header(course), h('main', {}, h('h1', {}, S.settings),
    h('form', { onsubmit: async (e) => {
      e.preventDefault();
      displayName.set(name.value.trim());
      if (course) await courses.put({ ...course, label: label.value.trim() });
      course ? courseView({ ...course, label: label.value.trim() }) : home();
    } },
      h('label', { for: 'nm' }, S.nameLabel), name,
      course && [h('label', { for: 'lb' }, S.labelLabel), label],
      h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'submit' }, S.save))),
    h('p', { class: 'muted' }, deviceMode.get() === 'shared' ? S.deviceSharedNote : ''),
    h('div', { class: 'actions danger' },
      course && h('button', { onclick: async () => { await courses.remove(course.lookupId); home(); } }, S.removeCourse),
      h('button', { onclick: async () => { await forgetEverything(); location.replace('/'); } }, S.notYou))));
}

// Shared devices: forget after 30 idle minutes.
if (deviceMode.get() === 'shared') {
  let t;
  const reset = () => { clearTimeout(t); t = setTimeout(async () => { await forgetEverything(); location.replace('/'); }, 30 * 60_000); };
  ['click', 'keydown'].forEach((ev) => addEventListener(ev, reset));
  reset();
}

start().catch((e) => { console.error('pac:', e?.code ?? e?.name ?? 'error', e?.code ? '' : String(e?.message ?? '').slice(0, 120)); fail(S.offline); });
