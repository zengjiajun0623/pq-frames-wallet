/**
 * The fixed part of the decision. `read` turns a draft into plain facts or throws. `rule` applies what needs no
 * judgement. No model output reaches this file, and no model can overrule it.
 */
import { checksum, equal, formatUnits, fromHex, parseAddress, toHex, type Bytes } from '../src/bytes.ts';
import { describe, LIFETIME, type Account } from '../src/account.ts';
import type { FrameTx } from '../src/frametx.ts';
import type { Config, Instruction, Ledger } from './state.ts';
import type { Vault, VaultAction } from './vault.ts';

export type Facts = {
  account: 'main' | 'pocket';
  sender: string;
  nonce: bigint;
  maxFee: bigint;
  /** The keys that must sign, in order. */
  signers: Bytes[];
  payment: { asset: string; to: string; amount: bigint; text: string; token: string | null } | null;
  newKey: Bytes | null;
  slot: number | null;
  /** The step from one key to three. */
  join: { current: Bytes; phone: Bytes; agent: Bytes } | null;
};

export class Refused extends Error {}
const refuse = (why: string): never => {
  throw new Refused(why);
};

/** Reads a transaction completely, or throws. */
export function read(tx: FrameTx, c: Config, vault: Vault | null, now: number): Facts {
  const sender = toHex(tx.sender);
  const isMain = c.main !== null && sender === c.main;
  if (!isMain && sender !== c.pocket) return refuse('this account is not in my care');
  if (isMain && vault && tx.frames.length === 10) {
    const { keys, terms } = vault.describeJoin(tx, c.net, now);
    return { account: 'main', sender, nonce: terms.nonce, maxFee: terms.maxFee, signers: [keys.current, keys.phone, keys.agent], payment: null, newKey: null, slot: null, join: keys };
  }
  let action: ReturnType<typeof describe>['action'] | VaultAction;
  let terms;
  let signers: Bytes[];
  if (isMain) {
    if (!vault) return refuse('accounts with three keys are not switched on');
    ({ action, terms, signers } = vault.describe(tx, c.net, now));
  } else {
    ({ action, terms } = describe(tx, c.net));
    signers = 'key' in action ? [action.key] : [];
  }
  // A signature that lives longer than this could be kept and used when nobody expects it any more.
  if (terms.expiry <= BigInt(now)) refuse('this transaction has expired');
  if (terms.expiry > BigInt(now + LIFETIME + 60)) refuse('this transaction would stay valid for too long');
  const f: Facts = { account: isMain ? 'main' : 'pocket', sender, nonce: terms.nonce, maxFee: terms.maxFee, signers, payment: null, newKey: null, slot: null, join: null };
  switch (action.do) {
    case 'send-eth':
      return { ...f, payment: { asset: 'ETH', to: toHex(action.to), amount: action.amount, text: `${formatUnits(action.amount)} ETH`, token: null } };
    case 'send-token': {
      const address = toHex(action.token);
      const t = c.tokens.find((x) => x.address === address) ?? refuse(`the token ${checksum(action.token)} is not in my list`);
      return { ...f, payment: { asset: t.symbol, to: toHex(action.to), amount: action.amount, text: `${formatUnits(action.amount, t.decimals)} ${t.symbol}`, token: address } };
    }
    case 'change-key':
      return { ...f, newKey: action.newKey };
    case 'replace-key':
      return { ...f, newKey: action.newKey, slot: action.slot };
    default:
      return refuse('I sign payments and key changes, nothing else');
  }
}

/** Every address written in a text. A wrong checksum is an error, not a match. */
export const addressesIn = (text: string): string[] => (text.match(/0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g) ?? []).map((a) => toHex(parseAddress(a)));

