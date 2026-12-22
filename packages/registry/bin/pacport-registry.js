#!/usr/bin/env node
// pacport-registry: maintain a steward-signed registry list (development and pilot use).
//   keygen <key-file>
//   entry <type> --key-file <subject-key> --valid-from YYYY-MM-DD --field name=value ... > signed-entry.json
//   countersign <signed-entry.json> --steward-key <file> --list <registry.json> [--issued YYYY-MM-DD]
//   revoke <key-id> --from YYYY-MM-DD --reason <text> --steward-key <file> --list <registry.json>
//   verify <registry.json> --steward-public <base64url>
// Keys belong in a key management service; key files are for development only.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { fromB64u, newSigningKey, toB64u, keyId, publicKeyFor } from '@pacport/core';
import { countersign, makeEntry, openRegistry, signList } from '../src/index.js';

const [cmd, ...rest] = process.argv.slice(2);
const { values: o, positionals: p } = parseArgs({ args: rest, allowPositionals: true, options: {
  'key-file': { type: 'string' }, 'valid-from': { type: 'string' }, field: { type: 'string', multiple: true },
  'steward-key': { type: 'string' }, list: { type: 'string' }, issued: { type: 'string' }, from: { type: 'string' },
  reason: { type: 'string' }, 'steward-public': { type: 'string' },
} });
const die = (m) => { console.error(m); process.exit(1); };
const readKey = (f) => fromB64u(JSON.parse(readFileSync(f, 'utf8')).secret);
const today = () => new Date().toISOString().slice(0, 10);
const loadList = (f) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')).list.entries : []);
async function writeList(f, entries, steward) {
  writeFileSync(f, JSON.stringify(await signList(entries, steward, o.issued ?? today())) + '\n');
}

try {
  if (cmd === 'keygen') {
    if (!p[0]) die('usage: keygen <key-file>');
    const k = newSigningKey();
    writeFileSync(p[0], JSON.stringify({ secret: toB64u(k.secret), public: toB64u(k.pub) }, null, 2), { mode: 0o600 });
    console.log(JSON.stringify({ public: toB64u(k.pub), key_id: await keyId(k.pub) }));
  } else if (cmd === 'entry') {
    const fields = Object.fromEntries((o.field ?? []).map((f) => [f.slice(0, f.indexOf('=')), f.slice(f.indexOf('=') + 1)]));
    process.stdout.write(JSON.stringify(await makeEntry(p[0], readKey(o['key-file']), fields, o['valid-from'] ?? today())) + '\n');
  } else if (cmd === 'countersign') {
    const signed = JSON.parse(readFileSync(p[0], 'utf8'));
    const steward = readKey(o['steward-key']);
    const entries = loadList(o.list).filter((e) => e.entry.id !== signed.entry.id);
    entries.push(countersign(signed, steward));
    await writeList(o.list, entries, steward);
    console.log(`added ${signed.entry.id}`);
  } else if (cmd === 'revoke') {
    const steward = readKey(o['steward-key']);
    const signed = await makeEntry('revocation', steward, { revoked_key_id: p[0], revoked_from: o.from, reason: o.reason ?? 'unspecified' }, o.from);
    const entries = loadList(o.list);
    entries.push(countersign(signed, steward));
    await writeList(o.list, entries, steward);
    console.log(`revoked ${p[0]} from ${o.from}`);
  } else if (cmd === 'verify') {
    const r = await openRegistry(JSON.parse(readFileSync(p[0], 'utf8')), fromB64u(o['steward-public']));
    console.log(`ok: ${r.entries.length} entries, issued ${r.issued}${r.rejected.length ? `, ${r.rejected.length} rejected` : ''}`);
    if (r.rejected.length) process.exit(1);
  } else die('commands: keygen, entry, countersign, revoke, verify');
} catch (e) { die(e.message); }
