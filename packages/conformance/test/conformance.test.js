import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as core from '@pacport/core';
import { countersign, makeEntry, openRegistry, signList } from '@pacport/registry';
import { createOperator } from '../../dev-operator/src/app.js';
import { openStore } from '../../dev-operator/src/store.js';
import { build as buildBundle } from '../../publisher/src/index.js';
import { createVendor } from '@pacport/vendor-sdk';
import { createVendorApp } from '../../dev-vendor/src/app.js';
import { generateKeyPair, exportJWK } from 'jose';
import { DatabaseSync } from 'node:sqlite';
import { loadWordLists } from '@pacport/core/wordlists';
import { createConnector } from '../../connector/src/app.js';
import { importCodeKey } from '../../connector/src/codes.js';
import { checkClient, checkConnector, checkOperator, checkScorer, checkVendor, validate } from '../src/index.js';
import { createScorer } from '@pacport/scorer';
import { createScorerApp } from '@pacport/scorer/app';
import { makePackage, openPackage } from '@pacport/scorer/package';
import { splitAnswerKey, STOCK_MODULE } from '@pacport/scorer/stock';

const vec = (n) => JSON.parse(readFileSync(new URL(`../../../spec/vectors/v1/${n}`, import.meta.url), 'utf8'));

describe('JSON Schemas', () => {
  it('accept every plaintext in the test vectors', () => {
    for (const v of vec('records.json').vectors) expect(validate('record-plaintext', v.plaintext)).toEqual([]);
    for (const v of vec('vendor_results.json').vectors) expect(validate('record-plaintext', v.plaintext)).toEqual([]);
  });
  it('reject unknown types, missing fields and extra fields', () => {
    expect(validate('record-plaintext', { v: 1, type: 'page_view', date: '2026-01-01' })).not.toEqual([]);
    expect(validate('record-plaintext', { v: 1, type: 'chapter_complete', book: 'b', date: '2026-01-01' })).not.toEqual([]);
    expect(validate('record-plaintext', { v: 1, type: 'chapter_complete', book: 'b', chapter: 1, date: '2026-01-01', name: 'x' })).not.toEqual([]);
  });
  it('accept a bundle manifest made by the publisher tools and a registry list', async () => {
    const out = join(mkdtempSync(join(tmpdir(), 'pac-schema-')), 'b');
    await buildBundle(new URL('../../../examples/books/pond-life', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'), out, { publisherId: 'p', bookId: 'pond-life', edition: '1.0', published: '2026-12-22' });
    expect(validate('bundle-manifest', JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8')))).toEqual([]);
    const s = core.newSigningKey(), v = core.newSigningKey();
    const doc = await signList([
      countersign(await makeEntry('vendor_key', v.secret, { vendor_id: 'v', name: 'V', origin: 'https://v.test' }, '2026-01-01'), s.secret),
      countersign(await makeEntry('revocation', s.secret, { revoked_key_id: await core.keyId(v.pub), revoked_from: '2026-06-01', reason: 'test' }, '2026-06-01'), s.secret),
    ], s.secret, '2026-12-22');
    expect(validate('registry-list', doc)).toEqual([]);
  });
});

describe('operator conformance (dev operator)', () => {
  it('passes every check', async () => {
    const OPS = 'https://operator.test';
    const steward = core.newSigningKey(), opKey = core.newSigningKey(), vendorKey = core.newSigningKey();
    const doc = await signList([
      countersign(await makeEntry('operator', opKey.secret, { operator_id: 'dev-operator', name: 'Dev', course_mode_origin: 'https://client.test', feed_endpoint: OPS }, '2026-01-01'), steward.secret),
      countersign(await makeEntry('vendor_key', vendorKey.secret, { vendor_id: 'sample-vendor', name: 'Sample', origin: 'https://vendor.test' }, '2026-01-01'), steward.secret),
    ], steward.secret, '2026-12-22');
    const view = await openRegistry(doc, steward.pub);
    const operator = await createOperator({ db: openStore(':memory:'), operatorId: 'dev-operator', publicUrl: OPS, courseModeOrigin: 'https://client.test',
      authSecret: opKey.secret, bundlesDir: '/nonexistent', checks: {},
      assessments: [{ vendor_id: 'sample-vendor', assessment_id: 'quiz-1', title: 'Quiz' }], registry: async () => view, registryDoc: () => doc });
    const results = await checkOperator(OPS, { fetch: (u, init) => operator(new Request(u, init)) });
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(results.length).toBeGreaterThan(25);
  });
});

describe('vendor conformance (sample vendor through the dev operator)', () => {
  it('passes every check', async () => {
    const OPS = 'https://operator.test', VENDOR = 'https://vendor.test';
    const steward = core.newSigningKey(), opKey = core.newSigningKey(), vendorKey = core.newSigningKey();
    const doc = await signList([
      countersign(await makeEntry('operator', opKey.secret, { operator_id: 'dev-operator', name: 'Dev', course_mode_origin: 'https://client.test', feed_endpoint: OPS }, '2026-01-01'), steward.secret),
      countersign(await makeEntry('vendor_key', vendorKey.secret, { vendor_id: 'pacport-sample-vendor', name: 'Sample', origin: VENDOR }, '2026-01-01'), steward.secret),
    ], steward.secret, '2026-12-22');
    const view = await openRegistry(doc, steward.pub);
    const apps = {};
    const route = (u, init) => apps[new URL(u).origin](new Request(u, init));
    apps[OPS] = await createOperator({ db: openStore(':memory:'), operatorId: 'dev-operator', publicUrl: OPS, courseModeOrigin: 'https://client.test',
      authSecret: opKey.secret, bundlesDir: '/nonexistent', checks: {},
      assessments: [{ vendor_id: 'pacport-sample-vendor', assessment_id: 'pond-quiz-1', title: 'Quiz' }], registry: async () => view, registryDoc: () => doc });
    const st = (f) => ({ body: readFileSync(new URL(`../../dev-vendor/static/${f}`, import.meta.url), 'utf8'), type: 'text/plain' });
    const vendor = await createVendor({ vendorId: 'pacport-sample-vendor', secret: vendorKey.secret, registry: async () => view, fetch: route });
    apps[VENDOR] = createVendorApp({ vendor, assessments: JSON.parse(readFileSync(new URL('../../dev-vendor/data/assessments.json', import.meta.url), 'utf8')),
      staticFiles: { 'frame.html': st('frame.html'), 'frame.js': st('frame.js'), 'frame.css': st('frame.css') } });
    const results = await checkVendor(OPS, { fetch: route, stewardKey: steward.pub, waitMs: 0 });
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(results.length).toBeGreaterThan(15);

    // A vendor that lets any page frame it fails.
    const good = apps[VENDOR];
    apps[VENDOR] = async (req) => {
      const r = await good(req);
      const h = new Headers(r.headers);
      if (h.has('content-security-policy')) h.set('content-security-policy', h.get('content-security-policy').replace(/frame-ancestors[^;]*/, 'frame-ancestors *'));
      return new Response(r.body, { status: r.status, headers: h });
    };
    const bad = await checkVendor(OPS, { fetch: route, stewardKey: steward.pub, waitMs: 0 });
    expect(bad.filter((r) => !r.ok).map((r) => r.id)).toEqual(['vendor.frame_ancestors']);
  });
});

describe('scorer conformance (the PacPort scorer through the dev operator)', () => {
  it('passes every check, on an operator\'s own comprehension check', async () => {
    const OPS = 'https://operator.test', SCORER = 'https://scorer.test';
    const steward = core.newSigningKey(), opKey = core.newSigningKey(), checksKey = core.newSigningKey(), scorerKey = core.newSigningKey();
    const src = JSON.parse(readFileSync(new URL('../../../examples/scoring/pond-life-1.0-ch1.json', import.meta.url), 'utf8'));
    const { items, key } = splitAnswerKey(src.items);
    const built = await makePackage({ manifest: src.manifest, items, data: core.utf8(core.canonicalJson(key)), module: new Uint8Array(STOCK_MODULE()), secret: checksKey.secret });
    expect(validate('scoring-manifest', JSON.parse(new TextDecoder().decode(built.files['manifest.json'])))).toEqual([]);
    const entries = [
      await makeEntry('operator', opKey.secret, { operator_id: 'dev-operator', name: 'Dev', course_mode_origin: 'https://client.test', feed_endpoint: OPS }, '2026-01-01'),
      await makeEntry('vendor_key', checksKey.secret, { vendor_id: 'pacport-dev-checks', name: 'Checks', origin: 'https://checks.test', operator_id: 'dev-operator' }, '2026-01-01'),
      await makeEntry('scorer', scorerKey.secret, { scorer_id: 's', name: 'Scorer', origin: SCORER, kind: 'central' }, '2026-01-01'),
      await makeEntry('scoring_package', checksKey.secret, { vendor_id: 'pacport-dev-checks', assessment_id: 'pond-life-1.0-ch1', package: built.id, scorers: ['s'], services: [] }, '2026-01-01'),
    ].map((e) => countersign(e, steward.secret));
    const doc = await signList(entries, steward.secret, '2026-12-23');
    expect(validate('registry-list', doc)).toEqual([]);
    const view = await openRegistry(doc, steward.pub);
    const bundles = mkdtempSync(join(tmpdir(), 'pac-sc-'));
    await buildBundle(new URL('../../../examples/books/pond-life', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'), join(bundles, 'pond-life', '1.0'), { publisherId: 'p', bookId: 'pond-life', edition: '1.0', published: '2026-12-22' });
    const apps = {};
    const route = (u, init) => apps[new URL(u).origin](new Request(u, init));
    apps[OPS] = await createOperator({ db: openStore(':memory:'), operatorId: 'dev-operator', publicUrl: OPS, courseModeOrigin: 'https://client.test',
      authSecret: opKey.secret, bundlesDir: bundles, checks: JSON.parse(readFileSync(new URL('../../dev-operator/data/checks.json', import.meta.url), 'utf8')),
      registry: async () => view, registryDoc: () => doc });
    const pkg = await openPackage(built.files, () => checksKey.pub);
    const scorer = await createScorer({ scorerId: 's', secret: scorerKey.secret, registry: async () => view, packages: new Map([[pkg.id, pkg]]), fetch: route });
    const st = (f) => ({ body: readFileSync(new URL(`../../scorer/static/${f}`, import.meta.url), 'utf8'), type: 'text/plain' });
    apps[SCORER] = createScorerApp({ scorer, staticFiles: { 'frame.html': st('frame.html'), 'frame.js': st('frame.js'), 'frame.css': st('frame.css') } });
    const results = await checkScorer(OPS, { fetch: route, stewardKey: steward.pub, waitMs: 0 });
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(results.map((r) => r.id)).toContain('scorer.result_package');
    const op = await checkOperator(OPS, { fetch: route });
    expect(op.filter((r) => !r.ok)).toEqual([]);
    expect(op.map((r) => r.id)).toContain('operator.no_scoring');
  });
});

describe('client conformance (a fresh client build)', () => {
  it('passes every check with the example Caddy headers, and catches a changed file', async () => {
    const OPS = 'https://operator.test', CLIENT = 'https://client.test';
    const dir = mkdtempSync(join(tmpdir(), 'pac-client-'));
    const opKey = core.newSigningKey();
    writeFileSync(join(dir, 'key.json'), JSON.stringify({ secret: core.toB64u(opKey.secret) }));
    const out = join(dir, 'out');
    execFileSync(process.execPath, [new URL('../../client/scripts/build.js', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')], {
      env: { ...process.env, OUT_DIR: out, OPERATOR_API: OPS, OPERATOR_KEY_FILE: join(dir, 'key.json'), SOURCE_COMMIT: 'a'.repeat(40), SOURCE_DATE_EPOCH: '0' }, stdio: 'ignore' });
    const caddy = readFileSync(new URL('../../../deploy/container/Caddyfile.example', import.meta.url), 'utf8');
    const csp = caddy.match(/Content-Security-Policy "([^"]+)"/)[1].replace('https://pac-operator.example.org', OPS).replace(/ frame-src [^;]+;/, '');
    const headers = { 'content-security-policy': csp, 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' };
    const steward = core.newSigningKey();
    const doc = await signList([], steward.secret, '2026-12-22');
    const operator = await createOperator({ db: openStore(':memory:'), operatorId: 'dev-operator', publicUrl: OPS, courseModeOrigin: CLIENT,
      clientManifestUrl: `${CLIENT}/.well-known/pac/client-release.json`, authSecret: opKey.secret, bundlesDir: '/nonexistent', checks: {}, registryDoc: () => doc });
    const client = async (req) => {
      const p = new URL(req.url).pathname;
      const f = join(out, p === '/' ? 'index.html' : p);
      return existsSync(f) ? new Response(readFileSync(f), { headers }) : new Response('not found', { status: 404 });
    };
    const route = (u, init) => (new URL(u).origin === OPS ? operator : client)(new Request(u, init));
    const results = await checkClient(OPS, { fetch: route, stewardKey: steward.pub });
    expect(results.filter((r) => !r.ok)).toEqual([]);
    writeFileSync(join(out, 'styles.css'), 'body{}');
    const bad = await checkClient(OPS, { fetch: route, stewardKey: steward.pub });
    expect(bad.filter((r) => !r.ok).map((r) => r.id)).toEqual(['client.files']);
  }, 60_000);
});

describe('connector conformance (outside checks)', () => {
  it('passes every check, and catches a page readable cross-origin', async () => {
    const make = async () => {
      const { privateKey, publicKey } = await generateKeyPair('RS256', { modulusLength: 2048, extractable: true });
      const toolKey = { privateJwk: { ...(await exportJWK(privateKey)), kid: 't1', alg: 'RS256' }, publicJwk: { ...(await exportJWK(publicKey)), kid: 't1', alg: 'RS256' } };
      const conn = await createConnector({ config: { public_url: 'https://c.test', platforms: [], operators: [] }, db: new DatabaseSync(':memory:'),
        codeKey: await importCodeKey(core.toB64u(core.randomBytes(32))), toolKey, adminPassword: 'pw', wordLists: loadWordLists('v1'), staticFiles: {} });
      return (u, init) => conn.handle(new Request(u, init));
    };
    const good = await make();
    const results = await checkConnector('https://c.test', { fetch: good });
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(results.length).toBe(17);
    const leaky = async (u, init) => {
      const r = await good(u, init);
      const h = new Headers(r.headers);
      h.set('access-control-allow-origin', '*');
      return new Response(r.body, { status: r.status, headers: h });
    };
    const bad = await checkConnector('https://c.test', { fetch: leaky });
    expect(bad.filter((r) => !r.ok).map((r) => r.id)).toEqual(['connector.no_cors']);
  }, 60_000);
});
