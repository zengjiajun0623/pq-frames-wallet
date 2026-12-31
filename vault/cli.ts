/**
 * The vault from a terminal. Test network only, unaudited.
 *   new-key <key file>                                   makes 24 words, writes them to the file (mode 600), prints the public key
 *   add-keys <account> <phone> <agent>                   drafts the step from one key to three: the account's key becomes paper
 *   show <vault>                                         balance, nonce, keys
 *   pay <vault> <to> <eth> <signers>                     writes a draft to stdout. Signers: two of phone, agent, paper: phone,agent
 *   pay-token <vault> <token> <to> <units> <signers>     units: the token's smallest unit, a whole number
 *   replace <vault> <phone|agent|paper> <new public key> <signers>
 *   read <draft file>                                    says what a draft does and who has signed
 *   sign <draft file> <key file> [--yes] [--new <public key>]...     shows it, asks, writes the signed draft to stdout.
 *        A transaction that brings in keys is signed only if you name each one that is not in the key file with --new, as
 *        the device that holds it shows it. Otherwise whoever carries the draft could put in a key of their own.
 *        The devices sign one after the other, each the file it got from the one before.
 *   send <draft file>                                    sends a complete draft and waits for its receipt
 * NETWORK=local or hegota-devnet-1 (default). RPC_URL overrides the node.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { LIFETIME, readAccount, send } from '../src/account.ts';
import { checksum, equal, formatUnits, fromHex, parseAddress, parseUnits, toHex, type Bytes } from '../src/bytes.ts';
import { draftHash, draftKeys, draftTx, finish, newDraft, signDraft, type Draft } from '../src/draft.ts';
import type { FrameTx } from '../src/frametx.ts';
import { newPhrase, pqSeed } from '../src/keys.ts';
import { LeanSphincs, PUBLIC_KEY_BYTES } from '../src/leansphincs.ts';
import { NETWORKS } from '../src/network.ts';
import { Rpc } from '../src/rpc.ts';
import { SIGNATURE_BUDGET, Wallet } from '../src/wallet.ts';
import { buildVault, checkVault, describeVault, readVault, vaultFee, addKeysFee, buildAddKeys, describeAddKeys, type Pair, type Slot, type VaultAction } from './vault.ts';

const net = NETWORKS[process.env.NETWORK ?? 'hegota-devnet-1'];
if (!net) {
  console.error(`NETWORK must be one of: ${Object.keys(NETWORKS).join(', ')}`);
  process.exit(1);
}
const rpc = new Rpc(process.env.RPC_URL ?? (net.id === 'local' ? net.rpc : 'https://rpc.hegota-devnet-1.ethpandaops.io'));
const lean = await LeanSphincs.load(readFileSync(new URL('../src/leansphincs.wasm', import.meta.url)));
const NAMES = ['phone', 'agent', 'paper'];
const text = (file: string) => readFileSync(file, 'utf8').trim();
const json = (x: unknown) => console.log(JSON.stringify(x, null, 1));
const publicKey = (hex: string) => fromHex(hex, PUBLIC_KEY_BYTES);
const slot = (name: string): Slot => {
  const i = NAMES.indexOf(name);
  if (i < 0) throw new Error(`which key? phone, agent or paper, not ${name}`);
  return i as Slot;
};

async function chain(): Promise<{ time: number; baseFee: bigint }> {
  if ((await rpc.chainId()) !== net.chainId) throw new Error('this node is on another network');
  return rpc.head();
}
async function draft(vault: string, a: VaultAction, signers: string): Promise<void> {
  const { baseFee } = await chain();
  const v = await readVault(rpc, net, parseAddress(vault));
  const pair = signers.split(',').map((n) => v.keys[slot(n)]) as Pair;
  const t = { nonce: v.nonce, expiry: BigInt(Math.floor(Date.now() / 1000) + LIFETIME) };
  const tx = buildVault(v.address, a, { ...t, ...vaultFee(v.address, a, t, pair, baseFee, net) }, pair, net);
  await explain(tx);
  json(newDraft(tx, net));
}
/** What a transaction does, in words, checked against the vault as it stands. Throws if it is not a vault's. */
async function explain(tx: FrameTx): Promise<string> {
  await chain();
  if (tx.frames.length === 10) {
    const { keys: k, terms } = describeAddKeys(tx, net);
    const a = await readAccount(rpc, net, tx.sender);
    if (a.kind !== 'pq' || !equal(a.key!, k.current) || a.nonce !== terms.nonce) throw new Error('this does not fit the account as it stands');
    if (a.balance < terms.maxFee) throw new Error(`the fee can be up to ${formatUnits(terms.maxFee)} ETH and the account holds ${formatUnits(a.balance)}`);
    return [`account  ${checksum(tx.sender)} on ${net.name}`, 'does     give this account three keys, of which any two sign. This cannot be undone.',
      `phone    ${toHex(k.phone)}`, `agent    ${toHex(k.agent)}`, `paper    ${toHex(k.current)}  (the key of today)`,
      `fee      at most ${formatUnits(terms.maxFee)} ETH`, `until    ${new Date(Number(terms.expiry) * 1000).toISOString()}`].join('\n');
  }
  const d = describeVault(tx, net);
  const v = await readVault(rpc, net, tx.sender);
  checkVault(d, v);
  const a = d.action;
  if (a.do === 'send-token') {
    const { balance } = await new Wallet(net, rpc, lean, { getItem: () => null, setItem: () => {}, removeItem: () => {} }).token(a.token, tx.sender);
    if (balance < a.amount) throw new Error(`the account holds ${balance} units of this token`);
  }
  const what = a.do === 'send-eth' ? `pay ${formatUnits(a.amount)} ETH to ${checksum(a.to)}`
    : a.do === 'send-token' ? `pay ${a.amount} units of token ${checksum(a.token)} to ${checksum(a.to)}`
    : `replace the ${NAMES[a.slot]} key by ${toHex(a.newKey)}`;
  return [`vault    ${checksum(tx.sender)} on ${net.name}, holds ${formatUnits(v.balance)} ETH`, `does     ${what}`,
    `fee      at most ${formatUnits(d.terms.maxFee)} ETH`, `until    ${new Date(Number(d.terms.expiry) * 1000).toISOString()}`,
    `signers  ${d.signers.map((s) => NAMES[v.keys.findIndex((k) => equal(k, s))]).join(' + ')}${a.do === 'replace-key' ? ' + the new key' : ''}`].join('\n');
}
async function mined(hash: string) {
  for (let i = 0; i < 90; i++, await new Promise((r) => setTimeout(r, 2000))) {
    const r = await rpc.receipt(hash).catch(() => null);
    if (r) return r;
  }
  throw new Error(`${hash} is not mined after three minutes. It may still be, until it expires. Do not pay again before that`);
}
/** Counts a signature before it is made: a key may only make a limited number. Some are kept for changes of keys. */
function count(file: string, tx: FrameTx) {
  const used = existsSync(`${file}.count`) ? Number(text(`${file}.count`)) + 1 : 1;
  if (!(used <= SIGNATURE_BUDGET + (tx.frames.at(-1)!.target === null ? 20_000 : 0))) throw new Error('this key has signed as often as it safely can: replace it');
  writeFileSync(`${file}.count`, String(used));
}
/**
 * The accounts that this key helped to give three keys, next to the key file. That step cannot be undone, so for these
 * accounts the contract itself asks for two keys, whatever a node says.
 */
