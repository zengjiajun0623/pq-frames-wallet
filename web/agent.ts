/**
 * The second page: one account, three keys, any two sign. This browser keeps the phone key, the agent keeps its own, and
 * the 24 words stay on paper. The page finishes what the agent begins, and the other way round, through the drop box.
 */
import { checksum, equal, formatUnits, fromHex, parseAddress, parseUnits, toHex, type Bytes } from '../src/bytes.ts';
import { send, TIP, type Terms } from '../src/account.ts';
import { addProof, draftKeys, draftTx, finish, newDraft, signDraft, type Draft } from '../src/draft.ts';
import { txHash, type FrameTx } from '../src/frametx.ts';
import { normalizePhrase } from '../src/keys.ts';
import { LeanSphincs, PUBLIC_KEY_BYTES } from '../src/leansphincs.ts';
import type { Receipt } from '../src/rpc.ts';
import { Wallet, type Key } from '../src/wallet.ts';
import { Box, pairingCode, walletCode } from '../box/box.ts';
import { addKeysFee, buildAddKeys, buildVault, checkVault, describeAddKeys, describeVault, readVault, vaultFee, type Pair, type Vault, type VaultAction } from '../vault/vault.ts';
import { canLock, dropPaperKey, elsewhere, newLock, onPhone, record, recordSlot, seal, unlock, type Lock, type Locked } from './lock.ts';
import { button, conditions, connection, errorLine, eth, explorer, facts, field, frameList, h, kept, mono, net, NOT_MOVED, p, rows, rpc, sentence, settle, show, store } from './ui.ts';
import wasm from '../src/leansphincs.wasm';

declare const BOX: string;
declare const ORIGIN: string;
declare const GUARD_SHA256: string;
const NAMES = ['This phone', 'Your agent', 'Paper (24 words)'];
const TITLES = { 'send-eth': 'Send ETH', 'send-token': 'Send a token', 'replace-key': 'Replace a key' };
let wallet: Wallet;

// ---- the phone key: the one secret this page keeps, in this browser ----

const slot = (address: Bytes, kind = 'phone') => `${kind}:${net.id}:${toHex(address)}`;
const keyFrom = (seed: Bytes): Key => ({ seed, publicKey: wallet.lean.publicKey(seed) });
/** A key that can be used. One behind a passkey asks for a face or a fingerprint when it is opened. */
type Held = { publicKey: Bytes; open: () => Promise<Key> };
const held = (k: Key): Held => ({ publicKey: k.publicKey, open: async () => k });
/** Stored encrypted where the phone can do that (lock.ts), else as it is: alone it can move nothing. */
function phoneKey(address: Bytes, kind = 'phone'): Held | null {
  const text = store.getItem(slot(address, kind));
  if (!text) return null;
  if (text.startsWith('0x')) return held(keyFrom(fromHex(text)));
  const { publicKey, locked } = JSON.parse(text) as { publicKey: string; locked: Locked };
  return { publicKey: fromHex(publicKey), open: async () => keyFrom((await unlock(locked, slot(address))).secret) };
}
/** Two of the three keys on one computer are one key: without a passkey the phone key is a readable file in the browser's folder. */
const tick = h('input', { type: 'checkbox', id: 'open-key' }) as HTMLInputElement;
const risk = h('label', { className: 'sure' }, tick, 'My agent runs on another device. I know that anybody who gets into this one can copy the key.');
/** Shown only when it is needed, and to be ticked again on every screen. */
const atRisk = () => { tick.checked = false; risk.hidden = true; return risk; };
/** A key this phone will have once the account holds it. The same one until then, since the agent waits a day for it. */
async function nextKey(address: Bytes, lock: () => Promise<Lock | null>): Promise<Held> {
  if (!kept) throw new Error('this browser does not let the page keep anything, so the phone key would be lost');
  const old = phoneKey(address, 'next');
  if (old) {
    const opened = await old.open().catch(() => null);
    if (opened) return held(opened);
    const under = wallet.pending(address);
    if ((under && !under.is) || !confirm('This phone cannot open the new key that it made earlier. Make another one? If you only cancelled, choose Cancel and try again.')) throw new Error('the new phone key did not open: try again');
    store.setItem(slot(address, 'aside'), store.getItem(slot(address, 'next'))!);
  }
  const under = await lock();
  if (!under && !tick.checked) {
    risk.hidden = false;
    throw new Error('this browser cannot protect a key. If your agent runs on this same computer, whoever gets into it has two of your three keys and takes all your savings. Open this page on your phone instead');
  }
  const key = keyFrom(crypto.getRandomValues(new Uint8Array(32)));
  store.setItem(slot(address, 'next'), under ? JSON.stringify({ publicKey: toHex(key.publicKey), locked: await seal(under, key.seed, slot(address)) }) : toHex(key.seed));
  void navigator.storage?.persist?.();
  return held(key);
}
const freshLock = async () => ((await canLock()) ? newLock().catch((e: Error) => { throw onPhone ? new Error(`${e.message}. If it fails again and you are inside another app, such as X, open the link in Safari or Chrome instead`) : e; }) : null);
/** Puts the key that the account holds in the first place. Others are kept aside, since one node alone could lie about it. */
function settleKey(vault: Vault) {
  const kind = ['phone', 'next', 'old', 'aside'].find((k) => { const x = phoneKey(vault.address, k); return x && equal(x.publicKey, vault.keys[0]); });
  if (!kind || kind === 'phone') return;
  const [now, right] = [store.getItem(slot(vault.address)), store.getItem(slot(vault.address, kind))!];
  if (now && kind !== 'old') store.setItem(slot(vault.address, 'old'), now);
  store.setItem(slot(vault.address), right);
  if (now && kind === 'old') store.setItem(slot(vault.address, 'old'), now);
  else store.removeItem(slot(vault.address, kind));
}

