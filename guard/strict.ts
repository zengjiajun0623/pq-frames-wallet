/**
 * More reasons to refuse, asked after the rules in rules.ts and never in their place. Nothing here can allow a payment that
 * rules.ts refuses: `covers` returns their refusal first, and `stricter` only knows refusals.
 */
import type { Config, Instruction } from './state.ts';
import { findNames } from './names.ts';
import { addressesIn, badName, confusing, misfit, type Facts } from './rules.ts';
import { countsAsSum, forSums, plainSum } from './sums.ts';

const LIKE = 'write it like: send 0.5 ETH to Bob';
const coinsOf = (c: Config) => ['ETH', ...c.tokens.map((t) => t.symbol)];

/** Whether an instruction covers a payment: null, or why not. */
export function covers(...x: Parameters<typeof misfit>): string | null {
  const refused = misfit(...x);
  if (refused !== null) return refused;
  const [i, f, c] = x;
  return stricter(i, f, c);
}

function stricter(i: Instruction, f: Facts, c: Config): string | null {
  const to = f.payment!.to, people = c.people.filter((x) => !confusing(x.name, c));
  const written = addressesIn(i.text).filter((a) => !c.tokens.some((t) => t.address === a));
  const { named, unclear, other } = findNames(i.text, people, coinsOf(c));
  // Clear or not: whoever of the address book is in the words is paid at the address in the address book. "Bob's new address 0x..." is how a forged mail reads.
  const maybe = unclear.find((x) => x.address !== to || !written.includes(x.address));
  if (maybe) return `the words may mean "${maybe.name}" from the address book or somebody else: the name does not clearly stand alone in them. Ask the owner who is meant. If it is somebody else, add the full name to the address book. If it is ${maybe.name}, ${LIKE}`;
  if (named.length && !named.some((x) => x.address === to)) return `the instruction names ${named[0].name}, and this is not the address in the address book`;
  if (other && named.length && !written.length) return `the words seem to pay "${other}", who is not in the address book. Ask the owner who is meant, and add the name to the address book, or ${LIKE}`;
  return oddSum(i.text, people, c);
}

/** Null if every sum with a currency this wallet knows is one plain number. */
export function oddSum(text: string, people: { name: string }[], c: Config): string | null {
  const coins = coinsOf(c), t = forSums(text, people.filter((x) => !countsAsSum(x.name)));
  const odd = [...t.matchAll(/([\d.,/'’–-]*\d)(?=(\s*[个枚]?\s*)(\d*[A-Za-z](?:[A-Za-z0-9.]*[A-Za-z0-9])?))/g)].some(({ index, 1: amount, 2: gap, 3: coin }) => {
    if (!coins.some((x) => x.toUpperCase() === coin.toUpperCase())) return false;
    // "1.500" is one and a half for some people and fifteen hundred for others.
    if (!/^\d+(\.\d+)?$/.test(amount) || /^[1-9]\d{0,2}\.\d{3}$/.test(amount)) return true;
    return !plainSum(t.slice(0, index), t.slice(index + amount.length + gap.length + coin.length), coins.map((x) => x.toUpperCase()));
  });
  return odd ? `write the sum as one number: nothing is calculated here, and a limit or a range is no sum. ${LIKE[0].toUpperCase()}${LIKE.slice(1)}` : null;
}

/** Why the owner could not pay somebody by this name, or null. */
export function unusable(name: string, c: Config): string | null {
  const refused = badName(name, c);
  if (refused !== null) return refused;
  if (countsAsSum(name)) return 'this name reads like a part of a sum';
  for (const t of [`send 5 ETH to ${name}`, `pay ${name} 5 ETH`, `给${name}转 5 ETH`])
    if (!findNames(t, [{ name }], coinsOf(c)).named.length || oddSum(t, [{ name }], c)) return 'this name cannot be told from the words next to it';
  return null;
}