const known = (file: string): string[] => (existsSync(`${file}.accounts`) ? text(`${file}.accounts`).split('\n') : []);
function remember(file: string, account: string) {
  if (!known(file).includes(account)) writeFileSync(`${file}.accounts`, [...known(file), account].join('\n') + '\n', { mode: 0o600 });
}
/** The keys a transaction brings in must be the ones the user read on the other devices. */
function checkNew(tx: FrameTx, own: Bytes, named: Bytes[]) {
  const last = tx.frames.at(-1)!;
  if (last.target !== null) return;
  const k = tx.frames.length === 10 ? describeAddKeys(tx, net).keys : null;
  const incoming = k ? [k.current, k.phone, k.agent] : [last.data.slice(1)];
  for (const key of incoming)
    if (!equal(key, own) && !(k && equal(key, k.current)) && !named.some((n) => equal(n, key)))
      throw new Error(`not signed: this brings in the key ${toHex(key)}, which you did not name. Look at the key on the device that made it. If it is another one, somebody changed the draft`);
}
function parse(file: string): Draft {
  try {
    return JSON.parse(text(file));
  } catch {
    throw new Error(`${file} is not a draft`); // never the parser's own message: it quotes the file, which may hold words
  }
}
const isSigned = (d: Draft, k: Bytes) => d.proofs.some((p) => p.publicKey.toLowerCase() === toHex(k));
const isValid = (d: Draft, k: Bytes) => d.proofs.some((p) => p.publicKey.toLowerCase() === toHex(k) && lean.verify(k, draftHash(d, net), fromHex(p.signature)));