class NoKey extends Error {}
/** The account as the node shows it. If the node lies about its keys, what we sign names a wrong key and the contract refuses it. */
async function vaultOf(address: Bytes, needPhone = true): Promise<Vault> {
  const vault = await readVault(rpc, net, address);
  dropPaperKey(store, net.id, vault, (seed) => wallet.lean.publicKey(seed));
  settleKey(vault);
  const phone = phoneKey(address);
  if (needPhone && !(phone && equal(phone.publicKey, vault.keys[0]))) throw new NoKey('this phone does not hold a key of this account');
  return vault;
}

// ---- small tools ----

const title = (text: string) => h('h2', {}, text);
/** Whoever has a wallet on the front page goes back there. */
const leave = () => (record(store, net.id) ? location.assign('./index.html') : start());
const again = (error: HTMLElement, text = 'Back', to: () => unknown = leave) => button(text, to, error, false);
/** Runs a flow that waits for somebody else, without freezing the page. */
function later(flow: () => Promise<unknown>) {
  flow().catch((e: Error) => {
    const error = errorLine();
    show(h('section', {}, title('This did not work'), p(sentence(e.message)), again(error), error));
  });
}
const object = (x: unknown): Record<string, unknown> => (typeof x === 'object' && x !== null ? (x as Record<string, unknown>) : {});
const command = (text: string) => {
  const error = errorLine();
  return h('div', {}, h('p', { className: 'mono command' }, text), button('Copy', () => navigator.clipboard.writeText(text), error, false), error);
};

/**
 * Shows a screen until the other side has answered in the box. Never returns if the user leaves the screen. Anybody with
 * the link can answer, so no text from there is ever shown.
 * `first` runs once the waiting screen is up. `here` afterwards says whether the owner is still on it.
 */
let here = () => false;
async function answer(box: Box, name: string, heading: string, nodes: (Node | string)[], first?: () => Promise<void>, stop: () => unknown = leave): Promise<Record<string, unknown>> {
  const error = errorLine();
  const state = h('p', { role: 'status', id: 'waiting' }, 'Waiting for your agent…');
  show(h('section', {}, title(heading), ...nodes, state, again(error, 'Stop waiting', stop), error));
  here = () => state.isConnected;
  await first?.();
  for (const until = Date.now() + 600_000; Date.now() < until; await box.pace.wait(2000)) {
    if (!state.isConnected) return new Promise(() => {});
    const m = await box.get(name).catch(() => null);
    if (m !== null && state.isConnected) return object(m);
  }
  throw new Error('your agent did not answer within ten minutes. If your agent says that the link was used, and that was not you, ask it for a new link. Else start again');
}

// ---- review, sign, let the other side sign, send ----

type Job = {
  heading: string; tx: FrameTx; terms: Terms; facts: [string, Node | string | null][]; sure: string; keys: Held[]; from?: string;
  /** The new phone key, which must still be in this browser when it is signed in. */
  phone?: Held;
  /** Throws unless this is exactly the transaction on the screen. */
  read: (tx: FrameTx) => void;
  /** What the other side signed already, and where to answer or ask. */
  start?: Draft; box?: Box; told?: boolean; join?: boolean; reply?: string;
  /** What comes after it is mined, instead of the account. */
  next?: () => unknown;
  done: (r: Receipt, on: string) => Promise<string>;
};

function review(job: Job) {
  const error = errorLine();
  const sign = button('Sign', () => signJob(job), error, true, 'Signing…');
  sign.disabled = true;
  const sure = h('input', { type: 'checkbox', id: 'sure', onchange: () => { sign.disabled = !(sure as HTMLInputElement).checked; } });
  const no = button(job.start ? 'Refuse' : 'Cancel', async () => {
    if (job.start) await job.box!.put('reply', { refused: 'the owner said no' }).catch(() => {}); // somebody else with the link may have answered
    leave();
  }, error, false);
  show(h('section', { id: 'review' }, title(job.heading), rows(...job.facts, ...conditions(job.tx.sender, job.terms, job.from)),
    frameList(job.tx), h('label', { className: 'sure' }, sure, job.sure), sign, no, error));
}

