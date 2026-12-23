/**
 * The registry as a transparency log (spec: Registry log format): a C2SP tlog-tiles log whose
 * checkpoints are C2SP signed notes signed by the steward. Leaves are the canonical JSON bytes of
 * countersigned entries { entry, subject_sig, steward_sig }, in the order they were added.
 *
 * Writing: buildLog() lays out a static log (checkpoint, hash tiles, entry bundles) for any static host.
 * Reading: openLog() fetches the checkpoint, checks the steward's signature, downloads every entry
 * bundle, recomputes the Merkle root, checks it matches, and checks the new tree extends the last one
 * the verifier accepted (same leaves, same root at the old size). A small registry is read whole, so
 * no inclusion or consistency proofs are needed.
 *
 * Witnesses (C2SP tlog-cosignature): a witness checks that each checkpoint extends the last one it
 * saw and adds a cosignature line. A verifier configured with witnesses accepts a checkpoint only
 * when enough of them cosigned it, so the steward cannot show different logs to different readers.
 * witnessCheckpoint() is the witness's side, for a witness that reads the whole log too.
 */
import { sha256 as nobleSha256 } from '@noble/hashes/sha2.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { canonicalJson, utf8, fromUtf8, PacError } from '@pacport/core';
import { openEntries } from './index.js';

const TILE_HEIGHT = 8;
const TILE_WIDTH = 1 << TILE_HEIGHT; // 256

const H = (...parts) => {
  const len = parts.reduce((n, p) => n + p.length, 0);
  const buf = new Uint8Array(len);
  let o = 0;
  for (const p of parts) { buf.set(p, o); o += p.length; }
  return nobleSha256(buf);
};
export const leafHash = (data) => H(new Uint8Array([0]), data);
const nodeHash = (l, r) => H(new Uint8Array([1]), l, r);

/** RFC 6962 Merkle tree hash over leaf hashes [lo, hi). */
export function treeHash(leaves, lo = 0, hi = leaves.length) {
  const n = hi - lo;
  if (n === 0) return nobleSha256(new Uint8Array(0));
  if (n === 1) return leaves[lo];
  let k = 1;
  while (k * 2 < n) k *= 2;
  return nodeHash(treeHash(leaves, lo, lo + k), treeHash(leaves, lo + k, hi));
}

/** C2SP tlog-tiles index path: 1234067 -> x001/x234/067. */
export function tileIndexPath(n) {
  const groups = [];
  do { groups.unshift(String(n % 1000).padStart(3, '0')); n = Math.floor(n / 1000); } while (n > 0);
  return groups.map((g, i) => (i < groups.length - 1 ? `x${g}` : g)).join('/');
}
const tilePath = (level, n, width) => `tile/${level}/${tileIndexPath(n)}${width < TILE_WIDTH ? `.p/${width}` : ''}`;
const entriesPath = (n, width) => `tile/entries/${tileIndexPath(n)}${width < TILE_WIDTH ? `.p/${width}` : ''}`;

const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Signed-note key ID for an Ed25519 key: the first 4 bytes of SHA-256(name || "\n" || 0x01 || key). */
export const noteKeyHash = (name, pub) => H(utf8(`${name}\n`), new Uint8Array([1]), pub).slice(0, 4);

/** C2SP signed-note verifier key string: <name>+<hex key hash>+<base64(0x01 || key)>. */
export const verifierKey = (name, pub) => `${name}+${[...noteKeyHash(name, pub)].map((b) => b.toString(16).padStart(2, '0')).join('')}+${b64(new Uint8Array([1, ...pub]))}`;

export function signCheckpoint(origin, size, root, stewardSecret) {
  const text = `${origin}\n${size}\n${b64(root)}\n`;
  const pub = ed25519.getPublicKey(stewardSecret);
  const sig = ed25519.sign(utf8(text), stewardSecret);
  return `${text}\n\u2014 ${origin} ${b64(new Uint8Array([...noteKeyHash(origin, pub), ...sig]))}\n`;
}

/**
 * Verifies a C2SP signed note: some signature line must be by `name` with this Ed25519 key.
 * @returns {string} the note text (ending in a newline)
 */
export function verifyNote(note, name, pub) {
  const split = note.lastIndexOf('\n\n');
  if (split < 0 || !note.endsWith('\n')) throw new PacError('invalid_note', 'not a signed note');
  const text = note.slice(0, split + 1);
  const want = noteKeyHash(name, pub);
  const ok = note.slice(split + 2).split('\n').filter(Boolean).some((l) => {
    const m = l.match(/^\u2014 (\S+) ([A-Za-z0-9+/=]+)$/);
    if (!m || m[1] !== name) return false;
    const s = unb64(m[2]);
    if (s.length !== 68 || !s.slice(0, 4).every((b, i) => b === want[i])) return false;
    try { return ed25519.verify(s.slice(4), utf8(text), pub); } catch { return false; }
  });
  if (!ok) throw new PacError('bad_signature', 'note');
  return text;
}

