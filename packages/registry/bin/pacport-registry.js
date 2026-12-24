#!/usr/bin/env node
// pacport-registry: maintain a steward-signed registry list (development and pilot use).
//   keygen <key-file>
//   entry <type> --key-file <subject-key> --valid-from YYYY-MM-DD --field name=value ... [--json-field name=<json>] > signed-entry.json
//   list-from-log <log-dir> --steward-key <file> --origin <origin> --list <registry.json>
//   countersign <signed-entry.json> --steward-key <file> --list <registry.json> [--issued YYYY-MM-DD]
//   revoke <key-id> --from YYYY-MM-DD --reason <text> --steward-key <file> --list <registry.json>
//   verify <registry.json> --steward-public <base64url>
//   log <registry.json> --steward-key <file> --origin <name> --out <dir>
//       lays out the list's entries as a tlog-tiles log; refuses if it would not extend the log already in <dir>
//   verify-log <dir> --steward-public <base64url> --origin <name> [--witness <name>=<base64url> ...] [--quorum <n>]
//   witness <dir> --steward-public <base64url> --origin <name> --witness-key <file> --witness-name <name> --state <file>
//       reads the whole log, checks it extends the checkpoint in <state>, adds this witness's cosignature
//       to <dir>/checkpoint and updates <state>. (A real witness runs elsewhere, under someone else's control.)
// Keys belong in a key management service; key files are for development only.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { fromB64u, newSigningKey, toB64u, keyId, publicKeyFor } from '@pacport/core';
import { canonicalJson, countersign, makeEntry, openRegistry, signList } from '../src/index.js';
import { buildLog, openLog, witnessCheckpoint, witnessVerifierKey } from '../src/log.js';

const [cmd, ...rest] = process.argv.slice(2);
const { values: o, positionals: p } = parseArgs({ args: rest, allowPositionals: true, options: {
  'key-file': { type: 'string' }, 'valid-from': { type: 'string' }, field: { type: 'string', multiple: true }, 'json-field': { type: 'string', multiple: true },
  'steward-key': { type: 'string' }, list: { type: 'string' }, issued: { type: 'string' }, from: { type: 'string' },
  reason: { type: 'string' }, 'steward-public': { type: 'string' }, origin: { type: 'string' }, out: { type: 'string' },
  witness: { type: 'string', multiple: true }, quorum: { type: 'string' }, 'witness-key': { type: 'string' }, 'witness-name': { type: 'string' }, state: { type: 'string' },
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
    for (const f of o['json-field'] ?? []) fields[f.slice(0, f.indexOf('='))] = JSON.parse(f.slice(f.indexOf('=') + 1));
    process.stdout.write(JSON.stringify(await makeEntry(p[0], readKey(o['key-file']), fields, o['valid-from'] ?? today())) + '\n');
  } else if (cmd === 'countersign') {
    const signed = JSON.parse(readFileSync(p[0], 'utf8'));
    const steward = readKey(o['steward-key']);
    const listed = loadList(o.list);
    // An identical entry stays where it is, so rebuilding a list from the same entries keeps the log's order.
    if (listed.some((e) => canonicalJson(e.entry) === canonicalJson(signed.entry))) {
      console.log(`unchanged ${signed.entry.id}`);
      process.exit(0);
    }
    // A changed entry for the same key replaces it. That rewrites history, so `log` will refuse it:
    // to change a registered key's fields, register a new key and revoke the old one.
    const entries = listed.filter((e) => e.entry.id !== signed.entry.id);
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
  } else if (cmd === 'log') {
    const steward = readKey(o['steward-key']);
    const stewardPub = publicKeyFor(steward);
    const files = buildLog(loadList(p[0]), { origin: o.origin, stewardSecret: steward });
    const reader = (dir) => async (path) => readFileSync(join(dir, path));
    let previous;
    if (existsSync(join(o.out, 'checkpoint'))) previous = (await openLog({ fetchFile: reader(o.out), origin: o.origin, stewardPub })).checkpoint;
    // Check the new log before writing anything: it must verify and extend the old one.
    const fresh = await openLog({ fetchFile: async (path) => files.get(path), origin: o.origin, stewardPub, previous });
    for (const [path, body] of files) {
      if (path === 'checkpoint') continue;
      mkdirSync(dirname(join(o.out, path)), { recursive: true });
      writeFileSync(join(o.out, path), body);
    }
    writeFileSync(join(o.out, 'checkpoint'), files.get('checkpoint')); // last, so readers never see a checkpoint ahead of its tiles
    console.log(`log ${o.origin}: ${fresh.checkpoint.size} entries${previous ? ` (was ${previous.size})` : ''}`);
  } else if (cmd === 'list-from-log') {
    // The list holding exactly the logged entries, in their order: where a steward starts again when its
    // list and its log disagree. The log is checked against its checkpoint first.
    if (!p[0] || !o.list) die('usage: list-from-log <log-dir> --steward-key <file> --origin <origin> --list <registry.json>');
    const steward = readKey(o['steward-key']);
    const { view, checkpoint } = await openLog({ fetchFile: async (path) => readFileSync(join(p[0], path)), origin: o.origin, stewardPub: publicKeyFor(steward) });
    if (view.signedEntries.length !== checkpoint.size) die(`invalid_log: ${checkpoint.size - view.signedEntries.length} logged entries do not verify`);
    await writeList(o.list, view.signedEntries, steward);
    console.log(`list: ${checkpoint.size} entries from the log`);
  } else if (cmd === 'verify-log') {
    const witnesses = (o.witness ?? []).map((w) => ({ name: w.slice(0, w.lastIndexOf('=')), pub: fromB64u(w.slice(w.lastIndexOf('=') + 1)) }));
    const { view, checkpoint, cosigned } = await openLog({ fetchFile: async (path) => readFileSync(join(p[0], path)), origin: o.origin, stewardPub: fromB64u(o['steward-public']),
      witnesses, quorum: o.quorum ? Number(o.quorum) : undefined });
    console.log(`ok: ${checkpoint.size} entries, root ${checkpoint.root}${cosigned.length ? `, cosigned by ${cosigned.map((c) => c.name).join(', ')}` : ''}${view.rejected.length ? `, ${view.rejected.length} rejected` : ''}`);
    if (view.rejected.length) process.exit(1);
  } else if (cmd === 'witness') {
    const secret = readKey(o['witness-key']);
    const previous = o.state && existsSync(o.state) ? JSON.parse(readFileSync(o.state, 'utf8')) : undefined;
    const { note, state } = await witnessCheckpoint({ fetchFile: async (path) => readFileSync(join(p[0], path)), origin: o.origin,
      stewardPub: fromB64u(o['steward-public']), witness: { name: o['witness-name'], secret }, previous });
    writeFileSync(join(p[0], 'checkpoint'), note);
    if (o.state) writeFileSync(o.state, JSON.stringify(state) + '\n');
    console.log(`cosigned ${o.origin} at ${state.size} entries as ${witnessVerifierKey(o['witness-name'], publicKeyFor(secret))}`);
  } else die('commands: keygen, entry, countersign, revoke, verify, log, verify-log, witness');
} catch (e) { die(e.message); }
