#!/usr/bin/env node
/**
 * pacport-csv: PAC without running a server.
 *   codes <roster.csv> <out.csv>           one fresh code per roster row (first column is the student key)
 *   grades <codes.csv> <feed> <out.csv>    decrypt a feed (operator URL or a downloaded .jsonl/.jsonl.gz file)
 * codes.csv holds the code-to-student mapping: it is an education record. Keep it on university systems.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import {
  checkPlaintext, codeWords, deriveProfile, formatCode, fromB64u, fromUtf8, generateCode, open, openRecord, phrase, verifyRecord, verifyCanonical,
} from '@pacport/core';
import { loadWordLists } from '@pacport/core/wordlists';

const [cmd, ...args] = process.argv.slice(2);
const die = (m) => { console.error(m); process.exit(1); };
const csvLine = (cells) => cells.map((c) => (/[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : String(c))).join(',');
const parseCsv = (text) => text.split(/\r?\n/).filter(Boolean).map((l) => l.split(',').map((c) => c.replace(/^"|"$/g, '')));

if (cmd === 'codes') {
  const [roster, out] = args;
  if (!roster || !out) die('usage: pacport-csv codes <roster.csv> <out.csv>');
  const lists = loadWordLists('v1');
  const rows = parseCsv(readFileSync(roster, 'utf8'));
  const header = /student|id|email|name/i.test(rows[0]?.[0] ?? '') ? rows.shift() : null;
  const lines = [csvLine([header?.[0] ?? 'student', 'code', 'code_words', 'lookup_id'])];
  for (const r of rows) {
    const code = generateCode();
    const { lookupId } = await deriveProfile(code);
    lines.push(csvLine([r[0], formatCode(code), phrase((await codeWords(code, lists)).words), lookupId]));
  }
  writeFileSync(out, lines.join('\n') + '\n', { mode: 0o600 });
  console.log(`${rows.length} codes written to ${out}`);
} else if (cmd === 'grades') {
  const [codesFile, feed, out] = args;
  if (!codesFile || !feed || !out) die('usage: pacport-csv grades <codes.csv> <operator-url | feed.jsonl[.gz]> <out.csv>');
  const rows = parseCsv(readFileSync(codesFile, 'utf8')).slice(1);
  const byLookup = new Map();
  for (const r of rows) byLookup.set(r[3], { student: r[0], keys: await deriveProfile(r[1]) });
  let records = [];
  let operatorKey = null;
  if (/^https:\/\//.test(feed)) {
    const base = feed.replace(/\/$/, '');
    const entry = await (await fetch(`${base}/operator.json`)).json();
    operatorKey = fromB64u(entry.auth_key.public_key);
    const date = new Date().toISOString().slice(0, 10);
    const snap = await (await fetch(`${base}/feed/snapshots/${date}`)).json();
    if (!verifyCanonical(snap.index, snap.signature, operatorKey)) die('snapshot index signature does not verify');
    for (const part of snap.index.parts) {
      const bytes = new Uint8Array(await (await fetch(part.url)).arrayBuffer());
      const { sha256, toHex } = await import('@pacport/core');
      if (toHex(await sha256(bytes)) !== part.sha256) die('snapshot part hash mismatch');
      records.push(...gunzipSync(bytes).toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)));
    }
  } else {
    let bytes = readFileSync(feed);
    if (feed.endsWith('.gz')) bytes = gunzipSync(bytes);
    records = bytes.toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  }
  const out_ = [csvLine(['student', 'date', 'type', 'book', 'chapter', 'check_id', 'score', 'max_score'])];
  let kept = 0;
  for (const rec of records) {
    const s = byLookup.get(rec.lookup_id);
    if (!s) continue;
    try {
      let p;
      if (rec.kind === 'event') p = openRecord(rec, s.keys.encSecret, s.keys.signPub);
      else if (rec.kind === 'check' && operatorKey && verifyRecord(rec, operatorKey)) p = checkPlaintext(JSON.parse(fromUtf8(open(fromB64u(rec.ciphertext), s.keys.encSecret))));
      else continue;
      out_.push(csvLine([s.student, p.date, p.type, p.book ?? '', p.chapter ?? '', p.check_id ?? '', p.score ?? '', p.max_score ?? '']));
      kept++;
    } catch { /* records that fail verification are skipped */ }
  }
  writeFileSync(out, out_.join('\n') + '\n', { mode: 0o600 });
  console.log(`${kept} results written to ${out}`);
} else die('commands: codes, grades');