/** Parses and verifies a checkpoint signed by the steward key under the given origin (the key name). */
export function verifyCheckpoint(note, origin, stewardPub) {
  const text = verifyNote(note, origin, stewardPub);
  const lines = text.split('\n');
  if (lines[0] !== origin) throw new PacError('invalid_checkpoint', 'origin');
  const size = Number(lines[1]);
  if (!/^\d+$/.test(lines[1]) || !Number.isSafeInteger(size)) throw new PacError('invalid_checkpoint', 'size');
  const root = unb64(lines[2]);
  if (root.length !== 32) throw new PacError('invalid_checkpoint', 'root');
  return { origin, size, root };
}

/** tlog-cosignature key ID for an Ed25519 witness key: the first 4 bytes of SHA-256(name || "\n" || 0x04 || key). */
export const cosignatureKeyHash = (name, pub) => H(utf8(`${name}\n`), new Uint8Array([4]), pub).slice(0, 4);

/** Witness verifier key string: <name>+<hex key hash>+<base64(0x04 || key)>. */
export const witnessVerifierKey = (name, pub) => `${name}+${[...cosignatureKeyHash(name, pub)].map((b) => b.toString(16).padStart(2, '0')).join('')}+${b64(new Uint8Array([4, ...pub]))}`;

const noteParts = (note) => {
  const split = note.lastIndexOf('\n\n');
  if (split < 0 || !note.endsWith('\n')) throw new PacError('invalid_note', 'not a signed note');
  return { text: note.slice(0, split + 1), sigs: note.slice(split + 2).split('\n').filter(Boolean) };
};
const u64 = (n) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(n)); return b; };

/**
 * Adds a witness cosignature (cosignature/v1) to a checkpoint note. Replaces an earlier one by the same witness.
 * @param {string} note @param {{ name: string, secret: Uint8Array, time?: number }} w time in seconds since the epoch
 */
export function cosignCheckpoint(note, w) {
  const { text, sigs } = noteParts(note);
  const pub = ed25519.getPublicKey(w.secret);
  const time = w.time ?? Math.floor(Date.now() / 1000);
  const sig = ed25519.sign(utf8(`cosignature/v1\ntime ${time}\n${text}`), w.secret);
  const line = `\u2014 ${w.name} ${b64(new Uint8Array([...cosignatureKeyHash(w.name, pub), ...u64(time), ...sig]))}`;
  const kh = b64(cosignatureKeyHash(w.name, pub));
  const others = sigs.filter((l) => { const m = l.match(/^\u2014 (\S+) (\S+)$/); return !(m && m[1] === w.name && b64(unb64(m[2]).slice(0, 4)) === kh); });
  return `${text}\n${[...others, line].join('\n')}\n`;
}

/**
 * Names of the given witnesses that validly cosigned this note.
 * @param {string} note @param {{ name: string, pub: Uint8Array }[]} witnesses
 * @returns {{ name: string, time: number }[]}
 */
export function verifyCosignatures(note, witnesses) {
  const { text, sigs } = noteParts(note);
  const out = [];
  for (const w of witnesses) {
    const want = cosignatureKeyHash(w.name, w.pub);
    for (const l of sigs) {
      const m = l.match(/^\u2014 (\S+) ([A-Za-z0-9+/=]+)$/);
      if (!m || m[1] !== w.name) continue;
      const s = unb64(m[2]);
      if (s.length !== 76 || !s.slice(0, 4).every((b, i) => b === want[i])) continue;
      const time = Number(new DataView(s.buffer, s.byteOffset + 4, 8).getBigUint64(0));
      let ok = false;
      try { ok = ed25519.verify(s.slice(12), utf8(`cosignature/v1\ntime ${time}\n${text}`), w.pub); } catch { ok = false; }
      if (ok) { out.push({ name: w.name, time }); break; }
    }
  }
  return out;
}

/**
 * Parses witnesses written as "name=base64url-key,name=base64url-key" (environment variables, build settings).
 * @param {string} [s] @returns {{ name: string, pub: Uint8Array }[]}
 */
