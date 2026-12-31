/**
 * What sits between the page and the account code: the rules that need memory. No secret is ever stored. Two public
 * facts are: how often each key has signed, and which transaction is still under way.
 */
import { equal, formatUnits, leftPad32, toBig, toHex, concat, keccak, type Bytes } from './bytes.ts';
import * as A from './account.ts';
import { sigHash40, txHash, type FrameTx } from './frametx.ts';
import { pqSeed } from './keys.ts';
import type { LeanSphincs } from './leansphincs.ts';
import type { Profile } from './network.ts';
import type { Receipt, Rpc } from './rpc.ts';

export interface Store {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * The scheme allows 130,687 signing requests per key. This wallet stops at 100,000 by its own count or by the account's
 * nonce, whichever is higher. The nonce covers what other devices sent with the key; the remaining 30,687 cover what
 * they signed but never got mined, more than one person can click.
 */
export const SIGNATURE_BUDGET = 100_000;
/** The nonce also counts what the old key sent, so an account that starts too high would run out early. */
export const MAX_UPGRADE_NONCE = 50_000n;

export type Key = { seed: Bytes; publicKey: Bytes };
export type Plan = A.Described & { sender: Bytes; tx: FrameTx; worst: bigint };
/** `is` is set once it ended and may matter for the next one; until then it is under way. */
export type Pending = { hash: string; nonce: string; expiry: number; is?: 'failed' | 'expired' | 'unclear' | 'refused' };
export type Outcome =
  | { is: 'waiting' }
  | { is: 'done'; receipt: Receipt }
  | { is: 'failed'; receipt: Receipt }
  /** It expired and its nonce is still free: it was not mined and never can be. */
  | { is: 'expired' }
  /** It expired without a receipt, yet its nonce is used. Something was mined: maybe this, maybe from another device. */
  | { is: 'unclear' };

const TRANSFER_EVENT = keccak(new TextEncoder().encode('Transfer(address,address,uint256)'));

/** Six digits are enough to read, rounded down. */
const round = (n: bigint) => formatUnits(n - (n % 10n ** 12n));

export class Wallet {
  net: Profile;
  rpc: Rpc;
  lean: LeanSphincs;
  store: Store;
  constructor(net: Profile, rpc: Rpc, lean: LeanSphincs, store: Store) {
    this.net = net;
    this.rpc = rpc;
    this.lean = lean;
    this.store = store;
  }

  key(phrase: string): Key {
    const seed = pqSeed(phrase);
    return { seed, publicKey: this.lean.publicKey(seed) };
  }

  /** Proves that written-down words really control the key: derive it again from them, sign a test message, verify. */
  proveBackup(phrase: string, expected: Bytes): Key {
    const key = this.key(phrase);
    if (!equal(key.publicKey, expected)) throw new Error('these words give another key');
    this.count(key.publicKey, 0n);
    this.lean.sign(key.seed, crypto.getRandomValues(new Uint8Array(40)), key.publicKey);
    return key;
  }

  /** Counts one signing request before it is made. A crash can only make the count too high. `last`: a key change. */
  count(publicKey: Bytes, nonce: bigint, last = false): void {
    const name = `signatures:${toHex(publicKey)}`;
    const stored = this.store.getItem(name) ?? '0';
    const own = /^\d{1,9}$/.test(stored) ? Number(stored) : SIGNATURE_BUDGET;
    if (Math.max(own, Number(nonce)) >= (last ? SIGNATURE_BUDGET + 20_000 : SIGNATURE_BUDGET)) throw new Error('this key has signed as often as it safely can: change the key');
    this.store.setItem(name, String(own + 1)); // not the nonce: a node could lie about it
  }

  read = (address: Bytes) => A.readAccount(this.rpc, this.net, address);

  /** The nonce, expiry and base fee for a new transaction, once the network and the clock are the right ones. */
  async terms(account: { nonce: bigint }): Promise<{ t: Pick<A.Terms, 'nonce' | 'expiry'>; baseFee: bigint }> {
    const [chainId, head] = await Promise.all([this.rpc.chainId(), this.rpc.head()]);
    if (chainId !== this.net.chainId) throw new Error(`this node is on another network (${chainId})`);
    const now = Math.floor(Date.now() / 1000);
    if (Math.abs(head.time - now) > 120) throw new Error('your clock and the network differ by more than two minutes: check the time on your device');
    return { t: { nonce: account.nonce, expiry: BigInt(now + A.LIFETIME) }, baseFee: head.baseFee };
  }

