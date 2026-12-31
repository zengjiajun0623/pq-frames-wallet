/** The page. It shows what the wallet knows and collects what it needs; every rule lives in src/. */
import { checksum, equal, formatUnits, fromHex, parseAddress, parseUnits, toHex, type Bytes } from '../src/bytes.ts';
import type { Account, Action, Secrets } from '../src/account.ts';
import { ecdsaAddress, newEcdsaKey, newPhrase, normalizePhrase, toWords } from '../src/keys.ts';
import { LeanSphincs } from '../src/leansphincs.ts';
import type { Receipt } from '../src/rpc.ts';
import { Wallet, type Key, type Pending, type Plan } from '../src/wallet.ts';
import { button, conditions, connection, errorLine, eth, explorer, facts, field, frameList, h, kept, link, mono, net, NOT_MOVED, p, rows, rpc, sentence, settle, show, store } from './ui.ts';
import wasm from '../src/leansphincs.wasm';

// ---- the session: gone when the tab closes ----

let wallet: Wallet;
const session: { address: Bytes; ecdsa?: Bytes; key?: Key; next?: { phrase: string; key: Key; proven: boolean } } = { address: new Uint8Array(20) };

// ---- start ----

function start() {
  const oldKey = field('old-key', 'Private key of the old account');
  const e1 = errorLine();
  const made = h('p', { className: 'dim' });
  oldKey.input.oninput = () => { made.textContent = ''; };
  const address = field('address', 'Address', { value: store.getItem('address') ?? '' });
  const words = field('words', '24 recovery words', {}, 'textarea');
  const e2 = errorLine();
  const words24 = location.hash === '#open'; // from the front page, by somebody who has a wallet already
  show(
    words24 ? null : h('section', {}, h('h2', {}, 'Upgrade an old account'),
      p('Swaps the ECDSA key of an ordinary account for a post-quantum key. The address stays the same.'),
      oldKey.box, made,
      button('Continue', async () => {
        const text = oldKey.input.value.trim();
        const key = /^(0x)?[0-9a-fA-F]{64}$/.test(text) ? fromHex(text.startsWith('0x') ? text : '0x' + text) : null;
        if (!key) throw new Error('a private key has 64 hex digits');
        session.address = ecdsaAddress(key);
        session.ecdsa = key;
        await account();
      }, e1),
      button('Make a test key', () => {
        oldKey.input.value = toHex(newEcdsaKey());
        made.replaceChildren('A new test account. Keep a copy of this key until the upgrade is done: ', mono(oldKey.input.value));
      }, e1, false), e1),
    h('section', {}, h('h2', {}, words24 ? 'Open your wallet with your words' : 'Open an upgraded account'), address.box, words.box,
      button('Open', async () => {
        const who = parseAddress(address.input.value);
        const key = wallet.key(normalizePhrase(words.input.value));
        const state = await wallet.read(who);
        // While a new key is on its way, its words do not fit yet: show how far it is.
        const underWay = wallet.pending(who);
        if (!underWay || underWay.is) {
          if (state.kind !== 'pq') throw new Error('this account is not upgraded: its old key is still in control');
          if (!equal(state.key!, key.publicKey)) throw new Error('these words do not control this account');
        }
        session.address = who;
        session.key = key;
        await account();
      }, e2), e2),
  );
}

// ---- the account ----

