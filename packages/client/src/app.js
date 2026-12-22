/**
 * PAC reference course-mode client. Launch links: /book/<book-id>#c=<code>&e=<edition>&ch=<chapter>
 * and /assessment/<vendor-id>/<assessment-id>#c=<code>.
 * The fragment is read and removed before anything else runs. The code, keys and the student's name
 * never leave this browser.
 */
import {
  codeWords, deriveProfile, fromB64u, normalizeCode, openRecord, parseBlocklist, parseWordList, phrase, sealRecord,
  signCanonical, toB64u, verifyRecord, open as openSealed, fromUtf8, checkPlaintext, deriveAssessmentKeys,
} from '@pacport/core';
import { openRegistry } from '@pacport/registry';
import { CONFIG } from './config.js';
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
  return { code: frag.get('c'), book, edition: frag.get('e'), chapter: Number(frag.get('ch')) || null, seat: frag.get('t'),
    assessment: a ? { vendor: a[1], id: a[2] } : null };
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
  const registry = records.some((r) => r.kind === 'assessment') ? await vendorRegistry() : null;
  for (const r of records) {
    try {
      if (r.kind === 'event') {
        const p = openRecord(r, keys.encSecret, keys.signPub);
        if (p.type === 'chapter_complete' && p.book === course.book) completed.add(p.chapter);
      } else if (r.kind === 'check' && verifyRecord(r, operatorKey)) {
        const p = checkPlaintext(JSON.parse(fromUtf8(openSealed(fromB64u(r.ciphertext), keys.encSecret))));
        const prev = checks[p.check_id];
        if (!prev || p.score >= prev.score) checks[p.check_id] = { score: p.score, max_score: p.max_score };
      } else if (r.kind === 'assessment' && registry) {
        const v = registry.validAt(r.vendor_key_id, r.date);
        if (!v.ok || v.entry.type !== 'vendor_key' || v.entry.vendor_id !== r.vendor_id) continue;
        for (const key of Object.keys(assessments).filter((k) => k.startsWith(`${r.vendor_id}/`))) {
          const id = key.slice(r.vendor_id.length + 1);
          const ak = await deriveAssessmentKeys(course.code, r.vendor_id, id);
          let p;
          try { p = openRecord(r, ak.secret, fromB64u(v.entry.public_key)); } catch { continue; } finally { ak.secret.fill(0); }
          if (p.type === 'assessment_result' && p.assessment_id === id) assessments[key] = { ...assessments[key], score: p.score, max_score: p.max_score, seq: r.seq };
        }
      }
    } catch { /* a record that fails its checks is ignored */ }
  }
  course = { ...course, completed: [...completed].sort((a, b) => a - b), checks, assessments };
  await courses.put(course);
  return course;
}

/** The steward-signed registry, as mirrored by the operator; used only to check vendor signatures. */
let registryCache;
async function vendorRegistry() {
  if (!CONFIG.stewardKey) return null;
  registryCache ??= api.registry().then((doc) => openRegistry(doc, fromB64u(CONFIG.stewardKey))).catch(() => { registryCache = undefined; return null; });
  return registryCache;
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
  const checkId = cat.books.find((b) => b.book_id === course.book && b.edition === course.edition)?.chapters.find((c) => c.chapter === n)?.check_id;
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
      checkId && h('button', { onclick: () => check(course, checkId) }, S.takeCheck),
      idx > 0 && h('button', { onclick: () => chapter(course, m.toc[idx - 1].chapter) }, '← Previous'),
      idx < m.toc.length - 1 && h('button', { onclick: () => chapter(course, m.toc[idx + 1].chapter) }, 'Next →')),
    status));
}