async function signJob(job: Job) {
  const { tx, terms, keys } = job;
  const account = tx.sender;
  await wallet.fresh(account, terms.nonce);
  if (Number(terms.expiry) - Date.now() / 1000 < 60) throw new Error('this took too long and has expired: start again');
  let draft = job.start ?? newDraft(tx, net);
  const open: Key[] = [];
  for (const k of keys) open.push(await k.open());
  // Nothing may wait from here to remember().
  const stored = job.phone && phoneKey(account, 'next');
  if (job.phone && !(stored && equal(stored.publicKey, job.phone.publicKey))) throw new Error('this browser has lost the new phone key: start again');
  wallet.free(account, terms.nonce);
  const before = wallet.pending(account);
  const pending = wallet.remember(tx, terms);
  try {
    for (const k of open) {
      wallet.count(k.publicKey, 0n);
      draft = signDraft(draft, k, job.read, net, wallet.lean);
    }
  } catch (e) {
    wallet.forget(account, pending, before);
    throw e;
  }
  const missing = draftKeys(draft, net).filter((k) => !draft.proofs.some((x) => x.publicKey === toHex(k)));
  const box = job.box ?? (missing.length ? new Box(undefined, BOX) : undefined);
  const refused = () => store.setItem(wallet.slot(account), JSON.stringify({ ...pending, is: 'refused' }));
  if (missing.length) await box!.put('draft', { draft }).catch((e: Error) => {
    refused();
    throw /used already/.test(e.message) ? new Error('somebody has used this link already. If that was not you, ask your agent for a new link') : e;
  });
  later(async () => {
    if (missing.length) {
      const m = await answer(box!, 'reply', job.heading, [...(job.told ? [p('Your agent is checking and signing.')] : [p(`Send this line to your agent, in the chat where you talk to it. It checks the transaction and adds its signature. The line works for ten minutes, until ${new Date(Date.now() + 600_000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`), command(`node pq-guard.mjs check ${box!.secret}`)]),
        ...(job.phone ? [p('Your agent will want to hear from you which new phone key is yours. It is the one with this code: ', mono(pairingCode(job.phone.publicKey)))] : [])]);
      const wait = object(m.wait);
      // No agent waits before it joins, and none waits longer than a day: then somebody else with the link wrote this.
      if (typeof wait.until === 'number' && (job.join || !(wait.until * 1000 < Date.now() + 3 * 86_400_000))) {
        refused();
        throw new Error('the answer did not come from your agent, or your agent is wrong about the time. Ask it for a new link and start again');
      }
      if (typeof wait.until === 'number') {
        refused();
        const s = record(store, net.id);
        if (job.phone && s?.address === toHex(account)) store.setItem(recordSlot(net.id), JSON.stringify({ ...s, until: wait.until }));
        const error = errorLine();
        return show(h('section', {}, title('Your agent has it, and waits'), p(`That is right so. It signs from ${new Date(wait.until * 1000).toLocaleString()}, so that you can still stop it if this was not you. Come back then and do the same again: it takes a few minutes.${job.phone ? ' Keep your paper at hand, you need it once more.' : ''}`), again(error, 'Good'), error));
      }
      if (typeof m.refused === 'string') {
        refused();
        throw new Error('your agent refused. Ask it why');
      }
      // Only the missing signatures are taken from the answer, and each is verified for this very transaction.
      const proofs = object(m.draft).proofs;
      for (const k of missing) {
        const proof = Array.isArray(proofs) ? object(proofs.find((x) => object(x).publicKey === toHex(k))) : {};
        if (typeof proof.signature !== 'string') throw new Error('your agent sent an answer without its signature');
        draft = addProof(draft, k, fromHex(proof.signature), net, wallet.lean);
      }
    }
    const done = finish(draft, net, wallet.lean);
    follow(account, job.heading, pending, send(rpc, done).then(() => null, (e: Error) => e.message), job.done, job.next);
    if (job.start) await job.box!.put(job.reply ?? 'reply', { hash: pending.hash }).catch(() => {});
  });
}

function follow(account: Bytes, heading: string, pending: { hash: string; nonce: string; expiry: number }, sending: Promise<string | null>, done: Job['done'], next?: () => unknown) {
  const state = h('p', { id: 'state', role: 'status' }, 'Waiting for a block…');
  const refused = h('p', { className: 'refusal' });
  show(h('section', { id: 'progress' }, title(heading), refused, state, p(mono(pending.hash)), explorer('tx', pending.hash)));
  void sending.then((why) => { if (why) refused.textContent = `${sentence(why)} It may still go through, so the wallet waits until it is mined or can no longer happen.`; });
  void settle(wallet, account, pending, state, done, () => open(account)).then(() => { if (next && state.isConnected && state.dataset.is === 'done') later(async () => next()); });
}