async function account() {
  const a = await wallet.read(session.address);
  const text = checksum(a.address);
  const underWay = wallet.pending(a.address);
  if (underWay && !underWay.is) return progress(underWay, null);
  const error = errorLine();
  const pq = a.kind === 'pq';
  const mine = pq && session.key && equal(a.key!, session.key.publicKey);
  const card = h('section', { id: 'account' }, h('h2', {}, 'Your account'),
    rows(['Address', mono(text)], ['Balance', h('span', { id: 'balance' }, eth(a.balance))]),
    h('div', { className: 'keys' },
      h('div', { id: 'old', className: pq ? 'off' : 'on' }, 'Old key (ECDSA)', h('b', {}, pq ? 'OFF' : 'ON'), h('span', { className: 'dim' }, pq ? 'It can no longer send anything from this account.' : 'In control. A quantum computer could forge it.')),
      h('div', { id: 'new', className: pq ? 'on' : 'off' }, 'Post-quantum key', h('b', {}, pq ? 'ON' : 'NONE'), h('span', { className: 'dim mono' }, pq ? `leanSPHINCS ${toHex(a.key!).slice(0, 14)}…` : ''))),
    explorer('address', text),
    h('div', {}, button('Refresh', account, error, false), button('Close', () => location.reload(), error, false)), error);
  if (a.kind === 'other') return show(card, h('section', {}, p('This account runs a contract or a delegation. This wallet only handles ordinary accounts and accounts it upgraded, so it leaves this one alone. If it has three keys, open it on the page for accounts with an agent.'), h('p', {}, h('a', { href: './agent.html' }, 'Open that page'))));
  if (pq && !mine) return show(card, h('section', {}, p('This account has a post-quantum key. Close, then open it with its 24 words.')));
  if (!pq && !session.ecdsa) return show(card, h('section', {}, p('The upgrade has not happened: the old key is still in control, and the new words are not in use. Close, and enter the old key to try again.')));
  show(card, pq ? actions(a) : upgradeOffer(a));
}

function upgradeOffer(a: Account): HTMLElement {
  const error = errorLine();
  if (a.balance === 0n)
    return h('section', {}, h('h2', {}, 'Add test ETH first'), p('The upgrade costs a small fee. Send about 0.01 test ETH to the address above, then refresh.'),
      net.faucet ? link(net.faucet, 'Open the test network faucet') : null);
  return h('section', {}, h('h2', {}, 'Upgrade to a post-quantum key'),
    h('ul', {},
      h('li', {}, h('b', {}, 'It cannot be undone. '), 'Afterwards only your 24 new words control this account. Without them it is lost.'),
      h('li', {}, h('b', {}, 'Permissions stay open. '), 'If you ever allowed an app to spend your tokens, it still can, and this wallet cannot take that back. Revoke it before you upgrade.'),
      h('li', {}, 'It counts on this network only. On every other chain the old key still controls the same address.'),
      h('li', {}, 'Apps that ask this account for a signature, such as token permits, stop working with it. Some NFT transfers to it will fail.')),
    button('Get my 24 words', () => ceremony(a, 'upgrade'), error), error);
}

function actions(a: Account): HTMLElement {
  const key = a.key!;
  const to = field('to', 'To');
  const amount = field('amount', 'Amount in ETH', { inputMode: 'decimal' });
  const e1 = errorLine();
  const token = field('token', 'Token contract');
  const about = h('p', { className: 'dim', id: 'about' });
  const tokenTo = field('token-to', 'To');
  const tokenAmount = field('token-amount', 'Amount', { inputMode: 'decimal' });
  const decimals = field('decimals', 'Decimals of this token', { inputMode: 'numeric' });
  const e2 = errorLine(), e3 = errorLine();
  // Another token has other decimals: never carry them over.
  token.input.oninput = () => { decimals.input.value = ''; about.textContent = ''; };
  const look = async () => {
    const t = await wallet.token(parseAddress(token.input.value), a.address);
    if (t.decimals !== null && !decimals.input.value) decimals.input.value = String(t.decimals);
    about.textContent = `You hold ${t.decimals === null ? `${t.balance} base units` : formatUnits(t.balance, t.decimals)} ${t.symbol}. Name and decimals are what the token says about itself.`;
    return t;
  };
  return h('div', {},
    h('section', {}, h('h2', {}, 'Send ETH'), to.box, amount.box,
      button('Review', () => review(a, { do: 'send-eth', key, to: parseAddress(to.input.value), amount: parseUnits(amount.input.value) }), e1), e1),
    h('section', {}, h('h2', {}, 'Send a token'), token.box, button('Look it up', look, e2, false), about, tokenTo.box, tokenAmount.box, decimals.box,
      button('Review', async () => {
        const t = await look();
        if (!/^\d{1,2}$/.test(decimals.input.value)) throw new Error('enter how many decimals this token has');
        const n = Number(decimals.input.value);
        const sum = parseUnits(tokenAmount.input.value, n);
        if (sum > t.balance) throw new Error('you do not hold that many');
        await review(a, { do: 'send-token', key, token: parseAddress(token.input.value), to: parseAddress(tokenTo.input.value), amount: sum }, `${formatUnits(sum, n)} ${t.symbol} at ${n} decimals${t.decimals === null || t.decimals === n ? '' : `, BUT THE TOKEN SAYS ${t.decimals}`}`);
      }, e2), e2),
    h('section', {}, h('h2', {}, 'Change the key'), p('Gives this account 24 new words. The old words stop working, and every phone with this wallet, this one too, will ask for the new ones.'),
      button('Get my 24 new words', () => ceremony(a, 'change-key'), e3), e3));
}

