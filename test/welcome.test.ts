/** The welcome service against a pretend chain that keeps balances, nonces and accounts, and can fail in chosen ways. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { birthAddress } from '../src/birth.ts';
import { checksum, fromHex, keccak, toHex, type Bytes } from '../src/bytes.ts';
import { ecdsaAddress } from '../src/keys.ts';
import { NETWORKS } from '../src/network.ts';
import { RpcError } from '../src/rpc.ts';
import { signLegacy } from '../scripts/lib/legacy.ts';
import { GIFT as GIFTS, HurriedRpc, PUBLIC, Till, type Store } from '../welcome/till.ts';

const { place: PER_PLACE, day: PER_DAY } = PUBLIC;
const GIFT = GIFTS.main;
const net = NETWORKS['hegota-devnet-1'];
const secret = new Uint8Array(32).fill(7);
const me = toHex(ecdsaAddress(secret));
const key = (n: number) => new Uint8Array(40).fill(n);

/** The day's limits as in public, but no limit by the minute, which has its own test. */
const CALM = { ...PUBLIC, minute: 1000, share: 10 };

function setup(money = 10n ** 18n, limits = CALM) {
  const m = new Map<string, unknown>();
  const store: Store = {
    get: async (k) => structuredClone(m.get(k)) as any, put: async (k, v) => void m.set(k, structuredClone(v)), delete: async (k) => m.delete(k),
    list: async ({ prefix }) => new Map([...m].filter(([k]) => k.startsWith(prefix)).sort()) as any,
  };
  const chain = {
    pool: new Map<string, Bytes>(), sent: [] as string[], nonce: 0n, money, code: new Set<string>(), balances: new Map<string, bigint>(),
    receipts: new Map<string, { ok: boolean }>(), fault: null as null | Error, loses: false, held: null as null | Promise<void>,
  };
  const rpc: any = {
    fresh: () => rpc, height: async () => 1, head: async () => ({ time: 0, baseFee: 8n }), nonce: async () => chain.nonce,
    code: async (a: Bytes) => new Uint8Array(chain.code.has(toHex(a)) ? 23 : 0),
    balance: async (a: Bytes) => (toHex(a) === me ? chain.money : chain.balances.get(toHex(a)) ?? 0n),
    receipt: async (h: string) => chain.receipts.get(h) ?? null,
    send: async (raw: Bytes) => {
      await new Promise((r) => setTimeout(r, 1));
      await chain.held;
      if (chain.fault) throw chain.fault;
      chain.sent.push(toHex(keccak(raw)));
      if (!chain.loses) chain.pool.set(toHex(keccak(raw)), raw);
    },
  };
  const mine = (hash: string, account: Bytes, ok = true) => {
    assert.ok(chain.pool.delete(hash), 'this is not in the pool');
    chain.nonce++;
    chain.receipts.set(hash, { ok });
    if (ok) chain.code.add(toHex(account)), chain.balances.set(toHex(account), GIFT);
  };
  const till = new Till(store, rpc as any, net, secret, limits);
  return { till, chain, m, mine, again: () => new Till(store, rpc as any, net, secret, limits) };
}

const waits = (m: Map<string, unknown>) => [...m].filter(([k]) => k.startsWith('tx:')).map(([, v]) => v as any).sort((a, b) => a.nonce - b.nonce);
/** Makes everything in the store older. */
const age = (m: Map<string, unknown>, ms: number) => m.forEach((v: any, k) => k.startsWith('tx:') && m.set(k, { ...v, at: v.at - ms, mined: v.mined && v.mined - ms }));