export function parseWitnesses(s) {
  return (s ?? '').split(',').map((w) => w.trim()).filter(Boolean).map((w) => {
    const i = w.lastIndexOf('=');
    const pub = Uint8Array.from(atob(w.slice(i + 1).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    if (i < 1 || pub.length !== 32) throw new PacError('invalid_witness', w);
    return { name: w.slice(0, i), pub };
  });
}

/**
 * A witness's check: reads the whole log, checks it extends the checkpoint this witness last
 * cosigned, and returns the note with its cosignature added and the new state to keep.
 * @param {{ fetchFile: (path: string) => Promise<Uint8Array|string>, origin: string, stewardPub: Uint8Array,
 *   witness: { name: string, secret: Uint8Array, time?: number }, previous?: { size: number, root: string } }} o
 */
export async function witnessCheckpoint(o) {
  const raw = await o.fetchFile('checkpoint');
  const note = typeof raw === 'string' ? raw : fromUtf8(raw);
  const { checkpoint } = await openLog({ fetchFile: o.fetchFile, origin: o.origin, stewardPub: o.stewardPub, previous: o.previous });
  return { note: cosignCheckpoint(note, o.witness), state: checkpoint };
}

/**
 * Lays out the whole log for the given countersigned entries (all of them, oldest first).
 * @returns {Map<string, Uint8Array|string>} served path -> contents
 */
export function buildLog(entries, { origin, stewardSecret }) {
  const leaves = entries.map((e) => utf8(canonicalJson(e)));
  const hashes = leaves.map(leafHash);
  const files = new Map();
  // Entry bundles: each entry as a 2-byte big-endian length and its bytes.
  for (let n = 0; n * TILE_WIDTH < leaves.length; n++) {
    const part = leaves.slice(n * TILE_WIDTH, (n + 1) * TILE_WIDTH);
    const out = [];
    for (const l of part) {
      if (l.length > 0xffff) throw new PacError('invalid_entry', 'too large');
      out.push(l.length >> 8, l.length & 0xff, ...l);
    }
    files.set(entriesPath(n, part.length), new Uint8Array(out));
  }
  // Hash tiles: level L holds the nodes at tree height 8L, 256 to a tile.
  let level = 0, nodes = hashes;
  while (nodes.length > 0) {
    for (let n = 0; n * TILE_WIDTH < nodes.length; n++) {
      const part = nodes.slice(n * TILE_WIDTH, (n + 1) * TILE_WIDTH);
      const buf = new Uint8Array(part.length * 32);
      part.forEach((h, i) => buf.set(h, i * 32));
      files.set(tilePath(level, n, part.length), buf);
    }
    const full = Math.floor(nodes.length / TILE_WIDTH);
    if (full === 0) break;
    nodes = Array.from({ length: full }, (_, i) => treeHash(nodes, i * TILE_WIDTH, (i + 1) * TILE_WIDTH));
    level++;
  }
  files.set('checkpoint', signCheckpoint(origin, leaves.length, treeHash(hashes), stewardSecret));
  return files;
}

/**
 * Reads and verifies the log, then returns the same view as openRegistry, plus the checkpoint to keep.
 * @param {{ fetchFile: (path: string) => Promise<Uint8Array|string>, origin: string, stewardPub: Uint8Array,
 *   previous?: { size: number, root: string }, witnesses?: { name: string, pub: Uint8Array }[], quorum?: number }} o
 *   previous: the last checkpoint accepted (root base64). witnesses and quorum: accept the checkpoint
 *   only when at least quorum of these witnesses cosigned it (by default 2 when three or more witnesses are
 *   listed, 1 when one or two are).
 */
export async function openLog(o) {
  const cpRaw = await o.fetchFile('checkpoint');
  const cpText = typeof cpRaw === 'string' ? cpRaw : fromUtf8(cpRaw);
  const cp = verifyCheckpoint(cpText, o.origin, o.stewardPub);
  const n = o.witnesses?.length ?? 0;
  const quorum = o.quorum ?? (n >= 3 ? 2 : n ? 1 : 0); // spec: Registry log format, Witnesses
  const cosigned = o.witnesses?.length ? verifyCosignatures(cpText, o.witnesses) : [];
  if (cosigned.length < quorum) throw new PacError('invalid_checkpoint', `cosigned by ${cosigned.length} of the ${quorum} witnesses required`);
  if (o.previous && cp.size < o.previous.size) throw new PacError('invalid_checkpoint', 'the log shrank');
  const leaves = [];
  for (let n = 0; n * TILE_WIDTH < cp.size; n++) {
    const width = Math.min(TILE_WIDTH, cp.size - n * TILE_WIDTH);
    let b = await o.fetchFile(entriesPath(n, width));
    if (typeof b === 'string') b = utf8(b);
    for (let i = 0, k = 0; k < width; k++) {
      const len = (b[i] << 8) | b[i + 1];
      leaves.push(b.slice(i + 2, i + 2 + len));
      i += 2 + len;
      if (i > b.length) throw new PacError('invalid_log', 'truncated entry bundle');
    }
  }
  const hashes = leaves.map(leafHash);
  const root = treeHash(hashes);
  if (b64(root) !== b64(cp.root)) throw new PacError('invalid_log', 'entries do not match the checkpoint');
  if (o.previous && o.previous.size > 0 && b64(treeHash(hashes, 0, o.previous.size)) !== o.previous.root)
    throw new PacError('invalid_log', 'not an extension of the last checkpoint accepted');
  const signed = leaves.map((l) => JSON.parse(fromUtf8(l)));
  const view = await openEntries(signed, o.stewardPub, `log:${cp.size}`);
  return { view, checkpoint: { size: cp.size, root: b64(cp.root) }, cosigned };
}