// ---- new words ----

function ceremony(a: Account, what: 'upgrade' | 'change-key') {
  if (!session.next) {
    const phrase = newPhrase();
    session.next = { phrase, key: wallet.key(phrase), proven: false };
  }
  const { phrase, key } = session.next;
  const words = phrase.split(' ');
  const error = errorLine();
  const go = () => review(a, what === 'upgrade' ? { do: 'upgrade', newKey: key.publicKey } : { do: 'change-key', key: a.key!, newKey: key.publicKey });
  function ceremonyWords() {
    show(h('section', {}, h('h2', {}, 'Write down these 24 words'),
      p('On paper, in this order. They are English words. Once the new key is in place, they are the only way to control the account. This page keeps no copy.'),
      h('ol', { className: 'words', id: 'phrase' }, words.map((w) => h('li', {}, w))),
      p('Write down the address too, since the words do not tell it: ', mono(checksum(a.address))),
      button('I wrote them down', () => (session.next!.proven ? go() : ceremonyCheck()), error), button('Back', account, error, false), error));
  }
  function ceremonyCheck() {
    const typed = field('typed', 'All 24 words, from your paper', {}, 'textarea');
    show(h('section', {}, h('h2', {}, 'Check your copy'), p('One wrong word on paper loses the account, so every word is checked. The first four letters of each are enough.'), typed.box,
      button('Check', async () => {
        const got = toWords(typed.input.value);
        const wrong = words.findIndex((w, i) => got[i] !== w);
        if (wrong >= 0) throw new Error(`word ${wrong + 1} is ${got[wrong] ? 'not right' : 'missing'}`);
        if (got.length > 24) throw new Error('there are more than 24 words');
        wallet.proveBackup(phrase, key.publicKey);
        session.next!.proven = true;
        await go();
      }, error), button('Show the words', ceremonyWords, error, false), error));
  }
  ceremonyWords();
}

// ---- review, sign, follow ----

const TITLES = { upgrade: 'Upgrade this account', 'change-key': 'Change the key', 'send-eth': 'Send ETH', 'send-token': 'Send a token' };

async function review(a: Account, action: Action, unit?: string) {
  const plan = await wallet.plan(await wallet.read(a.address), action);
  const error = errorLine();
  const sign = button('Sign and send', async () => progress(await wallet.confirm(plan, secrets), plan, unit), error, true, 'Signing…');
  const sure = h('input', { type: 'checkbox', id: 'sure', onchange: () => { sign.disabled = !(sure as HTMLInputElement).checked; } });
  sign.disabled = true;
  const secrets: Secrets = { pq: [] };
  if (action.do === 'upgrade') secrets.ecdsa = session.ecdsa;
  else secrets.pq.push(session.key!);
  if ('newKey' in action) {
    if (!session.next?.proven) throw new Error('check your copy of the new words first');
    secrets.pq.push(session.next.key);
  }
  show(h('section', { id: 'review' }, h('h2', {}, TITLES[action.do]),
    rows(...facts(plan.action, unit), ...conditions(plan.sender, plan.terms)),
    frameList(plan.tx),
    h('label', { className: 'sure' }, sure, 'newKey' in action ? 'My 24 new words are on paper. I know this cannot be undone.' : 'I checked the address and the amount.'),
    sign, button('Cancel', account, error, false), error));
}

