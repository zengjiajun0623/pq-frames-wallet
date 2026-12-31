/**
 * What a new user's first day costs on the devnet: born by the welcome service, one key becomes three, ten payments signed
 * by phone and agent; and ten payments from an agent's pocket, which has one key.
 *   NETWORK=hegota-devnet-1 WELCOME=https://... node scripts/cost-devnet.ts
 */
import { build, maxFeeFor, readAccount, send, sign } from '../src/account.ts';
import { birthAddress } from '../src/birth.ts';
import { formatUnits, type Bytes } from '../src/bytes.ts';
import { finish, newDraft, signDraft } from '../src/draft.ts';
import type { FrameTx } from '../src/frametx.ts';
import { addKeysFee, buildAddKeys, buildVault, describeAddKeys, describeVault, vaultFee } from '../vault/vault.ts';
import { lean, log, mined, net, newKey, rpc, show, sink, sleep, toHex } from './lib/setup.ts';

type Key = ReturnType<typeof newKey>;
const N = 10;
const pay = { do: 'send-eth', to: sink, amount: 1n } as const;
const [paper, phone, agent, pocketKey] = [newKey(), newKey(), newKey(), newKey()];
async function born(k: Key, pocket: boolean) {
  const a = birthAddress(k.publicKey, net);
  const r = await fetch(process.env.WELCOME!, { method: 'POST', body: JSON.stringify({ publicKey: toHex(k.publicKey), pocket }) });
  log(pocket ? 'pocket' : 'main', `${r.status} ${await r.text()}`);
  while ((await readAccount(rpc, net, a)).kind !== 'pq') await sleep(1500);
  return a;
}
const terms = async (a: Bytes) => {
  const { time, baseFee } = await rpc.head();
  return { t: { nonce: await rpc.nonce(a, await rpc.height()), expiry: BigInt(time + 600) }, baseFee };
};
const by = (tx: FrameTx, keys: Key[], check: (t: FrameTx) => unknown) =>
  finish(keys.reduce((d, k) => signDraft(d, k, (t) => void check(t), net, lean), newDraft(tx, net)), net, lean);
const have = async (a: Bytes) => rpc.balance(a, await rpc.height());

const [main, pocket] = [await born(paper, false), await born(pocketKey, true)];
const start = await have(main);
let { t, baseFee } = await terms(main);
const keys = { current: paper.publicKey, phone: phone.publicKey, agent: agent.publicKey, salt: crypto.getRandomValues(new Uint8Array(32)) };
const fee = addKeysFee(main, keys, t, baseFee, net);
log('the join must be able to pay', formatUnits(fee.maxFee));
await mined('join', await send(rpc, by(buildAddKeys(main, keys, { ...t, ...fee }, net), [phone, agent, paper], (x) => describeAddKeys(x, net))));
const joined = await have(main);
const pair: [Bytes, Bytes] = [phone.publicKey, agent.publicKey];
const small = await have(pocket);
for (let i = 0; i < N; i++) {
  ({ t, baseFee } = await terms(main));
  const both = by(buildVault(main, pay, { ...t, ...vaultFee(main, pay, t, pair, baseFee, net) }, pair, net), [phone, agent], (x) => describeVault(x, net));
  ({ t, baseFee } = await terms(pocket));
  const one = { ...pay, key: pocketKey.publicKey };
  const alone = sign(build(pocket, one, { ...t, ...maxFeeFor(pocket, one, t, baseFee, net) }, net), { pq: [pocketKey] }, net, lean);
  const sent = [await send(rpc, both), await send(rpc, alone)];
  await mined(`main pays ${i + 1}`, sent[0]);
  await mined(`pocket pays ${i + 1}`, sent[1]);
}
log('join cost', formatUnits(start - joined));
log(`${N} payments with two keys`, formatUnits(joined - (await have(main))));
log(`${N} payments from the pocket`, formatUnits(small - (await have(pocket))));
await show('main', main);
await show('pocket', pocket);
