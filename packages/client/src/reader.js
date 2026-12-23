/**
 * Book content. Every file is checked against the publisher-signed manifest before use, and chapter
 * HTML is shown in a sandboxed frame with scripts disabled, so book content can never run code in
 * the client's origin.
 */
import { checkFileHash, fromUtf8, verifyBundleManifest } from '@pacport/core';
import { api } from './api.js';
import { publisherKeys } from './registry.js';

const manifests = new Map();

export async function loadManifest(book, edition) {
  const key = `${book}/${edition}`;
  if (!manifests.has(key)) {
    manifests.set(key, (async () => {
      const [bytes, sigBytes] = await Promise.all([api.bookFile(book, edition, 'manifest.json'), api.bookFile(book, edition, 'manifest.sig')]);
      const m = await verifyBundleManifest(bytes, JSON.parse(fromUtf8(sigBytes)), await publisherKeys());
      if (m.book_id !== book || m.edition !== edition) throw new Error('hash_mismatch');
      return m;
    })());
    manifests.get(key).catch(() => manifests.delete(key));
  }
  return manifests.get(key);
}

async function verifiedFile(m, path) {
  const f = m.files.find((x) => x.path === path);
  if (!f) throw new Error('missing_file');
  return { bytes: await checkFileHash(await api.bookFile(m.book_id, m.edition, `files/${f.sha256}`), f.sha256), type: f.media_type };
}

function dataUrl(bytes, type) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return `data:${type};base64,${btoa(bin)}`;
}

/** Builds the sandboxed frame's srcdoc from verified files only. */
export async function chapterFrame(m, chapter, title) {
  const entry = m.toc.find((c) => c.chapter === chapter);
  const { bytes } = await verifiedFile(m, entry.path);
  const doc = new DOMParser().parseFromString(fromUtf8(bytes), 'text/html');
  doc.querySelectorAll('script, iframe, object, embed, form, base, meta[http-equiv]').forEach((e) => e.remove());
  const dir = entry.path.includes('/') ? entry.path.slice(0, entry.path.lastIndexOf('/') + 1) : '';
  for (const link of doc.querySelectorAll('link')) {
    const href = link.getAttribute('href');
    if (link.rel === 'stylesheet' && href && !/^[a-z]+:/i.test(href)) {
      const { bytes: css } = await verifiedFile(m, dir + href);
      const style = doc.createElement('style');
      style.textContent = fromUtf8(css).replace(/url\([^)]*\)/g, 'none');
      link.replaceWith(style);
    } else link.remove();
  }
  for (const img of doc.querySelectorAll('img')) {
    const src = img.getAttribute('src');
    img.removeAttribute('srcset');
    if (src && !/^[a-z]+:/i.test(src)) {
      const f = await verifiedFile(m, dir + src);
      img.setAttribute('src', dataUrl(f.bytes, f.type));
    } else img.remove();
  }
  // Links (spec: Chapter display): https links open in a new tab with no referrer and show their host;
  // any other link (relative, mailto:, javascript:, ...) loses its href.
  for (const a of doc.querySelectorAll('a[href]')) {
    let url = null;
    try { url = new URL(a.getAttribute('href') ?? ''); } catch { /* not an absolute URL */ }
    if (!url || url.protocol !== 'https:') { a.removeAttribute('href'); continue; }
    a.setAttribute('href', url.href);
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener noreferrer');
    a.setAttribute('referrerpolicy', 'no-referrer');
    a.setAttribute('title', url.href);
    if (!a.textContent.includes(url.hostname)) a.append(doc.createTextNode(` (${url.hostname})`));
  }
  for (const el of doc.querySelectorAll('*')) for (const at of [...el.attributes]) if (/^on/i.test(at.name)) el.removeAttribute(at.name);
  const frame = document.createElement('iframe');
  // No scripts and no same-origin; popups only so a reader's click on an https link opens a normal tab.
  frame.setAttribute('sandbox', 'allow-popups allow-popups-to-escape-sandbox');
  frame.setAttribute('title', title);
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.className = 'chapter-frame';
  frame.srcdoc = '<!DOCTYPE html>' + doc.documentElement.outerHTML;
  return frame;
}
