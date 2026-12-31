#!/usr/bin/env node
/**
 * The command line for the agent, the owner and the machine the guard runs on. Every answer is one JSON object.
 * It holds no key: whatever it sends to the guard is checked there from scratch.
 */
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { connect, createServer } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import * as A from '../src/account.ts';
import { birthAddress } from '../src/birth.ts';
import { checksum, concat, equal, formatUnits, fromHex, leftPad32, parseAddress, parseUnits, toBig, toHex, type Bytes } from '../src/bytes.ts';
import { addProof, draftHash, draftTx, finish, newDraft, type Draft } from '../src/draft.ts';
import { txHash, type FrameTx } from '../src/frametx.ts';
import { newPhrase } from '../src/keys.ts';
import type { LeanSphincs } from '../src/leansphincs.ts';
import { NETWORKS, SITE, type Profile } from '../src/network.ts';
import { Rpc, type Receipt } from '../src/rpc.ts';
import { Wallet } from '../src/wallet.ts';
import { Box, BOX_SERVER, pairingCode, walletCode } from '../box/box.ts';
import { buildVault, describeAddKeys, describeVault, readVault, vaultFee, type Pair, type VaultAction } from '../vault/vault.ts';
import type { Answer } from './guard.ts';
import { qr } from './qr.ts';
import { inText } from './names.ts';
import { badName, fold, lookAlike, read } from './rules.ts';
import { unusable } from './strict.ts';
import { BUILD, loadKeys, loadLean, notifier, readWords, socketPath, start, vault } from './server.ts';
import { freezeMarks, isHome, loadConfig, markFrozen, readPrivate, unmarkFrozen, type Config } from './state.ts';

const HELP = `Everyday:
  pay <address, name or "my wallet"> <amount> [ETH|SYMBOL] --asked "<the owner's words>"
                                     pays at once from the spending money. If there is too little in it, prints a link
                                     for the owner's phone instead, for a payment from the savings
  pay ... --savings                  from the savings on purpose
  refill <amount>                    a link for the phone that moves money from the savings to the spending money
  follow <link code>                 waits until the phone has finished a link
  status                             both balances, address book, tokens, payments that wait
  check <link code>                  what a payment does that the phone began. Signs nothing
  cosign <link code> <id>            <id> is what check printed. Adds the agent's half to it, for the phone to send
  decline <link code> "<why>"        tells the phone no
  health                             problems a person should look at

For the owner:
  instruct "<your words>" [--times 1] [--days 7] [--max "0.05 ETH"]    spending ahead of time, for example every month
  cancel <id>                        an instruction, or a payment that waits
  person <name> <address>            adds somebody to the address book. Counts after the waiting time
  forget <name>                      takes somebody out of the address book. For another name: forget, then person
  token <address> <symbol> <decimals>     adds a token
  rotate <new key>                   moves the spending money to a key that new-key prepared
  confirm-key <phone|agent|paper> <code>  you read this code on the new device: its key may take that place
  freeze                             the phone is lost or stolen: stops every payment and cancels what waits. unfreeze ends it
  paper-checked                      the owner has checked all 24 words from the paper on the page today, and they were right

Setting up:
  setup [--other-wallet]             everything the agent can do alone: its key, its spending money, and a link for the owner's phone.
                                     --other-wallet lets go of a wallet that is not the owner's, and makes a new link
  ready                              waits up to a minute for the owner to finish on the phone. Repeat it
  confirm-wallet <code>              the owner's phone shows this code at the end. Only then is that wallet the owner's
  qr                                 the owner's link as a QR code
  pair <link code>                   for a wallet that exists already: prints the code the owner compares
  join                               after the owner has confirmed the code: signs, and waits until the account has three keys
  judge <url> <model>                a second model that checks what the agent spends (any OpenAI-style URL)
  new-key                            prepares one more key
  stop                               stops the signer. Any command that needs it starts it again

Everything lives in GUARD_HOME (~/.config/pq-guard). If the signer runs as another user: GUARD_TOKEN_FILE, GUARD_SOCKET.`;
/** The wallet's address, fixed when the file is built. */
declare const ORIGIN: string, WELCOME_AT: string;
const HERE = typeof ORIGIN === 'string' ? ORIGIN : SITE;
const PAGE = process.env.GUARD_PAGE ?? `${HERE}/agent`;
const START = process.env.GUARD_START ?? `${HERE}/`;
/** Creates an account for a public key and gives it test money. It gets no secret, and nothing it says is believed. */
const WELCOME = process.env.GUARD_WELCOME ?? (typeof WELCOME_AT === 'string' ? WELCOME_AT : 'https://pq-frames-welcome.bitllm.workers.dev');

const flag = { type: 'boolean' as const }, value = { type: 'string' as const };
function parse() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: { rpc: value, times: value, days: value, max: value, network: value, asked: value, savings: flag, 'other-wallet': flag, 'even-confirmed': flag, again: flag, help: flag },
    });
  } catch (e) {
    console.log(JSON.stringify({ error: (e as Error).message }));
    process.exit(2);
  }
}
const { values: o, positionals: [command, ...args] } = parse();
const HOME = process.env.GUARD_HOME ?? join(homedir(), '.config', 'pq-guard');
const file = (name: string) => join(HOME, name);

const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const print = (x: unknown) => console.log(JSON.stringify(x, (_, v) => (typeof v === 'bigint' ? String(v) : v), 1));
const need = <T>(x: T | undefined | null, what: string): T => {
  if (x === undefined || x === null || x === '') throw new Error(`${what} is missing. ${HELP}`);
  return x;
};
const secret = (path: string, text: string) => writeFileSync(path, text, { mode: 0o600, flag: 'wx' });

