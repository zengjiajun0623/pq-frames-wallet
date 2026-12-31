/**
 * The front page: make a wallet, get test ETH, pay. One thing per screen. The account is born with a post-quantum key, so
 * no old key ever exists. The key stays on this phone only if a passkey can encrypt it (lock.ts); else the words are
 * typed for each payment. Tokens, new words and the agent live on the other two pages.
 */
import { checksum, equal, fromHex, parseAddress, parseUnits, toHex, type Bytes } from '../src/bytes.ts';
import type { Account } from '../src/account.ts';
import { birthAddress } from '../src/birth.ts';
import { newPhrase, normalizePhrase } from '../src/keys.ts';
import { txHash } from '../src/frametx.ts';
import { LeanSphincs } from '../src/leansphincs.ts';
import { Wallet, type Key, type Pending, type Plan } from '../src/wallet.ts';
import { readVault } from '../vault/vault.ts';
import { walletCode } from '../box/box.ts';
import { canLock, dropPaperKey, elsewhere, holdsKey, newLock, onPhone, record, recordSlot, seal, unlock, type Lock, type Saved } from './lock.ts';
import { button, connection, errorLine, eth, explorer, field, frameList, h, kept, link, mono, net, p, rows, rpc, sentence, show as draw, store, type Child } from './ui.ts';
import wasm from '../src/leansphincs.wasm';

declare const WELCOME: string;
let wallet: Wallet;
/** Words that may be on paper already, but open nothing yet. */
let unfinished = false;

const slot = recordSlot(net.id);
const saved = () => record(store, net.id);
const save = (s: Saved) => { store.setItem(slot, JSON.stringify(s)); store.setItem('address', checksum(fromHex(s.address))); };
const about = (address: string) => `${net.id}:${address}`;
const title = (text: string) => h('h2', {}, text);
const quiet = (...c: Child[]) => h('p', { className: 'dim' }, ...c);
const small = (text: string, job: () => unknown, error: HTMLElement) => button(text, job, error, false);
/** Six decimals are enough to read; a fee is rounded up, a balance down. */
const short = (n: bigint, up = false) => eth(((n + (up ? 10n ** 12n - 1n : 0n)) / 10n ** 12n) * 10n ** 12n);
/** Too little for one payment. A stranger may create the account with 1 wei; the owner still gets the test ETH. */
const DUST = 10n ** 13n;
const wait = (ms: number) => rpc.pace.wait(ms);
/** All visitors share one day's worth of requests. So nothing is asked while nobody looks; some phones never say that a page is visible again, but then a tap wakes it. */
const asleep = () => document.hidden && !document.hasFocus();
async function pause(ms: number) {
  const off = new AbortController();
  const back = new Promise<void>((ok) => { for (const e of ['visibilitychange', 'focus', 'pageshow', 'asked', 'pointerdown']) addEventListener(e, () => { if (asleep() === (e === 'pointerdown')) ok(); }, { signal: off.signal }); });
  await Promise.race([wait(ms), back]);
  if (asleep()) await back;
  off.abort();
  await wait(0); // after a refusal the pace holds for this too
}

// ---- the phone's Back button: one step back to the start, never out of the site ----

let deep = false;
/** A screen that Back leaves again. */
function screen(...c: Child[]) {
  if (!deep) history.pushState(1, '');
  deep = true;
  draw(h('section', {}, ...c));
}
function top(...c: Child[]) {
  if (deep) history.back(); // its popstate finds `deep` false and does nothing
  deep = false;
  draw(...c);
}
addEventListener('popstate', () => {
  if (!deep) return;
  if (document.body.inert || (unfinished && !confirm('Leave now? The words you wrote down will not open anything.'))) return history.pushState(1, '');
  deep = unfinished = false;
  void start();
});
addEventListener('beforeunload', (e) => { if (unfinished) e.preventDefault(); });

// ---- start ----

function start(): unknown {
  unfinished = false;
  if (saved()) return home();
  const error = errorLine();
  const invited = agentLink();
  top(h('section', { className: 'hero' }, title('An Ethereum wallet built to survive quantum and frontier AI development.'),
    invited ? p('Your agent has set up its side. Make the wallet first, then connect the two.') : null,
    button('Create my wallet', () => create(), error), error,
    quiet('Takes about five minutes. You need a pen and paper.'),
    invited ? null : button('Let my agent set it up', () => agentLine(), error, false), small('I already have one', () => restore(), error)),
  quiet('This is a test network: the money in it is worth nothing. ', h('a', { href: './upgrade.html' }, 'Upgrade an old account')));
}

