/**
 * What the welcome service decides, apart from Cloudflare. For a public key it creates the account born from that key and
 * gives it a little test ETH, in one transaction: the factory passes the money on. The key fixes the address, so the
 * service cannot create anything else for it, and it has no power over any account but its own.
 */
import { TIP } from '../src/account.ts';
import { birthAddress, birthData, FACTORY } from '../src/birth.ts';
import { checksum, fromHex, keccak, toHex, type Bytes } from '../src/bytes.ts';
import { ecdsaAddress } from '../src/keys.ts';
import type { Profile } from '../src/network.ts';
import { Rpc, RpcError } from '../src/rpc.ts';
import { signLegacy } from '../scripts/lib/legacy.ts';

/** For the owner's account and for the agent's small one. The README says what these pay for. */
export const GIFT = { main: 1_000_000_000_000_000n, pocket: 500_000_000_000_000n };
/** New accounts in a day. One set-up needs two, so this is three set-ups from one address and a hundred from everywhere. */
export type Limits = { place: number; day: number; minute: number; share: number };
/** `minute`: requests from one place. `share`: how many of them may be at work at once for one network, so that nobody alone fills the queue. */
export const PUBLIC: Limits = { place: 6, day: 200, minute: 5, share: 2 };
export const TESTS: Limits = { place: 200, day: 200, minute: 60, share: 10 };
const GAS = 700_000n; // a creation uses 474,174, or 290,574 if the address already held money
const STALE = 180_000; // ms after which a transaction that no block took is signed again, with a higher fee
const KEEP = 120_000; // ms for which a mined one is remembered, for nodes that lag and blocks that are taken back
const TRIES = 4; // the fee stops growing here, but the transaction is kept and sent again until it is mined
const PATIENCE = 20_000; // ms for one request: a slow node must not hold up everybody
const QUEUE = 10; // requests in the queue, with the one at work. The page waits half a minute, so a longer queue helps nobody.

/** The part of a Durable Object's storage that is used here. */
export type Store = {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<unknown>;
  list<T>(o: { prefix: string }): Promise<Map<string, T>>;
};
/** A transaction on its way. `mined`: since when the chain's nonce is past it. */
type Pending = { id: string; address: string; to: string; value: string; data: string; nonce: number; tries: number; at: number; raw: string; hash: string; mined?: number };
/** Every hash this account's gift ever had: an older version can be the one that is mined. */
type Gift = { hashes: string[]; id: string; at: number };
export type Answer = { status: number; body: { address?: string; hash?: string; already?: true; error?: string } };
const sorry = (status: number, error: string): Answer => ({ status, body: { error } });
export const BUSY = 'The test network is not answering right now. Please try again in a minute.';
const CROWD = 'Too many people are asking right now. Please try again in a minute.';
export const TOO_MANY = 'Too many requests. Please wait a minute.';

const fees = (baseFee: bigint, tries: number) => {
  const tip = TIP << BigInt(tries); // a node takes a replacement only for a higher fee
  return { tip, maxFee: (4n * baseFee + 20n * TIP) << BigInt(tries) };
};

/** Answers that mean a node did not take the transaction. After any other error it may be on its way. */
const REFUSED = /insufficient|underpriced|too low|invalid|unknown transaction type|not supported/i;

/**
 * Each request gets its own, so that what is left of an old one ends with its time and is never kept going by the next.
 * Only the pace is shared: how long to wait after a refusal is learnt by all of them.
 */
export class HurriedRpc extends Rpc {
  until = Date.now() + PATIENCE;
  fresh = () => Object.assign(new HurriedRpc(this.url), { pace: this.pace });
  override async call<T = any>(method: string, params: unknown[] = [], tries = 1): Promise<T> {
    const left = Math.min(this.until - Date.now(), 6_000);
    if (left <= 0) throw new RpcError('out of time');
    let timer: ReturnType<typeof setTimeout>;
    const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new RpcError(`too slow: ${method}`)), left); });
    return Promise.race([super.call<T>(method, params, Math.min(tries, 1)), late]).finally(() => clearTimeout(timer));
  }
}

export class Till {
  store: Store;
  rpc: HurriedRpc;
  net: Profile;
  limits: Limits;
  #key: Bytes;
  #queue: Promise<unknown> = Promise.resolve();
  #waiting = 0;
  #looking = 0;
  /** When each place asked in the last minute, the one that asked last at the end. In memory only. */
  #asked = new Map<string, number[]>();
  #atWork = new Map<string, number>();
  /** Asks to be woken for `settle`. Runs before anything is sent, so that a crash in the middle is picked up again. */
  #wake: () => Promise<void>;
  constructor(store: Store, rpc: HurriedRpc, net: Profile, key: Bytes, limits = PUBLIC, wake = async () => {}) {
    [this.store, this.rpc, this.net, this.#key, this.limits, this.#wake] = [store, rpc, net, key, limits, wake];
  }
  /** One at a time: two transactions must never take the same nonce. */
  #alone<T>(job: () => Promise<T>): Promise<T> {
    const fresh = () => {
      this.rpc = this.rpc.fresh(); // new time, and one wrong block number from a node must not outlive the request
      return job();
    };
    const run = this.#queue.then(fresh, fresh);
    this.#queue = run.catch(() => {});
    return run;
  }

