#!/usr/bin/env node
// pacport-publish build|sign|verify|diff
// Signing keys belong in a key management service or hardware token. This tool reads a key file only
// when --key-file is given explicitly, for development and test bundles.
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { fromB64u, newSigningKey, toB64u } from '@pacport/core';
import { build, diff, sign, verify } from '../src/index.js';

const [cmd, ...rest] = process.argv.slice(2);
const { values: o, positionals: p } = parseArgs({
  args: rest,
  allowPositionals: true,
  options: {
    book: { type: 'string' }, edition: { type: 'string' }, publisher: { type: 'string' }, published: { type: 'string' },
    attribution: { type: 'string' }, 'free-url': { type: 'string' }, 'key-file': { type: 'string' }, 'public-key': { type: 'string', multiple: true },
  },
});
const die = (m) => { console.error(m); process.exit(1); };
const readKey = (f) => fromB64u(JSON.parse(readFileSync(f, 'utf8')).secret);

try {
  if (cmd === 'build') {
    const [src, out] = p;
    if (!src || !out || !o.book || !o.edition || !o.publisher) die('usage: build <source-dir> <bundle-dir> --publisher <id> --book <id> --edition <x.y> [--attribution ..] [--free-url https://..]');
    const m = await build(src, out, { publisherId: o.publisher, bookId: o.book, edition: o.edition, published: o.published, attribution: o.attribution, freeUrl: o['free-url'] });
    console.log(`built ${m.book_id} ${m.edition}: ${m.files.length} files`);
  } else if (cmd === 'keygen') {
    const [file] = p;
    if (!file) die('usage: keygen <key-file>');
    const k = newSigningKey();
    writeFileSync(file, JSON.stringify({ secret: toB64u(k.secret), public: toB64u(k.pub) }, null, 2), { mode: 0o600 });
    console.log(`public key ${toB64u(k.pub)}`);
  } else if (cmd === 'sign') {
    if (!p[0] || !o['key-file']) die('usage: sign <bundle-dir> --key-file <file>');
    const s = await sign(p[0], readKey(o['key-file']));
    console.log(`signed with key ${s.key_id}`);
  } else if (cmd === 'verify') {
    if (!p[0] || !o['public-key']) die('usage: verify <bundle-dir> --public-key <base64url> [...]');
    const m = await verify(p[0], o['public-key'].map(fromB64u));
    console.log(`ok: ${m.book_id} ${m.edition}, ${m.files.length} files`);
  } else if (cmd === 'diff') {
    const [a, b] = p.map((d) => JSON.parse(readFileSync(`${d}/manifest.json`, 'utf8')));
    console.log(JSON.stringify(diff(a, b), null, 2));
  } else die('commands: build, keygen, sign, verify, diff');
} catch (e) {
  die(e.message);
}
