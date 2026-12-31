/**
 * The wallet's four actions on a real chain, and then every way the old key could still act.
 *   node scripts/devnet.ts                                                        the local chain
 *   NETWORK=hegota-devnet-1 FUNDER_KEY_FILE=... AMOUNT=0.02 node scripts/devnet.ts  the public devnet
 */
import { readFileSync } from 'node:fs';
import { build, sign } from '../src/account.ts';
import { concat, equal, keccak, leftPad32, uintBytes, type Bytes } from '../src/bytes.ts';
import * as F from '../src/frametx.ts';
import { ecdsaAddress, ecdsaSign, newEcdsaKey } from '../src/keys.ts';
import { encode, int } from '../src/rlp.ts';
import { Wallet } from '../src/wallet.ts';
import { authorization } from './lib/legacy.ts';
import { fromHex, fund, funder, go, legacyTx, log, mined, net, newKey, rpc, sendLegacy, show, sink, sleep, toHex, wallet } from './lib/setup.ts';

const ecdsa = newEcdsaKey();
const address = ecdsaAddress(ecdsa);
const [k0, k1] = [newKey(), newKey()];
await fund(address, process.env.AMOUNT ?? '0.05');
await mined('control: the old key sends an ordinary tx', await sendLegacy(ecdsa, sink, 1n));
const before = await show('before', address);

await go('UPGRADE', await wallet.plan(before, { do: 'upgrade', newKey: k0.publicKey }), { ecdsa, pq: [k0] });
let a = await show('after', address);
if (a.kind !== 'pq' || !equal(a.key!, k0.publicKey)) throw new Error('the account does not hold the new key');

const sendPlan = await wallet.plan(a, { do: 'send-eth', key: k0.publicKey, to: sink, amount: 1000n });
await go('SEND ETH, post-quantum key only', sendPlan, { pq: [k0] });

const from = ecdsaAddress(funder);
const n = await rpc.nonce(from, await rpc.height());
await mined('deploy a test token', await sendLegacy(funder, null, 0n, { data: concat(fromHex(readFileSync(new URL('../test/fixtures/TestToken.hex', import.meta.url), 'utf8').trim()), uintBytes(0, 32)), gas: 6_000_000n }));
const token = keccak(encode([from, int(n)])).slice(12);
await mined('mint', await sendLegacy(funder, token, 0n, { data: concat(fromHex('0x40c10f19'), leftPad32(address), uintBytes(5_000_000, 32)) }));
a = await wallet.read(address);
const move = { do: 'send-token', key: k0.publicKey, token, to: sink, amount: 1_500_000n } as const;
const r = await go('SEND TOKEN', await wallet.plan(a, move), { pq: [k0] });
if (!Wallet.moved(r, address, move) || (await wallet.token(token, address)).balance !== 3_500_000n) throw new Error('the token did not move');

await go('CHANGE KEY', await wallet.plan(await wallet.read(address), { do: 'change-key', key: k0.publicKey, newKey: k1.publicKey }), { pq: [k0, k1] });
a = await show('new key', address);

/**
 * A node may refuse a dead transaction or let it sit in its pool. What counts is inclusion: a transaction sent later by
 * another account must be mined, and several blocks more must pass, while this one is not.
 */
async function neverMined(what: string, raw: Bytes, hash: string) {
  try {
    await rpc.send(raw);
  } catch (e: any) {
    return log(what, `refused: ${e.message}`);
  }
  const control = await mined('  control tx', await sendLegacy(funder, sink, 1n));
  while ((await rpc.height()) < control.block + 5) await sleep(1500);
  if (await rpc.receipt(hash)) throw new Error(`${what}: MINED as ${hash}`);
  log(what, `pooled as ${hash}, not mined 5 blocks after a later control tx`);
}
const terms = async () => ({ nonce: a.nonce, tip: 10n ** 9n, maxFee: 3n * 10n ** 15n, expiry: BigInt(Math.floor(Date.now() / 1000) + 600) });
const old = sign(build(address, { do: 'send-eth', key: k0.publicKey, to: sink, amount: 1n }, await terms(), net), { pq: [k0] }, net, wallet.lean);
await neverMined('replaced words', F.encodeTx(old), toHex(F.txHash(old)));
const again = sign(build(address, { do: 'upgrade', newKey: k0.publicKey }, await terms(), net), { ecdsa, pq: [k0] }, net, wallet.lean);
await neverMined('old ECDSA key: a second upgrade', F.encodeTx(again), toHex(F.txHash(again)));
const plain = await legacyTx(rpc, ecdsa, sink, 1n);
await neverMined('old ECDSA key: ordinary tx', plain, toHex(keccak(plain)));
await mined('old ECDSA key: EIP-7702, sent by another', await sendLegacy(funder, sink, 0n, { auths: [authorization(ecdsa, net.chainId, sink, a.nonce)] }));
const digest = uintBytes(7, 32), s = ecdsaSign(ecdsa, digest, address);
const recovered = await rpc.view(uintBytes(1, 20), concat(digest, uintBytes(27 + s[0], 32), s.slice(1)), await rpc.height());
if (recovered.length) throw new Error('ecrecover still answers for the old key');
log('old ECDSA key: ecrecover', 'empty');
const still = await show('after all attempts', address);
if (still.kind !== 'pq' || still.nonce !== a.nonce || !equal(still.key!, k1.publicKey)) throw new Error('an old key changed the account');
await go('the new key takes that nonce', await wallet.plan(still, { do: 'send-eth', key: k1.publicKey, to: sink, amount: 1n }), { pq: [k1] });
await show('end', address);