// ---- one key becomes three ----

/** The account and the key its words give, if they belong together. */
async function withWords(address: string, words: string): Promise<{ account: Bytes; key: Key }> {
  return { account: parseAddress(address), key: wallet.key(normalizePhrase(words)) };
}

/** Lets an agent join over the box: it sends its public key, and the owner compares the code. */
async function pair(account: Bytes, next: (agent: Bytes, box: Box) => Promise<unknown>) {
  const box = new Box(undefined, BOX);
  await box.put('hello', { kind: 'pair', network: net.id, account: checksum(account), version: 1 });
  // Checked under another name first, so that a wrong file never stands where a later line would run it.
  const verify = `const f=require("fs"),h=require("crypto").createHash("sha256").update(f.readFileSync("pq-guard.new")).digest("hex");if(h!="${GUARD_SHA256}")throw "wrong file";f.renameSync("pq-guard.new","pq-guard.mjs")`;
  const line = `curl -fsSL ${ORIGIN}/pq-guard.mjs -o pq-guard.new && node -e '${verify}' && node pq-guard.mjs pair ${box.secret}`;
  const m = await answer(box, 'key', 'Give your agent a key', [p('Paste this line to your agent. It installs a small signer on its machine, which makes its own key. The line works once, for ten minutes.'), command(line)]);
  const agent = fromHex(String(m.publicKey));
  if (agent.length !== PUBLIC_KEY_BYTES) throw new Error('your agent sent something that is not a key');
  const error = errorLine();
  show(h('section', {}, title('Compare the code'), p('Your agent shows a code too. Go on only if both are the same, all twelve characters.'), h('p', { id: 'code' }, pairingCode(agent)),
    button('The codes match', () => next(agent, box), error), again(error, 'They differ'), error));
}

async function join(address: string, words: string) {
  const { account, key } = await withWords(address, words);
  // There is no way back, so whatever a node says now, this account has three keys.
  if (phoneKey(account)) throw new Error('this account already has three keys');
  const a = await wallet.read(account);
  if (a.kind !== 'pq' || !equal(a.key!, key.publicKey)) throw new Error('these words do not control an account with one post-quantum key');
  wallet.free(account, a.nonce);
  const phone = await nextKey(account, freshLock);
  later(() => pair(account, async (agent, box) => review(await joinJob(account, key, phone, agent, box))));
}

/** The draft is built here, from the key of this phone and the key whose code the owner compared. Never from outside. */
async function joinJob(account: Bytes, key: Key, phone: Held, agent: Bytes, box: Box): Promise<Job> {
  const a = await wallet.read(account);
  const { t, baseFee } = await wallet.terms(a);
  const keys = { current: key.publicKey, phone: phone.publicKey, agent, salt: crypto.getRandomValues(new Uint8Array(32)) };
  const terms = { ...t, ...addKeysFee(account, keys, t, baseFee, net) };
  if (a.balance < terms.maxFee) throw new Error(`the fee is at most ${eth(terms.maxFee)}, and the account has less`);
  return {
    heading: 'One account, three keys', tx: buildAddKeys(account, keys, terms, net), terms, keys: [held(key), phone], box, told: true, join: true, phone,
    facts: [['From now on', 'any two of these three keys must sign'], ...[phone.publicKey, agent, key.publicKey].map((k, i): [string, Node] => [NAMES[i], mono(pairingCode(k))])],
    sure: 'My 24 words are on paper. I know there is no way back to one key.',
    read: (tx) => {
      const now = describeAddKeys(tx, net).keys;
      if (!equal(now.phone, phone.publicKey) || !equal(now.agent, agent) || !equal(now.current, key.publicKey)) throw new Error('this is not what you looked at');
    },
    done: async (_, on) => {
      if (!(await holds(account, [phone.publicKey, agent, key.publicKey]))) return `Mined${on} But this node does not show the three keys yet. Keep the 24 words, and look again.`;
      await vaultOf(account); // puts the keys on this phone in order
      return `Done${on} Two of your three keys must sign from now on.`;
    },
  };
}

// ---- an agent that set itself up and sent a link: #agent=<box>.<public key> ----

const TWO_OF_THREE = 'From then on your paper alone is not enough. If you lose two of the three keys, your savings are lost. Before you remove your agent, put another one in its place, or move the money away.';

