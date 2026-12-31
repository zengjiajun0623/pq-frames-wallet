/**
 * The step from one key to three, broken at each of its five frames in turn, through the public mempool. After every
 * failure the account must hold its one key as before and pay with it. Then the unbroken step.
 *   NETWORK=hegota-devnet-1 FUNDER_KEY_FILE=... AMOUNT=0.03 node scripts/vault-failures.ts
 */
import { build, readAccount, send, sign } from '../src/account.ts';
import { concat, equal, toHex } from '../src/bytes.ts';
import type { Frame } from '../src/frametx.ts';
import { finish, newDraft, signDraft } from '../src/draft.ts';
import { ecdsaAddress, newEcdsaKey } from '../src/keys.ts';
import { addKeysFee, buildAddKeys, readVault } from '../vault/vault.ts';
import { fund, go, lean, log, mined, net, newKey, rpc, sink, wallet } from './lib/setup.ts';

const [phone, agent, paper, stranger] = [newKey(), newKey(), newKey(), newKey()];
const ecdsa = newEcdsaKey();
const account = ecdsaAddress(ecdsa);
await fund(account, process.env.AMOUNT ?? '0.05');
await go('upgrade to one key', await wallet.plan(await readAccount(rpc, net, account), { do: 'upgrade', newKey: paper.publicKey }), { ecdsa, pq: [paper] });

async function join(what: string, broken?: [number, Partial<Frame>]) {
  const a = await readAccount(rpc, net, account);
  const { time, baseFee } = await rpc.head();
  const keys = { current: paper.publicKey, phone: phone.publicKey, agent: agent.publicKey, salt: crypto.getRandomValues(new Uint8Array(32)) };
  const t = { nonce: a.nonce, expiry: BigInt(time + 600) };
  let tx = buildAddKeys(account, keys, { ...t, ...addKeysFee(account, keys, t, baseFee, net) }, net);
  if (broken) tx = { ...tx, frames: tx.frames.map((f, i) => (i === broken[0] ? { ...f, ...broken[1] } : f)) };
  let d = newDraft(tx, net);
  for (const k of [paper, phone, agent]) d = signDraft(d, k, () => {}, net, lean);
  await mined(what, await send(rpc, finish(d, net, lean)), !broken);
}
const wrong = (slot: number): Partial<Frame> => ({ data: concat(Uint8Array.of(slot), stranger.publicKey) });
for (const [what, i, change] of [
  ['1 the code is not deployed', 5, { state: 1n }], ['2 the delegation runs out of gas', 6, { execution: 5_000n }],
  ['3 the phone key did not sign', 7, wrong(0)], ['4 the agent key did not sign', 8, wrong(1)], ['5 the paper key did not sign', 9, wrong(2)],
] as [string, number, Partial<Frame>][]) {
  await join(what, [i, change]);
  const a = await readAccount(rpc, net, account);
  if (a.kind !== 'pq' || !equal(a.key!, paper.publicKey)) throw new Error('the account is not what it was');
  const { time } = await rpc.head();
  const pay = build(account, { do: 'send-eth', key: paper.publicKey, to: sink, amount: 1n }, { nonce: a.nonce, tip: 10n ** 9n, maxFee: 3n * 10n ** 15n, expiry: BigInt(time + 600) }, net);
  await mined('  the one key still pays', await send(rpc, sign(pay, { pq: [paper] }, net, lean)));
}
await join('unbroken');
log('keys', (await readVault(rpc, net, account)).keys.map((k) => toHex(k).slice(0, 10)).join());
