import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build, describe } from '../src/account.ts';
import { toHex } from '../src/bytes.ts';
import * as D from '../src/draft.ts';
import * as F from '../src/frametx.ts';
import { LeanSphincs } from '../src/leansphincs.ts';
import { NETWORKS } from '../src/network.ts';

const net = NETWORKS['hegota-devnet-1'];
const lean = await LeanSphincs.load(readFileSync(new URL('../src/leansphincs.wasm', import.meta.url)));
const fill = (n: number, b: number) => new Uint8Array(n).fill(b);
const [a, b, c] = [1, 2, 3].map((n) => ({ seed: fill(32, n), publicKey: lean.publicKey(fill(32, n)) }));
// A key change needs two different leanSPHINCS keys, so it can stand in for any two-key transaction.
const tx = build(fill(20, 9), { do: 'change-key', key: a.publicKey, newKey: b.publicKey }, { nonce: 1n, maxFee: 10n ** 15n, tip: 1n, expiry: 1_800_000_000n }, net);
const read = (t: F.FrameTx) => void describe(t, net);
const json = (d: D.Draft): D.Draft => JSON.parse(JSON.stringify(d));

test('two keys sign apart, in either order, and the result is the same transaction', () => {
  const draft = D.newDraft(tx, net);
  assert.equal(toHex(D.draftHash(draft, net)), toHex(F.sigHash40(tx)));
  assert.deepEqual(D.draftKeys(draft, net), [a.publicKey, b.publicKey]);
  const one = json(D.signDraft(json(draft), a, read, net, lean));
  const other = json(D.signDraft(json(draft), b, read, net, lean));
  assert.throws(() => D.finish(one, net, lean), /has not signed yet/);
  const [p] = other.proofs;
  const both = D.finish(D.addProof(one, b.publicKey, Uint8Array.from(Buffer.from(p.signature.slice(2), 'hex')), net, lean), net, lean);
  const back = D.finish(D.signDraft(other, a, read, net, lean), net, lean);
  assert.equal(toHex(F.encodeTx(both)), toHex(F.encodeTx(back)));
  assert.equal(toHex(F.txHash(both)), toHex(F.txHash(tx)));
  describe(both, net);
});

test('bad proofs and bad drafts are refused', () => {
  const draft = D.newDraft(tx, net);
  const good = lean.sign(a.seed, D.draftHash(draft, net), a.publicKey);
  const flipped = good.slice();
  flipped[100] ^= 1;
  assert.throws(() => D.addProof(draft, a.publicKey, flipped, net, lean), /not valid/);
  assert.throws(() => D.addProof(draft, b.publicKey, good, net, lean), /not valid/);
  assert.throws(() => D.addProof(draft, c.publicKey, good, net, lean), /does not ask/);
  assert.throws(() => D.signDraft(draft, c, read, net, lean), /does not ask/);
  assert.throws(() => D.signDraft(draft, a, () => { throw new Error('unknown'); }, net, lean), /unknown/);
  assert.throws(() => D.signDraft(draft, a, async () => {}, net, lean), /must throw or return nothing/);
  const forged = { ...draft, proofs: [a, b].map((k) => ({ publicKey: toHex(k.publicKey), signature: toHex(good) })) };
  assert.throws(() => D.finish(forged, net, lean), /not valid/);

  assert.throws(() => D.draftTx({ ...draft, network: 'local' }, net), /another network/);
  assert.throws(() => D.draftTx({ ...draft, transaction: draft.transaction + '00' }, net));
  for (const d of [null, 'x', [], { ...draft, note: 'hi' }, { network: net.id, transaction: draft.transaction }, { ...draft, proofs: [{ publicKey: '0x', signature: '0x' }] },
    { ...draft, proofs: [{ publicKey: 1, signature: '0x' }] }, { ...draft, transaction: 5 }] as any[]) assert.throws(() => D.draftTx(d, net), JSON.stringify(d)?.slice(0, 80));
  const edit = (f: (t: F.FrameTx) => void) => {
    const t = structuredClone(tx);
    f(t);
    return () => D.newDraft(t, net);
  };
  assert.throws(edit((t) => { t.chainId = 1n; }), /chain id/);
  assert.throws(edit((t) => { t.frames[1] = structuredClone(t.frames[0]); }), /asked twice/);
  assert.throws(edit((t) => { t.frames[0].data[60] = 1; }), /not blank/);
  assert.throws(edit((t) => { t.frames[0].data[500] = 1; }), /not blank/);
  assert.throws(edit((t) => { t.frames[0].target = net.secp256k1Verifier; }), /not leanSPHINCS/);
  assert.throws(edit((t) => { t.frames.splice(0, 2); }), /nobody/);
});