/** The link only offers a key. The owner compares its code; the wallet and the other two keys come from this phone. */
async function invited(link: string) {
  const [secret, text] = link.split('.');
  const agent = Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  if (agent.length !== PUBLIC_KEY_BYTES) throw new Error('this link is not complete');
  const mine = record(store, net.id);
  if (!mine) return location.replace(`./index.html#agent=${link}`); // no wallet yet: make one first
  const account = fromHex(mine.address);
  const a = await wallet.read(account);
  if (a.kind === 'other') throw new Error('this wallet has three keys already. To put another agent in, open it below and choose "Replace the agent’s key"');
  if (a.kind !== 'pq') throw new Error('this wallet has no test ETH yet: get some first, then open the link again');
  const words = field('words', 'All 24 words, from your paper', {}, 'textarea');
  const error = errorLine();
  show(h('section', {}, title('Connect your agent'), p('Only go on if you asked your agent for this. Ask your agent for its code, in the chat where you asked it for the wallet. Do not take it from the message with the link. It must be this one, all twelve characters:'), h('p', { id: 'code' }, pairingCode(agent)),
    p('After this your wallet has three keys: this phone, your agent and your paper. Any two must sign, so your agent alone can never pay from this wallet. There is no way back to one key.'),
    p(TWO_OF_THREE),
    rows(['Your wallet', mono(checksum(account))]), p('This phone forgets the words now, so your paper is checked first, all of it. The first four letters of each word are enough.'), words.box, atRisk(),
    button('The codes match, connect', async () => {
      const key = wallet.key(normalizePhrase(words.input.value));
      if (toHex(key.publicKey) !== mine.publicKey) throw new Error('these words do not open this wallet. If your paper is wrong, do not connect: make a new wallet and send your money there first');
      const opened = mine.locked && (await unlock(mine.locked, `${net.id}:${mine.address}`)); // the same passkey will lock the new key
      const box = new Box(secret, BOX);
      await signJob({ ...(await joinJob(account, key, await nextKey(account, opened ? async () => opened.lock : freshLock), agent, box)), next: () => fill(account, agent, box).catch((e: Error) => lastStep(account, `No spending money yet: ${e.message}.`)) });
    }, error, true, 'Connecting…'), again(error, 'The codes differ'), error));
}
const holds = (account: Bytes, keys: Bytes[]) => readVault(rpc, net, account).then((v) => keys.every((k) => v.keys.some((x) => equal(x, k))), () => false);

// ---- the account with three keys ----

/** Reviews an action that this page writes. `keys` are here; if one more is needed, the agent is asked. */
async function act(vault: Vault, action: VaultAction, signers: Pair, keys: Held[], unit?: string, more: Partial<Job> = {}) {
  const { t, baseFee } = await wallet.terms(vault);
  const terms = { ...t, ...vaultFee(vault.address, action, t, signers, baseFee, net) };
  present(vault, buildVault(vault.address, action, terms, signers, net), keys, unit, more);
}

/** Names the account that this phone's owner filled during the set-up, and only while that agent holds the agent's key. Never what a link says. */
function own(vault: Vault, address: Bytes): string | undefined {
  const s = record(store, net.id);
  return s?.address === toHex(vault.address) && s.pocketOf === toHex(vault.keys[1]) && s.pocket === toHex(address) ? 'Your agent’s spending money' : undefined;
}

function present(vault: Vault, tx: FrameTx, keys: Held[], unit?: string, more: Partial<Job> = {}) {
  const { action, terms } = describeVault(tx, net);
  const read = (x: FrameTx) => {
    if (!equal(txHash(x), txHash(tx))) throw new Error('this is not the transaction you looked at');
    checkVault(describeVault(x, net), vault);
  };
  read(tx);
  review({
    heading: TITLES[action.do], tx, terms, keys, read,
    facts: action.do === 'replace-key' ? [['Old key', `${action.slot ? NAMES[action.slot] : 'Your old phone'}, ${pairingCode(vault.keys[action.slot])}, switched off for good`], ['New key', mono(pairingCode(action.newKey))],
      ...(action.slot === 0 ? [['Your agent’s code (ask it)', mono(pairingCode(vault.keys[1]))] as [string, Node]] : [])] : facts({ ...action, key: vault.keys[0] }, unit, own(vault, action.to)),
    from: 'Your savings',
    sure: action.do === 'replace-key' ? 'I started this myself, and I know the old key stops working.' : 'I checked the address and the amount.',
    done: async (r, on) => (action.do === 'send-token' && !Wallet.moved(r, vault.address, { ...action, key: keys[0].publicKey }) ? `Mined${on} ${NOT_MOVED}`
      : action.do === 'replace-key' && !(await holds(vault.address, [action.newKey])) ? `Mined${on} But this node does not show the new key yet. Look again before you give up the old one.` : action.do === 'replace-key' && action.slot === 0 ? `This phone is now your key. The lost phone can do nothing any more. (Done${on})` : `Done${on}`),
    ...more,
  });
}

const amountOf = async (vault: Vault, token: Bytes, amount: bigint) => {
  const t = await wallet.token(token, vault.address);
  return t.decimals === null ? `${amount} base units` : `${formatUnits(amount, t.decimals)} ${t.symbol} at ${t.decimals} decimals`;
};

