/**
 * Whether a sum in the owner's words is one plain number that means itself. Nothing is calculated here: "half of 5 ETH",
 * "2 x 3 ETH", "5 ETH / 10", "at most 5 ETH" are refused. Directly before and after the sum only words of ordinary payment
 * sentences may stand. So an unknown way of calculating is refused too, and an unknown harmless word costs a question.
 */
import { fold, maskNames } from './names.ts';

const N = '\ue000'; // stands for a name of the address book
const set = (s: string) => new Set(s.split(' '));
const PAY = 'send sending pay paying give transfer transferring wire forward refund repay';
const BEFORE = set(`${PAY} wallet account home him her them me us it the my your this that these a an exactly to for with is was are be costs cost gets get receive receives needs need wants want owe owes owed please pls and also total amount due sum price fee bill invoice payable again now today payment back ether shoot off on sure like just usual same monthly weekly daily yearly expecting expects`);
/** "payment of 5 ETH", and not "half of 5 ETH". */
const OF = set('payment sum amount total bill invoice price fee deposit transfer refund share tip gift donation loan rent');
const AFTER = set('sent goes go home needs should when pay to for from today tomorrow tonight now right immediately asap every each monthly weekly daily yearly again please pls thanks thank thx cheers via by at on in into as because so since out back over it is was due payable straight directly quickly this that i he she they we my his her their the an');
/** Anywhere in the words: these change what a number means, also at some distance. */
const COUNTS = /(?<![\p{L}\p{N}])(half|halve[ds]?|(?:a|one|two) thirds?|fraction|portion|quarter|tenth|fifth|percent|per cent|times|twice|thrice|double[ds]?|triple[ds]?|multipl\p{L}*|divide\p{L}*|minus|plus|worth|(?:in|into|as|for) (?:usd\p{L}*|dollars?|eur|euros?|rmb|cny|yuan)|dozen|hundreds?|thousands?|millions?|cents?|maximum|minimum|max|min|up to|(?:about|around|almost|nearly|roughly|approximately|circa|under|below|over|above)(?= \d| $)|at most|at least|no more than|not more than|less than|more than)(?![\p{L}\p{N}])|%|[×÷‰]|\p{N}\s*x(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])x\s*\p{N}|[两二三四五六七八九十几多\d]\s*次|[一两二三四五六七八九十几多\d]\s*[倍成折]|[次倍]数|一半|半[个枚]|减半|对半|平分|均分|平均|分之|除以|乘|减去|扣掉|扣除|加上|再加|左右|大约|大概|差不多|最多|最少|至多|至少|等值|价值|换成|不超过|不多于|以内|以下|以上|上限/iu;
const NUMBER = /^((one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|((thir|four|fif|six|seven|eigh|nine)teen|(twen|thir|for|fif|six|seven|eigh|nine)ty))|first|second|third|(four|fif|six|seven|eigh|nin|ten|eleven|twelf|(thir|four|fif|six|seven|eigh|nine)teen|(twen|thir|for|fif|six|seven|eigh|nine)tie)th|(million|billion|thousand|hundred)\p{L}*)$/u;
/** Directly before a sum in Chinese, and directly after one. */
const HAN_BEFORE = /(?:[转付发送打汇给划还欠要收把将是共的去来出笔这]|转账|付款|汇款|打款|需要|支付|安排|一下|麻烦|现在|马上|总共|金额|收到|进账|转进|急需|有笔|[转付发打]个|[天周月年])$/u;
const HAN_AFTER = /^(?:[给到过去来进吧啊呢啦吗了呗哦转付发打汇划作当用你请帮就先让]|的(?![一两二三四五六七八九十几半百千万零\d])|谢谢|多谢|麻烦|每[天周月年]|每个月|现在|今天|明天|马上|尽快|赶紧|立刻|还没|还给|别忘|记得|安排|处理|地址|直接|作为|是|这件事|好[吗不了])/u;

/** The words, with every name of the address book as one sign and every address without its digits. */
export const forSums = (text: string, people: { name: string }[]) => maskNames(fold(text), people).replace(/0x[0-9a-f]+/gi, (x) => 'x'.repeat(x.length));

/** A name such as "Half" or "Twenty" would hide a word that changes a sum. "Max" may stay: words that hold it as a limit then name two people. */
export const countsAsSum = (name: string) => COUNTS.test(name.replace(/(?<!\p{L})(max|min)(?!\p{L})|(?<!\p{N}\s*)%/giu, '')) || NUMBER.test(name.toLowerCase());

/**
 * A second number without a coin makes a range or a choice: "5 to 6 ETH", "between 5 and 6 ETH", "转5给6 ETH", "5 ETH to 6". Before the
 * sum it counts with at most one word or sign between, after it only with a joining word. "invoice 12: 5 ETH" and "May 3: 5 ETH" are none.
 */