/** Returns at once; the waiting goes on in the background until the transaction is settled. */
function progress(pending: Pending & { refusal?: string }, plan: Plan | null, unit?: string) {
  store.setItem('address', checksum(session.address));
  const state = h('p', { id: 'state', role: 'status' }, 'Waiting for a block…');
  const box = h('section', { id: 'progress' }, h('h2', {}, plan ? TITLES[plan.action.do] : 'Your last transaction'), state,
    plan && rows(...facts(plan.action, unit)),
    pending.refusal ? h('p', { className: 'refusal' }, `${sentence(pending.refusal)} It may still go through, so the wallet waits until it is mined or can no longer happen.${plan && 'newKey' in plan.action ? ' Until then keep the old key and the new words.' : ''}`) : null, p(mono(pending.hash)), explorer('tx', pending.hash));
  show(box);
  void settle(wallet, session.address, pending, state, (receipt, on) => outcome(receipt, on, plan), account).then(async () => {
    if (state.dataset.is === 'done' || !plan || !('newKey' in plan.action)) return;
    const { key } = await wallet.read(session.address);
    const before = plan.action.do === 'change-key' ? plan.action.key : null;
    if (key && equal(key, plan.action.newKey)) return;
    state.append(key && !(before && equal(key, before)) ? ' Another new key was put in, from another tab or device. The words you wrote down here control nothing.' : ' What controlled the account before still does. The new words are not in use.');
  }).catch(() => {});
}

// Leaving now would throw away words that may already be on paper.
addEventListener('beforeunload', (e) => { if (session.next) e.preventDefault(); });

/** What a mined transaction did, read back from the chain. */
async function outcome(receipt: Receipt, on: string, plan: Plan | null): Promise<string> {
  if (plan?.action.do === 'send-token' && !Wallet.moved(receipt, session.address, plan.action)) return `Mined${on} ${NOT_MOVED}`;
  if (!plan || !('newKey' in plan.action)) return `Done${on}`;
  const now = await wallet.read(session.address).catch(() => null);
  if (now?.kind !== 'pq' || !equal(now.key!, plan.action.newKey)) return `Mined${on} But this node does not show the new key yet. Keep the old key and the new words, and refresh.`;
  session.key = session.next!.key;
  session.next = undefined;
  session.ecdsa = undefined;
  return `Done${on} Only your new words control this account now. Keep the old key or words for now. Open the account again in 15 minutes: if the post-quantum key is still ON, the change is final.`;
}

// ---- connection and small print ----

function footer() {
  document.getElementById('footer')!.replaceChildren(
    connection(),
    h('p', {}, h('a', { href: './index.html' }, 'Back to my wallet')), h('p', {}, h('a', { href: './agent.html' }, 'Optional: give your AI agent a key')),
    h('details', {}, h('summary', {}, 'What this page does and does not do'),
      p('It makes four transactions and no others: upgrade an account, send ETH, send a token, change the key. Your keys and words stay in this tab and are never stored or sent. The browser remembers only your address, how often each key has signed, and a transaction that is still under way.'),
      kept ? null : p('This browser does not let the page remember anything, so signatures are counted for this visit only.'),
      p('The account is the protocol’s own default account (EIP-8141). There is no contract of ours. This network runs an early version of that draft; the final version may differ.')));
}

LeanSphincs.load(wasm as unknown as BufferSource).then((lean) => {
  wallet = new Wallet(net, rpc, lean, store);
  footer();
  start();
}).catch((e: Error) => show(h('p', { className: 'error' }, `This page could not start: ${e.message}`)));
