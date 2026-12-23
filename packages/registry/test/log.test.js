import { describe, expect, it } from 'vitest';
import * as core from '@pacport/core';
import { countersign, makeEntry } from '../src/index.js';
import { buildLog, cosignCheckpoint, leafHash, noteKeyHash, openLog, tileIndexPath, treeHash, verifyCosignatures, verifyNote, witnessCheckpoint } from '../src/log.js';

const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (h) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));

describe('Merkle tree (RFC 6962)', () => {
  it('matches the RFC 6962 reference roots', () => {
    const leaves = ['', '00', '10', '2021', '3031', '40414243', '5051525354555657', '606162636465666768696a6b6c6d6e6f'].map((h) => leafHash(unhex(h)));
    const roots = ['6e340b9cffb37a989ca544e6bb780a2c78901d3fb33738768511a30617afa01d', 'fac54203e7cc696cf0dfcb42c92a1d9dbaf70ad9e621f4bd8d98662f00e3c125',
      'aeb6bcfe274b70a14fb067a5e5578264db0fa9b51af5e0ba159158f329e06e77', 'd37ee418976dd95753c1c73862b9398fa2a2cf9b4ff0fdfe8b30cd95209614b7',
      '4e3bbb1f7b478dcfe71fb631631519a3bca12c9aefca1612bfce4c13a86264d4', '76e67dadbcdf1e10e1b74ddc608abd2f98dfb16fbce75277b5232a127f2087ef',
      'ddb89be403809e325750d3d263cd78929c2942b7942a34b77e122c9594a74c8c', '5dc9da79a70659a9ad559cb701ded9a2ab9d823aad2f4960cfe370eff4604328'];
    roots.forEach((r, i) => expect(hex(treeHash(leaves, 0, i + 1))).toBe(r));
  });
  it('names tiles as C2SP tlog-tiles does', () => {
    expect(tileIndexPath(0)).toBe('000');
    expect(tileIndexPath(1234067)).toBe('x001/x234/067');
  });
});

describe('signed notes (C2SP)', () => {
  it('verifies the reference example', () => {
    const vkey = 'PeterNeumann+c74f20a3+ARpc2QcUPDhMQegwxbzhKqiBfsVkmqq/LDE4izWy10TW';
    const pub = Uint8Array.from(atob(vkey.split('+')[2]), (c) => c.charCodeAt(0)).slice(1);
    expect(hex(noteKeyHash('PeterNeumann', pub))).toBe('c74f20a3');
    const note = 'If you think cryptography is the answer to your problem,\nthen you don\'t know what your problem is.\n\n\u2014 PeterNeumann x08go/ZJkuBS9UG/SffcvIAQxVBtiFupLLr8pAcElZInNIuGUgYN1FFYC2pZSNXgKvqfqdngotpRZb6KE6RyyBwJnAM=\n';
    expect(verifyNote(note, 'PeterNeumann', pub)).toMatch(/^If you think/);
  });
});