// ---- 6. Comprehension check: scored by the operator in memory; only a sealed result is kept
async function check(course, checkId) {
  let c;
  try { c = await api.check(checkId); } catch { return fail(S.offline); }
  const fields = c.items.map((it, i) => {
    const name = `item-${i}`;
    const legend = h('legend', {}, `${i + 1}. ${it.prompt}`);
    if (it.kind === 'choice') return h('fieldset', {}, legend, it.choices.map((ch, j) => h('label', { class: 'opt' }, h('input', { type: 'radio', name, value: String(j), required: true }), ' ', ch)));
    if (it.kind === 'numeric') return h('fieldset', {}, legend, h('input', { type: 'number', name, step: 'any', required: true, 'aria-label': it.prompt }));
    return h('fieldset', {}, legend, h('input', { type: 'text', name, maxlength: String(it.max_length ?? 40), required: true, autocomplete: 'off', 'aria-label': it.prompt }));
  });
  const result = h('div', { role: 'status' });
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const answers = c.items.map((it, i) => {
      const v = fd.get(`item-${i}`);
      return { id: it.id, value: it.kind === 'choice' ? Number(v) : it.kind === 'numeric' ? Number(v) : String(v) };
    });
    const keys = await keysFor(course);
    try {
      const r = await api.submitCheck(checkId, { lookup_id: course.lookupId, answers, signature: signCanonical({ check_id: checkId, lookup_id: course.lookupId, answers }, keys.signSecret) });
      const prev = course.checks[checkId];
      if (!prev || r.score >= prev.score) course = { ...course, checks: { ...course.checks, [checkId]: { score: r.score, max_score: r.max_score } } };
      await courses.put(course);
      result.replaceChildren(h('p', { class: 'score' }, S.checkScore(r.score, r.max_score)),
        h('ul', {}, r.item_results.map((x, i) => h('li', {}, `${i + 1}. ${x.correct ? '✓' : '✗'}`))));
    } catch { result.textContent = S.offline; }
  } }, fields, h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'submit' }, S.submit)));
  mount(header(course), h('main', {}, h('h1', {}, c.title), form, result,
    h('p', {}, h('a', { href: '#', onclick: (e) => { e.preventDefault(); courseView(course); } }, S.back))));
}

// ---- 7. Vendor assessment, transport option A: the vendor's page in a sandboxed frame (opaque
// origin, no cookies or storage). The operator signs an anonymous authorization; the vendor gets the
// per-assessment public key and never the lookup ID. The score comes back only through the feed.
async function assessment(course, vendorId, assessmentId) {
  const key = `${vendorId}/${assessmentId}`;
  let a, auth;
  try {
    a = (await api.catalog()).assessments?.find((x) => x.vendor_id === vendorId && x.assessment_id === assessmentId);
    if (!a) return fail(S.assessmentUnavailable);
    const keys = await keysFor(course);
    const ak = await deriveAssessmentKeys(course.code, vendorId, assessmentId);
    const body = { lookup_id: course.lookupId, vendor_id: vendorId, assessment_id: assessmentId, assess_pub: toB64u(ak.pub) };
    ak.secret.fill(0);
    auth = await api.authorize({ ...body, signature: signCanonical({ action: 'authorize', ...body }, keys.signSecret) });
  } catch { return fail(S.offline); }
  course = { ...course, assessments: { ...course.assessments, [key]: { title: a.title, ...(course.assessments?.[key] ?? {}) } } };
  await courses.put(course);
  const status = h('p', { role: 'status', class: 'status' });
  const frame = h('iframe', { src: auth.frame_url, sandbox: 'allow-scripts allow-forms', referrerpolicy: 'no-referrer', title: a.title, class: 'vendor-frame' });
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
      course = { ...course, assessments: { ...course.assessments, [key]: { ...course.assessments[key], submitted: today() } } };
      await courses.put(course);
      status.textContent = S.submitted;
    }
  };
  addEventListener('message', onMessage);
  mount(header(course), h('main', { class: 'reader' },
    h('nav', { class: 'crumbs' }, h('a', { href: '#', onclick: (e) => { e.preventDefault(); removeEventListener('message', onMessage); courseView(course); } }, `← ${S.back}`)),
    h('h1', {}, a.title),
    h('p', { class: 'muted' }, S.byVendor(a.vendor_name)),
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
