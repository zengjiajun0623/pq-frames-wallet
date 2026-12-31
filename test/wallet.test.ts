/** The signing gate and the rules that need memory, against a node that lies. No network. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import * as A from '../src/account.ts';
import { concat, equal, keccak, leftPad32, toHex, uintBytes, type Bytes } from '../src/bytes.ts';
import * as F from '../src/frametx.ts';
import { ecdsaAddress, ecdsaRecover, normalizePhrase } from '../src/keys.ts';
import { decode, encode, type Rlp } from '../src/rlp.ts';
import { LeanSphincs } from '../src/leansphincs.ts';
import { NETWORKS } from '../src/network.ts';
import { SIGNATURE_BUDGET, Wallet, type Store } from '../src/wallet.ts';
import { Pace, Rpc } from '../src/rpc.ts';

const net = NETWORKS['hegota-devnet-1'];
const lean = await LeanSphincs.load(readFileSync(new URL('../src/leansphincs.wasm', import.meta.url)));
const fill = (n: number, b: number) => new Uint8Array(n).fill(b);
const ecdsa = fill(32, 7), me = ecdsaAddress(ecdsa);
const [k0, k1] = [1, 2].map((b) => ({ seed: fill(32, b), publicKey: lean.publicKey(fill(32, b)) }));
const to = fill(20, 0xaa), token = fill(20, 0xbb);
const terms: A.Terms = { nonce: 5n, maxFee: 10n ** 15n, tip: 10n ** 9n, expiry: BigInt(Math.floor(Date.now() / 1000) + 600) };
const actions: A.Action[] = [
  { do: 'upgrade', newKey: k0.publicKey },
  { do: 'change-key', key: k0.publicKey, newKey: k1.publicKey },
  { do: 'send-eth', key: k0.publicKey, to, amount: 123n },
  { do: 'send-token', key: k0.publicKey, token, to, amount: 456n },
];
const secrets: A.Secrets = { ecdsa, pq: [k0, k1] };

test('each action survives the round trip and is signed by exactly the right keys', () => {
  for (const a of actions) {
    const tx = A.build(me, a, terms, net);
    const d = A.describe(F.decodeTx(F.encodeTx(tx)), net);
    assert.deepEqual(d.action, a);
    assert.deepEqual(d.terms, terms);
    const signed = A.sign(tx, secrets, net, lean);
    const hash = F.sigHash40(tx);
    assert.equal(toHex(F.sigHash40(signed)), toHex(hash));
    const proofs = signed.frames.filter((f) => f.mode === F.Mode.PROOF);
    assert.equal(proofs.length, 'newKey' in a ? 2 : 1);
    for (const f of proofs) {
      if (equal(f.target!, net.secp256k1Verifier)) assert.equal(toHex(ecdsaRecover(hash.slice(0, 32), f.data.slice(66))), toHex(me));
      else assert.ok(lean.verify(f.data.slice(2, 42), hash, f.data.slice(82)));
    }
    assert.deepEqual(A.describe(signed, net).action, a, 'a signed transaction reads the same');
    // Public nodes allow 100,000 gas for validation: everything before the action.
    assert.ok(signed.frames.slice(0, -1).reduce((n, f) => n + f.execution, 0n) <= 100_000n);
  }
});

test('the frame data is what the EIP says', () => {
  const last = (a: A.Action) => A.build(me, a, terms, net).frames.at(-1)!;
  assert.equal(toHex(last(actions[0]).data), '0x01' + '00000000000000000000000000000000000081a3' + toHex(k0.publicKey).slice(2));
  assert.equal(last(actions[0]).target, null);
  assert.deepEqual([last(actions[2]).target, last(actions[2]).value, last(actions[2]).data.length], [to, 123n, 0]);
  assert.equal(toHex(last(actions[3]).data), '0xa9059cbb' + '00'.repeat(12) + 'aa'.repeat(20) + '00'.repeat(30) + '01c8');
  assert.equal(last(actions[3]).value, 0n);
});

test('the signer refuses every other transaction', () => {
  const edits: [string, (t: F.FrameTx) => void][] = [
    ['another chain', (t) => { t.chainId = 1n; }],
    ['a far expiry', (t) => { t.frames.at(-3)!.data = uintBytes(terms.expiry + 3600n, 8); }],
    ['no expiry', (t) => { t.frames.splice(-3, 1); }],
    ['another expiry contract', (t) => { t.frames.at(-3)!.target = to; }],
    ['an extra call', (t) => { t.frames.push({ ...t.frames.at(-1)!, target: fill(20, 9), value: 1n }); }],
    ['an extra key change', (t) => { t.frames.push({ ...A.build(me, actions[1], terms, net).frames.at(-1)! }); }],
    ['an extra proof', (t) => { t.frames.unshift({ ...t.frames[0] }); }],
    ['a batch flag', (t) => { t.frames.push({ ...t.frames.at(-1)! }); t.frames.at(-2)!.flags = 4; }],
    ['only half an approval', (t) => { t.frames.at(-2)!.flags = 2; }],
    ['another payer', (t) => { t.frames.at(-2)!.flags = 1; t.frames.at(-2)!.target = to; }],
    ['data for the approval', (t) => { t.frames.at(-2)!.data = fill(1, 1); }],
    ['a huge fee', (t) => { t.maxFee = A.MAX_FEE + 1n; }],
    ['a tip above the fee', (t) => { t.maxPriorityFeePerGas = t.maxFee + 1n; }],
    ['another gas limit', (t) => { t.frames.at(-1)!.execution += 1n; }],
    ['another state limit', (t) => { t.frames.at(-1)!.state += 1n; }],
    ['a trailing byte', (t) => { t.frames.at(-1)!.data = concat(t.frames.at(-1)!.data, fill(1, 0)); }],
    ['a changed selector', (t) => { const d = t.frames.at(-1)!.data = concat(t.frames.at(-1)!.data, fill(t.frames.at(-1)!.data.length ? 0 : 68, 0)); d[0] ^= 2; }],
    ['value with a call', (t) => { const f = t.frames.at(-1)!; if (f.data.length) f.value += 1n; else f.data = fill(4, 1); }],
    ['an explicit message', (t) => { t.frames[0].data[t.frames[0].data[0] + 2] = 1; }],
    ['a blob', (t) => { t.blobHashes = [concat(fill(1, 1), fill(31, 0))]; }],
    ['a DEFAULT frame', (t) => { t.frames.at(-1)!.mode = F.Mode.DEFAULT; }],
  ];
  for (const a of actions) for (const [what, edit] of edits) {
    const tx = structuredClone(A.build(me, a, terms, net));
    edit(tx);
    assert.throws(() => A.sign(tx, secrets, net, lean), Error, `${a.do}: ${what}`);
  }
});

test('actions that would lose money or lock the account cannot be built', () => {
  const bad: [A.Action, RegExp][] = [
    [{ do: 'send-eth', key: k0.publicKey, to: me, amount: 1n }, /sending from/],
    [{ do: 'send-eth', key: k0.publicKey, to: fill(20, 0), amount: 1n }, /zero address/],
    [{ do: 'send-eth', key: k0.publicKey, to, amount: 0n }, /amount is zero/],
    [{ do: 'send-token', key: k0.publicKey, token, to: token, amount: 1n }, /token itself/],
    [{ do: 'send-token', key: k0.publicKey, token: me, to, amount: 1n }, /not a token/],
    [{ do: 'change-key', key: k0.publicKey, newKey: k0.publicKey }, /same/],
    [{ do: 'upgrade', newKey: fill(40, 0) }, /bad new key/],
    [{ do: 'upgrade', newKey: fill(39, 1) }, /bad new key/],
  ];
  for (const [a, want] of bad) assert.throws(() => A.build(me, a, terms, net), want);
});

test('a missing or foreign key signs nothing', () => {
  const tx = A.build(me, actions[0], terms, net);
  assert.throws(() => A.sign(tx, { pq: [k0] }, net, lean), /old key is missing/);
  assert.throws(() => A.sign(tx, { ecdsa: fill(32, 8), pq: [k0] }, net, lean), /another address/);
  assert.throws(() => A.sign(tx, { ecdsa, pq: [k1] }, net, lean), /missing/);
  assert.throws(() => A.sign(tx, { ecdsa, pq: [{ seed: k1.seed, publicKey: k0.publicKey }] }, net, lean), /another key/);
});

// ---- the wallet against a lying node ----

const now = () => Math.floor(Date.now() / 1000);
function fake(over: Record<string, unknown> = {}) {
  const sent: Bytes[] = [];
  const word = (b: Bytes) => async () => b;
  const state = {
    chain: net.chainId, time: now(), baseFee: 7n, balance: 10n ** 18n, nonce: 5n, code: A.keyedCode(net) as Bytes, key: k0.publicKey as Bytes,
    receipt: null as any, refuse: '', ...over,
  };
  const packed = () => concat(net.leansphincsVerifier, Uint8Array.of(40), state.key, fill(3, 0));
  const rpc = {
    height: async () => 1, chainId: async () => state.chain, head: async () => ({ time: state.time, baseFee: state.baseFee }),
    balance: async () => state.balance, nonce: async () => state.nonce, code: async () => state.code,
    storage: async (_: Bytes, slot: bigint) => (slot === net.keySlot ? packed().slice(0, 32) : packed().slice(32, 64)),
    receipt: async () => state.receipt, view: word(fill(0, 0)),
    send: async (raw: Bytes) => {
      sent.push(raw);
      if (state.refuse) throw new Error(state.refuse);
      return toHex(F.txHash(F.decodeTx(raw)));
    },
  } as unknown as Rpc;
  const m = new Map<string, string>();
  const store: Store = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
  return { state, sent, store, m, w: new Wallet(net, rpc, lean, store) };
}
const pay: A.Action = { do: 'send-eth', key: k0.publicKey, to, amount: 1000n };
const mined = { ok: true, frames: [], logs: [], block: 1, gasUsed: 1n };

test('lies about chain, clock, fee, balance, key or code stop before anything is signed', async () => {
  for (const [lie, want] of [
    [{ chain: 1n }, /another network/], [{ time: now() - 500 }, /clock/], [{ time: now() + 500 }, /clock/],
    [{ baseFee: 10n ** 12n }, /ever pay in fees/], [{ balance: 1000n }, /you have 0 ETH/], [{ key: k1.publicKey }, /do not control/],
    [{ code: fill(0, 0) }, /do not control/], [{ code: fill(23, 1) }, /do not control/],
  ] as const) {
    const { w, sent } = fake(lie);
    await assert.rejects(async () => w.plan(await w.read(me), pay), want);
    assert.equal(sent.length, 0);
  }
  const { w } = fake();
  await assert.rejects(async () => w.plan(await w.read(me), actions[0]), /only an ordinary account/);
});

test('one transaction at a time; it is remembered before it is sent', async () => {
  const { w, state, sent, m } = fake();
  const plan = await w.plan(await w.read(me), pay);
  const p = await w.confirm(plan, { pq: [k0] });
  assert.equal(sent.length, 1);
  assert.equal(toHex(F.txHash(F.decodeTx(sent[0]))), p.hash);
  await assert.rejects(async () => w.plan(await w.read(me), pay), /under way/);
  await assert.rejects(() => w.confirm(plan, { pq: [k0] }), /under way/);
  assert.equal((await w.follow(me, p)).is, 'waiting');
  state.receipt = mined;
  assert.equal((await w.follow(me, p)).is, 'done');
  assert.equal(w.pending(me), null);
  assert.ok([...m.keys()].every((k) => /^signatures:/.test(k)));
});

test('a review from before another transaction, or without a network, is not signed and locks nothing', async () => {
  const { w, state, sent, m } = fake();
  const plan = await w.plan(await w.read(me), pay);
  state.nonce = 6n;
  await assert.rejects(() => w.confirm(plan, { pq: [k0] }), /something else since you looked/);
  state.nonce = 5n;
  const { height } = w.rpc;
  w.rpc.height = async () => { throw new Error('no network'); };
  await assert.rejects(() => w.confirm(plan, { pq: [k0] }), /no network/);
  w.rpc.height = height;
  assert.equal(sent.length + m.size, 0);
  await Promise.allSettled([w.confirm(plan, { pq: [k0] }), w.confirm(plan, { pq: [k0] })]);
  assert.equal(sent.length, 1, 'two at the same moment send one');
});

test('four letters of a word are enough, three wrong ones are not', () => {
  const full = 'abandon '.repeat(23) + 'art';
  assert.equal(normalizePhrase('aban '.repeat(23) + 'ART'), full);
  assert.equal(normalizePhrase(full.split(' ').map((x, i) => `${i + 1}. ${x}`).join('\n')), full);
  for (const bad of ['aba', 'abandonx', 'abax']) assert.throws(() => normalizePhrase(`${bad} ` + 'abandon '.repeat(22) + 'art'), /is not one of the words/);
});

test('a number longer than 32 bytes is refused before it is read', () => {
  const [, ...rest] = decode(F.encodeTx(A.build(me, pay, terms, net)).slice(1)) as Rlp[];
  assert.throws(() => F.decodeTx(concat(Uint8Array.of(6), encode([fill(33, 1), ...rest]))), /too large/);
});

/** Moves the wall clock for one piece of work. */
async function later<T>(seconds: number, job: () => Promise<T>): Promise<T> {
  const real = Date.now;
  Date.now = () => real() + seconds * 1000;
  try {
    return await job();
  } finally {
    Date.now = real;
  }
}
const next = async (w: Wallet, a = pay) => w.plan(await w.read(me), a);

