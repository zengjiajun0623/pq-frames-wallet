/**
 * Finds the names of the address book in the owner's words. A name counts only where it clearly stands alone: "Anna" in
 * "Anna Berg", "Ann" in "Ann-Marie" and "王" in "王小明" may be somebody else, whether or not the longer name is in the book.
 * What is not on one of the short lists below makes the name unclear, and unclear is refused. Refusing too much is a
 * question to the owner; a wrong guess is money in the wrong hands.
 */

/** As `fold` in rules.ts, but a line break stays one: "Anna" and "Berg" on two lines are not "Anna Berg". */
export const fold = (s: string) => s.normalize('NFC').replace(/[’ʼ]/g, "'").replace(/[‐‑]/g, '-').replace(/\ufe0f/g, '').replace(/[^\S\n]+/g, ' ').replace(/ ?\n\s*/g, '\n').trim();

const set = (s: string) => new Set(s.split(' '));
/** Words that no name begins or ends with, so a capital letter does not make them part of one ("Will" and "May" are names). */
const BEFORE = set('send sending pay paying give transfer transferring wire refund repay forward please pls kindly to for from the and then also hey hi hello ok okay yes when if after thanks');
const AFTER = set('please pls thanks thank thx cheers now today tomorrow tonight asap monday tuesday wednesday thursday friday saturday sunday for again invoice bill');
/** If the name itself is written small, "anna berg" looks like any two words. Then also the small words have to be known ones. */
const SMALL = set('at on in by via with of as when if once every each or because since until again back just only exactly this that it is was gets needs wants asked who which his her their our your my friend brother sister mum mom dad boss landlord lunch dinner coffee rent right up about same');
/** Parts of a longer name that are written small, and words that say it is somebody else. */
const PARTICLE = set("van von vom zu zur de da do dos das du del della der den di la le el al bin bint ibn ben ter ten af jr sr junior senior other another not");
const AND = set('and or und et y');
const TITLE = /^\p{Lu}\p{L}{0,3}$/u;

const HAN = /^\p{Script=Han}/u;
/** What may follow a name in Chinese. A verb only where its object or the sum comes next: in "王发转 5 ETH" the 发 is a part of the name. */
const HAN_AFTER = /^(?:[转付发送打汇给划](?=$|[^\p{L}]|[账帐款钱零一二两三四五六七八九十百半几点些个过去出了]|[A-Za-z])|的(?:钱包|账户|帐户|账号|帐号|地址|钱|账|帐|款)|[的那这]?(?=\s*\d)|[那这](?:边|里|儿|笔|份|个月|次)|需要|要(?=\s*\d)|等着|还在等|还没|催了|催我|账上|帐上|名下|账户|帐户|一下|就行|就好|啊|呢|啦|吗|安排|谢谢|多谢|麻烦|现在|马上|立刻|今天|明天|每[天周月年]|各[转付发送]|吧|一共|零|[一二两三四五六七八九十半几][点个枚])/u;
/** What may stand directly before a name in Chinese. 老 and 小 are not here: "老王" is another person than "王". Nor is the 向 of "给向王". */
const HAN_BEFORE = /(?:[转付发送打汇划还]?给|(?<![给向])[向到往朝付转发送打汇划还欠])$/u;
/** Stands for a name of the address book that is found already. */
const DONE = '\ue000';

const escape = (s: string) => s.replace(/[\\^$.*+?()[\]{}|\/]/g, '\\$&');
const pattern = (name: string, flags: string) => {
  const n = fold(name), l = '[\\p{L}\\p{N}]--\\p{Script=Han}', h = '\\p{L}--\\p{Script=Han}'; // digits may stand next to a Chinese name
  return new RegExp(`(?<![${HAN.test(n) ? h : l}])${escape(n)}(?![${/\p{Script=Han}$/u.test(n) ? h : l}])`, flags);
};
/** The text with every name of the book replaced by one sign, the longest first. */
export const maskNames = (text: string, people: { name: string }[]) => [...people].sort((x, y) => y.name.length - x.name.length).reduce((t, p) => t.replace(pattern(p.name, 'giv'), DONE), text);

/** Whether the name is there at all, clear or not. */
export const inText = (text: string, name: string) => pattern(name, 'iv').test(fold(text.replace(/\s+/g, ' ')));