test('a new key gets one transaction, however often and however fast it asks', async () => {
  const { till, chain, mine, again } = setup();
  const all = await Promise.all([1, 1, 1].map((n) => till.welcome(key(n), 'a')));
  const { address, hash } = all[0].body;
  assert.equal(address, checksum(birthAddress(key(1), net)));
  assert.deepEqual(new Set(all.map((x) => x.body.hash)), new Set([hash]));
  assert.equal((await again().welcome(key(1), 'a')).body.hash, hash); // after a restart too
  assert.equal(chain.pool.size, 1);
  mine(hash!, birthAddress(key(1), net));
  assert.deepEqual((await till.welcome(key(1), 'a')).body, { address, already: true });
  chain.balances.set(toHex(birthAddress(key(1), net)), 0n); // spent: no second gift
  assert.deepEqual((await till.welcome(key(1), 'a')).body, { address, already: true });
  assert.equal(chain.pool.size, 0);
});

test('two keys at the same moment take two nonces', async () => {
  const { till, m } = setup();
  await Promise.all([1, 2, 3].map((n) => till.welcome(key(n), 'a')));
  assert.deepEqual(waits(m).map((p) => p.nonce), [0, 1, 2]);
});

test('an account that somebody else created without money still gets its gift, once', async () => {
  const { till, chain, mine } = setup();
  const account = birthAddress(key(1), net);
  const first = (await till.welcome(key(1), 'a')).body.hash!;
  mine(first, account, false); // ours came second and failed
  chain.code.add(toHex(account));
  chain.balances.set(toHex(account), 1n); // and left one wei in it
  const second = (await till.welcome(key(1), 'a')).body.hash!;
  assert.notEqual(second, first);
  const plain = { chainId: net.chainId, nonce: 1n, tip: 10_000_000n, maxFee: 200_000_032n, gas: 700_000n, to: account, value: GIFT, data: new Uint8Array(0) };
  assert.equal(toHex(chain.pool.get(second)!), toHex(signLegacy(secret, plain)));
  mine(second, account);
  assert.equal((await till.welcome(key(1), 'a')).body.already, true);
});

test('an account that has money but does not exist is created without a gift; a pocket gets its own amount', async () => {
  const { till, chain } = setup();
  chain.balances.set(toHex(birthAddress(key(1), net)), GIFT);
  const { hash } = (await till.welcome(key(1), 'a')).body;
  assert.ok(!toHex(chain.pool.get(hash!)!).includes(GIFT.toString(16)));
  const pocket = (await till.welcome(key(2), 'a', 'pocket')).body.hash!;
  assert.ok(toHex(chain.pool.get(pocket)!).includes(GIFTS.pocket.toString(16)));
  const main = (await till.welcome(key(3), 'a')).body.hash!;
  assert.ok(toHex(chain.pool.get(main)!).includes(GIFT.toString(16)));
});

test('limits: per place, per day, and what is left', async () => {
  const { till, m } = setup();
  for (let i = 1; i <= PER_PLACE; i++) assert.equal((await till.welcome(key(i), 'a')).status, 200);
  assert.equal((await till.welcome(key(1), 'a')).status, 200); // asking again is free
  assert.equal((await till.welcome(key(200), 'a')).status, 429);
  for (let i = PER_PLACE + 1; i <= PER_DAY; i++) assert.equal((await till.welcome(key(i), `p${i}`)).status, 200);
  assert.equal((await till.welcome(key(201), 'z')).status, 429);
  assert.ok(![...m.keys()].some((k) => k.endsWith(':a')), 'an address is stored in the clear');
  const poor = setup(GIFT);
  assert.match((await poor.till.welcome(key(1), 'a')).body.error!, /run out/);
  assert.equal(poor.chain.pool.size, 0);
});