/** Any agent with a shell finds the rest at /llms.txt. */
function agentLine() {
  const line = `Set up a wallet for us: ${location.origin}`;
  const error = errorLine();
  const copied = h('p', { role: 'status' });
  screen(title('Let my agent set it up'), p('Send this to your AI agent. It needs to be one that can run commands on a computer, such as Claude Code.'), h('p', { className: 'command' }, line),
    button('Copy the line', async () => { await navigator.clipboard.writeText(line); copied.textContent = 'Copied.'; }, error), copied, error,
    p('It sets up its own side and sends you a link. Open that link on your phone, not on the computer your agent runs on. Your agent never asks for your 24 words.'), small('Back', start, error));
}

// ---- a new wallet ----

async function create() {
  const phrase = newPhrase();
  const key = wallet.key(phrase);
  await lockScreen((lock) => words(phrase, key, lock));
}

/** The lock comes first, but nothing is stored before the words are checked. */
async function lockScreen(next: (lock: Lock | null) => unknown) {
  const error = errorLine();
  const help = h('div');
  const without = 'Then this page keeps no key: you type your 24 words each time you pay.';
  if (!kept || !(await canLock())) {
    if (onPhone) return screen(...elsewhere(location.href, without, () => next(null)));
    return screen(title('This browser cannot lock a key'), p('So it will not keep yours. You type your 24 words each time you pay. On a phone with Face ID or a fingerprint you do not have to.'),
      button('Go on', () => next(null), error), error);
  }
  screen(title('Lock it with this phone'), p('Your phone will ask for your face, fingerprint or screen lock each time this wallet signs.'),
    button('Lock with this phone', async () => {
      const lock = await newLock().catch((e: Error) => {
        if (onPhone) help.replaceChildren(...elsewhere(location.href, without, () => next(null), true));
        throw e;
      });
      if (lock) return next(lock);
      if (onPhone) return screen(...elsewhere(location.href, without, () => next(null)));
      screen(title('This phone cannot lock the key'), p('Its passkeys cannot encrypt, so the page will not keep your key. You type your 24 words each time you pay.'), button('Go on', () => next(null), error), error);
    }, error), small('Back', start, error), error, help);
}

function words(phrase: string, key: Key, lock: Lock | null, note = '') {
  unfinished = true;
  const list = phrase.split(' ');
  const error = errorLine();
  screen(title('Write down these 24 words'), note ? h('p', { className: 'error', role: 'alert' }, note) : null, p('On paper, with the numbers. They are English words. You need them if you lose this phone. Anyone who sees them can take your money.'),
    h('ol', { className: 'words two', id: 'phrase' }, list.map((w) => h('li', {}, w))),
    button('I wrote them down', () => quiz(list, pick(4), () => finish(phrase, key, lock), (note) => words(phrase, key, lock, note)), error), error);
}
/** So many different positions out of 24, in random order. */
const pick = (n: number, from = 24) => {
  const all = [...Array(from).keys()];
  return Array.from({ length: n }, () => all.splice(crypto.getRandomValues(new Uint32Array(1))[0] % all.length, 1)[0]);
};
function quiz(list: string[], left: number[], done: () => unknown, back: (note?: string) => unknown) {
  const at = left[0];
  const error = errorLine();
  const others = [...new Set(list)].filter((w) => w !== list[at]);
  const options = [list[at], ...pick(5, others.length).map((i) => others[i])];
  screen(title(`Tap word number ${at + 1}`), p(`From your paper. ${left.length === 1 ? 'Last one.' : `${left.length} to go.`}`),
    h('div', { className: 'choices' }, pick(6, 6).map((i) => small(options[i], () => {
      // Back to the words, and then four other ones: guessing does not get through.
      if (options[i] !== list[at]) return back(`“${options[i]}” is not word ${at + 1}. Compare your paper with this list.`);
      return left.length > 1 ? quiz(list, left.slice(1), done, back) : done();
    }, error))), error, small('Show the words again', () => back(), error));
}

async function finish(phrase: string, key: Key, lock: Lock | null, address = birthAddress(key.publicKey, net)) {
  wallet.proveBackup(phrase, key.publicKey);
  const hex = toHex(address);
  if ((saved()?.address ?? hex) !== hex) throw new Error('this phone has another wallet already, made in another tab, so nothing was changed. The words of this one open nothing yet');
  save({ address: hex, publicKey: toHex(key.publicKey), locked: lock && (await seal(lock, key.seed, about(hex))) });
  void navigator.storage?.persist?.();
  return start();
}

