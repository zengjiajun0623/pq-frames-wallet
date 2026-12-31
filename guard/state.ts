/**
 * Everything the guard remembers. The config is written by hand on this machine and is never changed over the network.
 * The ledger is a file that only grows: one JSON line per event, on disk before anything leaves the process.
 */
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, fstatSync, fsyncSync, ftruncateSync, openSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { parseAddress, parseUnits, toHex } from '../src/bytes.ts';
import { NETWORKS, type Profile } from '../src/network.ts';

export type Token = { address: string; symbol: string; decimals: number; mainPerDay: bigint | null };
/** `since`: when a command added it. It counts only after the waiting time. Entries written by hand have none and count at once. */
export type Person = { name: string; address: string; since: number };
export type Config = {
  net: Profile;
  rpc: string;
  judge: { url: string; model: string; seconds: number; extra: Record<string, unknown> } | null;
  /** The account with three keys, one of them mine. */
  main: string | null;
  /** The small account I hold the only key of. Its balance is all that can be lost here. */
  pocket: string | null;
  /** The main account has three keys and one is mine. From then on I sign no second join and never change accounts. */
  joined: boolean;
  /** The owner named the code of that account. Until then it could be anybody's who saw the link. */
  confirmed: boolean;
  /** The phone is lost or stolen: I sign nothing but the step that puts another phone in its place. */
  frozen: boolean;
  tokens: Token[];
  people: Person[];
  /**
   * Payments of 24 hours above this percentage of the balance wait. The balance is what a node says, and a node can lie:
   * an owner who does not trust the node sets a fixed limit as well.
   */
  mainPerDay: bigint | null;
  mainPercent: bigint;
  waitSeconds: number;
  notify: string[];
};

/** Reads a file with a secret or a rule in it. Refuses it if anybody but the owner could have changed or read it. */
export function readPrivate(path: string): string {
  const s = statSync(path);
  if (s.mode & 0o077) throw new Error(`${path} is open to other users: run chmod 600`);
  if (process.getuid && s.uid !== process.getuid()) throw new Error(`${path} belongs to another user`);
  return readFileSync(path, 'utf8');
}

/** Words for the wallet with three keys. Nobody in the address book may have one of them as a name. */
export const isHome = (name: string) => /^((my|our|the) )?(own )?(wallet|savings)$|^(我的?|我们的?)?(钱包|储蓄)$/i.test(name.trim());

const lower = (a: string) => toHex(parseAddress(a));

/**
 * The stop is a file, not a value in memory: a signer that started earlier, or on another socket, sees it before its next
 * signature. No lock and no restart is needed. What cannot be read counts as frozen.
 * Every freeze makes a file of its own, and an unfreeze removes only those it found when it was started. So a later freeze
 * always wins, without a moment between a look and a removal.
 */
export const freezeMarks = (dir: string): string[] => readdirSync(dir).filter((x) => x.startsWith('frozen'));
export function markFrozen(dir: string): void {
  const f = openSync(join(dir, `frozen-${randomBytes(8).toString('hex')}`), 'wx', 0o600);
  fsyncSync(f);
  closeSync(f);
}
export const unmarkFrozen = (dir: string, marks: string[]) => marks.forEach((x) => rmSync(join(dir, x), { force: true }));
export function isFrozen(dir: string): boolean {
  try {
    if (freezeMarks(dir).length) return true;
    return JSON.parse(readPrivate(join(dir, 'config.json'))).frozen === true; // how earlier versions wrote it
  } catch {
    return true;
  }
}