/** True if the two differ but a person comparing the first and last digits would take them for the same. */
export function lookAlike(a: string, b: string): boolean {
  if (a === b) return false;
  const [x, y] = [a.slice(2), b.slice(2)];
  let head = 0, tail = 0;
  while (x[head] === y[head]) head++;
  while (x[39 - tail] === y[39 - tail]) tail++;
  return head + tail >= 6;
}

/** The owner's name for an address. A new entry counts only after the waiting time: a tricked agent could have added it. */
export const nameOf = (c: Config, to: string, now: number) => (c.joined && c.confirmed && to === c.main ? 'my wallet' : null) ?? c.people.find((p) => p.address === to && (p.since === 0 || p.since + c.waitSeconds <= now))?.name ?? null;

/** Every address in an instruction must be a whole one, or the check against it would silently not happen. */
export function checkText(text: string): void {
  addressesIn(text);
  for (const [w] of text.matchAll(/\b0x[0-9a-z]{8,}|\b[0-9a-f]{38,42}\b/gi))
    if (!/^0x([0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/.test(w)) refuse(`this is not a whole address: ${w.slice(0, 50)}`);
}

/** Rules for every payment, before any model is asked. */
export function checkPayment(f: Facts, c: Config, l: Ledger, open: Instruction[]): void {
  const { to } = f.payment!;
  if ([c.pocket, c.main, ...c.tokens.map((t) => t.address)].includes(to) && !(f.account === 'main' && to === c.pocket) && !(f.account === 'pocket' && to === c.main))
    refuse('this address cannot be the recipient');
  const yours = [...c.people.map((p) => p.address), ...l.signed.map((s) => s.to).filter(Boolean), ...[c.pocket, c.main].filter((a) => a !== null)];
  const written = open.flatMap((i) => addressesIn(i.text));
  for (const real of [yours, written]) if (!real.includes(to) && real.some((a) => lookAlike(a, to))) refuse('this address imitates one you use: it has the same first and last digits');
}

/** From the spending money back to the wallet with three keys. Only the owner's word proves whose that is. */
export const goesHome = (f: Facts, c: Config) => f.account === 'pocket' && c.joined && c.confirmed && c.main !== null && f.payment?.to === c.main;

// Chinese is written without spaces, so a Chinese character next to a name does not make it another name.
// Only these signs may be escaped here: with the v flag an escaped - or , is an error, and it would stop every payment.
const inText = (text: string, word: string) => new RegExp(`(?<![[\\p{L}\\p{N}]--\\p{Script=Han}])${fold(word).replace(/[\\^$.*+?()[\]{}|\/]/g, '\\$&')}(?![[\\p{L}\\p{N}]--\\p{Script=Han}])`, 'iv').test(fold(text));
/** One way of writing for what looks the same: accents in one or two characters, the apostrophe of a phone, double spaces. */
export const fold = (s: string) => s.normalize('NFC').replace(/[’ʼ]/g, "'").replace(/\ufe0f/g, '').replace(/\s+/g, ' ').trim();

/** Everybody from the address book that a text names. "Anna Berg" does not name Anna, if both are in it. */
function namedIn(text: string, c: Config) {
  const all = c.people.filter((x) => inText(text, x.name) && !confusing(x.name, c));
  return all.filter((x) => !all.some((y) => y !== x && y.name.length > x.name.length && inText(y.name, x.name)));
}

/** A name that words for somebody else hold as well, such as "5", "ETH", "send" or "5 ETH". It is not looked for: it would stop those payments. */
export function confusing(name: string, c: Config): string | null {
  if (!/\p{L}/u.test(name)) return 'a name needs a letter';
  try {
    if (sumsIn(name, c).length) return 'this name reads like a sum';
  } catch {
    return 'this name reads like a sum';
  }
  return inText(`please send or pay 5 ${['ETH', ...c.tokens.map((t) => t.symbol)].join(' 5 ')} to the 请转给付`, name) ? 'this name is a word that other payments use too' : null;
}
/** Why the owner could not pay somebody by this name, or null. Asked when it is added, so that no payment fails because of it later. */
export function badName(name: string, c: Config): string | null {
  const why = confusing(name, c);
  if (why) return why;
  try {
    for (const t of [`send 5 ETH to ${name}`, `pay ${name} 5 ETH`, `给${name}转 5 ETH`]) {
      checkText(t);
      if (!inText(t, name) || sumsIn(t, c).map((x) => `${x.amount} ${x.asset}`).join() !== '5 ETH') return 'this name cannot be told from the sum next to it';
    }
  } catch (e) {
    return `a payment to this name would be refused (${(e as Error).message})`;
  }
  return null;
}

/** Every sum with a currency this wallet knows. */
function sumsIn(text: string, c: Config): { amount: string; asset: string }[] {
  const coins = ['ETH', ...c.tokens.map((t) => t.symbol)];
  const plainText = text.replace(/0x[0-9a-f]+/gi, (x) => 'x'.repeat(x.length)); // the digits of an address are no number
  // The coin is only looked at, not used up: in "1 5 ETH" the 5 is no coin.
  return [...plainText.matchAll(/([\d.,/'’–-]*\d)(?=\s*[个枚]?\s*(\d*[A-Za-z](?:[A-Za-z0-9.]*[A-Za-z0-9])?))/g)].flatMap(({ index, 1: amount, 2: coin }) => {
    const asset = coins.find((x) => x.toUpperCase() === coin.toUpperCase());
    if (!asset) return [];
    if (!/^\d+(\.\d+)?$/.test(amount)) refuse(`write the sum like 0.5 ${asset}, not ${amount}`);
    // "0. 5", "0·5", "1 000", "0 point 5" would be read as their last part alone. Other numbers may stand before a sum only if
    // they are clearly apart: "invoice 12: 5 ETH", or in a name: "Bob2 5 ETH".
    const before = plainText.slice(0, index), [, letter, gap] = /([A-Za-z]?)[\p{N}.,]*\p{N}([^\p{L}\p{N}]{0,10})$/u.exec(before) ?? [];
    const apart = gap === undefined || (/\s/.test(gap) && (/[:;()=!?"\n]/.test(gap) || (letter && !gap.trim())));
    if (!apart || /(point|dot|comma|coma|komma|virgule|点|點|分之)\s*$/iu.test(before)) refuse(`write the sum like 0.5 ${asset}, in one piece and without another number right before it`);
    return [{ amount, asset }];
  });
}

/**
 * Whether an instruction can cover a payment at all: null, or why not. A model is not asked what code can tell.
 * `paidBefore`: this address was really paid from here before.
 */
export function misfit(i: Instruction, f: Facts, c: Config, paidBefore: boolean, now: number, limit: (amount: string, asset: string) => bigint): string | null {
  const p = f.payment!, written = addressesIn(i.text).filter((a) => !c.tokens.some((t) => t.address === a));
  // Somebody in the address book is paid at the address in the address book, whatever a mail or a page says.
  const named = namedIn(i.text, c);
  if (named.length && !named.some((x) => x.address === p.to)) return `the instruction names ${named[0].name}, and this is not the address in the address book`;
  if (written.length ? !written.includes(p.to) && !named.length : !paidBefore && nameOf(c, p.to, now) === null)
    return written.length ? 'the instruction names another address' : 'nobody knows this address: the instruction has to contain it, or the address book';
  const all = sumsIn(i.text, c);
  if (all.length && !all.some((x) => x.asset === p.asset)) return `the instruction names ${all[0].asset}, not ${p.asset}`;
  const sums = all.filter((x) => x.asset === p.asset).map((x) => limit(x.amount, x.asset));
  if (sums.length && sums.every((x) => p.amount > x)) return 'this is more than any sum in the instruction';
  if (i.max && (i.max.asset !== p.asset || p.amount > limit(i.max.amount, i.max.asset))) return 'this is more than the instruction allows';
  return null;
}

/**
 * Without a second model the words have to be plain: one sum and one recipient, both those of the payment. This finds
 * slips and mixed-up addresses. It cannot tell whether the owner really said it. Money that goes home to the owner's own
 * wallet needs no recipient and no sum ("send a bit of ETH to my wallet"), but if one is named, it has to be right.
 */
export function plain(i: Instruction, f: Facts, c: Config, now: number, limit: (amount: string, asset: string) => bigint): string | null {
  const p = f.payment!, home = goesHome(f, c);
  const sums = new Set(sumsIn(i.text, c).map((x) => `${limit(x.amount, x.asset)} ${x.asset}`));
  const to = new Set([...addressesIn(i.text).filter((a) => !c.tokens.some((t) => t.address === a)), ...namedIn(i.text, c).map((x) => x.address)]);
  if (sums.size > 1 || to.size > 1) return "the owner's words name several sums or recipients. Pay one at a time, each with its own part of the words";
  if (sums.size ? !sums.has(`${p.amount} ${p.asset}`) : !home) return sums.size ? "this is not the sum in the owner's words" : 'the owner named no sum with its currency: ask how much, and add the answer to the words';
  if (to.size ? !to.has(p.to) : !home) return to.size ? "this is not the recipient in the owner's words" : 'the owner named no recipient: ask to whom, and add the answer to the words';
  if (!home && !addressesIn(i.text).includes(p.to) && nameOf(c, p.to, now) === null) return 'a name added to the address book counts after the waiting time. Until then the address has to be in the words';
  return null;
}

/** Why a payment or key change of the main account has to wait, or null. `eth` and `tokens` are its balances. */
export function whyWait(f: Facts, c: Config, l: Ledger, known: boolean, eth: bigint, tokens: bigint, now: number): string | null {
  if (f.newKey) return `replace the key of the ${['phone', 'agent', 'paper'][f.slot!]} (new key ${toHex(f.newKey).slice(0, 18)}…)`;
  const p = f.payment!, what = `pay ${p.text} to ${checksum(fromHex(p.to))}`;
  if (!known) return `${what}, a new address`;
  // Of several signatures with one number only one can be mined, and it need not be the last: the dearest counts. Fees are money too.
  const today = Map.groupBy(l.signed.filter((s) => s.account === f.sender && s.at > now - 86_400), (s) => s.nonce), most = (xs: bigint[]) => xs.reduce((a, b) => (a > b ? a : b), 0n);
  const cost = (asset: string, s: { asset: string; amount: bigint | string; fee: bigint | string }) => (s.asset === asset ? BigInt(s.amount) : 0n) + (asset === 'ETH' ? BigInt(s.fee) : 0n);
  const sum = (asset: string) => {
    const now_ = cost(asset, { asset: p.asset, amount: p.amount, fee: f.maxFee });
    return [...today].reduce((n, [nonce, xs]) => (nonce === String(f.nonce) ? n : n + most(xs.map((s) => cost(asset, s)))), most([now_, ...(today.get(String(f.nonce)) ?? []).map((s) => cost(asset, s))]));
  };
  const over = (total: bigint, limit: bigint | null, balance: bigint) => (limit !== null && total > limit) || total * 100n > balance * c.mainPercent;
  if (over(sum('ETH'), c.mainPerDay, eth) || (p.token && over(sum(p.asset), c.tokens.find((t) => t.address === p.token)!.mainPerDay, tokens))) return `${what}, more than your share for one day`;
  return null;
}

/** The account as the chain shows it must be the one this draft was made for. */
export function checkPocket(f: Facts, a: Account): void {
  if (a.kind !== 'pq' || !a.key || !f.signers.some((k) => equal(k, a.key!))) refuse('the draft names another key than the account has');
  if (a.nonce !== f.nonce) refuse(`the account is at nonce ${a.nonce}, this draft uses ${f.nonce}`);
}