// ---- an existing wallet ----

function restore(note = '') {
  const typed = field('words', 'Your 24 words', {}, 'textarea');
  const known = saved()?.address ?? '';
  const where = field('address', 'Address', { value: known && checksum(fromHex(known)) });
  const error = errorLine();
  screen(title('Open my wallet'), note ? p(note) : null, typed.box,
    h('details', { open: !!known }, h('summary', {}, 'I changed my words once, or upgraded an old account'), p('Then the words alone do not lead to the wallet. Enter its address too.'), where.box),
    button('Open', async () => {
      const phrase = normalizePhrase(typed.input.value);
      const key = wallet.key(phrase);
      const address = where.input.value.trim() ? parseAddress(where.input.value) : birthAddress(key.publicKey, net);
      const a = await wallet.read(address);
      if (a.kind === 'other') {
        const v = await readVault(rpc, net, address);
        if (!equal(v.keys[2], key.publicKey)) throw new Error('these words do not open the wallet at this address');
        save({ address: toHex(address), publicKey: toHex(key.publicKey), locked: null }); // this phone must not keep the paper key
        if (holdsKey(store, net.id, address, v.keys[0], (seed) => wallet.lean.publicKey(seed))) return threeKeys(address);
        // Only for the next page, encrypted, in this tab, and used once: so the words are typed once and not twice.
        return lockScreen(async (lock) => { if (lock) sessionStorage.setItem('paper', JSON.stringify({ ...(await seal(lock, key.seed, about(toHex(address)))), at: Date.now() })); return threeKeys(address); });
      }
      if (a.kind === 'pq' ? !equal(a.key!, key.publicKey) : !equal(address, birthAddress(key.publicKey, net))) throw new Error('these words do not open the wallet at this address');
      if (a.kind !== 'pq' && a.balance === 0n) throw new Error('there is no wallet for these words yet. If you ever changed your words, open the line above and enter the address');
      await lockScreen((lock) => finish(phrase, key, lock, address));
    }, error), error);
}
async function threeKeys(address: Bytes) {
  const { balance } = await wallet.read(address);
  const s = saved();
  const spending = s?.pocket ? (await wallet.read(fromHex(s.pocket))).balance : null;
  store.setItem('address', checksum(address));
  const publicKey = (seed: Bytes) => wallet.lean.publicKey(seed);
  const v = await readVault(rpc, net, address);
  dropPaperKey(store, net.id, v, publicKey);
  const lost = !holdsKey(store, net.id, address, v.keys[0], publicKey);
  const soon = lost && s?.until && s.until * 1000 > Date.now();
  const day2 = lost && s?.until && !soon;
  if (!lost && s?.until) save({ ...s, until: undefined });
  top(h('section', {}, title(spending === null ? 'Your wallet' : 'Your savings'), h('p', { id: 'balance', className: 'big' }, short(balance)), p(lost ? soon ? `Your agent signs the key of this phone from ${new Date(s.until! * 1000).toLocaleString()}. Come back then, with your paper.` : day2 ? 'The waiting time is over. Finish now: you need your paper and your agent, and it takes a few minutes.' : 'This phone has no key of your wallet yet, so it cannot pay. A lost phone keeps its key until you put this one in its place.' : 'It has three keys: this phone, your agent and your paper. Any two must sign.'),
    h('a', { className: soon ? 'button plain' : 'button', href: `./agent.html#${lost ? 'lost' : 'open'}=${toHex(address)}` }, day2 ? 'Finish' : lost ? 'Use this phone instead of the lost one' : 'Send or approve'), p('Address'), h('p', { className: 'command', id: 'mine' }, checksum(address))),
  spending === null ? null : h('section', {}, title('Your agent’s spending money'), h('p', { id: 'spending', className: 'big' }, short(spending)), p('It can spend this without asking you. When it runs low, it sends you a link to fill it up.')),
  s ? small('Settings', () => settings(s), errorLine()) : null);
}

// ---- the wallet ----

