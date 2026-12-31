/**
 * An account that never had an old key, through the public mempool: its address from the words, money before it exists,
 * created by a stranger, paying by itself, and then the step to three keys at the same address.
 *   NETWORK=hegota-devnet-1 FUNDER_KEY_FILE=... node scripts/birth-devnet.ts
 */
import { readAccount, send } from '../src/account.ts';
import { birthAddress, birthData, FACTORY } from '../src/birth.ts';
import { equal } from '../src/bytes.ts';
import { finish, newDraft, signDraft } from '../src/draft.ts';
import { ecdsaAddress, pqSeed } from '../src/keys.ts';
import { addKeysFee, buildAddKeys, buildVault, describeAddKeys, describeVault, readVault, vaultFee } from '../vault/vault.ts';
import { fund, funder, go, lean, log, mined, net, newKey, rpc, sendLegacy, show, sink, toHex, wallet } from './lib/setup.ts';

const [paper, phone, agent] = [newKey(), newKey(), newKey()];
const me = birthAddress(lean.publicKey(pqSeed(paper.phrase)), net); // from the words alone
await fund(me, '0.01');
await show('has money, does not exist', me);
await mined('created by a stranger, with 0.01 ETH more', await sendLegacy(funder, FACTORY, 10n ** 16n, { data: birthData(paper.publicKey, net), gas: 1_200_000n }));
const born = await show('born', me);
if (born.kind !== 'pq' || !equal(born.key!, paper.publicKey)) throw new Error('not born with this key');
await go('it pays by itself', await wallet.plan(born, { do: 'send-eth', key: paper.publicKey, to: sink, amount: 1000n }), { pq: [paper] });

const terms = async () => ({ nonce: (await readAccount(rpc, net, me)).nonce, expiry: BigInt((await rpc.head()).time + 600) });
const base = async () => (await rpc.head()).baseFee;
const keys = { current: paper.publicKey, phone: phone.publicKey, agent: agent.publicKey, salt: crypto.getRandomValues(new Uint8Array(32)) };
let t = await terms();
let d = newDraft(buildAddKeys(me, keys, { ...t, ...addKeysFee(me, keys, t, await base(), net) }, net), net);
for (const k of [phone, agent, paper]) d = signDraft(d, k, (tx) => void describeAddKeys(tx, net), net, lean);
await mined('one key becomes three', await send(rpc, finish(d, net, lean)));
const v = await readVault(rpc, net, me);
log('three keys at', `${toHex(v.address)} ${v.keys.map((k) => toHex(k).slice(0, 10))}`);

const pair: [Uint8Array, Uint8Array] = [phone.publicKey, agent.publicKey];
const back = { do: 'send-eth', to: ecdsaAddress(funder), amount: 1n } as const;
t = await terms();
const fee = vaultFee(me, back, t, pair, await base(), net);
d = newDraft(buildVault(me, { ...back, amount: v.balance - fee.maxFee }, { ...t, ...fee }, pair, net), net);
for (const k of [phone, agent]) d = signDraft(d, k, (tx) => void describeVault(tx, net), net, lean);
await mined('phone + agent return the rest', await send(rpc, finish(d, net, lean)));
await show('end', me).catch(() => {});