  /** Fetches what the action needs and lays out the exact transaction, unsigned, for the user to look at. */
  async plan(account: A.Account, action: A.Action): Promise<Plan> {
    this.free(account.address, account.nonce);
    const right = action.do === 'upgrade' ? account.kind === 'unused' || account.kind === 'ecdsa' : account.kind === 'pq' && equal(account.key!, action.key);
    if (!right) throw new Error(action.do === 'upgrade' ? 'only an ordinary account can be upgraded' : 'these words do not control this account');
    if (action.do === 'upgrade' && account.nonce > MAX_UPGRADE_NONCE) throw new Error('this account has sent too many transactions for this wallet to count its signatures safely');
    const { t, baseFee } = await this.terms(account);
    const tx = A.build(account.address, action, { ...t, ...A.maxFeeFor(account.address, action, t, baseFee, this.net) }, this.net);
    const plan = { ...A.describe(tx, this.net), sender: account.address, tx, worst: tx.maxFee + ('amount' in action && action.do === 'send-eth' ? action.amount : 0n) };
    if (account.balance < plan.worst) throw new Error(`this needs up to ${round(plan.worst)} ETH with the fee, and you have ${round(account.balance)} ETH`);
    return plan;
  }

  /**
   * Signs and sends exactly the plan the user saw. The transaction is remembered before a node hears of it. `refusal` is
   * what a node said against it; it may have passed the transaction on all the same, so it is followed like any other.
   */
  async confirm(plan: Plan, secrets: A.Secrets): Promise<Pending & { refusal?: string }> {
    await this.fresh(plan.sender, plan.terms.nonce);
    this.free(plan.sender, plan.terms.nonce); // nothing may wait between this and remember()
    if (Number(plan.terms.expiry) - Date.now() / 1000 < 60) throw new Error('this took too long and has expired: start again');
    const before = this.pending(plan.sender);
    const pending = this.remember(plan.tx, plan.terms); // its hash does not depend on the signatures
    let signed: FrameTx;
    try {
      for (const k of secrets.pq) {
        const current = 'key' in plan.action && equal(k.publicKey, plan.action.key);
        this.count(k.publicKey, current ? plan.terms.nonce : 0n, current && plan.action.do === 'change-key');
      }
      signed = A.sign(plan.tx, secrets, this.net, this.lean);
      if (!equal(sigHash40(signed), sigHash40(plan.tx))) throw new Error('signing changed the transaction');
    } catch (e) {
      this.forget(plan.sender, pending, before);
      throw e;
    }
    return A.send(this.rpc, signed).then(() => pending, (e: Error) => ({ ...pending, refusal: e.message }));
  }

  /**
   * One transaction at a time, so that nothing is paid twice and no forgotten key change comes true. While one could
   * still be mined there is no next one. If it expired, the next one must use the same nonce: should it have been mined
   * after all, unseen by a node that lags or lies, the next one is then void.
   */
  free(address: Bytes, nonce: bigint): void {
    const p = this.pending(address);
    if (!p) return;
    const wait = p.expiry + 60 - Date.now() / 1000;
    if (!p.is || (p.is === 'failed' && wait > 0))
      throw new Error(`your last transaction ${p.is ? 'failed, says the node. To be safe, wait' : 'is still under way: wait up to'} ${Math.max(1, Math.ceil(wait / 60))} min`);
    // Signed here, but the other side said no. It could still send it, so only one that excludes it may follow.
    if (p.is === 'refused' && wait > 0) {
      if (nonce === BigInt(p.nonce)) return;
      throw new Error(`your last transaction may have been sent after all: wait ${Math.ceil(wait / 60)} min and look again`);
    }
    // A lower nonce is harmless: then the first one was made with a false nonce, and could never be mined.
    if ((p.is === 'expired' || p.is === 'refused') && nonce > BigInt(p.nonce)) {
      this.store.removeItem(this.slot(address));
      throw new Error('your last transaction may have been mined after all: look at the explorer before you repeat it');
    }
  }