/** Replaces a private file in one step, so that a crash leaves the old or the new one. */
function replace(name: string, x: unknown, check?: (path: string) => void) {
  rmSync(file(name + '.new'), { force: true });
  const f = openSync(file(name + '.new'), 'wx', 0o600);
  writeFileSync(f, JSON.stringify(x, null, 1));
  fsyncSync(f);
  closeSync(f);
  check?.(file(name + '.new'));
  renameSync(file(name + '.new'), file(name));
}
/** Takes a lock, or says that somebody has it. One that a crash left behind counts for so many milliseconds. */
function take(name: string, stale: number): boolean {
  try {
    mkdirSync(file(name));
    return true;
  } catch {
    if (Date.now() - (statSync(file(name), { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) > stale) rmSync(file(name), { recursive: true, force: true });
    return false;
  }
}
/** One command at a time changes the files. */
async function alone<T>(work: () => Promise<T>): Promise<T> {
  mkdirSync(HOME, { recursive: true, mode: 0o700 });
  for (let i = 0; !take('lock', 60_000); i++, await sleep(100)) if (i > 700) throw new Error('another command is still changing the files');
  try {
    return await work();
  } finally {
    rmSync(file('lock'), { recursive: true, force: true });
  }
}
const words = () => readWords(HOME);
const settings = () => JSON.parse(readPrivate(file('config.json')));

/** The signer reads its files when it starts. After a change it stops, and the next command starts it again. */
async function setting(x: object) {
  // Settings that would not load again are never written.
  replace('config.json', { ...settings(), ...x }, loadConfig);
  await stop();
}
/**
 * One process at a time may answer a set-up: it holds this seat. Any other word than "stop" only asks whether it is taken.
 * It gives the seat up on "stop", unless it is in the middle of a signature.
 */
let busy = false;
const seated = (word: 'stop' | 'who') => new Promise<'free' | 'taken' | 'busy'>((ok) => {
  const q = connect(file('waiter.sock'), () => q.end(word));
  let text = '';
  q.setEncoding('utf8').on('data', (x) => { text += x; }).once('error', () => ok('free')).once('close', () => ok(text === 'busy' ? 'busy' : text === 'free' ? 'free' : 'taken'));
});
const takeSeat = () => alone(async () => {
  if ((await seated('who')) !== 'free') return false;
  rmSync(file('waiter.sock'), { force: true });
  const s = createServer({ allowHalfOpen: true }, (q) => {
    let word = '';
    q.setEncoding('utf8').on('data', (x) => { word += x; }).on('error', () => {}).once('end', () => {
      if (word !== 'stop') return void q.end('taken');
      if (busy) return void q.end('busy');
      s.close();
      q.end('free', () => process.exit());
    });
  });
  await new Promise<void>((ok, no) => s.once('error', no).listen(file('waiter.sock'), ok));
  s.unref();
  return true;
});
async function freeSeat() {
  if ((await seated('stop')) === 'busy') throw new Error('a set-up is being finished right now: run ready');
}

/** One request to the signer's socket. */
const call = (path: string, token = '', body?: unknown) => new Promise<{ code: number; body: any }>((ok, no) => {
  const q = request({ socketPath: socketPath(HOME), path, method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } }, async (r) => {
    try {
      let text = '';
      for await (const x of r.setEncoding('utf8')) text += x;
      ok({ code: r.statusCode!, body: JSON.parse(text) });
    } catch (e) {
      no(e);
    }
  });
  // The other requests may wait for a model or for the queue. These two answer at once, or something is wrong.
  if (path === '/freeze' || path === '/') q.setTimeout(20_000, () => q.destroy(new Error('it does not answer')));
  q.once('error', no);
  q.end(body ? JSON.stringify(body) : undefined);
});
const running = () => call('/').then(() => true, () => false);
/** A signer that was started before an update still runs the old program. It has the keys, so it must not stay. */
const outdated = () => call('/').then((r) => r.body.build !== BUILD, () => false);
async function stop() {
  if (!(await running())) return;
  const { pid } = await ask('/stop', 'owner', {});
  // Wait for this one to end. Another command may have started the next one already: that one has read the new settings.
  const alive = async () => {
    if (!pid) return running(); // an earlier version
    try { return process.kill(pid, 0); } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
  };
  for (let i = 0; await alive(); i++, await sleep(100)) if (i > 300) throw new Error('the signer does not stop');
}
/** Starts the signer in the background. */
async function up() {
  if (process.env.GUARD_TOKEN_FILE) return;
  if (await outdated()) await stop();
  if (await running()) return;
  if (!existsSync(file('config.json'))) throw new Error('nothing is set up here yet: the owner gets a line to paste from the page');
  // Only one command starts it. This is not the lock for the files: a command that holds that one may need the signer,
  // and nothing that holds it up may hold up a freeze.
  for (const until = Date.now() + 40_000; Date.now() < until; await sleep(100)) {
    if (await running()) return;
    if (!take('starting', 20_000)) continue;
    try {
      const log = openSync(file('signer.log'), 'a', 0o600);
      const child = spawn(process.execPath, [process.argv[1], 'run'], { detached: true, stdio: ['ignore', log, log] });
      let over = false;
      child.once('exit', () => { over = true; }).once('error', () => { over = true; }).unref();
      closeSync(log);
      for (const end = Date.now() + 15_000; !over && Date.now() < end; await sleep(50)) if (await running()) return;
    } finally {
      rmSync(file('starting'), { recursive: true, force: true });
    }
    break;
  }
  throw new Error(`the signer does not start: see ${file('signer.log')}`);
}

async function ask(path: string, who: 'agent' | 'owner' = 'agent', body?: unknown): Promise<any> {
  // A freeze goes to whatever runs, at once: to stop it first could take as long as its queue.
  if (path !== '/stop' && !(path === '/freeze' && (await running()))) await up();
  const token = readFileSync(process.env.GUARD_TOKEN_FILE ?? file(`${who}.token`), 'utf8').trim();
  const { code, body: x } = await call(path, token, body);
  if (code !== 200) throw new Error(x.error);
  return x;
}

/**
 * What the chain did with a transaction, not what a node promised. `expired` means it was not mined and never can be:
 * by the chain's clock its time is over, and its nonce is still free. If the nonce is used, something else or this was mined.
 */
async function settle(tx: FrameTx, rpc: Rpc, expiry: bigint, moved: (r: Receipt) => boolean) {
  const hash = toHex(txHash(tx));
  for (;;) {
    const r = await rpc.receipt(hash).catch(() => null);
    if (r) return { result: r.ok && moved(r) ? 'done' : 'failed', hash, block: r.block };
    const time = await rpc.head().then((h) => h.time, () => 0);
    if (Math.min(time, Date.now() / 1000) > Number(expiry) + 60) {
      const nonce = await rpc.nonce(tx.sender, await rpc.height()).catch(() => null);
      if (nonce !== null) return nonce > tx.nonce ? { result: 'unclear', hash, next: 'something was paid with this number, maybe this. Look at the account before paying again' } : { result: 'expired', hash, next: 'as far as the network says nothing was paid, and this one can never be paid any more' };
    }
    if (Date.now() / 1000 > Number(expiry) + 600) return { result: 'unknown', hash, next: 'the network does not answer. It may have been paid: do not pay again before you have seen the account' };
    await sleep(2000);
  }
}
async function deliver(tx: FrameTx, rpc: Rpc, expiry: bigint, moved: (r: Receipt) => boolean) {
  let refusal: string | undefined;
  // A node that refuses or does not answer may still have passed it on. Only the chain settles it.
  await A.send(rpc, tx).catch((e) => { refusal = e.message; });
  return { ...(await settle(tx, rpc, expiry, moved)), refusal };
}

async function sign(draft: Draft, net: Profile, lean: LeanSphincs, who: 'agent' | 'owner'): Promise<{ answer: Answer; draft: Draft }> {
  const answer: Answer = await ask('/draft', who, { draft, note: '' });
  for (const p of answer.proofs ?? []) draft = addProof(draft, fromHex(p.publicKey), fromHex(p.signature), net, lean);
  return { answer, draft };
}
const terms = async (rpc: Rpc, nonce: bigint) => ({ t: { nonce, expiry: BigInt(Math.floor(Date.now() / 1000) + A.LIFETIME) }, fee: (await rpc.head()).baseFee });
const enough = (balance: bigint, tx: FrameTx, value: bigint) => {
  if (balance < tx.maxFee + value) throw new Error('there is not enough ETH for this and its fee');
};

async function fromPocket(make: (key: Bytes, s: any) => A.Action, who: 'agent' | 'owner') {
  const s = await ask('/status');
  const net = NETWORKS[s.network], rpc = new Rpc(s.rpc), sender = parseAddress(need(s.pocket, 'the spending money (command: setup)'));
  const a = await A.readAccount(rpc, net, sender);
  if (a.kind !== 'pq') throw new Error('the spending money does not exist on the network yet: command: setup');
  const action = make(a.key!, s), { t, fee } = await terms(rpc, a.nonce);
  const tx = A.build(sender, action, { ...t, ...A.maxFeeFor(sender, action, t, fee, net) }, net);
  enough(a.balance, tx, action.do === 'send-eth' ? action.amount : 0n);
  const lean = await loadLean();
  const x = await sign(newDraft(tx, net), net, lean, who);
  if (x.answer.decision !== 'sign') return waits(x.answer);
  return { decision: 'sign', reason: x.answer.reason, ...(await deliver(finish(x.draft, net, lean), rpc, t.expiry, (r) => action.do !== 'send-token' || Wallet.moved(r, sender, action))) };
}

/** A payment from the savings with the agent's half in it. It moves nothing until the phone adds the other. */
async function half(action: VaultAction, settingUp = false) {
  const s = await ask('/status'), mine = settingUp ? checksum(fromHex(loadConfig(file('config.json')).main!)) : s.confirmed ? s.main : null;
  const net = NETWORKS[s.network], rpc = new Rpc(s.rpc), main = parseAddress(need(s.joined ? mine : null, 'the wallet with three keys, confirmed by the owner (command: ready)'));
  const v = await readVault(rpc, net, main), { t, fee } = await terms(rpc, v.nonce), pair: Pair = [v.keys[0], v.keys[1]];
  const tx = buildVault(main, action, { ...t, ...vaultFee(main, action, t, pair, fee, net) }, pair, net);
  try {
    enough(v.balance, tx, action.do === 'send-eth' ? action.amount : 0n);
  } catch {
    throw new Error(`there is ${formatUnits(v.balance)} ETH in the savings, too little for this and its fee`);
  }
  return { ...(await sign(newDraft(tx, net), net, await loadLean(), 'agent')), expiry: t.expiry };
}
async function fromMain(action: VaultAction) {
  const x = await half(action);
  if (x.answer.decision !== 'sign') return waits(x.answer);
  const box = boxOf();
  await box.put('draft', { draft: x.draft });
  return { decision: 'sign', reason: x.answer.reason, link: `${PAGE}#${box.secret}`, next: `give the link to the owner: one tap on the phone finishes it. Then: follow ${box.secret}`, validUntil: new Date(Number(x.expiry) * 1000).toISOString() };
}

/** What stops a payment from the spending money: null, or one sentence for the owner. */
async function tooLittle(s: any, p: ReturnType<typeof payment>): Promise<string | null> {
  const net = NETWORKS[s.network], rpc = new Rpc(s.rpc), at = fromHex(s.pocket.toLowerCase()), a = await A.readAccount(rpc, net, at);
  if (a.kind !== 'pq') return 'the spending money is not there yet';
  const action = { ...p, key: a.key! }, { t, fee } = await terms(rpc, a.nonce), { maxFee } = A.maxFeeFor(at, action, t, fee, net);
  const has = `there is ${formatUnits(a.balance)} ETH in the spending money`;
  if (p.do === 'send-eth') return a.balance < p.amount + maxFee ? `${has}, too little for this and its fee` : null;
  if (a.balance < maxFee) return `${has}, too little for the fee`;
  const tokens = toBig(await rpc.view(p.token, concat(Uint8Array.of(0x70, 0xa0, 0x82, 0x31), leftPad32(at)), await rpc.height()));
  return tokens < p.amount ? 'there is too little of this token in the spending money' : null;
}
function payment(s: any): { do: 'send-eth'; to: Bytes; amount: bigint } | { do: 'send-token'; token: Bytes; to: Bytes; amount: bigint } {
  const who = need(args[0], 'the address'), known = s.people.find((x: any) => sameName(x.name, who));
  const home = isHome(who) ? need(s.joined && s.confirmed ? s.main : null, 'the wallet with three keys, confirmed by the owner (command: ready)') : null;
  const to = parseAddress(home ? checksum(fromHex(home.toLowerCase())) : known ? checksum(fromHex(known.address)) : who), amount = need(args[1], 'the amount'), symbol = args[2] ?? 'ETH';
  if (symbol === 'ETH') return { do: 'send-eth', to, amount: parseUnits(amount) };
  const t = s.tokens.find((x: any) => x.symbol === symbol);
  if (!t) throw new Error(`the token ${symbol} is not in the list: the owner can add it: token <address> <symbol> <decimals>`);
  return { do: 'send-token', token: fromHex(t.address), to, amount: parseUnits(amount, t.decimals) };
}

const sameName = (a: string, b: string) => fold(a).toLowerCase() === fold(b).toLowerCase();
const boxOf = (secret?: string) => new Box(secret, process.env.GUARD_BOX ?? BOX_SERVER);
const code = () => need(args[0], 'the link code').replace(/^.*#/, '');
const minutes = (n: number) => Date.now() + n * 60_000;
const MINUTE = Number(process.env.GUARD_TEST_MINUTE ?? 60_000), DAY = 1440 * MINUTE;

/** The draft in a box, read by fixed code, not by a model. */
async function explain(box: Box, slot = 'draft', until = Date.now()) {
  const s = await ask('/status');
  const net = NETWORKS[s.network], draft = ((await box.wait(slot, until)) as { draft?: Draft })?.draft as Draft, tx = draftTx(draft, net);
  const facts = read(tx, { net, main: s.main?.toLowerCase() ?? null, pocket: s.pocket?.toLowerCase() ?? null, tokens: s.tokens, people: s.people } as Config, vault, Math.floor(Date.now() / 1000));
  if (facts.account !== 'main') throw new Error('only the main account is signed together');
  return { s, net, draft, tx, facts };
}
/** Signs the draft in a box and answers there. The phone sends it. */
/** The signer says no as long as a waiting time runs. For the owner that is no refusal, it is the normal way. */
const waits = <T extends { decision: string; waitUntil?: string }>(x: T) => (x.waitUntil ? { ...x, decision: 'waiting' } : x);
async function answerBox(box: Box, x: Awaited<ReturnType<typeof explain>>) {
  const { answer, draft } = await sign(x.draft, x.net, await loadLean(), 'agent');
  if (answer.decision === 'sign') await box.put('reply', { draft });
  else if (answer.waitUntil) await box.put('reply', { wait: { until: Date.parse(answer.waitUntil) / 1000, reason: answer.reason } });
  else await box.put('reply', { refused: answer.reason });
  const { proof: _one, proofs: _all, ...plain } = answer;
  return waits(plain);
}

/** Can be repeated after a crash at any point: what exists is kept. */
function create(net: Profile) {
  const once = (name: string, text: () => string) => { if (!existsSync(file(name))) secret(file(name), text()); };
  if (existsSync(file('config.json'))) return;
  once('words.json', () => JSON.stringify([newPhrase()], null, 1));
  for (const who of ['agent', 'owner']) once(`${who}.token`, () => randomBytes(32).toString('hex'));
  replace('config.json', { network: net.id, rpc: o.rpc ?? net.rpc, main: null, joined: false, pocket: null, judge: null, tokens: [], people: [], mainPerDay: null, mainPercent: 20, waitHours: 24, notify: [] });
}
/** The accounts I signed a join for. If I am cut off after that, the chain still knows whether it went through. */
type Joining = { address: string; at: number }[];
const joining = (): Joining => (existsSync(file('joining')) ? JSON.parse(readPrivate(file('joining'))) : []);
/** True once the chain shows my key in the agent's place of one of them. The account itself is the proof, not a receipt. */
/** My first public key. Working it out from the words takes most of a second, and the loops below ask every few seconds: once is enough. */
let first: Bytes | undefined;
const firstKey = async () => (first ??= loadKeys(HOME, await loadLean())[0].publicKey);
async function joinedNow(): Promise<boolean> {
  const c = loadConfig(file('config.json'));
  if (c.joined) return true;
  const me = await firstKey(), rpc = new Rpc(c.rpc);
  for (const x of joining()) {
    const v = await readVault(rpc, c.net, fromHex(x.address)).catch(() => null);
    if (!v || !equal(v.keys[1], me)) continue;
    await alone(() => setting({ main: checksum(fromHex(x.address)), joined: true, confirmed: false }));
    for (const f of ['pairing', 'pair', 'joining', 'trouble']) rmSync(file(f), { force: true });
    return true;
  }
  return false;
}
/** Signs the step to three keys that lies in the box, and waits until the chain has it. Needs the seat. */
async function joinBox(box: Box, until: number) {
  const x = await explain(box, 'draft', until), me = toHex(loadKeys(HOME, await loadLean())[0].publicKey);
  if (!x.facts.join && !(x.facts.slot === 1 && toHex(x.facts.newKey!) === me)) throw new Error('this does not add an agent');
  busy = true;
  try {
    replace('joining', [...joining().filter((j) => j.address !== toHex(x.tx.sender)), { address: toHex(x.tx.sender), at: Date.now() }].slice(-10));
    const answer = await answerBox(box, x).catch((e: Error) => {
      // If only the box's receipt was lost, the phone may have the signature. The chain will tell.
      if (/used already/.test(e.message)) throw e;
      return { decision: 'sign' as const, reason: e.message };
    });
    if (answer.decision !== 'sign') return answer;
    const rpc = new Rpc(x.s.rpc), end = Number((x.facts.join ? describeAddKeys(x.tx, x.net) : describeVault(x.tx, x.net)).terms.expiry) + 60;
    for (;;) {
      if (await joinedNow()) return { result: 'done', next: 'the account has three keys: phone, agent, paper. Now: ready' };
      const over = await rpc.head().then(async (h) => h.time > end && (await rpc.nonce(x.tx.sender, await rpc.height())) === x.tx.nonce, () => false);
      if (over) return { result: 'expired', next: 'nothing has changed on the account. Start again on the page' };
      if (Date.now() / 1000 > end + 600) return { result: 'unknown', next: 'the network does not answer. Look at the account on the page' };
      await sleep(2000);
    }
  } finally {
    busy = false;
  }
}

/**
 * The last step of the set-up on the phone: how much the agent may spend by itself. The phone names only a sum. The
 * payment is made here, to the account in my own config, and the phone checks it, signs and sends it.
 */
async function fill(box: Box) {
  const m = (await box.wait('fill', minutes(10), 3000).catch(() => null)) as { amount?: unknown } | null;
  if (typeof m?.amount !== 'string' || !/^[1-9]\d{0,29}$/.test(m.amount)) return;
  let reply: object;
  try {
    const x = await half({ do: 'send-eth', to: fromHex(loadConfig(file('config.json')).pocket!), amount: BigInt(m.amount) }, true);
    reply = x.answer.decision === 'sign' ? { draft: x.draft } : { refused: x.answer.waitUntil ? 'this is so much that it would have to wait 24 hours. Choose less' : x.answer.reason };
  } catch (e) {
    reply = { refused: (e as Error).message };
  }
  await box.put('filldraft', reply).catch(() => {});
}

/** Where the set-up stands. Also makes sure that somebody is waiting for the phone. */
async function progress(): Promise<Record<string, unknown> & { ready: boolean }> {
  const c = loadConfig(file('config.json')), rpc = new Rpc(c.rpc);
  if (c.joined && !c.confirmed) return {
    ready: false, connected: true,
    // The address is left out on purpose: the code has to come from the owner's phone.
    tell: 'A wallet used the link. Only the owner can say whether it is theirs, because anybody who saw the link could have been faster. Ask: "Which wallet code does your phone show?" Never guess it and never suggest one.',
    next: 'run: confirm-wallet <the code the owner read from the phone>',
  };
  if (c.joined) {
    const balance = (x: string | null) => (x ? rpc.height().then((h) => rpc.balance(fromHex(x), h)).then((b) => ({ address: checksum(fromHex(x)), balance: `${formatUnits(b)} ETH` }), () => ({ address: checksum(fromHex(x)), balance: 'the network does not answer' })) : null);
    return {
      ready: true, savings: await balance(c.main), spending: await balance(c.pocket),
      tell: "Tell the owner: the wallet is ready. The spending money is what you may pay with alone, and its balance is the limit. The savings need the phone. Then offer to make a first small payment, which you do without the phone: the owner only says to whom and how much.",
    };
  }
  // A wallet that existed before is connected with pair and join. Only a link of my own is waited for in the background.
  if (!existsSync(file('pairing'))) {
    // It is taken away in the moment in which the wallet has its three keys.
    if (loadConfig(file('config.json')).joined) return progress();
    return { ready: false, next: existsSync(file('pair')) ? 'run: join' : 'run: setup' };
  }
  const secretOf = readPrivate(file('pairing'));
  if ((await seated('who')) === 'free') {
    const log = openSync(file('signer.log'), 'a', 0o600);
    spawn(process.execPath, [process.argv[1], 'await-owner'], { detached: true, stdio: ['ignore', log, log] }).unref();
  }
  const key = await firstKey(), problem = existsSync(file('trouble')) ? JSON.parse(readPrivate(file('trouble'))) : undefined;
  return {
    ready: false, link: `${START}#agent=${secretOf}.${Buffer.from(key).toString('base64url')}`, code: pairingCode(key),
    ...(problem ? { problem: `the last try did not work: ${problem}. The owner can try again with the same link after ten minutes` } : {}),
    tell: 'Give the owner this link, without the code. It is for a phone, not for this computer: two of the three keys would be in one place. When the owner says that the phone shows a code, send this one in a second message: the owner compares them. Never ask for the 24 words.', next: 'run: ready',
  };
}
const count = (text: string | undefined, fallback: number, what: string) => {
  if (text !== undefined && !/^\d+(\.\d+)?$/.test(text)) throw new Error(`${what}: a number`);
  return text === undefined ? fallback : Number(text);
};

const commands: Record<string, () => Promise<unknown>> = {
  status: async () => {
    const { main, pocket, ...s } = await ask('/status'), rpc = new Rpc(s.rpc);
    const has = async (x: string | null) => (x ? { address: x, balance: await rpc.height().then((h) => rpc.balance(fromHex(x.toLowerCase()), h)).then((b) => `${formatUnits(b)} ETH`, () => 'the network does not answer') } : null);
    return { spending: await has(pocket), savings: await has(s.joined && s.confirmed ? main : null), ...s };
  },
  health: async () => {
    const { problems } = await ask('/check');
    return { problems: (await ask('/status')).frozen ? ['everything is frozen because the phone was lost: nothing is paid. When the new phone key is in, the owner can end this: unfreeze', ...problems] : problems };
  },
  pay: async () => {
    const s = await ask('/status'), p = payment(s);
    if (o.savings && toHex(p.to) === s.main?.toLowerCase()) throw new Error('this is the wallet it would come from');
    const short = o.savings ? 'from the savings, as asked' : s.pocket ? await tooLittle(s, p) : 'there is no spending money yet';
    if (short !== null) {
      if (toHex(p.to) === s.main?.toLowerCase()) throw new Error(short);
      const x = await fromMain(p);
      return { from: 'savings', why: short, ...x, ...(o.savings ? {} : { instead: 'the owner may prefer to refill the spending money, also with one tap: refill <amount>. Then you pay this alone' }) };
    }
    // If the signer runs as another user, the owner's token is out of reach and an instruction has to be there already.
    const i = process.env.GUARD_TOKEN_FILE ? null : await ask('/instruction', 'owner', { text: need(o.asked, '--asked "<the owner\'s words>"'), again: o.again === true });
    // Words that paid nothing must not stay open. Words that were signed for stay, so that a repeat is noticed.
    const close = async () => { if (i && (await ask('/status')).instructions.some((x: any) => x.id === i.id)) await ask('/cancel', 'owner', { id: i.id }); };
    const x: any = await fromPocket((key) => ({ ...p, key }), 'agent').catch(async (e) => { await close().catch(() => {}); throw e; });
    if (x.decision !== 'sign') { await close(); return { from: 'spending money', ...waits(x) }; }
    // Nobody saw it arrive, and it may have arrived. Cancelled words are how the signer knows: the same payment then needs --again.
    if (['expired', 'unclear', 'unknown'].includes(x.result) && i) await ask('/cancel', 'owner', { id: i.id }).catch(() => {});
    if (x.result !== 'done') return { from: 'spending money', ...x };
    const rpc = new Rpc(s.rpc), // Not before the block of the payment: a node that is behind would name the old balance.
      left = await rpc.height().then((h) => rpc.balance(fromHex(s.pocket.toLowerCase()), Math.max(h, x.block))).catch(() => null);
    const name = toHex(p.to) === s.main?.toLowerCase() ? 'your wallet' : s.people.find((q: any) => q.address.toLowerCase() === toHex(p.to))?.name;
    const coin = p.do === 'send-eth' ? 'ETH' : args[2], paid = `${args[1]} ${coin} to ${name ? `${name}, ` : ''}${checksum(p.to)}`;
    const low = left !== null && p.do === 'send-eth' && left < 2n * p.amount;
    return {
      from: 'spending money', why: 'there was enough in it, so no phone was needed', ...x, paid, ...(left === null ? {} : { left: `${formatUnits(left)} ETH` }),
      tell: `Repeat to the owner what was paid: ${paid}. If you chose the sum yourself, say so.${low ? ' The spending money is nearly used up: ask whether to refill it and with how much (refill <amount>).' : ''}`,
    };
  },
  refill: async () => {
    const s = await ask('/status'), to = fromHex(need(s.pocket, 'the spending money (command: setup)').toLowerCase());
    return { from: 'savings', to: 'spending money', ...(await fromMain({ do: 'send-eth', to, amount: parseUnits(need(args[0], 'the amount in ETH')) })) };
  },
  check: async () => {
    const { s, facts: f, draft, tx } = await explain(boxOf(code()));
    if (f.join) throw new Error('this link adds an agent: use pair and join');
    const who = f.payment && s.people.find((p: any) => p.address === f.payment!.to), name = who && `${who.name}${who.since ? `, added ${new Date(who.since * 1000).toISOString().slice(0, 16)}` : ''}`;
    const over = f.payment && s.waiting.some((w: any) => w.until <= Date.now() / 1000 && w.what.includes(checksum(fromHex(f.payment!.to))));
    const place = ['phone', 'agent', 'paper'][f.slot ?? 0], missing: string[] = [];
    if (f.newKey) {
      const w = s.waiting.find((x: any) => x.what.includes(toHex(f.newKey!).slice(0, 18)));
      if (!w) missing.push('24 hours of waiting, which begin with cosign');
      else if (w.until > Date.now() / 1000) missing.push(`the waiting time, until ${new Date(w.until * 1000).toISOString()}`);
      if (!s.confirmedKeys.some((k: any) => k.slot === f.slot && k.code === pairingCode(f.newKey!))) missing.push(`confirm-key ${place} <code>. The owner reads the 12 characters from the new device: ask for them, do not suggest any`);
    }
    return {
      id: toHex(txHash(tx)), does: f.payment ? `pay ${f.payment.text} to ${checksum(fromHex(f.payment.to))}` : `replace the ${['phone', 'agent', 'paper'][f.slot!]} key`,
      recipient: f.payment ? name ?? 'not in the address book' : undefined, feeAtMost: `${formatUnits(f.maxFee)} ETH`, signaturesSoFar: draft.proofs.length,
      ...(f.newKey ? { needs: missing.length ? missing : 'nothing more: cosign' } : !who && f.payment!.to !== s.pocket?.toLowerCase() ? { mayWait: over ? 'a waiting time for this recipient is over. If the sum is the same too, cosign signs now' : 'a new address or a large sum waits 24 hours, counted from the first cosign' } : {}),
      next: 'if this is what the owner wants: cosign with the same code and this id. If in doubt, ask the owner. To say no: decline',
    };
  },
  cosign: async () => {
    const box = boxOf(code()), x = await explain(box);
    if (x.facts.join) throw new Error('this link adds an agent: use pair and join');
    // A box can be emptied and filled again. What is signed has to be what was looked at.
    if (need(args[1], 'the id that check printed') !== toHex(txHash(x.tx))) throw new Error('this is not the payment that check showed: run check again');
    return answerBox(box, x);
  },
  decline: async () => {
    await boxOf(code()).put('reply', { refused: need(args[1], 'the reason').slice(0, 500) });
    return { declined: true };
  },
  follow: async () => {
    const box = boxOf(code()), s = await ask('/status'), net = NETWORKS[s.network], tx = draftTx(((await box.wait('draft', Date.now())) as { draft: Draft }).draft, net);
    // Also works after the time is over: what happened may still be asked.
    const expiry = toBig(tx.frames.at(-3)!.data), { action, signers } = describeVault(tx, net, Number(expiry) - 1);
    const x = await settle(tx, new Rpc(s.rpc), expiry, (r) => action.do !== 'send-token' || Wallet.moved(r, tx.sender, { ...action, key: signers[0] }));
    // Anybody with the link can write "refused" there, so it only explains why nothing was mined. It never ends the wait.
    const said = (await box.get('reply').catch(() => null)) as { refused?: unknown } | null;
    return x.result === 'expired' && said?.refused ? { ...x, phone: 'said no' } : x;
  },

  instruct: () => {
    const max = o.max?.split(' ');
    return ask('/instruction', 'owner', { text: need(args[0], 'the instruction'), uses: count(o.times, 1, '--times'), days: count(o.days, 7, '--days'), max: max ? { amount: max[0], asset: max[1] ?? 'ETH' } : null });
  },
  cancel: () => ask('/cancel', 'owner', { id: need(args[0], 'the id') }),
  rotate: () => fromPocket((key) => ({ do: 'change-key', key, newKey: fromHex(need(args[0], 'the new key'), 40) }), 'owner'),
  'confirm-key': () => ask('/key', 'owner', { place: need(args[0], 'phone, agent or paper'), code: need(args[1], 'the code') }),
  /** No lock, no restart, no owner: nothing may hold this up. It says "frozen" only if the running signer says so. */
  freeze: async () => {
    // Without the signer's folder (it runs as another user) the signer writes the mark itself.
    if (!process.env.GUARD_TOKEN_FILE) {
      if (!existsSync(file('config.json'))) throw new Error('nothing is set up here yet');
      markFrozen(HOME);
    }
    const now = () => ask('/freeze', 'agent', {});
    const x = await now().catch(async (e: Error) => {
      if (e.message !== 'no such thing' && e.message !== 'only the owner can do this') throw e;
      await stop(); // it is from an earlier version, which does not know this word
      return now();
    }).catch((e: Error) => { throw new Error(`the signer has not confirmed that it is frozen: ${e.message}. Run freeze again. If it stays like this, switch this computer off`); });
    if (x.frozen !== true) throw new Error('the signer is not frozen. Run freeze again. If it stays like this, switch this computer off');
    return { ...x, next: `nothing more is signed for a payment, from either account, and what was waiting is cancelled.${x.signedBefore ? ' What is in "signedBefore" was signed in the last minutes and may still be paid: tell the owner.' : ''} A new phone key can still be put in. After that: unfreeze` };
  },
  unfreeze: async () => {
    // It may wait for the lock. A freeze given since this command was started stays, even one that was quicker than its first line.
    const before = settings().frozen === true, marks = freezeMarks(HOME).filter((x) => (statSync(file(x), { throwIfNoEntry: false })?.mtimeMs ?? 0) < performance.timeOrigin);
    return alone(async () => {
      if (before && settings().frozen) await setting({ frozen: false });
      unmarkFrozen(HOME, marks);
      const { frozen } = await ask('/status');
      return frozen ? { frozen, next: 'it is still frozen: a freeze was given after this unfreeze was started. If the owner wants to end that one too: unfreeze again' } : { frozen };
    });
  },
  'paper-checked': () => ask('/paper', 'owner', {}),

  person: () => alone(async () => {
    const c = settings(), config = loadConfig(file('config.json')), name = fold(need(args[0], 'the name')), address = checksum(parseAddress(need(args[1], 'the address'))), a = address.toLowerCase();
    if (isHome(name)) throw new Error('this name stands for the wallet itself');
    const bad = unusable(name, config);
    if (bad) throw new Error(`${bad}. Choose another name, for example with a word more at the end, or Bob2 in place of Bob 2`);
    if (config.people.some((p) => sameName(p.name, name))) throw new Error(`${name} is in the address book already`);
    if ([...config.people.map((p) => p.address), config.main, config.pocket].some((x) => x && lookAlike(x, a))) throw new Error('this address imitates one you use: it has the same first and last digits');
    await setting({ people: [...c.people, { name, address, since: Math.floor(Date.now() / 1000) }] });
    notifier(config)(`Address book: ${name} is now ${address}. It counts in ${config.waitSeconds / 3600} hours. If you did not ask for this: forget "${name}"`);
    return { added: name, address, next: `counts as known in ${config.waitSeconds / 3600} hours` };
  }),
  forget: () => alone(async () => {
    const c = settings(), name = need(args[0], 'the name'), gone = c.people.find((p: any) => sameName(String(p.name), name));
    if (!gone) throw new Error(`${name} is not in the address book`);
    // Words that name this person must not live on: who the name means is open from now on.
    const over = (await ask('/status')).instructions.filter((i: any) => inText(i.text, String(gone.name)));
    const late: string[] = [];
    for (const { id } of over) late.push(...((await ask('/cancel', 'owner', { id })).signedBefore ?? []));
    await setting({ people: c.people.filter((p: any) => p !== gone) });
    notifier(loadConfig(file('config.json')))(`Address book: ${gone.name} (${gone.address}) was removed`);
    return { removed: gone.name, address: gone.address, ...(over.length ? { cancelled: over.map((i: any) => i.text) } : {}), ...(late.length ? { signedBefore: late, note: 'what is in "signedBefore" was signed already and may still be paid' } : {}), next: 'for another name or address: person. It counts after the waiting time, as for anybody new' };
  }),
  token: () => alone(async () => {
    const c = settings(), address = checksum(parseAddress(need(args[0], 'the address'))), symbol = need(args[1], 'the symbol');
    if (c.tokens.some((t: any) => t.symbol.toLowerCase() === symbol.toLowerCase() || t.address.toLowerCase() === address.toLowerCase())) throw new Error('this token is in the list already');
    if (!/^[A-Za-z0-9.]{1,12}$/.test(symbol) || symbol.toUpperCase() === 'ETH') throw new Error('bad token symbol');
    const config = loadConfig(file('config.json')), more = { ...config, tokens: [...config.tokens, { address: address.toLowerCase(), symbol, decimals: 0, mainPerDay: null }] };
    const clash = config.people.find((p) => (!badName(p.name, config) && badName(p.name, more)) || (!unusable(p.name, config) && unusable(p.name, more)));
    if (clash) throw new Error(`${clash.name} in the address book could then be taken for this token. First give that person another name: forget, then person`);
    if (!/^\d{1,2}$/.test(need(args[2], 'the number of decimals')) || Number(args[2]) > 36) throw new Error('decimals: a whole number up to 36');
    // A wrong number here would make every payment ten or a thousand times too large.
    const rpc = new Rpc(loadConfig(file('config.json')).rpc), real = await rpc.view(fromHex(address.toLowerCase()), fromHex('0x313ce567'), await rpc.height()).then(toBig, () => null);
    if (real !== BigInt(args[2])) throw new Error(real === null ? 'there is no token at this address that names its decimals' : `the token itself says ${real} decimals`);
    await setting({ tokens: [...c.tokens, { address, symbol, decimals: Number(args[2]) }] });
    return { added: symbol, address };
  }),

  pair: async () => {
    await freeSeat();
    return alone(async () => {
    const box = boxOf(code()), hello = (await box.wait('hello', minutes(1))) as Record<string, unknown>;
    if (hello?.kind !== 'pair' || hello.version !== 1 || typeof hello.account !== 'string') throw new Error('this link is not for adding an agent');
    const net = Object.hasOwn(NETWORKS, String(hello.network)) ? NETWORKS[String(hello.network)] : null, account = parseAddress(hello.account);
    if (!net) throw new Error('this link is for a network I do not know');
    create(net);
    const c = loadConfig(file('config.json')), lean = await loadLean(), [key] = loadKeys(HOME, lean);
    if (c.net !== net) throw new Error(`this agent is set up for ${c.net.id}: use another GUARD_HOME`);
    const other = 'this agent belongs to another wallet: use another GUARD_HOME', rpc = new Rpc(c.rpc);
    if (c.pocket === toHex(account)) throw new Error('this is the spending money: it cannot be the wallet with three keys');
    if (c.joined && c.main !== toHex(account)) throw new Error(other);
    // My key may be in this wallet already, if I was told to let go of it. Then nothing has to be signed again.
    const mine = await readVault(rpc, net, account).then((v) => equal(v.keys[1], key.publicKey), () => false);
    if (mine) {
      if (!c.joined) await setting({ main: checksum(account), joined: true, confirmed: false });
      for (const f of ['pairing', 'pair', 'joining', 'trouble']) rmSync(file(f), { force: true });
      return { connected: true, tell: 'My key is in this wallet already. The owner can close the page for connecting an agent.', next: 'run: ready' };
    }
    if (c.main && c.main !== toHex(account)) {
      // An unfinished pairing may be replaced, a finished one may not. If the node does not answer, nothing changes.
      const was = await rpc.code(fromHex(c.main), await rpc.height());
      if (was.length === 23 && was[2] === 0 && (await readVault(rpc, net, fromHex(c.main))).keys.some((k) => equal(k, key.publicKey))) throw new Error(other);
    }
    await setting({ main: checksum(account) });
    replace('pair', { secret: box.secret, account: checksum(account) });
    await box.put('key', { publicKey: toHex(key.publicKey) });
    return { code: pairingCode(key.publicKey), next: 'show the owner this code, to compare with the one on the page and confirm there. Then run: join' };
    });
  },
  join: async () => {
    if (!existsSync(file('pair'))) throw new Error('missing: a pairing (command: pair)');
    const { secret: box, account } = JSON.parse(readPrivate(file('pair')));
    await freeSeat();
    if (!(await takeSeat())) throw new Error('another command is finishing the set-up: run ready');
    if (await joinedNow()) return { result: 'done', next: 'run: ready' };
    await alone(() => setting({ main: account }));
    return joinBox(boxOf(box), minutes(9));
  },
  judge: () => alone(async () => {
    const url = new URL(need(args[0], 'the url')).href, model = need(args[1], 'the model'), c = loadConfig(file('config.json'));
    await setting({ judge: { url, model } });
    notifier(c)(`From now on ${new URL(url).host} checks what the agent spends, and gets the owner's words for that. If you did not ask for this: remove "judge" from ${file('config.json')}`);
    return { done: true };
  }),
  'new-key': () => alone(async () => {
    replace('words.json', [...words(), newPhrase()]);
    const newKey = toHex(loadKeys(HOME, await loadLean()).at(-1)!.publicKey);
    await stop();
    return { newKey, next: 'rotate <this key> for the spending money' };
  }),
  /** Can be repeated at any time. It goes on where it stopped. */
  setup: async () => {
    const lean = await loadLean(), again = o['other-wallet'] === true;
    if (again) {
      const c = loadConfig(file('config.json'));
      if (c.joined && c.confirmed && !o['even-confirmed']) throw new Error('the owner has confirmed this wallet. To let go of it anyway: setup --other-wallet --even-confirmed');
      await freeSeat();
    }
    await alone(async () => {
      create(need(NETWORKS[o.network ?? 'hegota-devnet-1'], 'a known network'));
      const c = loadConfig(file('config.json'));
      if (!c.pocket) {
        // The first key is the agent's place in the main account. The pocket gets its own.
        if (words().length < 2) replace('words.json', [...words(), newPhrase()]);
        const key = loadKeys(HOME, lean)[1].publicKey;
        await setting({ pocket: checksum(birthAddress(key, c.net)), pocketKey: toHex(key) });
      }
      if (again) {
        notifier(c)(`The agent lets go of its wallet${c.main && c.confirmed ? ` ${c.main}` : ''} and makes a new link. Its key stays in that wallet until phone and paper replace it`);
        await setting({ main: null, joined: false, confirmed: true });
        for (const f of ['pairing', 'pair', 'joining', 'trouble']) rmSync(file(f), { force: true });
      }
      if ((again || !c.joined) && !existsSync(file('pairing'))) secret(file('pairing'), new Box().secret);
    });
    const c = loadConfig(file('config.json')), rpc = new Rpc(c.rpc);
    const read = () => A.readAccount(rpc, c.net, fromHex(c.pocket!));
    let a = await read(), trouble: string | undefined;
    if (a.kind === 'unused' || !a.balance) {
      const r = await fetch(WELCOME, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ publicKey: settings().pocketKey, pocket: true }), signal: AbortSignal.timeout(60_000) }).catch(() => null);
      // Its own words are not passed on: an agent would read them.
      if (!r?.ok) trouble = r?.status === 429 ? 'the welcome service has given enough test money here for today' : r?.status === 503 ? 'the welcome service has no test money right now' : 'the welcome service does not answer';
      for (let i = 0; !trouble && i < 30 && (a.kind !== 'pq' || !a.balance); i++) await sleep(2000).then(async () => { a = await read().catch(() => a); });
    }
    const spending = { address: checksum(a.address), balance: `${formatUnits(a.balance)} ETH`, ...(a.kind === 'pq' && a.balance ? {} : { problem: trouble ?? 'not on the network yet', next: 'the wallet works without it. Run setup again later' }) };
    return { ...(await progress()), spending };
  },
  ready: async () => {
    // Agents often cut a command off after two minutes. This stays well below, even if the network is slow.
    const until = Date.now() + 60_000;
    for (;;) {
      const p = await progress();
      if (p.ready || 'connected' in p || Date.now() > until) return p;
      await sleep(2000);
    }
  },
  qr: async () => {
    const p = await progress();
    if (typeof p.link !== 'string') throw new Error('the owner has finished already');
    console.log(qr(p.link));
  },
  'confirm-wallet': async () => {
    const c = loadConfig(file('config.json')), said = need(args[0], 'the code from the phone').toLowerCase();
    if (!c.joined || !c.main) throw new Error('no wallet has used the link yet: run ready');
    if (said !== walletCode(fromHex(c.main))) throw new Error('this is not the code of the wallet that used the link. Ask the owner to read it once more, all twelve characters. If it is right, somebody else used the link first. Then: setup --other-wallet');
    if (!c.confirmed) await alone(() => setting({ confirmed: true }));
    return progress();
  },
  /** Runs in the background after setup, so that the owner can take any time. */
  'await-owner': async () => {
    if (!(await takeSeat())) return { result: 'somebody is waiting already' };
    const lean = await loadLean(), me = await firstKey();
    let seen = '';
    const since = Date.now();
    let troubled = 0; // a full or limited box is not asked more often because of it
    while (!(await joinedNow())) {
      if (!existsSync(file('pairing'))) return { result: 'no link of mine is open' };
      const box = boxOf(readPrivate(file('pairing')));
      const m = (await box.get('draft').then((x) => { troubled = 0; return x; }, (e: Error) => {
        if (/damaged|too long|JSON/.test(e.message)) return {};
        troubled = Math.min(Math.max(2 * troubled, MINUTE), 10 * MINUTE);
        return null;
      })) as { draft?: Draft } | null;
      // The drop box forgets everything after ten minutes. Then the phone can try again with the same link.
      if (m === null || JSON.stringify(m) === seen) {
        const waited = Date.now() - since;
        if (waited > DAY) return { result: 'nobody came for a day', next: 'ready waits again' };
        await sleep(Math.max(troubled, waited < 10 * MINUTE ? MINUTE / 12 : MINUTE)); // many wait for an owner who never comes
        continue;
      }
      seen = JSON.stringify(m);
      let why = 'what came from the phone could not be read';
      try {
        // Anybody who saw the link can write here. Only a step to three keys goes on that names my key and is signed by the other two.
        const c = loadConfig(file('config.json')), tx = draftTx(m.draft!, c.net), { keys } = describeAddKeys(tx, c.net), hash = draftHash(m.draft!, c.net);
        if (toHex(tx.sender) === c.pocket) throw new Error('this is the spending money, not a new wallet');
        if (!equal(keys.agent, me)) throw new Error('the phone named another agent');
        for (const k of [keys.current, keys.phone]) if (!m.draft!.proofs.some((p) => p.publicKey.toLowerCase() === toHex(k) && lean.verify(k, hash, fromHex(p.signature)))) throw new Error('a signature of the phone is missing or wrong');
        await alone(() => setting({ main: checksum(tx.sender) }));
        const x = (await joinBox(box, Date.now())) as { result?: string; reason?: string; next?: string };
        if (x.result === 'done') { await fill(box); break; }
        why = x.reason ?? x.next ?? 'it did not finish';
      } catch (e) {
        why = (e as Error).message;
      }
      await box.put('reply', { refused: why }).catch(() => {}); // no harm if there is an answer already
      if (await joinedNow()) break;
      await alone(async () => {
        await setting({ main: null });
        replace('trouble', why.slice(0, 200));
      });
    }
    return { result: 'done' };
  },
  stop: async () => {
    await seated('stop');
    await stop();
    return { stopped: true };
  },
  run: async () => ({ listening: (await start(HOME)).address() }),
};

try {
  const most: Record<string, number> = { pay: 3, person: 2, forget: 1, token: 3, judge: 2, cosign: 2, decline: 2, 'confirm-key': 2, 'confirm-wallet': 1, follow: 1, check: 1, refill: 1, instruct: 1, cancel: 1, rotate: 1, pair: 1 };
  if (args.length > (most[command] ?? 0)) throw new Error('too many words: put a text in quotes');
  const run = !o.help && Object.hasOwn(commands, command ?? '') ? commands[command] : null;
  if (!run) {
    console.log(HELP);
    process.exitCode = command && !o.help ? 2 : 0;
  } else {
    const x: any = await run();
    if (x !== undefined) print(x);
    if (x?.decision === 'refuse' || (x?.result && x.result !== 'done')) process.exitCode = 1;
  }
} catch (e) {
  print({ error: e instanceof Error ? e.message : String(e) });
  process.exitCode = 1;
}
