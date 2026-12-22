import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as core from '@pacport/core';
import { countersign, makeEntry, openRegistry, signList } from '@pacport/registry';
import { createOperator } from '../../dev-operator/src/app.js';
import { openStore } from '../../dev-operator/src/store.js';
import { build as buildBundle } from '../../publisher/src/index.js';
import { createVendor } from '@pacport/vendor-sdk';
import { createVendorApp } from '../../dev-vendor/src/app.js';
import { checkOperator, checkVendor, validate } from '../src/index.js';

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