const commands: Record<string, (...a: string[]) => Promise<void> | void> = {
  'new-key': (file) => {
    const phrase = newPhrase();
    writeFileSync(file, phrase + '\n', { mode: 0o600, flag: 'wx' });
    json({ publicKey: toHex(lean.publicKey(pqSeed(phrase))) });
  },
  'add-keys': async (account, phone, agent) => {
    const { baseFee } = await chain();
    const a = await readAccount(rpc, net, parseAddress(account));
    if (a.kind !== 'pq') throw new Error('this is not an account with one post-quantum key');
    const keys = { current: a.key!, phone: publicKey(phone), agent: publicKey(agent), salt: crypto.getRandomValues(new Uint8Array(32)) };
    const t = { nonce: a.nonce, expiry: BigInt(Math.floor(Date.now() / 1000) + LIFETIME) };
    const tx = buildAddKeys(a.address, keys, { ...t, ...addKeysFee(a.address, keys, t, baseFee, net) }, net);
    await explain(tx);
    json(newDraft(tx, net));
  },
  show: async (vault) => {
    await chain();
    const v = await readVault(rpc, net, parseAddress(vault));
    json({ vault: checksum(v.address), eth: formatUnits(v.balance), nonce: String(v.nonce), keys: Object.fromEntries(v.keys.map((k, i) => [NAMES[i], toHex(k)])) });
  },
  pay: (vault, to, eth, signers) => draft(vault, { do: 'send-eth', to: parseAddress(to), amount: parseUnits(eth) }, signers),
  'pay-token': (vault, token, to, units, signers) => draft(vault, { do: 'send-token', token: parseAddress(token), to: parseAddress(to), amount: parseUnits(units, 0) }, signers),
  replace: (vault, name, key, signers) => draft(vault, { do: 'replace-key', slot: slot(name), newKey: publicKey(key) }, signers),
  read: async (file) => {
    const d = parse(file);
    console.log(await explain(draftTx(d, net)));
    for (const k of draftKeys(d, net)) console.log(`${isValid(d, k) ? 'signed ' : isSigned(d, k) ? 'INVALID' : 'missing'}  ${toHex(k)}`);
  },
  sign: async (file, keyFile, ...options) => {
    const named: Bytes[] = [];
    let yes = false;
    for (let i = 0; i < options.length; i++) {
      if (options[i] === '--yes') yes = true;
      else if (options[i] === '--new' && options[i + 1]) named.push(publicKey(options[++i]));
      else throw new Error(`unknown option ${options[i]}`);
    }
    const d = parse(file);
    const seed = pqSeed(text(keyFile));
    const key = { seed, publicKey: lean.publicKey(seed) };
    const tx = draftTx(d, net);
    console.error(await explain(tx));
    const asked = draftKeys(d, net);
    if (!asked.some((k) => equal(k, key.publicKey))) throw new Error('this transaction does not ask for that key');
    if (asked.some((k) => isSigned(d, k) && !isValid(d, k))) throw new Error('not signed: a signature in this draft is wrong. The draft was changed after it was signed');
    checkNew(tx, key.publicKey, named);
    const account = checksum(tx.sender);
    const join = tx.frames.length === 10;
    if (!join && !known(keyFile).includes(account)) console.error('note     this key did not take part when the account got its three keys. That it has three is only the word of the node');
    if (!yes) {
      const ask = createInterface({ input: process.stdin, output: process.stderr });
      const answer = await Promise.race([ask.question('sign this? type yes: '), new Promise<string>((r) => ask.once('close', () => r('')))]);
      ask.close();
      if (answer !== 'yes') throw new Error('not signed');
    }
    count(keyFile, tx);
    if (join) remember(keyFile, account);
    json(signDraft(d, key, (t) => void (join ? describeAddKeys(t, net) : describeVault(t, net)), net, lean));
  },
  send: async (file) => {
    const tx = finish(parse(file), net, lean);
    console.error(await explain(tx));
    const r = await mined(await send(rpc, tx));
    const a = tx.frames.length === 10 ? null : describeVault(tx, net).action;
    // A token can accept the call and move nothing.
    const ok = r.ok && (a?.do !== 'send-token' || Wallet.moved(r, tx.sender, { ...a, key: tx.sender }));
    json({ hash: r.hash, block: r.block, ok });
    if (!ok) throw new Error('it was mined, but it did not do what it should');
  },
};

const NEEDS: Record<string, number> = { 'new-key': 1, 'add-keys': 3, show: 1, pay: 4, 'pay-token': 5, replace: 4, read: 1, sign: 2, send: 1 };
const [name, ...args] = process.argv.slice(2);
try {
  if (!name || !Object.hasOwn(commands, name)) throw new Error(readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0].slice(4));
  if (args.length < NEEDS[name]) throw new Error(`${name} needs ${NEEDS[name]} arguments. Without a command this lists them all`);
  await commands[name](...args);
} catch (e) {
  // The text may come from a node: no control characters reach the terminal.
  console.error((e as Error).message.replace(/[^\n\x20-\x7e\u2026]/g, '?'));
  process.exitCode = 1;
}
