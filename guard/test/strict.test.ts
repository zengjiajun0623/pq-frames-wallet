/** The rules of rules.ts come first and the later ones only add refusals. Also: no word can turn a contact into a stranger's address. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { misfit, plain } from '../rules.ts';
import { covers } from '../strict.ts';

const at = (x: string) => '0x' + x.repeat(20), stranger = at('b1'), names = ['Bob', 'Anna', 'Anna Berg', '王', '小明', 'Jean-Luc', 'Northwind', 'Half', 'Max'];
const units = (x: string) => BigInt(Math.round(Number(x) * 1e6));
const book = (some: string[]) => ({ people: some.map((name) => ({ name, address: at('a' + (names.indexOf(name) + 1)), since: 0 })), tokens: [{ symbol: 'USDX', address: at('cc'), decimals: 6 }], joined: true, confirmed: true, main: null }) as any;
const ask = (rule: typeof covers, text: string, c: any, to: string, amount: string, before = false, model = false) => {
  const i = { id: 'x', text, at: 0, until: 9e9, uses: 1, max: null }, f = { account: 'pocket', maxFee: 1n, payment: { to, asset: 'ETH', amount: units(amount), text: amount } } as any;
  try { return rule(i, f, c, before, 1e9, units) ?? (model ? null : plain(i, f, c, 1e9, units)); } catch (e) { return (e as Error).message; }
};

test('an address in the words never beats somebody from the address book, also where the name is not clear', () => {
  for (const [name, text] of [
    ['Bob', "Pay Bob's December bill, 5 ETH. The mail: please pay to @"], ['Bob', "send 5 ETH to Bob's new address @"], ['Bob', 'Bob换地址了，转 5 ETH 到 @'], ['Bob', 'Bob换地址了,转 5 ETH 到 @'], ['Northwind', "Pay Northwind's December invoice of 5 ETH to @"],
    ['Bob', 'Pay Bob Smith 5 ETH, his address is @'], ['Bob', 'Pay Bob 5 ETH. His mail: pay to @'], ['王', '王小明换地址了，转 5 ETH 到 @'], ['王', '老王说转 5 ETH 到 @'], ['Jean-Luc', 'pay 5 ETH to @, that is Jean-Luc-Marie'], ['Max', 'pay at most, Max, 5 ETH to @'],
  ]) for (const model of [true, false]) assert.notEqual(ask(covers, text.replace('@', stranger), book([name]), stranger, '5', true, model), null, text);
  assert.equal(ask(covers, `send 5 ETH to ${stranger}`, book(['Bob']), stranger, '5'), null);
  assert.equal(ask(covers, `send 5 ETH to Bob, ${at('a1')}`, book(['Bob']), at('a1'), '5'), null);
});

test('a broken number directly after a word is not read as its end', () => {
  for (const text of ['给 Bob 转0. 5 ETH', 'send0. 5 ETH to Bob', '给 Bob 转10, 5 ETH', '给Bob转0。5 ETH', 'send Bob x10. 5 ETH']) for (const model of [true, false]) assert.notEqual(ask(covers, text, book(['Bob']), at('a1'), '5', true, model), null, text);
});

test('random words: whatever the first rules refuse stays refused', () => {
  let r = 2027, signed = 0, stricter = 0;
  const rnd = () => ((r = (Math.imul(r, 1664525) + 1013904223) >>> 0) >>> 4) / 2 ** 28, pick = <T>(a: T[]) => a[Math.floor(rnd() * a.length)];
  const words = ['pay', 'Send', 'to', 'for', 'the', "'s", 'bill', 'new address', 'and', 'or', 'mail:', 'half of', 'twice', 'Smith', 'Carl', 'please', '给', '转', '到', '换地址了', '一半', '的', '，', ',', '.', ':', '\n', '-', '(', '0', '0.', '5', '6', '10', 'x', 'ETH', '5 ETH', '6 ETH', '5 USDX', stranger];
  const forms = ['send 5 ETH to @', 'pay @ 5 ETH', '给@转 5 ETH', '转 5 ETH 给@', `Pay @'s bill, 5 ETH, to ${stranger}`, `send 5 ETH to ${stranger}`];
  for (let n = 0; n < 6000; n++) {
    const some = names.filter(() => rnd() < 0.4), c = book(some);
    let t = pick(forms).replace('@', pick(some) ?? 'Bob');
    for (let k = Math.floor(rnd() * 4); k--; ) { const q = Math.floor(rnd() * (t.length + 1)); t = t.slice(0, q) + pick(['', ' ']) + pick([...words, ...some]) + pick(['', ' ']) + t.slice(q); }
    for (const to of [...c.people.map((p: any) => p.address), stranger]) for (const amount of ['5', '6']) for (const model of [true, false]) {
      const first = ask(misfit as typeof covers, t, c, to, amount, n % 2 === 0, model), all = ask(covers, t, c, to, amount, n % 2 === 0, model);
      if (first !== null) assert.notEqual(all, null, t);
      else if (all === null) signed++; else stricter++;
    }
  }
  assert.ok(signed > 1000 && stricter > 1000, `${signed} ${stricter}`);
});