describe('registry log', async () => {
  const steward = core.newSigningKey();
  const origin = 'registry.pacport.test';
  const mk = async (id) => countersign(await makeEntry('vendor_key', core.newSigningKey().secret, { vendor_id: id, name: id, origin: `https://${id}.test` }, '2026-01-01'), steward.secret);
  const first = [await mk('v1'), await mk('v2'), await mk('v3')];
  const reader = (files) => async (p) => { if (!files.has(p)) throw new Error(`missing ${p}`); return files.get(p); };

  it('builds a log a verifier accepts, and only with the right key and origin', async () => {
    const files = buildLog(first, { origin, stewardSecret: steward.secret });
    expect([...files.keys()].sort()).toEqual(['checkpoint', 'tile/0/000.p/3', 'tile/entries/000.p/3']);
    const { view, checkpoint } = await openLog({ fetchFile: reader(files), origin, stewardPub: steward.pub });
    expect(view.vendors('2026-06-01').map((e) => e.vendor_id)).toEqual(['v1', 'v2', 'v3']);
    expect(checkpoint.size).toBe(3);
    await expect(openLog({ fetchFile: reader(files), origin, stewardPub: core.newSigningKey().pub })).rejects.toThrow(/bad_signature/);
    await expect(openLog({ fetchFile: reader(files), origin: 'other.test', stewardPub: steward.pub })).rejects.toThrow();
  });
  it('needs a quorum of witness cosignatures when witnesses are configured', async () => {
    const files = buildLog(first, { origin, stewardSecret: steward.secret });
    const w1 = { name: 'witness.one.test', ...core.newSigningKey() }, w2 = { name: 'witness.two.test', ...core.newSigningKey() };
    const witnesses = [{ name: w1.name, pub: w1.pub }, { name: w2.name, pub: w2.pub }];
    await expect(openLog({ fetchFile: reader(files), origin, stewardPub: steward.pub, witnesses })).rejects.toThrow(/cosigned by 0/);

    // The witness reads the whole log and cosigns; the steward's signature still verifies.
    const { note, state } = await witnessCheckpoint({ fetchFile: reader(files), origin, stewardPub: steward.pub, witness: { name: w1.name, secret: w1.secret, time: 1766400000 } });
    expect(state.size).toBe(3);
    files.set('checkpoint', note);
    const ok = await openLog({ fetchFile: reader(files), origin, stewardPub: steward.pub, witnesses });
    expect(ok.cosigned).toEqual([{ name: w1.name, time: 1766400000 }]);
    await expect(openLog({ fetchFile: reader(files), origin, stewardPub: steward.pub, witnesses, quorum: 2 })).rejects.toThrow(/cosigned by 1 of the 2/);
    files.set('checkpoint', cosignCheckpoint(note, { name: w2.name, secret: w2.secret }));
    expect((await openLog({ fetchFile: reader(files), origin, stewardPub: steward.pub, witnesses, quorum: 2 })).cosigned.length).toBe(2);

    // With three or more witnesses listed, two cosignatures are needed by default.
    const w3 = { name: 'witness.three.test', ...core.newSigningKey() };
    const three = [...witnesses, { name: w3.name, pub: w3.pub }];
    const one = cosignCheckpoint(buildLog(first, { origin, stewardSecret: steward.secret }).get('checkpoint'), { name: w3.name, secret: w3.secret });
    await expect(openLog({ fetchFile: async (path) => (path === 'checkpoint' ? new TextEncoder().encode(one) : reader(files)(path)), origin, stewardPub: steward.pub, witnesses: three }))
      .rejects.toThrow(/cosigned by 1 of the 2/);
    expect((await openLog({ fetchFile: reader(files), origin, stewardPub: steward.pub, witnesses: three })).cosigned.length).toBe(2);

    // Cosigning again replaces the witness's line; a key under the witness's name that is not its key does not count.
    expect(cosignCheckpoint(files.get('checkpoint'), { name: w1.name, secret: w1.secret }).split('\u2014').length).toBe(4);
    const impostor = cosignCheckpoint(buildLog(first, { origin, stewardSecret: steward.secret }).get('checkpoint'), { name: w1.name, secret: core.newSigningKey().secret });
    expect(verifyCosignatures(impostor, witnesses)).toEqual([]);

    // A cosignature does not carry over to a different checkpoint.
    const grown = buildLog([...first, await mk('v4')], { origin, stewardSecret: steward.secret });
    const moved = grown.get('checkpoint').replace(/\n\n.*$/s, '') + '\n\n' + note.split('\n\n')[1];
    expect(verifyCosignatures(moved, witnesses)).toEqual([]);

    // A witness refuses a log that does not extend the one it last cosigned.
    const forked = buildLog([await mk('x1'), await mk('x2'), await mk('x3'), await mk('x4')], { origin, stewardSecret: steward.secret });
    await expect(witnessCheckpoint({ fetchFile: reader(forked), origin, stewardPub: steward.pub, witness: w1, previous: state })).rejects.toThrow(/not an extension/);
  });
  it('rejects entries that do not match the checkpoint', async () => {
    const files = buildLog(first, { origin, stewardSecret: steward.secret });
    const swapped = buildLog([first[0], first[2], first[1]], { origin, stewardSecret: steward.secret });
    files.set('tile/entries/000.p/3', swapped.get('tile/entries/000.p/3'));
    await expect(openLog({ fetchFile: reader(files), origin, stewardPub: steward.pub })).rejects.toThrow(/do not match/);
  });
  it('accepts an append, and refuses a rewritten history or a shrunk log', async () => {
    const { checkpoint } = await openLog({ fetchFile: reader(buildLog(first, { origin, stewardSecret: steward.secret })), origin, stewardPub: steward.pub });
    const grown = buildLog([...first, await mk('v4')], { origin, stewardSecret: steward.secret });
    expect((await openLog({ fetchFile: reader(grown), origin, stewardPub: steward.pub, previous: checkpoint })).checkpoint.size).toBe(4);
    const rewritten = buildLog([await mk('evil'), ...first.slice(1), await mk('v4')], { origin, stewardSecret: steward.secret });
    await expect(openLog({ fetchFile: reader(rewritten), origin, stewardPub: steward.pub, previous: checkpoint })).rejects.toThrow(/not an extension/);
    const shrunk = buildLog(first.slice(0, 2), { origin, stewardSecret: steward.secret });
    await expect(openLog({ fetchFile: reader(shrunk), origin, stewardPub: steward.pub, previous: checkpoint })).rejects.toThrow(/shrank/);
  });
  it('lays out full tiles past 256 entries', async () => {
    const many = Array.from({ length: 300 }, () => first[0]);
    const files = buildLog(many, { origin, stewardSecret: steward.secret });
    expect(files.has('tile/0/000')).toBe(true);
    expect(files.has('tile/0/001.p/44')).toBe(true);
    expect(files.has('tile/1/000.p/1')).toBe(true);
    expect(files.has('tile/entries/000')).toBe(true);
    expect((await openLog({ fetchFile: reader(files), origin, stewardPub: steward.pub })).checkpoint.size).toBe(300);
  });
});