export function loadConfig(path: string): Config {
  const c = JSON.parse(readPrivate(path));
  const only = (x: object, what: string, ...known: string[]) => {
    for (const k of Object.keys(x)) if (!known.includes(k)) throw new Error(`config: unknown setting "${k}" ${what}`);
  };
  only(c, '', 'network', 'rpc', 'judge', 'pocket', 'pocketKey', 'main', 'joined', 'confirmed', 'frozen', 'tokens', 'people', 'mainPerDay', 'mainPercent', 'waitHours', 'notify');
  const net = Object.hasOwn(NETWORKS, c.network) ? NETWORKS[c.network] : null;
  if (!net) throw new Error('config: unknown network');
  const number = (x: unknown, what: string, low: number, high: number) => {
    if (typeof x !== 'number' || !(x >= low && x <= high)) throw new Error(`config: ${what} must be a number from ${low} to ${high}`);
    return x;
  };
  const limit = (x: unknown, decimals: number) => {
    if (x === undefined || x === null) return null;
    if (typeof x !== 'string') throw new Error('config: write mainPerDay in quotes, like "0.05"');
    return parseUnits(x, decimals);
  };
  for (const t of c.tokens ?? []) only(t, 'in a token', 'address', 'symbol', 'decimals', 'mainPerDay');
  for (const p of c.people ?? []) only(p, 'in a person', 'name', 'address', 'since');
  const twice = (xs: string[]) => new Set(xs.map((x) => String(x).toLowerCase())).size !== xs.length;
  if (twice((c.tokens ?? []).map((t: any) => t.symbol)) || twice((c.tokens ?? []).map((t: any) => t.address)) || twice((c.people ?? []).map((p: any) => p.name))) throw new Error('config: the same token or name twice');
  if ((c.people ?? []).some((p: any) => isHome(String(p.name)))) throw new Error('config: this name stands for the wallet itself');
  // Names are looked for in the owner's words. One that looks like an address would be mistaken for it.
  if ((c.people ?? []).some((p: any) => !/[\p{L}\p{N}]/u.test(String(p.name)) || String(p.name).length > 60 || /0x[0-9a-f]{4}|[0-9a-f]{20}|[\x00-\x1f]/i.test(String(p.name)))) throw new Error('config: a name needs a letter or digit, at most 60 characters, and must not look like an address');
  if (c.main && c.pocket && lower(c.main) === lower(c.pocket)) throw new Error('config: the pocket cannot be the main account');
  if (c.judge && (typeof c.judge.url !== 'string' || typeof c.judge.model !== 'string')) throw new Error('config: judge needs url and model');
  return {
    net,
    rpc: c.rpc ?? net.rpc,
    judge: c.judge ? { url: c.judge.url, model: c.judge.model, seconds: number(c.judge.seconds ?? 60, 'judge.seconds', 1, 600), extra: c.judge.extra ?? {} } : null,
    pocket: c.pocket ? lower(c.pocket) : null,
    joined: c.joined === true,
    confirmed: c.confirmed !== false,
    frozen: c.frozen === true,
    main: c.main ? lower(c.main) : null,
    tokens: (c.tokens ?? []).map((t: any) => {
      const decimals = number(t.decimals, 'decimals', 0, 36);
      if (!/^[A-Za-z0-9.]{1,12}$/.test(t.symbol) || t.symbol.toUpperCase() === 'ETH') throw new Error('config: bad token symbol');
      return { address: lower(t.address), symbol: t.symbol, decimals, mainPerDay: limit(t.mainPerDay, decimals) };
    }),
    people: (c.people ?? []).map((p: any) => ({ name: String(p.name), address: lower(p.address), since: p.since === undefined ? 0 : number(p.since, 'since', 0, 1e11) })),
    mainPerDay: limit(c.mainPerDay, 18),
    mainPercent: BigInt(Math.floor(number(c.mainPercent ?? 20, 'mainPercent', 0, 100))),
    waitSeconds: number(c.waitHours ?? 24, 'waitHours', 0, 720) * 3600,
    notify: (c.notify ?? []).map(String),
  };
}