async function open(account: Bytes): Promise<unknown> {
  const pending = wallet.pending(account);
  if (pending && !pending.is) return follow(account, 'Your last transaction', pending, Promise.resolve(null), async (_, on) => `Done${on}`);
  const vault = await vaultOf(account).catch((e) => { if (e instanceof NoKey) return null; throw e; });
  if (!vault) return recover(account);
  const phone = phoneKey(account)!;
  const error = errorLine();
  const to = field('to', 'To'), amount = field('amount', 'Amount', { inputMode: 'decimal' }), token = field('token', 'Token contract (empty for ETH)'), decimals = field('decimals', 'Decimals of the token (empty for ETH)', { inputMode: 'numeric' });
  const words = field('words', 'Without your agent: your 24 words (else leave empty)', {}, 'textarea');
  const e1 = errorLine(), e2 = errorLine();
  /** The second signature: from the paper if words are given, else from the agent. */
  const second = (): { signers: Pair; keys: Held[] } => {
    if (!words.input.value.trim()) return { signers: [vault.keys[0], vault.keys[1]], keys: [phone] };
    const paper = wallet.key(normalizePhrase(words.input.value));
    if (!equal(paper.publicKey, vault.keys[2])) throw new Error('these words are not the paper key of this account');
    return { signers: [vault.keys[0], vault.keys[2]], keys: [phone, held(paper)] };
  };
  show(h('section', { id: 'account' }, title('Your account'), rows(['Address', mono(checksum(account))], ['Balance', h('span', { id: 'balance' }, eth(vault.balance))],
    ...vault.keys.map((k, i): [string, Node] => [NAMES[i], mono(pairingCode(k))])), p('Any two of these keys must sign.'), wallet.pending(account)?.is === 'unclear' ? p('We cannot tell whether your last transaction arrived. It may have. Look before you pay again: ', explorer('tx', wallet.pending(account)!.hash)) : null, p('Code of this wallet: ', mono(walletCode(account))), explorer('address', checksum(account)),
  h('div', {}, button('Refresh', () => open(account), error, false), again(error)), error),
  h('section', {}, title('Send'), to.box, amount.box, p('Your agent signs too. For a new address or a large sum it waits a day first.'),
    h('details', { id: 'more' }, h('summary', {}, 'More: tokens, or without your agent'), token.box, decimals.box, words.box),
    button('Review', async () => {
      const { signers, keys } = second();
      const target = parseAddress(to.input.value);
      if (!token.input.value.trim()) return act(vault, { do: 'send-eth', to: target, amount: parseUnits(amount.input.value) }, signers, keys);
      const contract = parseAddress(token.input.value);
      const t = await wallet.token(contract, account);
      // The node alone could lie about this, and the amount would be wrong by powers of ten.
      if (decimals.input.value.trim() !== String(t.decimals)) throw new Error(`this node says the token has ${t.decimals ?? 'no stated number of'} decimals. Check this with the maker of the token, and enter the number`);
      const sum = parseUnits(amount.input.value, t.decimals!);
      if (sum > t.balance) throw new Error('you do not hold that many');
      return act(vault, { do: 'send-token', token: contract, to: target, amount: sum }, signers, keys, await amountOf(vault, contract, sum));
    }, e1), e1),
  h('section', {}, title('Another agent'), p('Replaces your agent’s key. This phone and your 24 words sign; type the words above first, under “More”.'),
    button('Replace the agent’s key', () => {
      const { signers, keys } = second();
      if (keys.length < 2) throw new Error('type your 24 words above first, under “More”');
      later(() => pair(account, async (agent, box) => act(await vaultOf(account), { do: 'replace-key', slot: 1, newKey: agent }, signers, keys, undefined, { box, told: true })));
    }, e2, false), e2));
}

/** A phone without a key of the account. */
async function recover(account: Bytes) {
  // From the front page, for this one use. Browsers can bring a closed tab back, so it is taken out at once and is soon too old.
  let paper = kept ? (JSON.parse(sessionStorage.getItem('paper') ?? 'null') as (Locked & { at: number }) | null) : null;
  if (kept) sessionStorage.removeItem('paper');
  if (paper && Math.abs(Date.now() - paper.at) > 300_000) paper = null;
  const words = field('words', 'Your 24 words', {}, 'textarea');
  const typed = h('details', { open: !paper }, h('summary', {}, paper ? 'Your words are still here from the last step. Type others' : 'My 24 words'), words.box);
  const until = record(store, net.id)?.until;
  const day2 = until && until * 1000 < Date.now();
  const error = errorLine();
  show(h('section', {}, title(day2 ? 'Finish: make this phone your key' : 'Use this phone instead of the lost one'), p(day2 ? 'The day is over, so this time your agent signs at once. Your paper signs here, and then the old phone is out for good.' : 'Your paper and your agent put this phone in, and the old one is out for good. Your agent waits a day before it signs, so that nobody can do this behind your back. Then you come back once more, with your paper: this phone does not keep your words.'),
    typed, atRisk(), button('Go on', async () => {
      const opened = !words.input.value.trim() && paper && (await unlock(paper, `${net.id}:${toHex(account)}`));
      paper = null;
      (typed as HTMLDetailsElement).open = true;
      await replaceLost(account, opened ? keyFrom(opened.secret) : wallet.key(normalizePhrase(words.input.value)), opened ? async () => opened.lock : freshLock);
    }, error), again(error), error));
}