test('refused or unanswered: nothing new until it expired, then only with the same nonce', async () => {
  const { w, state, sent } = fake({ refuse: 'timeout' });
  const p = await w.confirm(await next(w), { pq: [k0] });
  assert.match(p.refusal!, /timeout/);
  assert.equal(w.pending(me)!.hash, p.hash);
  state.refuse = '';
  await assert.rejects(() => next(w), /wait up to 11 min/);
  await assert.rejects(() => next(w, actions[1]), /under way/, 'nor another key change');
  await later(700, async () => {
    state.time = now();
    assert.equal((await w.follow(me, p)).is, 'expired');
    await w.confirm(await next(w), { pq: [k0] });
  });
  assert.deepEqual(sent.map((r) => F.decodeTx(r).nonce), [5n, 5n]);
});

test('a lagging node says expired although it was mined: no second payment', async () => {
  const { w, state, sent } = fake();
  const p = await w.confirm(await next(w), { pq: [k0] });
  await later(700, async () => {
    state.time = now();
    assert.equal((await w.follow(me, p)).is, 'expired'); // from a node that is behind
    state.nonce = 6n; // the next answer comes from one that is not
    await assert.rejects(() => next(w), /may have been mined after all/);
    assert.equal(sent.length, 1);
    await next(w); // after that warning the user decides
  });
});