test('a lost answer never leads to a second transaction; a refusal leaves nothing behind', async () => {
  const { till, chain, m } = setup();
  chain.fault = new RpcError('the network did not answer');
  const { hash } = (await till.welcome(key(1), 'a')).body;
  chain.fault = null;
  await till.settle();
  assert.deepEqual([...chain.pool.keys()], [hash]);

  chain.fault = new RpcError('the node answered: "request timed out"', -32603); // a proxy says this and passes it on all the same
  assert.equal((await till.welcome(key(3), 'b')).body.hash, waits(m)[1].hash);
  m.delete(`tx:${waits(m)[1].id}`);

  chain.fault = new RpcError('the node answered: "insufficient funds"', -32000);
  assert.equal((await till.welcome(key(2), 'b')).status, 503);
  assert.equal(waits(m).length, 1);
  chain.fault = new RpcError('the node answered: "unknown transaction type"', -32000);
  assert.equal((await till.welcome(key(2), 'b')).status, 503);
  assert.equal(waits(m).length, 1);
});

test('what no block takes for three minutes is signed again at the same nonce for twice the fee', async () => {
  const { till, chain, m, mine } = setup();
  const first = (await till.welcome(key(1), 'a')).body.hash!;
  const old = waits(m)[0];
  age(m, 200_000);
  const second = (await till.welcome(key(1), 'a')).body.hash!; // its owner hears the new hash
  assert.notEqual(second, first);
  const now = waits(m)[0];
  assert.deepEqual([now.nonce, now.tries, now.to, now.value, now.data], [0, 1, old.to, old.value, old.data]);
  const higher = { chainId: net.chainId, nonce: 0n, tip: 20_000_000n, maxFee: 400_000_064n, gas: 700_000n, to: fromHex(now.to), value: GIFT, data: fromHex(now.data) };
  assert.equal(toHex(chain.pool.get(second)!), toHex(signLegacy(secret, higher)));
  mine(second, birthAddress(key(1), net));
  assert.equal((await till.welcome(key(1), 'a')).body.already, true);
});

test('a hole in the nonces closes by itself: a node that lies about the nonce, a block taken back', async () => {
  const { till, chain, m } = setup();
  chain.nonce = 1000n; // a wrong answer
  await till.welcome(key(1), 'a');
  chain.nonce = 0n;
  await till.welcome(key(2), 'a');
  assert.deepEqual(waits(m).map((p) => p.nonce), [1000, 1001]);
  age(m, 200_000);
  await till.settle();
  assert.deepEqual(waits(m).map((p) => p.nonce), [0, 1]);

  chain.nonce = 2n; // both mined
  assert.equal((await till.settle()).length, 2);
  chain.nonce = 1n; // the second block is taken back, and the pool forgot
  chain.pool.clear();
  await till.settle();
  assert.deepEqual([...chain.pool.keys()], [waits(m)[1].hash]);
  chain.nonce = 2n;
  await till.settle();
  age(m, 130_000);
  assert.deepEqual(await till.settle(), []);
  assert.equal(waits(m).length, 0);
});

test('an older version that was mined and failed does not cost the user the gift', async () => {
  const { till, chain, m, mine } = setup();
  const account = birthAddress(key(1), net);
  const first = (await till.welcome(key(1), 'a')).body.hash!;
  age(m, 200_000);
  assert.notEqual((await till.welcome(key(1), 'a')).body.hash, first);
  chain.code.add(toHex(account)); // a stranger was first
  mine(first, account, false);
  const third = (await till.welcome(key(1), 'a')).body.hash!;
  assert.equal(waits(m).find((p) => !p.mined).data, '0x');
  mine(third, account);
  chain.balances.set(toHex(account), 0n);
  assert.equal((await till.welcome(key(1), 'a')).body.already, true);
});

test('a refused transaction that was mined after all is not paid again', async () => {
  const { till, chain, mine, m } = setup();
  chain.fault = new RpcError('the node answered: "replacement transaction underpriced"', -32000);
  assert.equal((await till.welcome(key(1), 'a')).status, 503);
  chain.fault = null;
  const [hash] = (m.get(`gift:${checksum(birthAddress(key(1), net))}`) as any).hashes;
  chain.pool.set(hash, new Uint8Array(1));
  mine(hash, birthAddress(key(1), net));
  chain.balances.set(toHex(birthAddress(key(1), net)), 0n);
  assert.equal((await till.welcome(key(1), 'a')).body.already, true);
});