  async welcome(publicKey: Bytes, place: string, size: keyof typeof GIFT = 'main'): Promise<Answer> {
    const network = place.split(':').slice(0, 3).join(':'); // an IPv4 address, or for IPv6 the /48, which one customer can have whole
    const mine = this.#atWork.get(network) ?? 0;
    if (mine >= this.limits.share) return sorry(503, CROWD); // before the count: this one costs none of the five
    if (this.#tooOften(place)) return sorry(429, TOO_MANY);
    this.#atWork.set(network, mine + 1);
    try {
      const no = await this.#refused(publicKey, place, GIFT[size]);
      if (no) return no;
      if (this.#waiting >= QUEUE) return sorry(503, CROWD);
      this.#waiting++;
      return await this.#alone(async () => {
        await this.#wake();
        return this.#welcome(publicKey, place, GIFT[size]);
      }).finally(() => { this.#waiting--; });
    } catch {
      return sorry(503, BUSY);
    } finally {
      const left = this.#atWork.get(network)! - 1;
      if (left) this.#atWork.set(network, left);
      else this.#atWork.delete(network);
    }
  }

  /** The exact count. Cloudflare's own limit in front of it is loose: each of its servers seems to count for itself. */
  #tooOften(place: string): boolean {
    const now = Date.now(), old = now - 60_000;
    for (const [k, times] of this.#asked) {
      if (times.at(-1)! > old) break;
      this.#asked.delete(k);
    }
    const times = (this.#asked.get(place) ?? []).filter((t) => t > old);
    if (times.length >= this.limits.minute) return true;
    this.#asked.delete(place);
    this.#asked.set(place, [...times, now]);
    return false;
  }

  /** Before the queue, so that those whom the day's limits refuse hold up nobody. It only reads. The queue checks again. */
  async #refused(publicKey: Bytes, place: string, amount: bigint): Promise<Answer | undefined> {
    const account = birthAddress(publicKey, this.net);
    const counters = this.#counters(place);
    const counts = await this.#read(counters);
    const full = counters.find(([, max], i) => counts[i] >= max);
    if (!full || await this.#gift(checksum(account))) return;
    if (this.#looking >= QUEUE) return sorry(503, CROWD);
    this.#looking++;
    try {
      const rpc = this.rpc.fresh();
      if (await rpc.balance(account, await rpc.height()) < amount / 2n) return sorry(429, full[2]);
    } finally {
      this.#looking--;
    }
  }

  async #welcome(publicKey: Bytes, place: string, amount: bigint): Promise<Answer> {
    const account = birthAddress(publicKey, this.net);
    const address = checksum(account);
    const me = ecdsaAddress(this.#key);
    const known = await this.#settle();
    const waiting = known.filter((p) => !p.mined);
    const record = `gift:${address}`;
    const gift = await this.#gift(address);
    if (gift && waiting.some((p) => p.id === gift.id)) return { status: 200, body: { address, hash: gift.hashes.at(-1) } };
    const counters = this.#counters(place);
    const counts = await this.#read(counters);
    const full = counters.find(([, max], i) => counts[i] >= max);

    const block = await this.rpc.height();
    const balance = await this.rpc.balance(account, block);
    // An account that somebody else has paid costs us only the gas: no limit, and no gift. The others are refused before more is asked.
    const value = balance >= amount / 2n ? 0n : amount;
    if (full && value && !gift) return sorry(429, full[2]);
    const [code, mine] = await Promise.all([this.rpc.code(account, block), this.rpc.balance(me, block)]);
    const exists = code.length > 0;
    // Somebody else may have created the account first, with next to nothing in it. Then the money still goes there, once.
    if (exists) {
      if (!value) return { status: 200, body: { address, already: true } };
      const receipts = gift ? await Promise.all(gift.hashes.map((h) => this.rpc.receipt(h))) : [];
      if (receipts.some((r) => r?.ok)) return { status: 200, body: { address, already: true } };
      // No trace of any of them, and not long ago: the node may be behind. Paying now could be paying twice.
      if (gift && !receipts.some((r) => r) && Date.now() - gift.at < 5 * STALE) return sorry(503, BUSY);
    }
    if (full && value) return sorry(429, full[2]);

    const { baseFee } = await this.rpc.head();
    const owed = [{ value, tries: 0 }, ...waiting].reduce((n, p) => n + BigInt(p.value) + GAS * fees(baseFee, p.tries).maxFee, 0n);
    if (mine < owed) return sorry(503, 'The test ETH has run out for now. We will refill it. Please try again later.');
    const nonce = Math.max(Number(await this.rpc.nonce(me, block)), ...known.map((p) => p.nonce + 1));
    const p = this.#sign({
      id: crypto.randomUUID(), address, value: String(value), nonce, tries: 0,
      ...(exists ? { to: toHex(account), data: '0x' } : { to: toHex(FACTORY), data: toHex(birthData(publicKey, this.net)) }),
    }, baseFee);
    // Written down first. If the answer of the node is lost, the same transaction is sent again, never a second one.
    await this.store.put(`tx:${p.id}`, p);
    await this.store.put(record, { hashes: [...(gift?.hashes ?? []), p.hash], id: p.id, at: p.at } satisfies Gift);
    if (value) for (const [i, [k]] of counters.entries()) await this.store.put(k, counts[i] + 1);
    try {
      await this.rpc.send(fromHex(p.raw));
    } catch (e) {
      // Only a clear refusal takes it back, and even then its hash stays in the record. Otherwise it is sent again later.
      if (REFUSED.test((e as Error).message)) {
        await this.store.delete(`tx:${p.id}`);
        if (value) for (const [i, [k]] of counters.entries()) await this.store.put(k, counts[i]);
        return sorry(503, BUSY);
      }
    }
    return { status: 200, body: { address, hash: p.hash } };
  }

  /** Records of the first version held one hash. */
  async #gift(address: string): Promise<Gift | undefined> {
    const g = await this.store.get<Gift & { hash?: string }>(`gift:${address}`);
    return g?.hash ? { hashes: [g.hash], id: g.id, at: 0 } : g;
  }
  /** The day's counts for this place and for everybody. Not the IP itself: a hash that only this service can make. */
  #counters(place: string): [string, number, string][] {
    const day = new Date().toISOString().slice(0, 10);
    return [
      [`count:${day}:${toHex(keccak(this.#key, new TextEncoder().encode(day + place)))}`, this.limits.place, 'Your network has already set up several wallets today. Please try again tomorrow.'],
      [`count:${day}:all`, this.limits.day, 'Many people made a wallet today and the test ETH for today is used up. Please try again tomorrow.'],
    ];
  }
  async #read(counters: [string, number, string][]): Promise<number[]> {
    const today = counters[1][0].slice(0, -3);
    for (const k of (await this.store.list({ prefix: 'count:' })).keys()) if (!k.startsWith(today)) await this.store.delete(k);
    return Promise.all(counters.map(async ([k]) => (await this.store.get<number>(k)) ?? 0));
  }

  #sign(p: Omit<Pending, 'raw' | 'hash' | 'at' | 'mined'>, baseFee: bigint): Pending {
    const raw = signLegacy(this.#key, { chainId: this.net.chainId, nonce: BigInt(p.nonce), ...fees(baseFee, p.tries), gas: GAS, to: fromHex(p.to), value: BigInt(p.value), data: fromHex(p.data) });
    return { ...p, raw: toHex(raw), hash: toHex(keccak(raw)), at: Date.now() };
  }

  /** Notes what was mined and sends the rest again. The chain's nonce is the only truth: nothing here can outlast it. */
  async #settle(): Promise<Pending[]> {
    let known = [...(await this.store.list<Pending>({ prefix: 'tx:' })).values()].sort((a, b) => a.nonce - b.nonce);
    if (!known.length) return [];
    const next = Number(await this.rpc.nonce(ecdsaAddress(this.#key), await this.rpc.height()));
    const now = Date.now();
    known = known.map((p) => ({ ...p, mined: p.nonce < next ? (p.mined ?? now) : undefined }));
    for (const p of known) await (p.mined && now - p.mined > KEEP ? this.store.delete(`tx:${p.id}`) : this.store.put(`tx:${p.id}`, p));
    known = known.filter((p) => !p.mined || now - p.mined <= KEEP);

    const waiting = known.filter((p) => !p.mined);
    if (waiting.length && now - waiting[0].at > STALE) {
      // Stuck: the fee is too low or there is a hole in the nonces. Sign all of them again, without holes, for twice the fee.
      const { baseFee } = await this.rpc.head();
      // Plain money moved to another nonce could arrive twice, so that one goes. Its owner asks again. A second creation just fails.
      const stay = waiting.filter((p, i) => p.data !== '0x' || p.nonce === next + i);
      const again = stay.map((p, i) => this.#sign({ ...p, nonce: next + i, tries: Math.min(p.tries + 1, TRIES) }, baseFee));
      for (const p of waiting) if (!stay.includes(p)) await this.store.delete(`tx:${p.id}`);
      for (const p of again) {
        const gift = await this.#gift(p.address);
        await this.store.put(`gift:${p.address}`, { hashes: [...new Set([...(gift?.hashes ?? []), p.hash])], id: p.id, at: p.at } satisfies Gift);
        await this.store.put(`tx:${p.id}`, p);
      }
      known = [...known.filter((p) => p.mined), ...again];
    }
    for (const p of known) if (!p.mined) await this.rpc.send(fromHex(p.raw)).catch(() => {});
    return known;
  }
  settle = () => this.#alone(() => this.#settle());
}