test('a false "failed" receipt does not open the way for a repeat while the first could still land', async () => {
  const { w, state } = fake();
  const p = await w.confirm(await next(w), { pq: [k0] });
  state.receipt = { ...mined, ok: false };
  state.nonce = 6n;
  assert.equal((await w.follow(me, p)).is, 'failed');
  await assert.rejects(() => next(w), /failed, says the node/);
  await later(700, async () => {
    state.time = now();
    await next(w);
  });
});

test('a slow tab does not erase the record of a newer transaction', async () => {
  const { w, state } = fake();
  const first = await w.confirm(await next(w), { pq: [k0] });
  state.receipt = mined;
  await w.follow(me, first);
  state.receipt = null;
  state.nonce = 6n;
  const second = await w.confirm(await next(w), { pq: [k0] });
  state.receipt = mined;
  assert.equal((await w.follow(me, first)).is, 'done');
  assert.equal(w.pending(me)!.hash, second.hash);
});

test('without a receipt: void only after expiry on both clocks and with the nonce unused', async () => {
  const { w, state } = fake();
  const p = await w.confirm(await next(w), { pq: [k0] });
  state.time = p.expiry + 3600; // the node claims it is late
  assert.equal((await w.follow(me, p)).is, 'waiting');
  const late = { ...p, expiry: now() - 100 };
  state.time = late.expiry + 10;
  assert.equal((await w.follow(me, late)).is, 'waiting');
  state.time = now();
  assert.equal((await w.follow(me, late)).is, 'expired');
  state.nonce = 6n;
  assert.equal((await w.follow(me, late)).is, 'unclear');
  assert.equal(w.pending(me)!.is, 'unclear'); // stays until the owner has read it, and blocks nothing
  w.free(me, 6n);
  w.forget(me, late);
  assert.equal(w.pending(me), null);
});