/** `again`: the owner knows of an earlier payment like this one and wants it once more. */
export type Instruction = { again?: boolean; id: string; text: string; at: number; until: number; uses: number; max: { amount: string; asset: string } | null };
export type Signed = {
  at: number; hash: string; key: string; account: string; nonce: string;
  asset: string; to: string; amount: string; fee: string; instruction: string | null; wait: string | null;
};
export type Wait = { id: string; account: string; what: string; at: number; until: number };
/** The owner read this key's code on the new device and named the place it takes. */
export type NewKey = { id: string; account: string; slot: number; code: string; at: number };
type Event =
  | ({ is: 'instruction' } & Instruction)
  | ({ is: 'signed' } & Signed)
  | ({ is: 'wait' } & Wait)
  | ({ is: 'newkey' } & NewKey)
  | { is: 'paper'; at: number }
  | { is: 'cancel'; at: number; id: string }
  | { is: 'refused'; at: number; hash: string | null; reason: string; note: string };

export class Ledger {
  instructions: Instruction[] = [];
  signed: Signed[] = [];
  waits: Wait[] = [];
  newKeys: NewKey[] = [];
  cancelled = new Set<string>();
  /** When the owner last proved that the paper key can be read. */
  paper: number | null = null;
  #path: string;
  #size: number;

  constructor(path: string) {
    this.#path = path;
    if (!existsSync(path)) closeSync(openSync(path, 'wx', 0o600));
    const text = readPrivate(path), whole = text.slice(0, text.lastIndexOf('\n') + 1);
    // Half a last line comes from a power cut or a full disk. Nothing was signed for it: signing waits for the whole line.
    if (whole !== text) truncateSync(path, Buffer.byteLength(whole));
    this.#size = Buffer.byteLength(whole);
    // Any other damage stops the start: forgetting a payment could pay it twice.
    for (const line of whole.split('\n')) if (line) this.#apply(JSON.parse(line));
  }

  #apply(e: Event): void {
    if (e.is === 'instruction') this.instructions.push(e);
    else if (e.is === 'signed') this.signed.push(e);
    else if (e.is === 'wait') this.waits.push(e);
    else if (e.is === 'newkey') this.newKeys.push(e);
    else if (e.is === 'paper') this.paper = e.at;
    else if (e.is === 'cancel') {
      this.cancelled.add(e.id);
      this.instructions = this.instructions.filter((x) => x.id !== e.id);
      this.waits = this.waits.filter((x) => x.id !== e.id);
      this.newKeys = this.newKeys.filter((x) => x.id !== e.id);
    }
  }

  add(e: Event): void {
    const f = openSync(this.#path, 'a', 0o600), line = Buffer.from(JSON.stringify(e) + '\n');
    try {
      if (fstatSync(f).size !== this.#size) throw new Error('another process wrote to the ledger: stop the signer and start it again');
      try {
        writeSync(f, line);
        fsyncSync(f);
        if (fstatSync(f).size !== this.#size + line.length) throw new Error('the ledger could not be written');
      } catch (x) {
        ftruncateSync(f, this.#size);
        throw x;
      }
    } finally {
      closeSync(f);
    }
    this.#size += line.length;
    this.#apply(e);
  }

  /**
   * How often an instruction has been used. A signature for the same account and nonce does not count: at most one of
   * the two can ever be mined. No node is asked, so no node can lie an instruction back to life.
   */
  madeFor = (i: Instruction, account: string, nonce: string): Signed[] => [
    // The larger one of two with the same number: either can be the one that was mined.
    ...new Map(this.signed.filter((s) => s.instruction === i.id && !(s.account === account && s.nonce === nonce)).sort((a, b) => (BigInt(a.amount) < BigInt(b.amount) ? -1 : 1)).map((s) => [`${s.account}:${s.nonce}`, s])).values(),
  ];
  used = (i: Instruction, account: string, nonce: string) => this.madeFor(i, account, nonce).length;

  open = (now: number, account: string, nonce: string) =>
    this.instructions.filter((i) => i.until > now && this.used(i, account, nonce) < i.uses);
}
