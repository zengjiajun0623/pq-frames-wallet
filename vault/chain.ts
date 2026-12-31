/**
 * The vault's rules, tried on a local chain without a block producer: this script asks the node for a block with exactly
 * one transaction, so "refused" means the node's block rules refuse it, not only its mempool.
 * Every refusal is paired with a control: the nearest transaction that differs only in the thing under test and works.
 */
import { build, pqProof, sign } from '../src/account.ts';
import { concat, equal, fromHex, keccak, leftPad32, toBig, toHex, uintBytes, type Bytes } from '../src/bytes.ts';
import * as F from '../src/frametx.ts';
import { newEcdsaKey, ecdsaAddress } from '../src/keys.ts';
import { encode, int } from '../src/rlp.ts';
import { include } from '../scripts/lib/builder.ts';
import { authorization } from '../scripts/lib/legacy.ts';
import { funder, lean, legacyTx, net, rpc } from '../scripts/lib/setup.ts';
import { readFileSync } from 'node:fs';
import { buildAddKeys, buildVault, type AddKeys, type Pair, type VaultAction } from './vault.ts';
import { CREATION } from './code.ts';

export type Key = { seed: Bytes; publicKey: Bytes };
export const key = (): Key => {
  const seed = crypto.getRandomValues(new Uint8Array(32));
  return { seed, publicKey: lean.publicKey(seed) };
};
const FACTORY = fromHex('0x4e59b44847b379578588920cA78FbF26c0B4956C');
const fresh = () => ecdsaAddress(newEcdsaKey());
const pub = (ks: Key[]) => ks.map((k) => k.publicKey);

/** Fills every proof frame. `hashOf` lets a test sign something else than this transaction. */
export function signAll(tx: F.FrameTx, keys: Key[], hashOf: F.FrameTx = tx): F.FrameTx {
  const hash = F.sigHash40(hashOf);
  return { ...tx, frames: tx.frames.map((f) => {
    if (f.mode !== F.Mode.PROOF) return f;
    const k = keys.find((x) => equal(x.publicKey, f.data.slice(2, 42)))!;
    return { ...f, data: concat(f.data.slice(0, 82), lean.sign(k.seed, hash, k.publicKey)) };
  }) };
}

