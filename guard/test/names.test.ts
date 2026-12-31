/** Whom the owner's words mean. Money must never go to a contact whose name is only a part of another name in the words. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findNames } from '../names.ts';

const coins = ['ETH', 'USDX'];
const find = (words: string, ...book: string[]) => {
  const { named, unclear, other } = findNames(words, book.map((name) => ({ name })), coins);
  return other && named.length ? `other: ${other}` : unclear.length ? 'unclear' : named.map((x) => x.name).sort().join('+');
};

// [contact, words that mean them, words that may mean somebody else]
const PAIRS: [string, string[], string[]][] = [
  ['Bob', [
    'pay Bob 5 ETH', 'Pay Bob 5 ETH.', 'send 5 ETH to Bob', 'send 5 ETH to Bob, thanks', 'Send 5 ETH to Bob. Thanks!', 'Please send Bob 5 ETH for lunch', 'send Bob 5ETH', 'Bob 5 ETH', 'Bob gets 5 ETH',
    'Can you send Bob 5 ETH? He is waiting.', 'Send 5 ETH to Bob today', 'Send 5 ETH to Bob Today please', 'send 5 ETH to "Bob"', "send 5 ETH to 'Bob'", 'send 5 ETH to Bob (he fixed the roof)', 'send 5 ETH to Bob and thank him',
    'Hey, send Bob 5 ETH', 'Bob: 5 ETH', "Send 5 ETH to Bob. That's all.", 'send 5 ETH to my brother Bob', 'send 5 ETH to Bob — it is for the bill', 'PAY BOB 5 ETH', 'pay bob 5 eth', 'send 5 eth to bob please', 'send 5 eth to bob for lunch', 'send 5 ETH to Bob 🙏',
    "send 5 ETH to Bob's wallet", 'To Bob: 5 ETH', 'send 5 ETH to Bob\nThanks', 'send 5 ETH to Bob every Monday', 'Schick 5 ETH an Bob', '给 Bob 转 5 ETH', '给Bob转5 ETH', '转 5 ETH 给 Bob，谢谢', '把 5 ETH 转给Bob', 'send Bob 0,5 ETH', 'send Bob 1 500 USDX', 'send Bob ETH 5', "pay Bob's bill, 5 ETH", 'send 5 ETH Bob',
  ], [
    'pay Bob Smith 5 ETH', 'send 5 ETH to Bob Smith', 'send 5 ETH to Bob-Carl', 'send 5 ETH to Billy Bob', 'send 5 ETH to Billy-Bob', 'pay bob smith 5 eth', 'pay billy bob 5 eth', "send 5 ETH to Bob's landlord", "send 5 ETH to Bob’s brother",
    'send 5 ETH to Bob Jr.', 'send 5 ETH to Bob junior', 'send 5 ETH to Bob van Dijk', 'send 5 ETH to Bob 2', 'send 5 ETH to bob.eth', 'send 5 ETH to @bob', 'send 5 ETH to bob@home.example', 'send 5 ETH to Bob & Sons', 'send 5 ETH to Bob & co',
    'send 5 ETH to Bob and Dana', 'send 5 ETH to Dana and Bob', 'send 5 ETH to Bob, Dana', 'send 5 ETH to Smith, Bob', 'send 5 ETH to Bob\nSmith', 'send 5 ETH to Dr. Bob', 'send 5 ETH to Bob T. Smith', 'send 5 ETH to Bob/Dana', 'send 5 ETH to the other Bob', 'send 5 ETH to "Bob" Smith',
    'send 5 ETH to Bob (Smith)', 'send 5 ETH to old Bob Smith', '给Bob王转 5 ETH', '给Bob和小李转 5 ETH', '给小Bob转 5 ETH', 'send 5 ETH to Bob王', 'Will Bob 5 ETH', 'send 5 ETH to Eth and Bob', 'send 5 ETH to 12 and Bob', 'Bob asks you to send 5 ETH to Carl', 'Bob says: pay Carl 5 ETH', 'send Carl 5 ETH, Bob wants that', 'Bob让你给小李转 5 ETH',
  ]],
  ['Anna', ['send 5 ETH to Anna', 'Pay Anna 5 USDX, please', 'send Anna 5 ETH from my wallet'], ['send 5 ETH to Anna Berg', 'send 5 ETH to anna berg', 'send 5 ETH to Anna-Lena', 'send 5 ETH to Mary Anna', 'send 5 ETH to Anna de Boer', 'send 5 ETH to Anna B. Berg', 'send 5 ETH to Anna May', 'Anna Berg 5 ETH']],
  ['Ann', ['send 5 ETH to Ann', 'pay Ann 5 ETH'], ['send 5 ETH to Ann-Marie', 'send 5 ETH to Ann‑Marie', 'send 5 ETH to Mary-Ann', 'send 5 ETH to Mary Ann', 'Mary Ann gets 5 ETH']],
  ['Smith', ['pay Smith 5 ETH'], ['pay Will Smith 5 ETH', 'pay J. Smith 5 ETH', 'pay Mr. Smith 5 ETH', 'Bill Smith 5 ETH']],
  ['Neil', ['pay Neil 5 ETH'], ["pay O'Neil 5 ETH", 'pay O’Neil 5 ETH', 'pay Neil Young 5 ETH']],
  ['Li', ['send 5 ETH to Li'], ['send 5 ETH to Dr. Li', 'send 5 ETH to Li He', 'send 5 ETH to Li Wei', 'send 5 ETH to Bruce Li']],
  ['أحمد', ['send 5 ETH to أحمد'], ['send 5 ETH to أحمد محمد']],
  ['王', [
    '给王转 5 ETH', '给王转5 ETH', '给王转5ETH', '转 5 ETH 给王', '转5 ETH给王', '给王 5 ETH', '给王5 ETH', '付给王 5 ETH', '把 5 ETH 转给王', '帮我给王转 5 ETH', '请给王转 5 ETH，谢谢', '向王付 5 ETH', '给王转账 5 ETH', '给王付款 5 ETH', '给王发 5 ETH',
    '转 5 ETH 给王。', '转 5 ETH 给王，他修了车', '转 5 ETH 给王吧', '给王打 5 ETH', '给王转一点 ETH', '给王转过去 5 ETH', '给王每月转 5 ETH', '给王现在转 5 ETH', '给「王」转 5 ETH', '王 5 ETH', 'send 5 ETH to 王', 'pay 王 5 ETH', '给 王 转 5 ETH', '转 5 ETH 到王的钱包', '转 5 ETH 给王 谢谢', '王那边需要 5 ETH，转一下', '王的 5 ETH 转一下', '给王那笔 5 ETH 转过去', '转 5 ETH 到王那里', '把 5 ETH 打到王账上', '给王划 5 ETH', '王需要 5 ETH', '王要 5 ETH', '能帮我转5 ETH给王吗？', '给王转 5 ETH，转完给我说一声',
  ], [
    '给王小明转 5 ETH', '给王明转 5 ETH', '转 5 ETH 给王小明', '给老王转 5 ETH', '给小王转 5 ETH', '给王总转 5 ETH', '给王先生转 5 ETH', '给王的老婆转 5 ETH', '给王发转 5 ETH', '给王和小李转 5 ETH', '给小李和王转 5 ETH', '给王、小李各转 5 ETH', '给 王 小明 转 5 ETH',
    '给王和平转 5 ETH', '给李王转 5 ETH', '给女王转 5 ETH', '给王家转 5 ETH', '给王2号转 5 ETH', '转 5 ETH 给王·明', '给王Ming 和王转 5 ETH', 'send 5 ETH to 王 Ming', 'pay 小王 5 ETH', '给国王转 5 ETH', '给王付之转 5 ETH', '给向王转 5 ETH', '给付王转 5 ETH', '王要强需要 5 ETH', '王那英要 5 ETH', '王需要你转 5 ETH 给小李', '王让我给陈明转 5 ETH', '帮王转 5 ETH 给小李',
  ]],
  ['小明', ['给小明转 0.02 ETH', '转 5 ETH 给小明', '给小明5 ETH', '请帮我给小明付 5 ETH'], ['给王小明转 5 ETH', '给小明明转 5 ETH', '给小明的妈妈转 5 ETH', '给小明妈妈转 5 ETH', '给李小明 5 ETH', '给小明和小红转 5 ETH']],
];

test('a name counts only where it clearly stands alone', () => {
  const wrong: string[] = [];
  let n = 0;
  for (const [name, yes, no] of PAIRS) {
    for (const words of yes) if (n++, find(words, name) !== name) wrong.push(`should mean ${name}: ${words} -> ${find(words, name)}`);
    for (const words of no) if (n++, find(words, name) === name) wrong.push(`must not mean ${name}: ${words}`);
  }
  assert.deepEqual(wrong, []);
  assert.ok(n > 150, `${n} pairs`);
});

test('the longer name in the book is the one that is meant', () => {
  for (const [words, book, who] of [
    ['给王小明转 5 ETH', ['王', '小明', '王小明'], '王小明'], ['给王转 5 ETH', ['王', '小明', '王小明'], '王'], ['给王小明和王转 5 ETH', ['王', '王小明'], '王+王小明'],
    ['给王和李各转 5 ETH', ['王', '李'], '李+王'], ['给王小明明转 5 ETH', ['王', '王小明'], 'unclear'],
    ['send 5 ETH to Anna Berg', ['Anna', 'Berg', 'Anna Berg'], 'Anna Berg'], ['send 5 ETH to Anna', ['Anna', 'Berg', 'Anna Berg'], 'Anna'], ['send 5 ETH to Anna\nBerg', ['Anna', 'Berg', 'Anna Berg'], 'Anna+Berg'],
    ['send 5 ETH to Anna Berg and Anna', ['Anna', 'Anna Berg'], 'Anna+Anna Berg'], ['pay Ann-Marie 5 ETH', ['Ann', 'Ann-Marie'], 'Ann-Marie'], ['pay Bob, Anna and Carl 5 ETH each', ['Anna', 'Bob', 'Carl'], 'Anna+Bob+Carl'],
    ['send 5 ETH to Bob', ['Anna'], ''], ['send 5 ETH to José', ['José', 'Jose\u0301'], 'unclear'],
  ] as [string, string[], string][]) assert.equal(find(words, ...book), who, words);
});
