import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { concat, isZero, keccak, fromHex, toHex, checksum, parseAddress, parseUnits, formatUnits, type Bytes } from '../src/bytes.ts';
import * as F from '../src/frametx.ts';
import { decode, encode } from '../src/rlp.ts';
import { LeanSphincs } from '../src/leansphincs.ts';
import * as K from '../src/keys.ts';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { NETWORKS } from '../src/network.ts';

const file = (p: string) => readFileSync(new URL(p, import.meta.url));
const json = (p: string) => JSON.parse(file(p).toString());
const net = NETWORKS['hegota-devnet-1'];
const lean = await LeanSphincs.load(file('../src/leansphincs.wasm'));
const ramp = (n: number, a: number, b: number) => Uint8Array.from({ length: n }, (_, i) => a * i + b);

/** What nodes announce to each other. It covers the proofs. */
const payloadHash = (tx: F.FrameTx) => keccak(F.encodeTx(tx));

/** The claim with a zero message of 32 or 40 bytes replaced by the signature hash of that length. */
function resolveClaim(data: Bytes, sigHash40: Bytes): Bytes {
  const end = F.claimLength(data);
  const start = 2 + data[0];
  const m = data[1];
  if ((m === 32 || m === 40) && isZero(data.subarray(start, end)))
    return concat(data.subarray(0, start), sigHash40.subarray(0, m));
  return data.slice(0, end);
}

test('official transaction hash vectors', () => {
  const vectors = json('vectors/transaction_hash_vectors.json');
  assert.equal(vectors.length, 13);
  for (const v of vectors) {
    const tx = F.decodeTx(fromHex(v.rawTransaction));
    assert.equal(toHex(F.encodeTx(tx)), v.rawTransaction, v.name);
    if (v.payloadHash) assert.equal(toHex(payloadHash(tx)), v.payloadHash, v.name);
    if (!v.sigHash) continue;
    assert.equal(toHex(F.signingPreimage(tx)), v.signingPreimage, v.name);
    assert.equal(toHex(F.sigHash40(tx)), v.wideSigHash, v.name);
    assert.equal(toHex(F.txHash(tx)), v.txHash, v.name);
    if (v.resolvedClaims)
      assert.deepEqual(tx.frames.filter((f) => f.mode === 3).map((f) => toHex(resolveClaim(f.data, F.sigHash40(tx)))), v.resolvedClaims, v.name);
    if (v.validTransaction === false) assert.throws(() => F.checkStatic(tx, { ...net, chainId: tx.chainId }), v.name);
  }
});

test('official mixed-signature transaction: both proofs hold over our hashes', () => {
  const v = json('vectors/mixed_signatures.json');
  const tx = F.decodeTx(fromHex(v.rawTransaction));
  F.checkStatic(tx, { ...net, chainId: tx.chainId });
  const h = F.sigHash40(tx);
  assert.equal(toHex(h), v.wideSigHash);
  const [a, b] = tx.frames;
  assert.equal(toHex(K.ecdsaRecover(h.slice(0, 32), a.data.slice(66))), toHex(a.data.slice(14, 34)));
  assert.ok(lean.verify(b.data.slice(2, 42), h, b.data.slice(82)));
});

test('leanSPHINCS: leanVM known answer, byte for byte', () => {
  const [pk, sig] = file('vectors/leanvm_known_answer.hex').toString().trim().split('\n').map((l) => fromHex('0x' + l.trim()));
  const seed = ramp(32, 37, 11);
  assert.equal(toHex(lean.publicKey(seed)), toHex(pk));
  assert.equal(toHex(lean.sign(seed, ramp(40, 7, 3), pk)), toHex(sig));
});

test('leanSPHINCS: official verify vectors', () => {
  const vs = json('vectors/leansphincs_vectors.json');
  assert.ok(vs.some((v: any) => v.valid) && vs.some((v: any) => !v.valid));
  for (const v of vs) assert.equal(lean.verify(fromHex(v.publicKey), fromHex(v.message), fromHex(v.signature)), v.valid, v.name);
});

test('leanSPHINCS: a flipped bit, a wrong key or a wrong length never passes', () => {
  const seed = ramp(32, 5, 1), m = ramp(40, 3, 9), pk = lean.publicKey(seed), sig = lean.sign(seed, m, pk);
  for (let i = 0; i < sig.length; i += 97) {
    const bad = sig.slice(); bad[i] ^= 1 << (i % 8);
    assert.equal(lean.verify(pk, m, bad), false);
  }
  const m2 = m.slice(); m2[39] ^= 1;
  assert.equal(lean.verify(pk, m2, sig), false);
  assert.equal(lean.verify(pk, m, sig.slice(1)), false);
  assert.throws(() => lean.sign(seed, m, ramp(40, 1, 1)), /another key/);
});