export async function suite(creation: string, runtime: string, log = (_: string) => {}, stopAtFirst = false): Promise<string[]> {
  const failures: string[] = [];
  const check = (what: string, ok: boolean, note = '') => {
    log(`${ok ? 'ok  ' : 'FAIL'} ${what}${note && '  ' + note}`);
    if (!ok) failures.push(what);
    if (!ok && stopAtFirst) throw new Error(`caught by: ${what}`);
  };
  const now = async () => rpc.height();
  const nonce = async (a: Bytes) => rpc.nonce(a, await now());
  const terms = async (a: Bytes) => ({ nonce: await nonce(a), tip: 10n ** 9n, maxFee: 10n ** 16n, expiry: BigInt(Math.floor(Date.now() / 1000) + 600) });
  const legacy = async (to: Bytes | null, value: bigint, data: Bytes = new Uint8Array(0)) => {
    const raw = await legacyTx(rpc, funder, to, value, { data, gas: 3_000_000n });
    await include(rpc, [raw]);
    return (await rpc.receipt(toHex(keccak(raw))))!;
  };
  /** An old account, upgraded to one post-quantum key: where every vault starts. */
  const single = async (k: Key, prepare = async (_ecdsa: Bytes, _address: Bytes) => {}): Promise<Bytes> => {
    const ecdsa = newEcdsaKey();
    const address = ecdsaAddress(ecdsa);
    await legacy(address, 10n ** 18n);
    await prepare(ecdsa, address);
    const tx = build(address, { do: 'upgrade', newKey: k.publicKey }, await terms(address), net);
    await include(rpc, [F.encodeTx(sign(tx, { ecdsa, pq: [k] }, net, lean))]);
    return address;
  };
  const add = (phone: Key, agent: Key, current: Key, salt = crypto.getRandomValues(new Uint8Array(32))): AddKeys =>
    ({ phone: phone.publicKey, agent: agent.publicKey, current: current.publicKey, salt });
  /** `buildAddKeys`, with the code under test in place of the real one. */
  const steps = async (account: Bytes, a: AddKeys): Promise<F.FrameTx> => {
    const tx = buildAddKeys(account, a, await terms(account), net);
    if (creation === CREATION) return tx;
    const init = concat(fromHex(creation), leftPad32(account));
    const code = keccak(Uint8Array.of(0xff), FACTORY, a.salt, keccak(init)).slice(12);
    return { ...tx, frames: tx.frames.map((f, i) => (i === 5 ? { ...f, data: concat(a.salt, init) } : i === 6 ? { ...f, data: concat(Uint8Array.of(0), code) } : f)) };
  };
  const make = async (p: Key, g: Key, c: Key, account?: Bytes): Promise<Bytes> => {
    account ??= await single(c);
    const x = await run(signAll(await steps(account, add(p, g, c)), [p, g, c]));
    if (x.is !== 'done') throw new Error(`an account cannot get three keys: ${x.why ?? JSON.stringify(x.r.frames.map((f: any) => f.status))}`);
    return account;
  };
  /** Mined with every frame successful, mined with a failed frame, or refused. */
  const run = async (tx: F.FrameTx): Promise<{ is: 'done' | 'failed' | 'refused'; why?: string; r?: any }> => {
    try {
      await include(rpc, [F.encodeTx(tx)]);
    } catch (e: any) {
      return { is: 'refused', why: e.message };
    }
    const r = (await rpc.receipt(toHex(F.txHash(tx))))!;
    return { is: r.ok ? 'done' : 'failed', r };
  };
  const stored = async (a: Bytes) => {
    const h = await now();
    return Promise.all([0n, 2n, 4n].map(async (s) => toHex(concat(await rpc.storage(a, s, h), (await rpc.storage(a, s + 1n, h)).slice(0, 8)))));
  };
  const expect = async (what: string, tx: F.FrameTx, is: 'done' | 'failed' | 'refused') => {
    const x = await run(tx);
    check(what, x.is === is, x.is === 'refused' ? x.why?.slice(0, 110) : `gas ${x.r.gasUsed} frames ${x.r.frames.map((f: any) => `${f.status}:${f.execution}+${f.state}`).join(' ')}`);
    return x;
  };
  const pay = (to = fresh(), amount = 5n): VaultAction => ({ do: 'send-eth', to, amount });
  const pair = (a: Key, b: Key): Pair => [a.publicKey, b.publicKey];

  const [phone, home, paper, other, next, n2] = [key(), key(), key(), key(), key(), key()];
  const keys = pub([phone, home, paper]);
  const all = [phone, home, paper, next, n2, other];

  // One key becomes three, or nothing happens. Each broken form differs from the working one in a single thing.
  const v = await single(paper);
  const one0 = toHex(await rpc.code(v, await now()));
  const keySlot = async () => toHex(await rpc.storage(v, net.keySlot, await now()));
  const slot0 = await keySlot();
  const untouched = async () => toHex(await rpc.code(v, await now())) === one0 && (await keySlot()) === slot0 && (await stored(v)).every((k) => /^0x0*$/.test(k));
  const three = () => steps(v, add(phone, home, paper));
  const edit = (tx: F.FrameTx, i: number, f: Partial<F.Frame>) => ({ ...tx, frames: tx.frames.map((g, j) => (i === j ? { ...g, ...f } : g)) });
  const wkey = (i: number, k: Bytes) => concat(Uint8Array.of(i), k);
  for (const [what, tx] of [
    ['the code cannot be deployed', edit(await three(), 5, { state: 1n })],
    ['the phone key did not sign', edit(await three(), 7, { data: wkey(0, next.publicKey) })],
    ['the agent key did not sign', edit(await three(), 8, { data: wkey(1, next.publicKey) })],
    ['the paper key did not sign', edit(await three(), 9, { data: wkey(2, next.publicKey) })],
    ['the phone key is used twice', edit(await three(), 8, { data: wkey(1, phone.publicKey) })],
    ['the paper slot gets the phone key', edit(await three(), 9, { data: wkey(2, phone.publicKey) })],
    ['the paper slot gets the agent key', edit(await three(), 9, { data: wkey(2, home.publicKey) })],
    ['the last key runs out of gas', edit(await three(), 9, { state: 195_000n })],
  ] as [string, F.FrameTx][]) {
    await expect(`one key to three fails if ${what}`, signAll({ ...tx, nonce: await nonce(v) }, all), 'failed');
    check('  and the account still has its one key', await untouched());
  }
  // Somebody sees the salt and tries to deploy the same code first. Only the account can, so it does not stop the step.
  const seen = add(phone, home, paper);
  const seenTx = await steps(v, seen);
  check('nobody else can deploy the code first', !(await legacy(FACTORY, 0n, seenTx.frames[5].data)).ok);
  const only = signAll({ ...build(v, { do: 'send-eth', key: paper.publicKey, to: fresh(), amount: 5n }, await terms(v), net) }, [paper]);
  await expect('control: the one key still pays', only, 'done');
  const noPaper = await three();
  await expect('one key to three without the current key is refused', signAll({ ...noPaper, frames: noPaper.frames.slice(1) }, all), 'refused');

  const move = signAll({ ...seenTx, nonce: await nonce(v) }, all);
  await expect('one key becomes three', move, 'done');
  await expect('the same transaction again is refused', move, 'refused');
  const at = await now(), code = await rpc.code(v, at);
  check('the account delegates to the code, and ECDSA stays off', toHex(code.slice(0, 3)) === '0xef0101' && toHex(await rpc.code(code.slice(3), at)) === runtime);
  check('the keys are stored in order', (await stored(v)).join() === keys.map(toHex).join());
  const paid = await legacy(v, 10n ** 18n);
  check('it takes ether', paid.ok && (await rpc.balance(v, await now())) > 10n ** 18n);

  const before1 = (await stored(v)).join();
  await expect('one key to three again fails', signAll({ ...await steps(v, add(next, n2, paper)), frames: (await steps(v, add(next, n2, paper))).frames.map((f, i) => (i === 0 ? pqProof(phone.publicKey, net) : i === 1 ? pqProof(home.publicKey, net) : f)) }, all), 'failed');
  check('  and changes nothing', (await stored(v)).join() === before1);
  const alone = build(v, { do: 'send-eth', key: paper.publicKey, to: fresh(), amount: 5n }, await terms(v), net);
  await expect('the words alone no longer pay', signAll(alone, all), 'refused');

  // An account that ran other code before, which left something in the slots the vault uses.
  const dirty = await single(paper, async (ecdsa, address) => {
    const writer = fromHex('0x' + [0, 1, 2, 3, 4, 5].map((i) => `600760${uintBytes(i, 1)[0].toString(16).padStart(2, '0')}55`).join('') + '00');
    const from = ecdsaAddress(funder);
    const at = keccak(encode([from, int(await nonce(from))])).slice(12);
    await legacy(null, 0n, concat(Uint8Array.of(0x60, writer.length, 0x80, 0x60, 0x09, 0x5f, 0x39, 0x5f, 0xf3), writer));
    for (const [to, n] of [[at, 0n], [new Uint8Array(20), 1n]] as [Bytes, bigint][])
      await include(rpc, [await legacyTx(rpc, funder, address, 0n, { auths: [authorization(ecdsa, net.chainId, to, n)], gas: 2_000_000n })]);
  });
  check('the slots are dirty', (await stored(dirty)).every((k) => /^0x0*70*$/.test(k)));
  await make(phone, home, paper, dirty);
  check('leftovers of earlier code are overwritten', (await stored(dirty)).join() === keys.map(toHex).join());

  // Every pair works, in both orders.
  for (const [what, x, y] of [['phone + home', phone, home], ['home + phone', home, phone], ['phone + paper', phone, paper], ['paper + home', paper, home]] as [string, Key, Key][]) {
    const to = fresh();
    const tx = signAll(buildVault(v, pay(to), await terms(v), pair(x, y), net), [x, y]);
    await expect(`${what} pays`, tx, 'done');
    check(`${what}: the money arrived`, (await rpc.balance(to, await now())) === 5n);
  }

  // Fewer than two keys of the vault: refused by the block rules.
  const base = buildVault(v, pay(), await terms(v), pair(phone, home), net);
  const body = base.frames.slice(2);
  const withProofs = (...ks: Key[]) => ({ ...base, frames: [...ks.map((k) => pqProof(k.publicKey, net)), ...body] });
  for (const [what, k] of [['phone', phone], ['home', home], ['paper', paper]] as [string, Key][]) {
    await expect(`${what} alone is refused`, signAll(withProofs(k), [k]), 'refused');
    await expect(`${what} twice is refused`, signAll(withProofs(k, k), [k]), 'refused');
    await expect(`${what} + a stranger is refused`, signAll(withProofs(k, other), [k, other]), 'refused');
  }
  await expect('no key at all is refused', withProofs(), 'refused');
  await expect('two strangers are refused', signAll(withProofs(other, next), [other, next]), 'refused');
  await expect('a proof of another transaction is refused', signAll(base, [phone, home], { ...base, maxFee: base.maxFee - 1n }), 'refused');
  // The claim names an explicit message instead of this transaction's hash.
  const literal = { ...base, frames: base.frames.map((f) => (f.mode === F.Mode.PROOF ? { ...f, data: concat(f.data.slice(0, 42), uintBytes(7, 40), new Uint8Array(6772)) } : f)) };
  await expect('valid proofs over another message are refused', { ...literal, frames: literal.frames.map((f) => {
    if (f.mode !== F.Mode.PROOF) return f;
    const k = [phone, home].find((x) => equal(x.publicKey, f.data.slice(2, 42)))!;
    return { ...f, data: concat(f.data.slice(0, 82), lean.sign(k.seed, uintBytes(7, 40), k.publicKey)) };
  }) }, 'refused');
  const scope = (flags: number, more: F.Frame[] = []) => ({ ...base, frames: base.frames.flatMap((f) => (f.flags === 3 ? [{ ...f, flags }, ...more] : [f])) });
  await expect('approving only execution is refused', signAll(scope(2), [phone, home]), 'refused');
  await expect('approving only payment is refused', signAll(scope(1), [phone, home]), 'refused');

  // Another vault, another chain.
  const w = await make(other, home, paper);
  const forW = { ...buildVault(w, pay(), await terms(w), pair(phone, home), net) };
  await expect('a key of another vault + a shared key is refused', signAll(forW, [phone, home]), 'refused');
  await expect('control: the same vault with its own keys', signAll(buildVault(w, pay(), await terms(w), pair(other, home), net), [other, home]), 'done');
  // Two vaults with the same keys and the same nonce: proofs of one do not work on the other.
  const v1 = await make(phone, home, paper), v2 = await make(phone, home, paper);
  const t1 = signAll(buildVault(v1, pay(), await terms(v1), pair(phone, home), net), [phone, home]);
  await expect('replay on another vault with the same keys is refused', { ...t1, sender: v2 }, 'refused');
  await expect('control: on its own vault it works', t1, 'done');
  await expect('replay of the same transaction is refused', t1, 'refused');
  const elsewhere = { ...net, chainId: net.chainId + 1n };
  const t2 = buildVault(v2, pay(), await terms(v2), pair(phone, home), elsewhere);
  await expect('a transaction for another chain is refused', signAll(t2, [phone, home]), 'refused');
  await expect('its proofs on this chain are refused', { ...signAll(t2, [phone, home]), chainId: net.chainId }, 'refused');

  // Nobody but the vault itself replaces a key.
  const before = (await stored(v)).join();
  const data = (slot: number, k: Bytes) => concat(Uint8Array.of(slot), k);
  await legacy(v, 0n, data(0, other.publicKey));
  check('an outside call changes no key', (await stored(v)).join() === before);
  const viaDefault = { ...base, nonce: await nonce(v), frames: [...[phone, home, next].map((k) => pqProof(k.publicKey, net)), ...body.slice(0, 2), { ...body[2], mode: F.Mode.DEFAULT, target: v, value: 0n, data: data(0, next.publicKey), execution: 60_000n }] };
  await expect('a DEFAULT frame is a plain call', signAll(viaDefault, [phone, home, next]), 'done');
  check('  and changes no key', (await stored(v)).join() === before);

  // A payment to a contract that calls back with key data, in a transaction that the attacker's key signed as well.
  const from0 = ecdsaAddress(funder);
  const relay = keccak(encode([from0, int(await nonce(from0))])).slice(12);
  const echo = fromHex('0x365f5f375f5f365f5f335af100'); // calls its caller with the data it was given
  await legacy(null, 0n, concat(Uint8Array.of(0x60, echo.length, 0x80, 0x60, 0x09, 0x5f, 0x39, 0x5f, 0xf3), echo));
  const callback = { ...base, nonce: await nonce(v), frames: [...[phone, home, next].map((k) => pqProof(k.publicKey, net)), ...body.slice(0, 2), { ...body[2], target: relay, value: 0n, data: data(0, next.publicKey), execution: 200_000n }] };
  await expect('a contract that is paid calls back with key data', signAll(callback, all), 'done');
  check('  and changes no key', (await stored(v)).join() === before);

  // Replacement: refused forms first, each fails in its own frame and changes nothing.
  const replace = async (slot: 0 | 1 | 2, k: Key, s: Pair) => buildVault(v, { do: 'replace-key', slot, newKey: k.publicKey }, await terms(v), s, net);
  const change = (tx: F.FrameTx, d: Bytes) => ({ ...tx, frames: tx.frames.map((f, i) => (i === tx.frames.length - 1 ? { ...f, data: d, state: 210_000n } : f)) });
  const good = async () => replace(0, next, pair(home, paper));
  for (const [what, d] of [['slot 3', data(3, next.publicKey)], ['slot 128', data(128, next.publicKey)], ['a key one byte short', data(0, next.publicKey.slice(0, 39))],
    ['a key one byte long', concat(data(0, next.publicKey), new Uint8Array(1))], ['a slot and no key', Uint8Array.of(0)], ['no data', new Uint8Array(0)], ['a key that did not sign', data(0, n2.publicKey)],
    ['a zero key', data(0, new Uint8Array(40))], ['the key next door (home into slot 2)', data(2, home.publicKey)], ['paper into slot 0', data(0, paper.publicKey)]] as [string, Bytes][]) {
    await expect(`replace with ${what} fails`, signAll(change(await good(), d), all), 'failed');
    check('  and changes no key', (await stored(v)).join() === before);
  }
  const phoneBack = change(await replace(1, next, pair(phone, paper)), data(1, phone.publicKey));
  await expect('phone into slot 1 fails', signAll(phoneBack, all), 'failed');
  const one = await good();
  await expect('one key + the new key cannot replace', signAll({ ...one, frames: one.frames.filter((_, i) => i !== 1) }, all), 'refused');
  check('still no key changed', (await stored(v)).join() === before);

  // The phone is lost: home and paper put a new one in its place. Same address, same money.
  await expect('home + paper replace the phone', signAll(await good(), all), 'done');
  check('only slot 0 changed', (await stored(v)).join() === [next.publicKey, home.publicKey, paper.publicKey].map(toHex).join());
  await expect('the lost phone + home are refused', signAll(buildVault(v, pay(), await terms(v), pair(phone, home), net), all), 'refused');
  await expect('the lost phone + the new phone are refused', signAll(buildVault(v, pay(), await terms(v), pair(phone, next), net), all), 'refused');
  await expect('the new phone + home pay', signAll(buildVault(v, pay(), await terms(v), pair(next, home), net), all), 'done');
  await expect('replace home', signAll(await replace(1, n2, pair(next, paper)), all), 'done');
  await expect('replace paper', signAll(await replace(2, other, pair(next, n2)), all), 'done');
  check('slots 1 and 2 changed', (await stored(v)).join() === [next, n2, other].map((k) => toHex(k.publicKey)).join());
  await expect('the two newest keys pay', signAll(buildVault(v, pay(), await terms(v), pair(n2, other), net), all), 'done');

  // A token.
  const from = ecdsaAddress(funder);
  const token = keccak(encode([from, int(await nonce(from))])).slice(12);
  await legacy(null, 0n, concat(fromHex(readFileSync(new URL('../test/fixtures/TestToken.hex', import.meta.url), 'utf8').trim()), uintBytes(0, 32)));
  await legacy(token, 0n, concat(fromHex('0x40c10f19'), leftPad32(v), uintBytes(100, 32)));
  const to = fresh();
  await expect('a token payment', signAll(buildVault(v, { do: 'send-token', token, to, amount: 60n }, await terms(v), pair(next, n2), net), all), 'done');
  check('  the tokens arrived', toBig(await rpc.view(token, concat(fromHex('0x70a08231'), leftPad32(to)), await now())) === 60n);
  return failures;
}