test('a chain that stands still for hours loses nobody, and the fee stops growing', async () => {
  const { till, chain, m } = setup();
  await Promise.all([1, 2].map((n) => till.welcome(key(n), 'a')));
  for (let i = 0; i < 12; i++) {
    age(m, 200_000);
    chain.pool.clear();
    await till.settle();
  }
  assert.deepEqual(waits(m).map((p) => [p.nonce, p.tries]), [[0, 4], [1, 4]]);
  assert.equal(chain.pool.size, 2);
});

test('plain money is not sent again at another nonce', async () => {
  const { till, chain, m } = setup();
  chain.code.add(toHex(birthAddress(key(1), net)));
  chain.nonce = 9n; // a wrong answer
  await till.welcome(key(1), 'a');
  chain.nonce = 0n;
  age(m, 200_000);
  await till.settle();
  assert.equal(waits(m).length, 0);
});

test('a node that does not answer holds nobody for long', async () => {
  const slow = createServer(() => {}).listen(0, '127.0.0.1');
  await new Promise((r) => slow.once('listening', r));
  const m = new Map<string, any>();
  const store = { get: async (k: string) => m.get(k), put: async (k: string, v: any) => void m.set(k, v), delete: async (k: string) => m.delete(k), list: async () => new Map() } as Store;
  const start = Date.now();
  const till = new Till(store, new HurriedRpc(`http://127.0.0.1:${(slow.address() as any).port}`), net, secret);
  assert.equal((await till.welcome(key(1), 'a')).status, 503);
  assert.ok(Date.now() - start < 35_000);
  slow.closeAllConnections();
  slow.close();
});

test('an account that has money is created even when the pot is too low for a gift or the day is full', async () => {
  const low = setup(10n ** 15n);
  low.chain.balances.set(toHex(birthAddress(key(1), net)), GIFT);
  assert.equal((await low.till.welcome(key(1), 'a')).status, 200);
  assert.match((await low.till.welcome(key(2), 'a')).body.error!, /run out/);
  const nothing = setup(10n ** 12n);
  nothing.chain.balances.set(toHex(birthAddress(key(1), net)), GIFT);
  assert.equal((await nothing.till.welcome(key(1), 'a')).status, 503);

  const { till, chain } = setup();
  for (let i = 1; i <= PER_PLACE; i++) await till.welcome(key(i), 'a');
  chain.balances.set(toHex(birthAddress(key(200), net)), GIFT);
  assert.equal((await till.welcome(key(200), 'a')).status, 200);
  assert.equal((await till.welcome(key(201), 'a')).status, 429);
});

test('after "too many requests" a request asks once more and then stops, whoever comes next', async () => {
  let asked = 0;
  const strict = createServer((_, r) => { asked++; r.writeHead(429).end('slow down'); }).listen(0, '127.0.0.1');
  await new Promise((r) => strict.once('listening', r));
  const url = `http://127.0.0.1:${(strict.address() as any).port}`;
  const counted = new HurriedRpc(url);
  counted.until = Date.now() + 60_000;
  await assert.rejects(counted.call('eth_blockNumber'));
  await new Promise((r) => setTimeout(r, 9_000)); // the third would come after twelve seconds
  assert.equal(asked, 2);
  const old = new HurriedRpc(url);
  old.until = Date.now() + 1_000;
  await assert.rejects(old.call('eth_blockNumber'));
  assert.ok(old.fresh().until > Date.now() + 10_000);
  await new Promise((r) => setTimeout(r, 4_500));
  assert.equal(asked, 3);
  strict.closeAllConnections();
  strict.close();
});