test('key derivation: the vectors of ethereum/lean-sphincs', () => {
  const abandon = 'abandon '.repeat(23) + 'art';
  const glory = 'glory promote mansion idle axis finger extra february uncover one trip resource lawn turtle enact monster seven myth punch hobby comfort wild raise skin';
  const s = (p: string, i = 0, a = 0, pass = '') => toHex(K.pqSeed(p, i, a, pass)).slice(2);
  assert.equal(s(abandon), 'ad9076460962590fbd4e39a37898910797be2eec6f54bbb63e0e3ade003e9b31');
  assert.equal(s(abandon, 0, 1), 'd3ff20db0ed8319c0eaa183ec5169744c8424efc875833f4313415ff9cc830cc');
  assert.equal(s(abandon, 1), '24d62e53ffc5d114eb1e59cba841cb93432db4b6ba1bb31b0074367e138dd54f');
  assert.equal(s(abandon, 0, 0, 'TREZOR'), '96ebd446be37f3131aad58b8ff136d0b759ad3cbc4bb4b21b0ab5d066c9545e7');
  assert.equal(s(glory), '5a7ecca605dd48c236fd92467a693b12faa2914f8a649392cedd7db27b0306a5');
  assert.equal(toHex(lean.publicKey(K.pqSeed(abandon, 0))), '0x356e036346283a7a775fce6000660fae57caa28a0eb83c7389e31ed651ff0bd4dd4e9227bbd63004');
  assert.equal(toHex(lean.publicKey(K.pqSeed(glory, 0))), '0xf8f51be54fa2eab46034bf639d5b12eadd84394fc79d24ef176c7b29e2e50fc6e55bfd2986f9dcd1');
  assert.throws(() => K.pqSeed('abandon '.repeat(11) + 'about', 0), /24 words/);
  assert.throws(() => K.pqSeed('abandon '.repeat(24), 0), /do not belong together/);
  assert.equal(K.newPhrase().split(' ').length, 24);
});

test('ECDSA: known address, low s, wrong signer refused', () => {
  const key = fromHex('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80');
  const address = K.ecdsaAddress(key);
  assert.equal(checksum(address), '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266');
  for (let i = 0; i < 50; i++) {
    const sig = K.ecdsaSign(key, ramp(32, 3, i), address);
    assert.equal(sig.length, 65);
    assert.ok(sig[0] <= 1);
    assert.ok(BigInt(toHex(sig.slice(33))) <= 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n);
  }
  assert.throws(() => K.ecdsaSign(key, ramp(32, 1, 1), ramp(20, 1, 1)), /another address/);
  assert.throws(() => K.ecdsaAddress(new Uint8Array(32)));
});

test('RLP: canonical only', () => {
  for (const h of ['0x8100', '0x817f', '0xb800', '0xb80100', '0xc1', '0xf800', '0x8080', '0xb90001ff', '0x'])
    assert.throws(() => decode(fromHex(h)), h);
  for (const n of [0, 1, 55, 56, 255, 256, 70000]) {
    const x = new Uint8Array(n).fill(200);
    assert.deepEqual(decode(encode([x, [x], []])), [x, [x], []]);
  }
});

test('text edges: addresses and amounts', () => {
  assert.throws(() => parseAddress('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92267'), /checksum/);
  assert.throws(() => parseAddress('0x1234'));
  assert.equal(parseUnits('0.000000000000000001'), 1n);
  assert.equal(parseUnits('12.5'), 12500000000000000000n);
  for (const bad of ['', '-1', '1e3', '1,5', '.5', '0.0000000000000000001']) assert.throws(() => parseUnits(bad), bad);
  for (const [n, d, t] of [[12500000000000000000n, 18, '12.5'], [1n, 18, '0.000000000000000001'], [7n, 0, '7'], [70n, 0, '70'], [0n, 6, '0'], [1000000n, 6, '1']] as const) {
    assert.equal(formatUnits(n, d), t);
    assert.equal(parseUnits(t, d), n);
  }
  assert.throws(() => parseUnits('1.5', 0));
});

test('the help for typing 24 words counts them and finds a wrong one at once', () => {
  const at = (text: string) => Object.values(K.wordsSoFar(text));
  assert.deepEqual(['', 'ab', 'aban', 'aban ', 'abandon act', 'zz', 'aba ', 'aban zzzz abo', 'aban '.repeat(24)].map(at), [[1, 0], [1, 0], [1, 0], [2, 0], [2, 0], [1, 1], [2, 1], [3, 2], [25, 0]]);
});

test('an error about the 24 words names the place, not the word', () => {
  assert.throws(() => K.normalizePhrase(`${'abandon '.repeat(11)}qqqq ${'abandon '.repeat(12)}`), (e: Error) => /^word 12 is not one of the words/.test(e.message) && !e.message.includes('qqqq'));
});

test('four letters and a space, letter by letter, are never called wrong, for any word of the list', () => {
  for (const word of wordlist) {
    const short = word.slice(0, 4);
    for (const typed of [short, word, short[0].toUpperCase() + short.slice(1)]) {
      for (let i = 1; i <= typed.length; i++) assert.deepEqual(K.wordsSoFar(`abou ${typed.slice(0, i)}`), { at: 2, wrong: 0 }, typed.slice(0, i));
      // A phone makes a full stop out of two spaces.
      for (const end of [' ', '. ', '\n']) assert.deepEqual(K.wordsSoFar(`abou ${typed}${end}`), { at: 3, wrong: 0 }, typed);
    }
  }
});
