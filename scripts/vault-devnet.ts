/**
 * An account's life through the public mempool: from ECDSA to one key to three keys, at one address; pay with phone +
 * agent; lose the phone, replace it with agent + paper, and see that the words alone and the lost phone are dead. The two signers pass a half-signed draft between them as JSON.
 *   RPC_URL=... node scripts/vault-devnet.ts                                                        a local chain
 *   NETWORK=hegota-devnet-1 FUNDER_KEY_FILE=... AMOUNT=0.03 node scripts/vault-devnet.ts            the public devnet
 */
import { build, readAccount, send, sign } from '../src/account.ts';
import { formatUnits, type Bytes } from '../src/bytes.ts';
import { addProof, draftHash, finish, newDraft, signDraft, type Draft } from '../src/draft.ts';
import type { FrameTx } from '../src/frametx.ts';
import { ecdsaAddress, newEcdsaKey } from '../src/keys.ts';
import { addKeysFee, buildAddKeys, buildVault, checkVault, describeAddKeys, describeVault, readVault, vaultFee, type VaultAction } from '../vault/vault.ts';
import { checksum, fund, funder, go as go1, lean, log, mined, net, newKey, rpc, sendLegacy, sink, sleep, toHex, wallet } from './lib/setup.ts';

type Key = ReturnType<typeof newKey>;
const [phone, agent, paper, newPhone] = [newKey(), newKey(), newKey(), newKey()];

// An old account with an ECDSA key, upgraded by the wallet to one post-quantum key: the words, which become the paper key.
const ecdsa = newEcdsaKey();
const vault = ecdsaAddress(ecdsa);
await fund(vault, process.env.AMOUNT ?? '0.05');
await go1('upgrade to one key', await wallet.plan(await readAccount(rpc, net, vault), { do: 'upgrade', newKey: paper.publicKey }), { ecdsa, pq: [paper] });

async function addKeys() {
  const a = await readAccount(rpc, net, vault);
  const { time, baseFee } = await rpc.head();
  const keys = { current: paper.publicKey, phone: phone.publicKey, agent: agent.publicKey, salt: crypto.getRandomValues(new Uint8Array(32)) };
  const t = { nonce: a.nonce, expiry: BigInt(time + 600) };
  let d = newDraft(buildAddKeys(vault, keys, { ...t, ...addKeysFee(vault, keys, t, baseFee, net) }, net), net);
  for (const k of [paper, phone, agent]) d = signDraft(JSON.parse(JSON.stringify(d)), k, (tx) => void describeAddKeys(tx, net), net, lean);
  return mined('one key becomes three', await send(rpc, finish(d, net, lean)));
}
await addKeys();
const show = async (what: string) => {
  const v = await readVault(rpc, net, vault);
  log(what, `${checksum(vault)} nonce ${v.nonce}, ${formatUnits(v.balance)} ETH, keys ${v.keys.map((k) => toHex(k).slice(0, 10))}`);
  return v;
};
await show('vault');
async function draft(a: VaultAction, x: Key, y: Key): Promise<Draft> {
  const { nonce } = await readVault(rpc, net, vault);
  const { time, baseFee } = await rpc.head();
  const t = { nonce, expiry: BigInt(time + 600) };
  const pair: [Bytes, Bytes] = [x.publicKey, y.publicKey];
  return newDraft(buildVault(vault, a, { ...t, ...vaultFee(vault, a, t, pair, baseFee, net) }, pair, net), net);
}
/** One device: it gets JSON, reads the chain itself, checks, signs, and hands JSON on. */
async function device(json: string, k: Key): Promise<string> {
  const now = await readVault(rpc, net, vault);
  return JSON.stringify(signDraft(JSON.parse(json), k, (tx) => checkVault(describeVault(tx, net), now), net, lean));
}
async function go(what: string, a: VaultAction, x: Key, y: Key, ...more: Key[]) {
  let json = JSON.stringify(await draft(a, x, y));
  for (const k of [x, y, ...more]) json = await device(json, k);
  return mined(what, await send(rpc, finish(JSON.parse(json), net, lean)));
}
const pay = { do: 'send-eth', to: sink, amount: 1000n } as const;

await go('phone + agent pay', pay, phone, agent);
await go('agent + paper replace the lost phone', { do: 'replace-key', slot: 0, newKey: newPhone.publicKey }, agent, paper, newPhone);
await show('after the replacement');

/** A node may take a dead transaction. What counts is that a later one of another account is mined and this one is not. */
async function neverMined(what: string, tx: FrameTx) {
  let hash: string;
  try {
    hash = await send(rpc, tx);
  } catch (e: any) {
    return log(what, `refused: ${e.message}`);
  }
  const control = await mined('  control tx, sent later', await sendLegacy(funder, sink, 1n));
  while ((await rpc.height()) < control.block + 5) await sleep(1500);
  if (await rpc.receipt(hash)) throw new Error(`${what}: it was mined`);
  log(what, `the node took ${hash}, but it was not mined 5 blocks after a later control tx`);
}
// The words alone, which used to be the only key.
const now = await readVault(rpc, net, vault);
const t = { nonce: now.nonce, tip: 10n ** 9n, maxFee: 3n * 10n ** 15n, expiry: BigInt((await rpc.head()).time + 600) };
await neverMined('the words alone', sign(build(vault, { ...pay, key: paper.publicKey }, t, net), { pq: [paper] }, net, lean));
// The lost phone, together with the agent key. An honest agent refuses; here both sign anyway.
let dead = await draft(pay, phone, agent);
for (const k of [phone, agent]) dead = addProof(dead, k.publicKey, lean.sign(k.seed, draftHash(dead, net), k.publicKey), net, lean);
await neverMined('the lost phone + agent', finish(dead, net, lean));
await go('the new phone + agent pay', pay, newPhone, agent);

// What is left goes back. The fee is fixed first, so the amount is known.
const left = await show('before it is emptied');
const back = { do: 'send-eth', to: ecdsaAddress(funder), amount: 1n } as const;
const { time, baseFee } = await rpc.head();
const { maxFee } = vaultFee(vault, back, { nonce: left.nonce, expiry: BigInt(time + 600) }, [newPhone.publicKey, agent.publicKey], baseFee, net);
await go('return the rest', { ...back, amount: left.balance - 2n * maxFee }, newPhone, agent);
await show('end');