function home(said = '') {
  const s = saved()!;
  const address = fromHex(s.address);
  const error = errorLine();
  const balance = h('p', { id: 'balance', className: 'big' }, '…');
  const state = h('p', { id: 'state', role: 'status' }, said);
  const gift = button('Get test ETH', () => welcome(s, state).catch((e: Error) => {
    // Our service may have run dry. The network's own faucet asks for a captcha, and ours then only has to create the account.
    if (net.faucet) elsewhere.replaceChildren(p('You can also get test ETH from the network’s own faucet. Copy your address, paste it there, ask for at least 0.0015, and come back here.'),
      button('Copy my address', () => navigator.clipboard.writeText(checksum(address)), error, false), ' ', link(net.faucet, 'Open the faucet'));
    throw e;
  }), error);
  const elsewhere = h('div', { id: 'elsewhere' });
  const pay = button('Send', () => send(s), error);
  const looked = small('I have looked, it is fine', () => { wallet.forget(address, wallet.pending(address)!); return home(); }, error);
  pay.disabled = gift.hidden = looked.hidden = true;
  const invited = agentLink();
  const agent = h('section', { hidden: true }, title(invited ? 'Next: connect your agent' : 'Give my agent a key'),
    p(invited ? 'Your agent is waiting. You compare one short code, and tap once.' : 'Your AI agent can prepare payments, and you approve them with one tap. Alone it can only spend what you give it for that.'),
    h('a', { className: invited ? 'button' : 'button plain', href: `./agent.html${invited}` }, invited ? 'Connect my agent' : 'Set it up'));
  top(h('section', {}, title('Your wallet'), balance, state, looked, gift, elsewhere, h('div', {}, pay, small('Receive', () => receive(s), error)), error), agent, small('Settings', () => settings(s), error));

  void (async () => {
    const quick = Date.now() + 60_000;
    for (let first = true; balance.isConnected; first = false) {
      const under = wallet.pending(address);
      if (!first) await pause(Date.now() < quick || state.dataset.is === 'gift' || (under && !under.is) ? 4000 : 30_000);
      try {
        const a = await wallet.read(address);
        if (!balance.isConnected) return;
        if (a.kind === 'other') return await threeKeys(address);
        if (a.kind === 'pq' && toHex(a.key!) !== s.publicKey) return restore('The words of this wallet were changed. Enter the new ones.');
        balance.textContent = short(a.balance);
        const born = a.kind === 'pq';
        const under = wallet.pending(address);
        if (under && !under.is) {
          const o = await wallet.follow(address, under);
          if (o.is === 'done') save({ ...saved()!, last: undefined });
          state.textContent = ending(o) ?? 'Your last transaction is on its way.';
        } else if (under?.is === 'unclear') state.textContent = ending({ is: 'unclear' })!;
        else if (born && a.balance > DUST && state.dataset.is === 'gift') { state.textContent = 'Your test ETH is here.'; delete state.dataset.is; }
        looked.hidden = wallet.pending(address)?.is !== 'unclear';
        gift.hidden = born && a.balance > DUST;
        if (a.balance > DUST) elsewhere.replaceChildren();
        if (!born && a.balance > DUST && !state.textContent) state.textContent = 'Your money is here. One step is left before you can send: the wallet must be set up on the network. We do that for you, free.';
        gift.textContent = a.balance > DUST ? 'Finish setting up' : 'Get test ETH';
        gift.className = 'main';
        pay.className = gift.hidden ? 'main' : '';
        pay.disabled = !gift.hidden || !!wallet.pending(address) && !wallet.pending(address)!.is;
        agent.hidden = !gift.hidden || !(invited || s.paid);
        if (/^No clear answer/.test(error.textContent!)) error.textContent = '';
      } catch (e) {
        error.textContent = `No clear answer from the network. Trying again. (${(e as Error).message})`;
      }
    }
  })();
}

/** The account comes into being and gets its first money. The service cannot do more than anyone else could. */
async function welcome(s: Saved, state: HTMLElement) {
  const r = await fetch(WELCOME, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ publicKey: s.publicKey }), credentials: 'omit', signal: AbortSignal.timeout(30_000) })
    .catch(() => { throw new Error('the test ETH service does not answer. Try again in a minute'); });
  const said = (await r.json().catch(() => ({}))) as { address?: unknown; error?: unknown; already?: unknown };
  if (!r.ok) throw new Error(typeof said.error === 'string' ? `the test ETH service answered: "${said.error.replace(/[^\x20-\x7e]/g, '').slice(0, 150)}"` : 'the test ETH service has a problem. Try again later');
  if (typeof said.address !== 'string' || said.address.toLowerCase() !== s.address) throw new Error('the test ETH service answered for another wallet');
  if (said.already) return void (state.textContent = 'This wallet has had its test ETH already. Somebody else can send you more.');
  state.dataset.is = 'gift';
  dispatchEvent(new Event('asked')); // ends a long pause
  state.textContent = 'Your test ETH is on its way. This takes less than a minute.';
}