const CARDINAL = '(?:(?<!(?:quick|this|that|last|next|the) )one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|hundred|thousand)(?![\\p{L}\\p{N}])';
const NUM = `(?:(?<![A-Za-z\\p{N}.,])\\p{N}[\\p{N}.,]*(?![A-Za-z\\p{N}])|(?<![\\p{L}\\p{N}])${CARDINAL}|(?<=^|[^\\p{Script=Han}]|[转付发送打汇给要])[一二两三四五六七八九十百千万]+)`;
const SIGNS = '[^\\p{L}\\p{N}\\ue000]*';
const SECOND_BEFORE = new RegExp(`${NUM}(?!\\s*[号日月天点次个年周人份张笔楼下])${SIGNS}(\\p{Script=Han}{1,2}|[\\p{L}\\p{M}']+|\\ue000)?${SIGNS}$`, 'iu');
const SECOND_AFTER = new RegExp(`^${SIGNS}(?:(?:to|or|and|till|until|到|至|或|和)${SIGNS}${NUM}|给\\s*\\p{N})`, 'iu');
const NUMBERED = /(?:(?<!\p{L})(?:invoice|bill|order|number|no|nr|room|flat|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|january|february|march|april|may|june|july|august|september|october|november|december)|#|发票|账单|订单|编号)[\s.:#]*(?:[\p{L}\p{N}]+-)*$/iu;

function secondNumber(before: string, after: string, coins: string[]): boolean {
  const m = SECOND_BEFORE.exec(before);
  // With a coin of its own it is another sum, and that is counted elsewhere.
  if (m && !coins.includes((m[1] ?? '').toUpperCase()) && !NUMBERED.test(before.slice(0, m.index))) return true;
  return SECOND_AFTER.test(after);
}

/** `before` and `after` are all the words around the sum with its coin. */
export function plainSum(before: string, after: string, coins: string[]): boolean {
  if (secondNumber(before, after, coins)) return false;
  if (COUNTS.test(before) || COUNTS.test(after)) return false;
  return clearBefore(before) && clearAfter(after);
}

function clearBefore(b: string): boolean {
  // Between the sum and what is before it: a space, or signs that end or open a part of a sentence.
  const [, word, gap] = /([\p{L}\p{M}\p{N}']*|\ue000)([^\p{L}\p{M}\p{N}\ue000]*)$/u.exec(b)!;
  if (!/^[\s,:;.!?()[\]"'“”‘’「」『』（），。：；！？…—–\-\p{Extended_Pictographic}]*$/u.test(gap)) return false;
  if (word === '' || word === N) return true;
  // "invoice 12: 5 ETH" and "Bob2 5 ETH", but not "0. 5 ETH" or "转0. 5 ETH".
  if (/\p{N}$/u.test(word) && !/^x{42}$/.test(word)) return /^\p{Lu}\p{Ll}+\d+$/u.test(word) && !gap.trim() ? gap !== '' : /\s/.test(gap) && /[:;()=!?"]/.test(gap);
  if (/^\p{Script=Han}/u.test(word.at(-1)!)) return HAN_BEFORE.test(word) || /[，。：；！？,:;!?.\n]/.test(gap);
  if (gap === '') return false;
  const small = word.toLowerCase();
  if (/^x{42}$/.test(word) || BEFORE.has(small)) return true;
  if (small === 'of') {
    const of = /([\p{L}\ue000]*)\s*$/u.exec(b.slice(0, b.length - gap.length - word.length))![1].toLowerCase();
    return of.endsWith(N) || OF.has(of); // "a payment to Bob of 5 ETH"
  }
  // "pay the bakery 5 ETH", "pay Carol 5 ETH, 0x...": whom the owner calls so is checked with the address.
  if (!NUMBER.test(small) && /(?<![\p{L}\p{N}])([Ss]end|[Pp]ay|[Gg]ive) (\p{Lu}\p{Ll}+ ){0,2}\p{Lu}\p{Ll}+ $/u.test(b)) return true;
  if (!NUMBER.test(small) && /(?<![\p{L}\p{N}])(send|pay|give) (the|my|our) $/iu.test(b.slice(0, b.length - gap.length - word.length))) return true;
  return /[,:;.!?(\n—–]/.test(gap); // another part of the sentence; COUNTS was looked at already
}

function clearAfter(a: string): boolean {
  const [, gap, word] = /^([^\p{L}\p{M}\p{N}\ue000]*)([\p{L}\p{M}\p{N}']*|\ue000)/u.exec(a)!;
  if (!/^[\s,:;.!?()[\]"'“”‘’「」『』（），。：；！？…—–\-\p{Extended_Pictographic}\ufe0f\u200d]*$/u.test(gap)) return false;
  if (word === '' || word === N) return true;
  if (/^\p{Script=Han}/u.test(word)) return HAN_AFTER.test(word) || /[，。：；！？,:;!?.\n]/.test(gap);
  if (/^\p{N}/u.test(word)) return false;
  const small = word.toLowerCase();
  if (gap === '' || /^-/.test(gap)) return false;
  if (/^x{42}$/.test(word) || AFTER.has(small)) return true;
  const next = /^\s*([\p{L}\p{N}\ue000]*)/u.exec(a.slice(gap.length + word.length))![1].toLowerCase();
  if (small === 'per') return /^(day|week|month|quarter|year)$/.test(next);
  if (small === 'and') return next.startsWith(N) || /^(tell|let|thank|then|say|write|keep|make|repeat)$/.test(next);
  return /[,:;.!?(\n—–]/.test(gap);
}