/** A new phone, or a browser that forgot its key: the paper and the agent put a new phone key in. */
async function lost(address: string, words: string) {
  const { account, key } = await withWords(address, words);
  await replaceLost(account, key, freshLock);
}
async function replaceLost(account: Bytes, key: Key, lock: () => Promise<Lock | null>) {
  const vault = await vaultOf(account, false);
  if (!equal(key.publicKey, vault.keys[2])) throw new Error('these words are not the paper key of this account');
  const mine = phoneKey(account);
  // A key whose passkey is gone is lost too, even if its place in the browser is not.
  if (mine && equal(mine.publicKey, vault.keys[0]) && (await mine.open().then(() => true, () => false))) return open(account);
  const phone = await nextKey(account, lock);
  await act(vault, { do: 'replace-key', slot: 0, newKey: phone.publicKey }, [vault.keys[2], vault.keys[1]], [held(key), phone], undefined, { phone });
}

// ---- what the agent began ----

async function approve(secret: string) {
  const box = new Box(secret, BOX);
  const m = object(await box.get('draft'));
  if (!m.draft) throw new Error('there is nothing at this link. It is gone after ten minutes: ask your agent for a new one');
  const { tx, action, vault, draft } = await begun(m.draft as Draft);
  present(vault, tx, [phoneKey(tx.sender)!], action.do === 'send-token' ? await amountOf(vault, action.token, action.amount) : undefined, { start: draft, box });
}

/** Reads a transaction that the agent wrote and signed, and that only the phone's signature is missing from. */
async function begun(given: Draft) {
  const tx = draftTx(given, net);
  const { action, signers, terms } = describeVault(tx, net);
  // One careless tap here would give an agent a second key, and with it the account.
  if (action.do === 'replace-key') throw new Error('an agent may not ask for a key change. If you did not expect this, do not trust it');
  if (!phoneKey(tx.sender) && !phoneKey(tx.sender, 'next')) throw new Error('this browser has no key for that account. If you opened the link inside a chat app, open it in your usual browser');
  const vault = await vaultOf(tx.sender);
  await wallet.terms(vault); // the right network, and a clock that agrees with it
  if (!signers.some((k) => equal(k, vault.keys[0]))) throw new Error('this phone has no key for that account');
  let draft = newDraft(tx, net);
  for (const x of given.proofs) draft = addProof(draft, fromHex(x.publicKey), fromHex(x.signature), net, wallet.lean);
  if (draft.proofs.length !== draftKeys(draft, net).length - 1) throw new Error('your agent has not signed this');
  return { tx, action, signers, terms, vault, draft };
}

/** Whoever saw the link first could have connected another wallet to the agent. So the owner tells it whose this is. */
function lastStep(account: Bytes, said: string) {
  show(h('section', {}, title('Last step: tell your agent'), p(said), p('Send your agent this line. It shows your agent that this wallet is yours.'), command(`Done, my wallet code is ${walletCode(account)}`), h('p', {}, h('a', { href: './index.html' }, 'Then go to my wallet'))));
}

/**
 * The end of the set-up: money that the agent may spend alone, in an account of its own. The agent writes the payment and
 * signs it, so nobody else who has the link can put in another address. One tap: the key is opened at the tap.
 */
