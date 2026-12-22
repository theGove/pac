/**
 * Release bundles (spec: Content publishers). A bundle directory holds files/<sha256> for every
 * file, manifest.json (canonical JSON) and, once signed, manifest.sig.
 *
 * Source layout: <src>/book.json { title, license, attribution, free_url?, chapters: [{ chapter, title, path }] }
 * plus the chapter HTML files and assets it references.
 */
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative, extname, sep } from 'node:path';
import {
  canonicalJson, checkFileHash, checkManifest, keyId, publicKeyFor, sha256, signBytes, toHex, utf8, verifyBundleManifest,
} from '@pacport/core';

const TYPES = { '.html': 'text/html', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.gif': 'image/gif' };

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

/** Basic accessibility checks that must pass before a release is signed. */
export function accessibilityProblems(path, html) {
  const problems = [];
  for (const m of html.matchAll(/<img\b[^>]*>/gi)) if (!/\balt\s*=\s*"[^"]*"/i.test(m[0])) problems.push(`${path}: <img> without alt text`);
  if (!/<h1\b/i.test(html)) problems.push(`${path}: no <h1> heading`);
  if (/<script\b/i.test(html)) problems.push(`${path}: chapters may not contain scripts`);
  return problems;
}

/**
 * @param {string} srcDir
 * @param {string} outDir
 * @param {{ publisherId: string, bookId: string, edition: string, published?: string, attribution?: string, freeUrl?: string }} o
 */
export async function build(srcDir, outDir, o) {
  const book = JSON.parse(readFileSync(join(srcDir, 'book.json'), 'utf8'));
  const attribution = o.attribution ?? book.attribution;
  const freeUrl = o.freeUrl ?? book.free_url;
  if (!attribution) throw new Error('attribution is required (book.json or --attribution)');
  if (freeUrl !== undefined && !/^https:\/\//.test(freeUrl)) throw new Error('free_url must be an https address');
  mkdirSync(join(outDir, 'files'), { recursive: true });
  const files = [];
  const problems = [];
  for (const p of walk(srcDir)) {
    const rel = relative(srcDir, p).split(sep).join('/');
    if (rel === 'book.json') continue;
    const bytes = readFileSync(p);
    if (extname(p) === '.html') problems.push(...accessibilityProblems(rel, bytes.toString('utf8')));
    const hash = toHex(await sha256(bytes));
    writeFileSync(join(outDir, 'files', hash), bytes);
    files.push({ path: rel, sha256: hash, size: bytes.length, media_type: TYPES[extname(p).toLowerCase()] ?? 'application/octet-stream' });
  }
  if (problems.length) throw new Error(`accessibility check failed:\n  ${problems.join('\n  ')}`);
  for (const ch of book.chapters) if (!files.some((f) => f.path === ch.path)) throw new Error(`toc names a missing file: ${ch.path}`);
  const manifest = checkManifest({
    format: 'pac-bundle/1',
    publisher_id: o.publisherId,
    book_id: o.bookId,
    edition: o.edition,
    title: book.title,
    published: o.published ?? new Date().toISOString().slice(0, 10),
    license: book.license,
    attribution,
    ...(freeUrl ? { free_url: freeUrl } : {}),
    files,
    toc: book.chapters.map((c) => ({ chapter: c.chapter, title: c.title, path: c.path })),
  });
  writeFileSync(join(outDir, 'manifest.json'), canonicalJson(manifest));
  return manifest;
}

/** @param {string} bundleDir @param {Uint8Array} secret Ed25519 seed */
export async function sign(bundleDir, secret) {
  const bytes = readFileSync(join(bundleDir, 'manifest.json'));
  const sig = { key_id: await keyId(publicKeyFor(secret)), signature: signBytes(new Uint8Array(bytes), secret) };
  writeFileSync(join(bundleDir, 'manifest.sig'), canonicalJson(sig));
  return sig;
}

/** Verifies the signature and every file hash. @param {Uint8Array[]} publisherKeys */
export async function verify(bundleDir, publisherKeys) {
  const bytes = new Uint8Array(readFileSync(join(bundleDir, 'manifest.json')));
  const sig = JSON.parse(readFileSync(join(bundleDir, 'manifest.sig'), 'utf8'));
  const manifest = await verifyBundleManifest(bytes, sig, publisherKeys);
  for (const f of manifest.files) await checkFileHash(new Uint8Array(readFileSync(join(bundleDir, 'files', f.sha256))), f.sha256);
  return manifest;
}

/** Chapters added, changed or removed between two editions (what the connector's edition prompt shows). */
export function diff(oldManifest, newManifest) {
  const hashOf = (m, path) => m.files.find((f) => f.path === path)?.sha256;
  const oldCh = new Map(oldManifest.toc.map((c) => [c.chapter, c]));
  const newCh = new Map(newManifest.toc.map((c) => [c.chapter, c]));
  const out = { added: [], removed: [], changed: [] };
  for (const [n, c] of newCh) {
    const o = oldCh.get(n);
    if (!o) out.added.push(c);
    else if (hashOf(oldManifest, o.path) !== hashOf(newManifest, c.path) || o.title !== c.title) out.changed.push(c);
  }
  for (const [n, c] of oldCh) if (!newCh.has(n)) out.removed.push(c);
  return out;
}

export { existsSync };
