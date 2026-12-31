/** What the owner's words say about the sum: one plain number, or nothing is paid. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plain } from '../rules.ts';
import { covers, oddSum } from '../strict.ts';

const at = (n: number) => '0x' + String(n).repeat(40), names = ['Bob', 'Tidal Design', '王'];
const c = { people: names.map((name, n) => ({ name, address: at(n + 1), since: 0 })), tokens: [{ symbol: 'USDX', address: at(9), decimals: 6 }], joined: true, confirmed: true, main: null } as any;
const units = (x: string) => BigInt(Math.round(Number(x) * 1e6));
/** Every payment that these words let through, without a second model. */
const pays = (text: string) => {
  const i = { id: 'x', text, at: 0, until: 9e9, uses: 1, max: null }, out: string[] = [];
  for (const amount of new Set(['0.5', '5', '6', '10', ...(text.match(/\d+(\.\d+)?/g) ?? [])])) for (const [n, name] of names.entries()) {
    const f = { account: 'pocket', maxFee: 1n, payment: { to: at(n + 1), asset: 'ETH', amount: units(amount), text: amount } } as any;
    try { if (covers(i, f, c, false, 1e9, units) === null && plain(i, f, c, 1e9, units) === null) out.push(`${amount} to ${name}`); } catch { /* refused */ }
  }
  return out;
};
const sum = (words: string) => { const odd = oddSum(words, c.people, c); if (odd) assert.match(odd, /^write the sum as one number.*Write it like: send 0.5 ETH to Bob$/); return odd ? 'refused' : 'fine'; };

test('a sum that would have to be calculated or limited is not paid', () => {
  for (const w of [
    "pay Bob 1e1 ETH", "pay Bob 5e3 ETH", "pay Bob 5E+3 ETH", "pay Bob 5e-3 ETH", "pay Bob 5 e3 ETH", "pay Bob 5x3 ETH", "pay Bob 5x10^3 ETH",
    "pay Bob 5*3 ETH", "pay Bob 2 x 3 ETH", "pay Bob 2 times 3 ETH", "pay Bob 5^3 ETH", "pay Bob 0x5 ETH", "pay Bob 0x10 ETH", "pay Bob 0b1 ETH",
    "pay Bob 10k5 ETH", "pay Bob 1h5 ETH", "pay Bob 0o5 ETH", "pay Bob 1_000 ETH", "pay Bob 1_005 ETH", "pay Bob 1'000 ETH", "pay Bob 1·5 ETH",
    "pay Bob 0٫5 ETH", "pay Bob 0。5 ETH", "pay Bob 0．5 ETH", "pay Bob 1 5 ETH", "pay Bob 1\u00a05 ETH", "pay Bob 1\u200b5 ETH", "pay Bob 1\n5 ETH",
    "pay Bob 0.\u20605 ETH", "pay Bob ½5 ETH", "pay Bob 1½ ETH", "pay Bob ²5 ETH", "pay Bob 5 thousand ETH", "pay Bob 5k ETH", "pay Bob 5K ETH",
    "给Bob转5万 ETH", "给Bob转十5 ETH", "给Bob转三百5 ETH", "给Bob转万5 ETH", "pay Bob twenty 5 ETH", "pay Bob twenty-5 ETH", "pay Bob minus 5 ETH",
    "pay Bob half of 5 ETH", "pay Bob a tenth of 5 ETH", "pay Bob zero point 5 ETH", "pay Bob 0 point 5 ETH", "pay Bob nought.5 ETH", "pay Bob .5 ETH", "pay Bob o.5 ETH",
    "pay Bob O.5 ETH", "pay Bob O,5 ETH", "pay Bob l5 ETH", "pay Bob I.5 ETH", "pay Bob 5% ETH", "pay Bob 10% of 5 ETH", "pay Bob 5 ETH/10",
    "pay Bob 5 ETH / 10", "pay Bob 5 ETH x 3", "pay Bob 5 ETH thousand", "pay Bob 5 ETH cents", "pay Bob $5 ETH", "pay Bob $5 in ETH", "pay Bob 5 USD of ETH",
    "pay Bob 1.000 ETH", "pay Bob 1.000.000 ETH", "pay Bob 0.1 ETH2", "pay Bob 5 ETHs",
    'pay Bob 5 ETH twice', 'pay Bob 5 ETH, two times', 'pay Bob 5 ETH minus the fee', 'pay Bob at most 5 ETH', 'pay Bob up to 5 ETH', 'pay Bob 5 ETH or less', 'pay Bob about 5 ETH', 'pay Bob 5 ETH plus the tip', 'pay Bob 5 ETH and 3 more', 'pay Bob a third of 5 ETH',
    'pay Bob the 5 ETH, but only half', 'pay Bob 5 ETH in cents', 'pay Bob ~5 ETH', 'pay Bob <5 ETH', 'pay Bob +5 ETH', 'pay Bob 5 ETH²', 'pay Bob 5 ETH*2', 'pay Bob 5 ETH - 10%', 'pay Bob 5 ETH per person', 'Half 5 ETH to Bob', 'pay Bob two 5 ETH',
    '给王转一半，5 ETH 的一半', '给王转 5 ETH 的一半', '给王转两次 5 ETH', '给王转 5 ETH 两次', '给王转 5 ETH，转两次', '给王转三百5 ETH', '给王最多转 5 ETH', '给王转大约 5 ETH', '给王转不超过 5 ETH', '给王转 5 ETH 左右', '给王转 5 ETH 的十分之一', '给王转 5 ETH 的三成', '给王转 5 ETH 减去手续费', '给王转 5 ETH 除以 10', '给王转半个 5 ETH', '给王转 5 ETH 以内', '给王转 5 ETH 打八折', '给王转第5 ETH', 'pay Bob 5 ETH worth of USDX', 'pay Bob 0 : 5e1 ETH', 'pay Bob 0:5 ETH', 'Send Half 5 ETH', 'Send Twenty 5 ETH', 'Pay Roughly 5 ETH', 'send over 5 ETH to Bob', 'pay Bob Smith Twenty 5 ETH', 'pay the twenty 5 ETH', 'send my third 5 ETH', 'pay Bob 5 ETH in USD', 'pay Bob 5 ETH in dollars', '给王转价值 5 ETH 的 USDX',
  ]) assert.deepEqual(pays(w), [], w);
});