async function fill(account: Bytes, agent: Bytes, box: Box) {
  const vault = await vaultOf(account);
  if (!equal(vault.keys[1], agent)) throw new Error('this node shows another agent than the one you connected. Your agent can ask you for spending money later');
  const error = errorLine();
  /** Two digits are enough: 0.0014 and not 0.001486. */
  const round = (n: bigint) => { const unit = 10n ** BigInt(Math.max(0, String(n).length - 2)); return (n / unit) * unit; };
  const skip = (e: Error) => lastStep(account, `No spending money yet: ${e.message}. Your agent can ask you for it later.`);
  const choose = async (amount: bigint) => {
    const key = await phoneKey(account)!.open();
    later(() => (async () => {
      const m = await answer(box, 'filldraft', 'Spending money', [p(`Your agent is preparing the payment of ${eth(amount)} to its own account.`)],
        () => box.put('fill', { amount: String(amount) }).catch(() => { throw new Error('it is too late for this step. Your agent can ask you for spending money at any time'); }), () => skip(new Error('you stopped waiting')));
      const waiting = here;
      if (typeof m.refused === 'string') throw new Error('your agent refused. Ask it why');
      const { tx, action, terms, draft } = await begun(m.draft as Draft);
      const most = 2n * vaultFee(account, action, terms, [vault.keys[0], agent], (await rpc.head()).baseFee, net).maxFee;
      if (!equal(tx.sender, account) || action.do !== 'send-eth' || action.amount !== amount || draft.proofs[0].publicKey !== toHex(agent) || terms.tip > TIP || terms.maxFee > most)
        throw new Error('your agent prepared something else than you chose, so nothing was signed');
      if (!waiting()) return; // the owner stopped waiting: nothing gets signed
      document.body.inert = true;
      await signJob({
        heading: 'Spending money', tx, terms, facts: [], sure: '', keys: [held(key)], start: draft, box, reply: 'fillreply',
        read: (x) => { if (!equal(txHash(x), txHash(tx))) throw new Error('this is not what you chose'); },
        done: async () => {
          const s = record(store, net.id);
          if (s?.address === toHex(account)) store.setItem(recordSlot(net.id), JSON.stringify({ ...s, pocket: toHex(action.to), pocketOf: toHex(agent) }));
          return `Your agent got ${eth(amount)} to spend by itself. It cannot touch your savings alone.`;
        },
        next: () => lastStep(account, `Your agent got ${eth(amount)} to spend by itself. It cannot touch your savings alone.`),
      }).finally(() => { document.body.inert = false; });
    })().catch(skip));
  };
  show(h('section', {}, title('How much may your agent spend by itself?'), p(`Connected. You have ${eth(round(vault.balance))}. What you give your agent now, it can spend without asking you. The rest are your savings: there it needs your tap each time.`),
    // The agent waits a day before it signs away more than a fifth of the savings.
    ...[15n, 5n].map((part) => round((vault.balance * part) / 100n)).map((n) => button(eth(n), () => choose(n), error)),
    button('Nothing for now', () => { void box.put('fill', { amount: '0' }).catch(() => {}); lastStep(account, 'Your agent can ask you for spending money later.'); }, error, false), error));
}

// ---- start ----

const accounts = () => (kept ? [...new Set(Object.keys(localStorage).map((k) => k.split(':')).filter(([kind, id]) => (kind === 'phone' || kind === 'next') && id === net.id).map((k) => k[2]))].map((a) => fromHex(a)) : []);
function start() {
  history.replaceState(null, '', location.pathname); // the secret of a link is used once
  const mine = accounts();
  const address = field('address', 'Address', { value: store.getItem('address') ?? '' });
  const words = field('words', 'Its 24 words', {}, 'textarea');
  const e0 = errorLine(), e1 = errorLine();
  show(mine.length ? h('section', {}, title('Accounts on this phone'), ...mine.map((a) => button(`${checksum(a).slice(0, 10)}…${checksum(a).slice(-6)}`, () => open(a), e0, false)), e0) : null,
    h('section', {}, title('Give your agent a key'),
      p('Your account gets three keys: this phone, your agent, and the words on your paper. Any two must sign, so one key alone moves nothing from this account. A thief who can unlock your phone and write to your agent from it has two. The address stays the same.'), p(TWO_OF_THREE),
      h('ul', {}, h('li', {}, 'Your agent needs a machine with a shell and Node 22.18 or newer.'),
        h('li', {}, 'The phone key stays in this browser, behind your face or fingerprint if the phone can do that. If the browser forgets it, your agent and your paper make a new one.'),
        h('li', {}, 'You type your words on this phone, and a web page cannot truly erase them. If this phone is already hacked, this does not repair it.'),
        h('li', {}, 'The three keys are held by a small contract of ours. It is not audited.')),
      address.box, words.box, atRisk(), button('Go on', () => join(address.input.value, words.input.value), e1), button('This phone lost its key', () => lost(address.input.value, words.input.value), e1, false), e1));
}

LeanSphincs.load(wasm as unknown as BufferSource).then(async (lean) => {
  wallet = new Wallet(net, rpc, lean, store);
  document.getElementById('footer')!.replaceChildren(connection(), h('p', {}, h('a', { href: './index.html' }, 'Back to my wallet')));
  const secret = location.hash.slice(1);
  const begin = () => {
    start();
    if (secret) later(() => (secret.startsWith('agent=') ? invited(secret.slice(6)) : secret.startsWith('open=') ? open(parseAddress(secret.slice(5))) : secret.startsWith('lost=') ? recover(parseAddress(secret.slice(5))) : approve(secret)));
  };
  // Asked before the link is used, and only of a phone that has no key here yet.
  if (onPhone && !accounts().length && !(await canLock())) show(h('section', {}, ...elsewhere(location.href, 'Then the key of this phone lies in this browser without protection.', begin)));
  else begin();
  // A second link in the same tab changes only the part behind the #.
  addEventListener('hashchange', () => { if (location.hash) location.reload(); });
}).catch((e: Error) => show(h('p', { className: 'error' }, `This page could not start: ${e.message}`)));