  /** Asked just before signing: another tab or device may have been faster, and without a network nothing gets signed. */
  async fresh(address: Bytes, nonce: bigint): Promise<void> {
    if ((await this.read(address)).nonce !== nonce) throw new Error('this account has sent something else since you looked, so nothing was signed: go back and start again');
  }

  /** Must come before anybody else gets to see a signature. */
  remember(tx: FrameTx, t: A.Terms): Pending {
    const pending = { hash: toHex(txHash(tx)), nonce: String(t.nonce), expiry: Number(t.expiry) };
    this.store.setItem(this.slot(tx.sender), JSON.stringify(pending));
    return pending;
  }

  /** Only for one that nobody has seen a signature of, or whose end the owner has read. */
  forget(address: Bytes, p: Pending, before: Pending | null = null): void {
    if (this.pending(address)?.hash !== p.hash) return;
    if (before) this.store.setItem(this.slot(address), JSON.stringify(before));
    else this.store.removeItem(this.slot(address));
  }

  slot = (address: Bytes) => `pending:${this.net.id}:${toHex(address)}`;

  pending(address: Bytes): Pending | null {
    return JSON.parse(this.store.getItem(this.slot(address)) ?? 'null') as Pending | null;
  }

  /** Where the transaction under way stands. */
  async follow(address: Bytes, p: Pending): Promise<Outcome> {
    const receipt = await this.rpc.receipt(p.hash);
    let outcome: Outcome = { is: 'waiting' };
    if (receipt) outcome = { is: receipt.ok ? 'done' : 'failed', receipt };
    // The network's own clock decides about expiry, and it must be a minute past.
    else if ((await this.rpc.head()).time > p.expiry + 60 && Date.now() / 1000 > p.expiry + 60)
      outcome = { is: (await this.read(address)).nonce > BigInt(p.nonce) ? 'unclear' : 'expired' };
    // One node that is behind must not make a payment look lost: ask a few more, since the relay reaches several.
    for (let i = 0; outcome.is === 'unclear' && i < 4; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      const late = await this.rpc.receipt(p.hash);
      if (late) outcome = { is: late.ok ? 'done' : 'failed', receipt: late };
    }
    // Another tab may have moved on to the next transaction: only touch the record of this one.
    if (outcome.is === 'waiting' || this.pending(address)?.hash !== p.hash) return outcome;
    if (outcome.is !== 'done') this.store.setItem(this.slot(address), JSON.stringify({ ...p, is: outcome.is }));
    else this.store.removeItem(this.slot(address));
    return outcome;
  }

  // ---- tokens ----

  /** Balance, and what the token says about itself. All of it is the token's and the node's word. */
  async token(token: Bytes, owner: Bytes): Promise<{ balance: bigint; decimals: number | null; symbol: string }> {
    const block = await this.rpc.height();
    const ask = (selector: number[], ...args: Bytes[]) => this.rpc.view(token, concat(Uint8Array.from(selector), ...args), block);
    const balance = await ask([0x70, 0xa0, 0x82, 0x31], leftPad32(owner));
    if (balance.length !== 32) throw new Error('there is no token at this address');
    const decimals = await ask([0x31, 0x3c, 0xe5, 0x67]).then((d) => (d.length === 32 && toBig(d) <= 36n ? Number(toBig(d)) : null), () => null);
    const symbol = await ask([0x95, 0xd8, 0x9b, 0x41]).then((s) => new TextDecoder().decode(s.slice(64)).replace(/[^\x21-\x7e]/g, '').slice(0, 12), () => '');
    return { balance: toBig(balance), decimals, symbol };
  }

  /** A token may accept a call and move nothing. It moved exactly this if it logged exactly this. */
  static moved(receipt: Receipt, sender: Bytes, a: A.Action): boolean {
    return a.do === 'send-token' && receipt.logs.some((l) => equal(l.address, a.token) && l.topics.length === 3 && equal(l.topics[0], TRANSFER_EVENT)
      && equal(l.topics[1], leftPad32(sender)) && equal(l.topics[2], leftPad32(a.to)) && toBig(l.data) === a.amount);
  }
}