test('a second number beside the sum is a range or a choice', () => {
  for (const w of [
    'send 5 to 6 ETH to Bob', 'send from 5 to 6 ETH to Bob', 'send Bob between 5 and 6 ETH', 'send Bob 5 and 6 ETH', 'send Bob 5 or 6 ETH', 'send Bob 5 for 6 ETH', 'send Bob 5 a 6 ETH', 'send Bob 5 is 6 ETH', 'send Bob 5 total 6 ETH', 'send Bob 5, just 6 ETH', 'send Bob 5: 6 ETH', 'send Bob 5 (6 ETH)', 'send Bob 5.5 to 6 ETH',
    'send Bob five to 6 ETH', 'send Bob one or 2 ETH', 'send Bob twenty to 30 ETH', '给王转5给6 ETH', '给王转5，转6 ETH', '给王转 5 是 6 ETH', '给王转5共6 ETH', '给王转5要6 ETH', '给王转5到6 ETH', '给王转五给6 ETH', 'send Bob 0 : 5 ETH',
    'send Bob 5 ETH to 6', 'send Bob 5 ETH or 6', 'send Bob 5 ETH and 6', 'send Bob 5 ETH to six', '给王转5 ETH 到 6', '给王转5 ETH 给 6', '给王转5 ETH 至 6', '给王转5 ETH 或六',
  ]) assert.deepEqual([sum(w), pays(w)], ['refused', []], w);
  for (const w of [
    'send Bob 5 ETH for 3 nights', 'invoice 12, total 5 ETH', 'invoice 12: 5 ETH', 'Bill no. 7: 5 ETH', 'Invoice #12: 5 ETH', 'Invoice #GS-2025-0417 Amount: 5 ETH', 'pay Bob for May 3 the 5 ETH', 'Bob fixed 2 doors, pay him 5 ETH', 'First, send 5 ETH to Bob', 'on the 3rd, pay Bob 5 ETH', 'Bob2 5 ETH',
    'send 5 ETH to 0x000000000000000000000000000000000000dEaD', '每月3号转 5 ETH 给王', '每月一号给王转 5 ETH', '一次，给王转 5 ETH', '3月给王 5 ETH', '给王转一下 5 ETH', 'Quick one: send 5 ETH to Bob',
  ]) assert.equal(sum(w), 'fine', w);
});

test('ordinary sentences with one plain number go on working', () => {
  for (const w of [
    'pay Bob 5 ETH', 'pay Bob 5 ETH.', 'pay Bob 5 eth', 'pay Bob 5ETH', 'send 5 ETH to Bob, thanks', 'Send Bob 5 ETH for lunch', 'send Bob exactly 5 ETH', '5 ETH to Bob', 'Bob gets 5 ETH.', 'Bob needs 5 ETH today', 'I owe Bob 5 ETH', 'send him 5 ETH, please',
    'pay Bob 5 ETH every month', '5 ETH every month to Bob', 'pay Bob 5 ETH each month', 'pay Bob 5 ETH per month', 'pay Bob 5 ETH monthly', 'pay Bob a monthly payment of 5 ETH', 'set up a monthly payment to Tidal Design of 5 ETH every month for a year', 'Pay the bill from Tidal Design, 5 ETH', 'invoice 12: 5 ETH', 'Bob2 5 ETH', 'pay the bakery 5 ETH', 'Pay Carol 5 ETH, 0x000000000000000000000000000000000000dEaD', 'send Ruth 5 ETH', 'pay Copper Works 5 ETH', 'send my wallet 5 ETH', '5 ETH home',
    'send Bob 5 ETH (for the roof)', 'send Bob 5 ETH 🙏', 'send Bob "5 ETH"', 'Total: 5 ETH', 'Bob: 5 ETH', 'send 5 ETH to Bob for a dinner for 3', 'send 5 ETH to Bob and tell me', 'send 5 ETH to 0x000000000000000000000000000000000000dEaD', 'send to 0x000000000000000000000000000000000000dEaD 5 ETH', 'send 5 ETH 0x000000000000000000000000000000000000dEaD',
    '给王转 5 ETH', '给王转5ETH', '给Bob转5ETH', '转 5 ETH 给王', '把 5 ETH 转给王', '给王付款 5 ETH，谢谢', '每月给王转 5 ETH', '给王每个月转 5 ETH', '给王转 5 ETH，每月一次', '给王转 5 ETH 吧', '王需要 5 ETH', '给王转 5 个 ETH', '给王 5 ETH 的房租', '请帮我转给王 5 ETH，他急用', '5 ETH 给王',
  ]) assert.equal(sum(w), 'fine', w);
  assert.equal(sum('Send Bob 5 ETH and Tidal Design 7 USDX'), 'fine');
  for (const w of ['send Bob 0.125 ETH', 'send Bob 1500 USDX', 'send Bob 1.5 ETH']) assert.equal(sum(w), 'fine', w);
});
