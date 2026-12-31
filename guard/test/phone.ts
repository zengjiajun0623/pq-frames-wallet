/**
 * Plays the owner's phone without a page: node guard/test/phone.ts <link the agent gave> <code the agent gave> <welcome url>
 * Makes a new wallet from new words, lets the welcome service create it, compares the code and gives the agent its key.
 */
import { checksum, toHex } from '../../src/bytes.ts';
import { birthAddress } from '../../src/birth.ts';
import { send } from '../../src/account.ts';
import { finish, newDraft, signDraft, type Draft } from '../../src/draft.ts';
import { addKeysFee, buildAddKeys, describeAddKeys, type AddKeys } from '../../vault/vault.ts';
import { Box, pairingCode } from '../../box/box.ts';
import { lean, log, mined, net, newKey, rpc, sleep, wallet } from '../../scripts/lib/setup.ts';

const [link, code, welcome] = process.argv.slice(2);
const [secret, k] = link.split('#agent=')[1].split('.'), agent = Uint8Array.from(Buffer.from(k, 'base64url'));
if (pairingCode(agent) !== code) throw new Error(`the phone shows ${pairingCode(agent)}, the agent said ${code}`);
const [paper, phone] = [newKey(), newKey()], me = birthAddress(paper.publicKey, net);
log('welcome', await (await fetch(welcome, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ publicKey: toHex(paper.publicKey) }) })).text());
let a = await wallet.read(me);
for (let i = 0; i < 60 && a.kind !== 'pq'; i++, await sleep(2000)) a = await wallet.read(me);
const t = { nonce: a.nonce, expiry: BigInt(Math.floor(Date.now() / 1000) + 600) }, keys: AddKeys = { current: paper.publicKey, phone: phone.publicKey, agent, salt: crypto.getRandomValues(new Uint8Array(32)) };
let d = newDraft(buildAddKeys(me, keys, { ...t, ...addKeysFee(me, keys, t, (await rpc.head()).baseFee, net) }, net), net);
for (const x of [paper, phone]) d = signDraft(d, x, (tx) => void describeAddKeys(tx, net), net, lean);
const box = new Box(secret, process.env.GUARD_BOX);
await box.put('draft', { draft: d });
const back = (await box.wait('reply', Date.now() + 60_000)) as { draft?: Draft; refused?: string };
if (!back.draft) throw new Error(`the agent refused: ${back.refused}`);
await mined('one key becomes three', await send(rpc, finish(back.draft, net, lean)));
log('the phone shows', checksum(me));
