/**
 * The real processes on the local chain (scripts/local-node.sh): pair, a payment from
 * the main account started by either side, a pocket, instructions, a token, a key change, restarts. The judge here is a small stand-in server; the real model is measured in guard/eval.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { send } from '../../src/account.ts';
import { equal, checksum, concat, fromHex, keccak, leftPad32, toHex, uintBytes } from '../../src/bytes.ts';
import { birthAddress, birthData, FACTORY } from '../../src/birth.ts';
import { finish, newDraft, signDraft, type Draft } from '../../src/draft.ts';
import { ecdsaAddress, newEcdsaKey } from '../../src/keys.ts';
import { encode, int } from '../../src/rlp.ts';
import { addKeysFee, buildAddKeys, buildVault, describeAddKeys, describeVault, readVault, vaultFee, type AddKeys, type VaultAction } from '../../vault/vault.ts';
import { Box, pairingCode, walletCode } from '../../box/box.ts';
import { fund, funder, go, lean, mined, net, newKey, rpc, sendLegacy, sleep, wallet } from '../../scripts/lib/setup.ts';

const CLI = process.env.CLI ?? new URL('../cli.ts', import.meta.url).pathname;
const run = promisify(execFile);
const dir = join(mkdtempSync(join(tmpdir(), 'guard-')), 'g');
const env: Record<string, string | undefined> = { ...process.env, GUARD_HOME: dir };
const cli = async (...args: string[]) => {
  try {
    return JSON.parse((await run('node', [CLI, ...args], { env })).stdout);
  } catch (e: any) {
    return JSON.parse(e.stdout);
  }
};
const config = (x: object) => { const p = join(dir, 'config.json'); writeFileSync(p, JSON.stringify({ ...JSON.parse(readFileSync(p, 'utf8')), ...x })); };
const seen: string[] = [];
const judge = createServer(async (req, res) => {
  let t = '';
  for await (const p of req) t += p;
  const q = JSON.parse(JSON.parse(t).messages[1].content);
  seen.push(t);
  const i = q.instructions.at(-1);
  res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ verdict: i.text.startsWith('no') ? 'refuse' : 'approve', instruction: i.id, reason: 'stand-in' }) } }] }));
});
/** A drop box in memory, with the paths of box/worker.js. */
const slots = new Map<string, Buffer>();
const boxes = createServer(async (req, res) => {
  const parts: Buffer[] = [];
  for await (const p of req) parts.push(p as Buffer);
  if (req.method === 'PUT') { res.statusCode = slots.has(req.url!) ? 409 : 204; if (res.statusCode === 204) slots.set(req.url!, Buffer.concat(parts)); return void res.end(); }
  res.statusCode = slots.has(req.url!) ? 200 : 404;
  res.end(slots.get(req.url!));
});
const listen = (s: Server) => new Promise<string>((ok) => s.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${(s.address() as any).port}`)));
env.GUARD_BOX = await listen(boxes);
const judgeUrl = await listen(judge);
const box = () => new Box(undefined, env.GUARD_BOX);
after(async () => { await cli('stop'); judge.close(); boxes.close(); });

const some = () => keccak(crypto.getRandomValues(new Uint8Array(8))).slice(12);
const balance = async (a: Uint8Array) => rpc.balance(a, await rpc.height());

test('the agent has one of three keys', { timeout: 300_000 }, async () => {
  const [phone, paper] = [newKey(), newKey()], bob = some();
  // An account with one key, as the page makes it. Its key becomes the paper key.
  const ecdsa = newEcdsaKey(), main = ecdsaAddress(ecdsa);
  await fund(main, '2');
  await go('upgrade', await wallet.plan(await wallet.read(main), { do: 'upgrade', newKey: paper.publicKey }), { ecdsa, pq: [paper] });
  // The page's side of the pairing, as box/box.ts and the page agreed it.
  const b = box();
  await b.put('hello', { kind: 'pair', network: 'local', account: checksum(main), version: 1 });
  const p = await cli('pair', b.secret);
  const { publicKey } = (await b.get('key')) as { publicKey: string }, agent = fromHex(publicKey);
  assert.equal(p.code, pairingCode(agent), JSON.stringify(p));
  const one = await wallet.read(main), t0 = { nonce: one.nonce, expiry: BigInt(Math.floor(Date.now() / 1000) + 600) };
  const keys: AddKeys = { current: paper.publicKey, phone: phone.publicKey, agent, salt: crypto.getRandomValues(new Uint8Array(32)) };
  let join = newDraft(buildAddKeys(main, keys, { ...t0, ...addKeysFee(main, keys, t0, (await rpc.head()).baseFee, net) }, net), net);
  for (const k of [paper, phone]) join = signDraft(join, k, (tx) => { describeAddKeys(tx, net); }, net, lean);
  await b.put('draft', { draft: join });
  const joined = cli('join');
  const back = (await b.wait('reply', Date.now() + 30_000)) as { draft: Draft };
  await send(rpc, finish(back.draft, net, lean));
  assert.equal((await joined).result, 'done');
  assert.equal((await cli('ready')).connected, true);
  assert.equal((await cli('confirm-wallet', walletCode(main))).ready, true);
  const other = box();
  await other.put('hello', { kind: 'pair', network: 'local', account: checksum(bob), version: 1 });
  assert.match((await cli('pair', other.secret)).error, /belongs to/);
  config({ waitHours: 0.004 });
  await cli('stop');
  await cli('person', 'Bob', checksum(bob));
  await sleep(16_000); // a new entry counts after the waiting time, here 14 seconds
  assert.match((await cli('health')).problems.join(), /paper: never checked/);
  await cli('paper-checked');
  assert.deepEqual((await cli('health')).problems, []);

  // The agent starts, the phone finishes.
  const a = await cli('pay', checksum(bob), '0.01');
  assert.match(a.reason, /owner has to sign/, JSON.stringify(a));
  const theirs = new Box(a.link.split('#')[1], env.GUARD_BOX);
  const full = signDraft(((await theirs.get('draft')) as { draft: Draft }).draft, phone, (tx) => { describeVault(tx, net); }, net, lean);
  await mined('agent + phone', await send(rpc, finish(full, net, lean)));
  assert.equal((await cli('follow', a.link)).result, 'done');
  assert.equal(await balance(bob), 10n ** 16n);

  // The phone starts, the agent checks and finishes.
  const phoneDraft = async (action: VaultAction) => {
    const v = await readVault(rpc, net, main), t = { nonce: v.nonce, expiry: BigInt(Math.floor(Date.now() / 1000) + 600) }, pair: [Uint8Array, Uint8Array] = [phone.publicKey, agent];
    let d = newDraft(buildVault(main, action, { ...t, ...vaultFee(main, action, t, pair, (await rpc.head()).baseFee, net) }, pair, net), net);
    d = signDraft(d, phone, (tx) => { describeVault(tx, net); }, net, lean);
    const x = box();
    await x.put('draft', { draft: d });
    return x;
  };
  const finishIt = async (x: Box) => mined('phone + agent', await send(rpc, finish(((await x.get('reply')) as { draft: Draft }).draft, net, lean)));
  const small = await phoneDraft({ do: 'send-eth', to: bob, amount: 10n ** 15n });
  const seenBy = await cli('check', small.secret);
  assert.equal(seenBy.does, `pay 0.001 ETH to ${checksum(bob)}`);
  assert.match(seenBy.recipient, /^Bob, added 20/);
  assert.equal((await cli('cosign', small.secret, seenBy.id)).decision, 'sign');
  await finishIt(small);
  assert.match((await cli('cosign', small.secret, `0x${'0'.repeat(64)}`)).error, /not the payment that check showed/);

  // A new address waits, here 14 seconds.
  const stranger = some(), pay = { do: 'send-eth', to: stranger, amount: 10n ** 15n } as const;
  const first = await phoneDraft(pay);
  assert.match((await cli('cosign', first.secret, (await cli('check', first.secret)).id)).reason, /waiting time/);
  assert.ok(((await first.get('reply')) as any).wait.until > Date.now() / 1000);
  assert.equal((await cli('status')).waiting.length, 1);
  await sleep(16_000);
  const second = await phoneDraft(pay);
  assert.equal((await cli('cosign', second.secret, (await cli('check', second.secret)).id)).decision, 'sign');
  await finishIt(second);
  assert.equal(await balance(stranger), 10n ** 15n);
  const third = await phoneDraft(pay);
  await cli('decline', third.secret, 'not today');
  assert.deepEqual(await third.get('reply'), { refused: 'not today' });
});

/** Stands in for the welcome service: creates an account for a key and gives it test money. */
let closed = true;
const welcome = createServer(async (req, res) => {
  let t = '';
  for await (const p of req) t += p;
  if (closed) { res.statusCode = 503; return void res.end('{"error":"empty today"}'); }
  const hash = await sendLegacy(funder, FACTORY, 10n ** 18n, { data: birthData(fromHex(JSON.parse(t).publicKey), net), gas: 1_200_000n });
  res.end(JSON.stringify({ hash }));
});

test('the agent sets everything up, the owner uses one link', { timeout: 300_000 }, async () => {
  env.GUARD_HOME = join(mkdtempSync(join(tmpdir(), 'guard-')), 'new');
  env.GUARD_WELCOME = await listen(welcome);
  after(async () => { await cli('stop'); welcome.close(); });
  const first = await cli('setup', '--network', 'local');
  assert.equal(first.ready, false, JSON.stringify(first));
  assert.equal(first.spending.problem, 'the welcome service has no test money right now');
  closed = false;
  const s = await cli('setup'), pocket = fromHex(s.spending.address.toLowerCase());
  assert.equal(s.link, first.link, 'the owner may have the first link already');
  assert.equal(s.spending.balance, '1 ETH', JSON.stringify(s));
  assert.ok(!JSON.stringify(s).includes(JSON.parse(readFileSync(join(env.GUARD_HOME, 'words.json'), 'utf8'))[0]));

  // The phone: a new wallet that never had an old key, born from the words the owner wrote down.
  const [secret, k] = s.link.split('#agent=')[1].split('.'), agent = Uint8Array.from(Buffer.from(k, 'base64url'));
  assert.equal(pairingCode(agent), s.code);
  const [paper, phone] = [newKey(), newKey()], main = birthAddress(paper.publicKey, net), b = new Box(secret, env.GUARD_BOX);
  await mined('birth', await sendLegacy(funder, FACTORY, 10n ** 18n, { data: birthData(paper.publicKey, net), gas: 1_200_000n }));
  const step = async (who: Uint8Array, signers: (typeof paper)[]) => {
    const t = { nonce: (await wallet.read(main)).nonce, expiry: BigInt(Math.floor(Date.now() / 1000) + 600) }, keys: AddKeys = { current: paper.publicKey, phone: phone.publicKey, agent: who, salt: crypto.getRandomValues(new Uint8Array(32)) };
    let d = newDraft(buildAddKeys(main, keys, { ...t, ...addKeysFee(main, keys, t, (await rpc.head()).baseFee, net) }, net), net);
    for (const x of signers) d = signDraft(d, x, (tx) => { describeAddKeys(tx, net); }, net, lean);
    await b.put('draft', { draft: d });
    return b.wait('reply', Date.now() + 30_000) as Promise<{ draft?: Draft; refused?: string }>;
  };
  const forget = () => { for (const x of [...slots.keys()]) slots.delete(x); }; // what the drop box does after ten minutes
  assert.match((await step(newKey().publicKey, [paper, phone])).refused!, /named another agent/);
  forget();
  assert.match((await step(agent, [phone])).refused!, /missing or wrong/);
  forget();
  assert.equal((await cli('status')).savings, null);
  const back = await step(agent, [paper, phone]);
  await send(rpc, finish(back.draft!, net, lean));
  await b.put('fill', { amount: String(10n ** 17n) });
  const offer = (await b.wait('filldraft', Date.now() + 40_000)) as { draft: Draft; refused?: string };
  assert.ok(offer.draft, JSON.stringify(offer));
  const topUp = signDraft(offer.draft, phone, (tx) => {
    const { action } = describeVault(tx, net);
    assert.ok(action.do === 'send-eth' && action.amount === 10n ** 17n && equal(action.to, pocket) && equal(tx.sender, main));
  }, net, lean);
  await mined('spending money', await send(rpc, finish(topUp, net, lean)));
  const seen = await cli('ready');
  assert.ok(seen.connected && !seen.ready && !JSON.stringify(seen).includes(checksum(main)), JSON.stringify(seen));
  assert.match((await cli('pay', 'my wallet', '0.001', '--asked', 'a bit to my wallet')).error, /confirmed by the owner/);
  assert.match((await cli('confirm-wallet', walletCode(some()))).error, /read it once more/);
  assert.ok((await cli('confirm-wallet', checksum(main))).error);
  assert.ok(!JSON.stringify(await cli('status')).toLowerCase().includes(toHex(main)), 'status must not name a wallet that nobody confirmed');
  const done = await cli('confirm-wallet', walletCode(main));
  assert.match((await cli('setup', '--other-wallet')).error, /has confirmed/);
  assert.equal(done.spending.balance, '1.1 ETH');
  assert.equal(done.ready, true, JSON.stringify(done));
  assert.equal(done.savings.address, checksum(main));
  assert.equal((await cli('setup')).ready, true); // again, by mistake

  const bob = some(), bobText = checksum(bob);
  const from = ecdsaAddress(funder), n = await rpc.nonce(from, await rpc.height());
  const token = keccak(encode([from, int(n)])).slice(12);
  await mined('token', await sendLegacy(funder, null, 0n, { data: concat(fromHex(readFileSync(new URL('../../test/fixtures/TestToken.hex', import.meta.url), 'utf8').trim()), uintBytes(0, 32)), gas: 6_000_000n }));
  await mined('mint', await sendLegacy(funder, token, 0n, { data: concat(fromHex('0x40c10f19'), leftPad32(pocket), uintBytes(5_000_000, 32)) }));
  await cli('token', checksum(token), 'TST', '6');
  const pay = (asked: string, ...x: string[]) => cli('pay', ...x, '--asked', asked);
  // No second model: the words need this sum and this recipient. Words that paid nothing do not stay open.
  assert.match((await pay('please be nice to Bob', bobText, '0.01')).reason, /nobody knows this address/);
  assert.match((await pay(`send 0.01 ETH to ${bobText}`, bobText, '0.02')).reason, /more than any sum/);
  assert.match((await cli('pay', bobText, '0.01')).error, /--asked/);
  assert.deepEqual((await cli('status')).instructions, []);
  const lunch = await pay(`send 0.01 ETH to ${bobText} for lunch`, bobText, '0.01');
  assert.equal(lunch.result, 'done', JSON.stringify(lunch));
  assert.equal(lunch.paid, `0.01 ETH to ${bobText}`);
  assert.match((await pay(`send 0.01 ETH to ${bobText} for lunch`, bobText, '0.01')).error, /a few minutes ago/);
  const homeward = await pay('send a little bit of ETH to my wallet', 'my wallet', '0.001');
  assert.equal(homeward.result, 'done', JSON.stringify(homeward));
  assert.match(homeward.paid, /your wallet/);
  // Too much for the spending money: the savings, with the phone.
  const large = await pay('send my wallet 5 ETH', 'my wallet', '5');
  assert.match(large.error, /too little/);
  assert.match((await pay(`send 5 ETH to ${bobText}`, bobText, '5')).error, /in the savings, too little/);
  assert.equal((await pay('send my wallet 1 ETH', 'my wallet', '1')).result, 'done');
  const more = await pay(`send 0.1 ETH to ${bobText}`, bobText, '0.1');
  assert.equal(more.from, 'savings', JSON.stringify(more));
  assert.ok(more.waitUntil && more.instead, JSON.stringify(more)); // a new address, for the savings
  const refill = await cli('refill', '0.1');
  assert.ok(refill.link, JSON.stringify(refill));
  await cli('judge', `${judgeUrl}/v1`, 'x');

  const paid = await pay(`send 0.01 ETH to ${bobText}`, bobText, '0.01');
  assert.equal(paid.result, 'done', JSON.stringify(paid));
  assert.equal(await balance(bob), 2n * 10n ** 16n);
  assert.equal((await pay('no: refuse this', bobText, '0.01')).reason, 'stand-in');
  assert.match((await pay('send Bob 1.5 TST', bobText, '1.6', 'TST')).reason, /more than/);
  assert.equal((await pay('send Bob 1.5 TST', bobText, '1.5', 'TST')).result, 'done');

  const next = (await cli('new-key')).newKey;
  assert.equal((await cli('rotate', next)).result, 'done');
  assert.equal((await pay('one more', bobText, '0.01')).result, 'done');
  // The phone's copy of the paper key signed when it joined. That is no check of the paper.
  assert.match((await cli('health')).problems.join(), /paper: never checked/);
  await cli('paper-checked');
  const { problems: [waits] } = await cli('health');
  assert.match(waits, /waiting until .*cancel [0-9a-f]{8}$/);
  await cli('cancel', waits.slice(-8));
  assert.deepEqual((await cli('health')).problems, []);
});