function receive(s: Saved) {
  const text = checksum(fromHex(s.address));
  const error = errorLine();
  const copied = h('p', { role: 'status' });
  void (async () => {
    for (let before: bigint | null = null, first = true; first || copied.isConnected; first = false) {
      const now = await wallet.read(fromHex(s.address)).then((a) => a.balance, () => null);
      if (now !== null && before !== null && now > before) copied.textContent = `${eth(now - before)} arrived.`;
      before = now ?? before;
      await pause(10_000);
    }
  })();
  screen(title('Receive'), p('Send this address to the person who pays you. Only for test money: real ETH sent to this address would be lost.'), h('p', { className: 'command', id: 'mine' }, text),
    button('Copy the address', async () => { await navigator.clipboard.writeText(text); copied.textContent = 'Copied.'; }, error), copied, error, small('Back', start, error));
}

// ---- pay ----

function send(s: Saved, before = { to: '', amount: '' }) {
  const to = field('to', 'To (address)', { value: before.to, placeholder: '0x…' }), amount = field('amount', 'Amount in ETH', { inputMode: 'decimal', value: before.amount, placeholder: '0.0001' });
  const have = quiet('');
  const error = errorLine();
  const next = button('Next', async () => {
    const action = { do: 'send-eth', key: fromHex(s.publicKey), to: parseAddress(to.input.value), amount: parseUnits(amount.input.value.replace(',', '.')) } as const;
    review(s, await wallet.plan(await wallet.read(fromHex(s.address)), action), { to: to.input.value, amount: amount.input.value });
  }, error);
  for (const x of [to, amount]) x.input.onkeydown = (e) => { if (e.key === 'Enter') next.click(); };
  screen(title('Send ETH'), to.box, amount.box, have, next, small('Back', start, error), error);
  void wallet.read(fromHex(s.address)).then((a: Account) => { have.textContent = `You have ${short(a.balance)}.`; }, () => {});
}

function review(s: Saved, plan: Plan, form: { to: string; amount: string }) {
  if (plan.action.do !== 'send-eth') throw new Error('this page only sends ETH');
  const { to, amount } = plan.action;
  const typed = field('words', 'Your 24 words', {}, 'textarea');
  const error = errorLine();
  // Asked again exactly the same: the first one may have arrived, whatever this node said about it.
  const same = `${toHex(to)} ${amount} `, what = same + toHex(txHash(plan.tx));
  const last = saved()?.last ?? '';
  const again = last.startsWith(same);
  screen(h('div', { id: 'review' }, title('Is this right?'),
    rows(['You send', h('b', {}, eth(amount))], ['To', mono(checksum(to))], ['Fee', `at most ${short(plan.terms.maxFee, true)}`]),
    again ? h('p', { className: 'error', role: 'alert' }, 'You tried to send exactly this before, and it may have arrived. Look at that payment first. ', explorer('tx', last.slice(same.length))) : p('Check the address. A payment cannot be taken back.'),
    s.locked ? null : typed.box,
    button(again ? 'Send it a second time' : s.locked ? 'Confirm and send' : 'Send', async () => {
      const seed = typed.input.value.trim() || !s.locked ? wallet.key(normalizePhrase(typed.input.value)).seed : (await unlock(s.locked, about(s.address))).secret;
      const key = { seed, publicKey: wallet.lean.publicKey(seed) };
      if (toHex(key.publicKey) !== s.publicKey) throw new Error('these words do not open this wallet');
      const now = saved();
      if (now?.address !== s.address) throw new Error('this wallet was removed from this phone in another tab');
      save({ ...now, last: what });
      sending(s, plan, await wallet.confirm(plan, { pq: [key] }).catch((e) => { // then nothing was signed
        const later = saved();
        if (later?.last === what) save({ ...later, last: now.last });
        throw e;
      }));
    }, error, true, 'Sending…'), small('Change', () => send(s, form), error), error,
    s.locked ? h('details', {}, h('summary', {}, 'Use my 24 words instead'), typed.box) : null, frameList(plan.tx, 'Details')));
}