test('a payment made with a false, too high nonce blocks nothing once it is void', async () => {
  const { w, state } = fake();
  state.nonce = 6n;
  const p = await w.confirm(await next(w), { pq: [k0] });
  state.nonce = 5n;
  assert.throws(() => w.free(me, 5n));
  const late = { ...p, expiry: now() - 100 };
  assert.equal((await w.follow(me, late)).is, 'expired');
  w.free(me, 5n);
  assert.throws(() => w.free(me, 7n), /may have been mined/);
});

test('an account whose nonce would use up the signature count is not upgraded', async () => {
  const { w, state } = fake({ code: fill(0, 0), nonce: 50_001n });
  await assert.rejects(() => next(w, actions[0]), /too many transactions/);
  state.nonce = 50_000n;
  await next(w, actions[0]);
});

test('high fees take less room before they stop a key change', async () => {
  const change = async (baseFee: bigint) => (await next(fake({ baseFee }).w, actions[1])).terms.maxFee;
  assert.ok((await change(10n ** 9n)) < A.MAX_FEE);
  assert.equal(await change(12n * 10n ** 9n), A.MAX_FEE);
  await assert.rejects(change(40n * 10n ** 9n), /ever pay in fees/);
});

test('a stale plan is not signed', async () => {
  const { w, sent } = fake();
  const plan = await w.plan(await w.read(me), pay);
  const old = A.build(me, pay, { ...plan.terms, expiry: BigInt(now() + 30) }, net);
  await assert.rejects(() => w.confirm({ ...plan, ...A.describe(old, net), tx: old }, { pq: [k0] }), /expired/);
  assert.equal(sent.length, 0);
});