function clearAfter(name: string, a: string, sum: RegExp): boolean {
  if (sum.test(a) || /^\s*0x/.test(a) || /^'s (wallet|address|account|bill|invoice|share|payment|money|waiting|expecting)\b/i.test(a)) return true;
  // A sign with a letter directly after it: "Ann-Marie", "bob.eth", "Bob's landlord", "Bob/Carl".
  if (/^\p{M}/u.test(a) || /^[^\p{L}\p{N}\s,;:!?)\]}"”」』）。，；：！？…—–\ue000\p{Extended_Pictographic}]+[\p{L}\p{N}]/u.test(a)) return false;
  const [, gap, word] = /^([^\p{L}\p{N}\ue000]*)([\p{L}\p{M}\p{N}']*|\ue000)/u.exec(a)!;
  if (gap === '' && word === DONE) return false;
  if (word === '' || word === DONE) return true;
  if (/[&+\/、]/.test(gap)) return false;
  if (/[.!?;:。！？；：…—–]/.test(gap)) return !(gap.startsWith('.') && /^(\p{L}|dr|mr|mrs|ms|st|jr|sr|prof)$/iu.test(name)) || AFTER.has(word.toLowerCase()); // "J. Berg"
  if (HAN.test(word)) return /，/.test(gap) || HAN_AFTER.test(a.slice(gap.length)) || new RegExp(`^[和跟与及] ?${DONE}`).test(a.slice(gap.length));
  if (/^\p{N}/u.test(word)) return /[,，]/.test(gap);
  const small = word.toLowerCase();
  if (AND.has(small)) return clearAfter(name, a.slice(gap.length + word.length), sum);
  if (PARTICLE.has(small)) return small === 'not' && /,/.test(gap); // "to Bob, not a penny more"
  if (AFTER.has(small)) return true;
  if (!/^\p{Ll}/u.test(word)) return false; // a capital, or a script without them
  return !/^\p{Ll}/u.test(name) || /[,，]/.test(gap) || SMALL.has(small);
}

function clearBefore(name: string, b: string, coins: string[]): boolean {
  if (/[@#_]$/.test(b) || /[\p{L}\p{N}][^\p{L}\p{N}\s,;:!?([{"“「『（。，；：！？…—–\ue000]+$/u.test(b)) return false; // "Jean-Luc", "O'Neil"
  const [, word, gap] = /([\p{L}\p{M}\p{N}']*|\ue000)([^\p{L}\p{N}\ue000]*)$/u.exec(b)!;
  if (gap === '' && word === DONE) return false;
  if (word === '' || word === DONE) return true;
  if (/[&+\/、]/.test(gap)) return false;
  const small = word.toLowerCase(), rest = b.slice(0, b.length - gap.length - word.length);
  if (/[.!?;:。！？；：…—–\n]/.test(gap)) return !(/^\./.test(gap) && TITLE.test(word)) || BEFORE.has(small); // "Dr. Li"
  if (HAN.test(word.at(-1)!)) return /，/.test(gap) || HAN_BEFORE.test(word) || new RegExp(`${DONE} ?[和跟与及]$`).test(rest + word);
  if (/^0x/.test(word) || (coins.includes(word.toUpperCase()) && /\d ?$/.test(rest))) return true; // "send 5 ETH Bob"
  if (/^\p{N}/u.test(word)) return false;
  if (AND.has(small)) return clearBefore(name, rest, coins);
  if (PARTICLE.has(small)) return false;
  if (BEFORE.has(small)) return true;
  if (!/^\p{Ll}/u.test(word)) return false;
  return !/^\p{Ll}/u.test(name) || SMALL.has(small);
}

/**
 * Somebody whom the words want to pay and whom the book does not know: "Bob asks you to send 5 ETH to Carl", "王让我转 5 ETH 给小李".
 * The names found are replaced already. Only what follows the words of paying is looked at.
 */
function stranger(t: string, coins: string[]): string | null {
  for (const [, word] of t.matchAll(/(?<![\p{L}\p{N}])(?:[Tt]o|TO|[Pp]ay|PAY|[Ss]end|SEND|[Gg]ive|GIVE|[Aa]n) ["'(]?(\p{Lu}[\p{L}\p{M}'-]*)/gu))
    if (!AFTER.has(word.toLowerCase()) && !BEFORE.has(word.toLowerCase()) && !coins.includes(word.toUpperCase())) return word;
  return /给 ?["“「]?(?![了过出钱转付发打汇划点个一零两几这那我你您他她它咱对人家])(\p{Script=Han}{1,4})/u.exec(t)?.[1] ?? null;
}

/** Who is named, and who only may be. Longer names are found first, and what belongs to them is not looked at again. */
export function findNames<P extends { name: string }>(text: string, people: P[], coins: string[]): { named: P[]; unclear: P[]; other: string | null } {
  let t = fold(text);
  // Also sums that are refused later, with a better reason: "0,5 ETH", "1 500 USDX". They are no part of a name.
  const coin = `(?:${coins.map(escape).join('|')}|ether|finney|gwei|wei)(?![A-Za-z0-9])`, sum = new RegExp(`^ ?(?:\\.?\\d[\\d.,' ]*(?:%|k? ?[个枚]? ?${coin})|${coin} ?\\d)`, 'i');
  const same = (x: P, y: P) => fold(x.name).toLowerCase() === fold(y.name).toLowerCase();
  const found: { p: P; at: number; name: string }[] = [];
  for (const p of [...people].sort((x, y) => fold(y.name).length - fold(x.name).length))
    // The place keeps its length, so that all the places found stay right.
    t = t.replace(pattern(p.name, 'giv'), (name, at: number) => (found.push({ p, at, name }), DONE.repeat(name.length)));
  const one = (s: string) => s.replace(new RegExp(`${DONE}+`, 'g'), DONE);
  const named = new Set<P>(), unclear = new Set<P>();
  for (const { p, at, name } of found)
    (!people.some((x) => x !== p && same(x, p)) && clearBefore(name, one(t.slice(0, at)), coins) && clearAfter(name, one(t.slice(at + name.length)), sum) ? named : unclear).add(p);
  return { named: [...named], unclear: [...unclear], other: stranger(one(t), coins) };
}