/** What became of a payment, in words. Null while it is still open. */
function ending(o: Awaited<ReturnType<Wallet['follow']>>): string | null {
  return { waiting: null, done: 'Sent.', failed: 'The network says it did not work, and only the fee was paid. Ask the receiver before you try again.',
    expired: 'The payment did not go through, and it no longer can. Nothing was sent. You can try again.',
    unclear: 'We cannot tell whether your last transaction arrived. It may have. Ask the receiver before you pay again.' }[o.is];
}
function sending(s: Saved, plan: Plan, pending: Pending & { refusal?: string }) {
  const { to, amount } = plan.action as { to: Bytes; amount: bigint };
  const head = title('Sending…');
  const state = h('p', { id: 'state', role: 'status' }, pending.refusal ? 'The network did not take it at once. It may still go through. Do not send it again: the wallet keeps looking for up to ten minutes, and tells you here how it ended.' : 'This takes up to half a minute. You can close the page, it goes on without you.');
  const error = errorLine();
  screen(head, rows(['Amount', h('b', {}, eth(amount))], ['To', mono(checksum(to))]), state, button('Back to my wallet', start, error), error, h('details', {}, h('summary', {}, 'Details'), p(mono(pending.hash)), pending.refusal ? p(sentence(pending.refusal)) : null, explorer('tx', pending.hash)));
  void (async () => {
    while (state.isConnected) {
      const o = await wallet.follow(plan.sender, pending).catch(() => ({ is: 'waiting' }) as const);
      const said = ending(o);
      if (said) {
        const now = saved();
        if (o.is === 'done' && now?.address === s.address) save({ ...now, paid: true, last: undefined });
        Object.assign(state, { textContent: o.is === 'done' ? 'It has arrived.' : said }).dataset.is = o.is;
        head.textContent = { done: 'Sent', unclear: 'We cannot tell' }[o.is as string] ?? 'Not sent';
        return;
      }
      await pause(2000);
    }
  })();
}

// ---- settings ----

function settings(s: Saved) {
  const e1 = errorLine(), e2 = errorLine();
  const mine = () => {
    const typed = field('words', 'All 24 words, from your paper', {}, 'textarea');
    const error = errorLine();
    return { typed, error, right: () => { if (toHex(wallet.key(normalizePhrase(typed.input.value)).publicKey) !== s.publicKey) throw new Error('these are not the words of this wallet'); } };
  };
  screen(title('Settings'),
    button('Check my 24 words', () => {
      const { typed, error, right } = mine();
      screen(title('Check my 24 words'), typed.box, button('Check', () => { right(); screen(title('Your paper is right'), p('These 24 words open this wallet.'), button('Done', start, error)); }, error), small('Back', () => settings(s), error), error);
    }, e1, false),
    small('Remove the wallet from this phone', () => {
      const { typed, error, right } = mine();
      screen(title('Remove it from this phone'), p('The wallet itself stays. You need your 24 words to open it again, so enter them first.'), typed.box,
        button('Remove', () => { right(); store.removeItem(slot); return start(); }, error), small('Back', () => settings(s), error), error);
    }, e2), e1, e2,
    h('p', {}, h('a', { href: './agent.html' }, 'Give my agent a key')), h('p', {}, h('a', { href: './upgrade.html#open' }, 'Send tokens, or change my words'), ' (needs your 24 words)'),
    h('details', {}, h('summary', {}, 'Details'), rows(['Address', mono(checksum(fromHex(s.address)))], ['Key', mono(`leanSPHINCS ${s.publicKey.slice(0, 18)}…`)], ['On this phone', s.locked ? 'the key, encrypted; it opens only with your face, fingerprint or screen lock' : 'no key'], ['Code of this wallet', mono(walletCode(fromHex(s.address)))], ['Network', net.name]), explorer('address', checksum(fromHex(s.address)))),
    connection(), small('Back', start, e1));
}

// ---- a link from an agent: #agent=<box>.<public key> ----

/** It stays in the address until the wallet exists. It can only offer a key; agent.ts checks it. */
const agentLink = () => (/^#agent=[0-9a-f]{32}\.[A-Za-z0-9_-]{54}$/.test(location.hash) ? location.hash : '');
addEventListener('hashchange', () => location.reload());

LeanSphincs.load(wasm as unknown as BufferSource).then((lean) => {
  wallet = new Wallet(net, rpc, lean, store);
  if (kept) sessionStorage.removeItem('paper');
  return start();
}).catch((e: Error) => draw(h('p', { className: 'error' }, `This page could not start: ${e.message}`)));