test('signatures are counted before signing and stop at the budget', async () => {
  const name = `signatures:${toHex(k0.publicKey)}`;
  const { w, m, state } = fake({ refuse: 'no' });
  await w.confirm(await next(w), { pq: [k0] });
  assert.equal(m.get(name), '1', 'only the own count is kept');
  m.clear();
  state.refuse = '';
  for (const [stored, nonce] of [[SIGNATURE_BUDGET, 5n], [0, BigInt(SIGNATURE_BUDGET)], ['junk', 5n], ['', 5n], [-5, BigInt(SIGNATURE_BUDGET)]] as const) {
    m.clear();
    m.set(name, String(stored));
    state.nonce = nonce;
    const before = w.pending(me);
    assert.equal(before, null);
    await assert.rejects(async () => w.confirm(await w.plan(await w.read(me), pay), { pq: [k0] }), /change the key/);
  }
  // The key can still be replaced, but not for ever.
  m.clear();
  m.set(name, '120000');
  await assert.rejects(async () => w.confirm(await next(w, actions[1]), { pq: [k0, k1] }), /change the key/);
  m.clear();
  await w.confirm(await w.plan(await w.read(me), actions[1]), { pq: [k0, k1] });
});

test('a backup is proven by deriving the key again', () => {
  const { w } = fake();
  const phrase = 'abandon '.repeat(23) + 'art';
  const key = w.key(phrase);
  assert.ok(equal(w.proveBackup(phrase, key.publicKey).publicKey, key.publicKey));
  assert.throws(() => w.proveBackup(phrase, k0.publicKey), /another key/);
});

test('a token transfer counts only with the exact event', () => {
  const event = keccak(new TextEncoder().encode('Transfer(address,address,uint256)'));
  const a = actions[3];
  const log = { address: token, topics: [event, leftPad32(me), leftPad32(to)], data: uintBytes(456n, 32) };
  const says = (l: object) => Wallet.moved({ ...mined, logs: [{ ...log, ...l }] } as any, me, a);
  assert.equal(says({}), true);
  assert.equal(says({ address: to }), false);
  assert.equal(says({ data: uintBytes(455n, 32) }), false);
  assert.equal(says({ topics: [event, leftPad32(to), leftPad32(to)] }), false);
  assert.equal(says({ topics: [event, leftPad32(me), leftPad32(me)] }), false);
  assert.equal(says({ topics: [fill(32, 1), leftPad32(me), leftPad32(to)] }), false);
  assert.equal(Wallet.moved(mined as any, me, a), false);
});

test('a relay that is busy is asked again, and a call that it refused was not passed on', async () => {
  let asked = 0, passed = 0;
  const server = createServer((_, r) => {
    if (++asked === 1) return void r.writeHead(429).end('{"error":{"message":"too many requests"}}');
    passed++;
    r.end('{"result":"0x2a"}');
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const rpc = new Rpc(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
  assert.equal(await rpc.call('eth_sendRawTransaction', ['0x']), '0x2a');
  assert.deepEqual([asked, passed], [2, 1]);
  server.close();
});

test('a server that is asked too much is asked less and less, until it answers', () => {
  const pace = new Pace(), after = (answered: boolean) => { pace.note(answered); return pace.extra; };
  assert.deepEqual([false, false, false, false, false, false, true, false].map(after), [4000, 8000, 16_000, 32_000, 60_000, 60_000, 0, 4000]);
});

test('opening the page costs no request of the Worker: only /rpc goes there first', () => {
  assert.match(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'), /"run_worker_first": \["\/rpc", "!\/\*\.\*", "!\/\*\/\*"\]/);
});