test('ten wait at most; whom the limits refuse does not wait at all; the one with money does', async () => {
  const { till, chain } = setup();
  for (let i = 1; i <= PER_PLACE; i++) await till.welcome(key(i), 'a');
  let go = () => {};
  chain.held = new Promise((r) => { go = r; });
  const waiting = Array.from({ length: 9 }, (_, i) => till.welcome(key(20 + i), `p${i}`));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((await till.welcome(key(100), 'a')).status, 429); // answered although the queue stands still
  chain.balances.set(toHex(birthAddress(key(101), net)), GIFT);
  const paid = till.welcome(key(101), 'a'); // the tenth
  await new Promise((r) => setTimeout(r, 20));
  const late = await till.welcome(key(102), 'q');
  assert.deepEqual([late.status, late.body.error!.slice(0, 8)], [503, 'Too many']);
  go();
  assert.deepEqual((await Promise.all([...waiting, paid])).map((x) => x.status), Array(10).fill(200));
  assert.equal((await till.welcome(key(102), 'q')).status, 200); // there is room again
});

test('it asks to be woken before anything is sent, and only for those in the queue', async () => {
  const { till: { store, rpc }, chain } = setup();
  const woken: number[] = [];
  const till = new Till(store, rpc, net, secret, { ...CALM, place: 1, day: 9 }, async () => void woken.push(chain.sent.length));
  await till.welcome(key(1), 'a');
  assert.equal((await till.welcome(key(2), 'a')).status, 429);
  assert.deepEqual(woken, [0]);
});

test('five requests a minute from one place, counted exactly, whatever they ask; a minute later there is room again', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-30T12:00:00Z') });
  const { till, chain } = setup(undefined, PUBLIC);
  const ask = async (place: string) => (await till.welcome(key(1), place)).status;
  for (let i = 0; i < 5; i++) assert.equal(await ask('1.2.3.4'), 200);
  assert.deepEqual([await ask('1.2.3.4'), await ask('1.2.3.4'), await ask('1.2.3.5')], [429, 429, 200]);
  assert.equal(chain.sent.length, 1 + 5); // the first one, and the five later ones who sent it again
  t.mock.timers.tick(59_000);
  assert.equal(await ask('1.2.3.4'), 429);
  t.mock.timers.tick(1_001);
  assert.equal(await ask('1.2.3.4'), 200); // those who were refused did not make it longer
});

test('who is refused because two are at work loses none of the five', async () => {
  const { till } = setup(undefined, PUBLIC);
  const five = await Promise.all([1, 2, 3, 4, 5].map((n) => till.welcome(key(n), '1.2.3.4')));
  assert.deepEqual(five.map((x) => x.status), [200, 200, 503, 503, 503]);
  for (let i = 0; i < 3; i++) assert.equal((await till.welcome(key(1), '1.2.3.4')).status, 200);
  assert.equal((await till.welcome(key(1), '1.2.3.4')).status, 429);
});

test('one network has two at work at most, also with many /64; others still get in; its share comes back', async () => {
  const { till, chain } = setup(undefined, PUBLIC);
  let go = () => {};
  chain.held = new Promise((r) => { go = r; });
  const one = [1, 2].map((n) => till.welcome(key(n), `8193:3512:7:${n}`));
  const third = await till.welcome(key(3), '8193:3512:7:3');
  assert.deepEqual([third.status, third.body.error!.slice(0, 8)], [503, 'Too many']);
  const others = [4, 5].map((n) => till.welcome(key(n), n === 4 ? '8193:3512:8:1' : '1.2.3.4'));
  go();
  assert.deepEqual((await Promise.all([...one, ...others])).map((x) => x.status), [200, 200, 200, 200]);
  assert.equal((await till.welcome(key(3), '8193:3512:7:3')).status, 200);
  chain.fault = new RpcError('the node answered: "insufficient funds"', -32000);
  for (let i = 6; i < 10; i++) assert.equal((await till.welcome(key(i), `8193:3512:9:${i}`)).status, 503); // a failure gives it back too
  chain.fault = null;
  assert.equal((await till.welcome(key(6), '8193:3512:9:1')).status, 200);
});
