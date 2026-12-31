/** What both pages show things with. */
import { checksum, equal, formatUnits, toHex, type Bytes } from '../src/bytes.ts';
import type { Action, Terms } from '../src/account.ts';
import { Mode, MODE_NAMES, txHash, type Frame, type FrameTx } from '../src/frametx.ts';
import { wordsSoFar } from '../src/keys.ts';
import { NETWORKS } from '../src/network.ts';
import { Rpc, type Receipt } from '../src/rpc.ts';
import type { Pending, Store, Wallet } from '../src/wallet.ts';

declare const NETWORK: string;
export const net = NETWORKS[NETWORK];
const main = document.getElementById('main')!;
// The list of open apps shows a picture of the page: without the words, if the phone draws the page once more before it takes it.
document.addEventListener('visibilitychange', () => document.body.classList.toggle('away', document.hidden));
for (const e of ['focus', 'pageshow', 'pointerdown']) window.addEventListener(e, () => document.body.classList.remove('away')); // some phones never say that the page is back

// ---- small tools ----

export type Child = Node | string | null;
export type Props = Record<string, unknown>;
/** Builds an element. Text always goes in as text: nothing from the network or the user is ever parsed as HTML. */
export function h(tag: string, props: Props = {}, ...children: (Child | Child[])[]): HTMLElement {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children.flat().filter((c) => c !== null));
  return e;
}
export const p = (...c: Child[]) => h('p', {}, ...c);
export const mono = (text: string) => h('span', { className: 'mono' }, text);
export const link = (href: string, text: string) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text);
export const rows = (...pairs: [string, Child][]) => h('dl', {}, pairs.flatMap(([a, b]) => [h('dt', {}, a), h('dd', {}, b)]));
export function show(...c: (Child | Child[])[]) {
  main.replaceChildren(...c.flat().filter((x) => x !== null));
  scrollTo(0, 0);
  const title = main.querySelector('h2');
  if (title) Object.assign(title, { tabIndex: -1 }).focus(); // keyboards and screen readers start at the top
}
const secret = { autocomplete: 'off', spellcheck: false, autocapitalize: 'none' };
export const field = (id: string, label: string, props: Props = {}, tag = 'input') => {
  const input = h(tag, { id, ...secret, ...props }) as HTMLInputElement;
  for (const [k, v] of [['autocorrect', 'off'], ['writingsuggestions', 'false']]) input.setAttribute(k, v); // nothing may change or complete the 24 words
  const hint = h('p', { className: 'dim', role: 'status' });
  if (tag === 'textarea') input.oninput = () => { // says numbers only, never a word, and leaves the text as it was typed
    const { at, wrong } = wordsSoFar(input.value);
    hint.className = wrong ? 'error' : 'dim';
    hint.textContent = !input.value.trim() ? '' : wrong ? `Word ${wrong} is not a word that a wallet uses. Look at your paper.` : at > 24 ? (at === 25 && /[^a-z]$/i.test(input.value) ? 'That is all 24 words.' : 'These are more than 24 words.') : `Word ${at} of 24`;
  };
  return { input, box: h('div', {}, h('label', { htmlFor: id }, label), input, tag === 'textarea' ? hint : null) };
};
export const errorLine = () => h('p', { className: 'error', role: 'alert' });

/**
 * A button that runs one job and shows what went wrong next to it. The whole page is frozen meanwhile: what the job
 * read from the screen stays true, and no second tap can start anything.
 */
export function button(text: string, job: () => unknown, error: HTMLElement, primary = true, busy = 'Working…'): HTMLButtonElement {
  const b = h('button', { type: 'button', className: primary ? 'main' : '' }, text) as HTMLButtonElement;
  b.onclick = async () => {
    error.textContent = '';
    document.body.inert = true;
    b.textContent = busy;
    await new Promise((r) => setTimeout(r, 30)); // let the browser paint: key work blocks it for a second
    try {
      await job();
    } catch (e) {
      error.textContent = sentence((e as Error).message);
    }
    document.body.inert = false;
    b.textContent = text;
    (b.isConnected ? b : main.querySelector('h2'))?.focus(); // a frozen page cannot take the focus
  };
  return b;
}
export const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1) + (/[.!?]$/.test(s) ? '' : '.');
export const eth = (n: bigint) => `${formatUnits(n)} ETH`;
export const explorer = (kind: 'tx' | 'address', id: string) => (net.explorer ? link(`${net.explorer}/${kind}/${id}`, 'See it on the explorer') : null);

function makeStore(): { store: Store; kept: boolean } {
  try {
    localStorage.setItem('probe', '1');
    localStorage.removeItem('probe');
    return { store: localStorage, kept: true };
  } catch {
    const m = new Map<string, string>();
    return { store: { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) }, kept: false };
  }
}

function frameHelp(f: Frame): string {
  if (f.mode === Mode.SENDER) return 'does what you asked';
  if (f.mode === Mode.PROOF) return equal(f.target!, net.secp256k1Verifier) ? 'proves the old key signed' : `proves the key ${toHex(f.data.slice(2, 8))}… signed`;
  return f.target ? 'makes the transaction expire' : 'checks the signature, and lets the account pay';
}

/** An address in full, and before it whose it is, if this page itself knows that. */
const whose = (address: Bytes, name = '') => h('span', {}, name && h('b', {}, name), name && h('br'), mono(checksum(address)));
export function facts(a: Action, unit?: string, name?: string): [string, Child][] {
  if (a.do === 'send-eth') return [['Send', h('b', {}, eth(a.amount))], ['To', whose(a.to, name)]];
  if (a.do === 'send-token') return [['Send', h('b', {}, unit ?? '')], ['Exactly', `${a.amount} base units`], ['Token', mono(checksum(a.token))], ['To', whose(a.to, name)]];
  return [[a.do === 'upgrade' ? 'Old key' : 'Old words', 'switched off for good'], ['New key', mono(toHex(a.newKey))]];
}
export const conditions = (sender: Bytes, t: Terms, name?: string): [string, Child][] => [
  ['From', whose(sender, name)], ['Fee', `at most ${eth(t.maxFee)}`], ['Network', net.name],
  ['Valid until', `${new Date(Number(t.expiry) * 1000).toLocaleTimeString()}. If it runs out, nothing happens: start again`],
];
export const frameList = (tx: FrameTx, name = `What gets signed: ${tx.frames.length} frames`) => h('details', {}, h('summary', {}, name),
  h('ol', { className: 'frames' }, tx.frames.map((f) => {
    const name = MODE_NAMES[f.mode];
    return h('li', {}, h('b', {}, name), ` ${frameHelp(f)}`, h('br'),
      mono(`to ${f.target ? checksum(f.target) : 'this account'}, ${formatUnits(f.value)} ETH, ${f.data.length} bytes${name === 'PROOF' || !f.data.length ? '' : ': ' + toHex(f.data)}`));
  })),
  p(h('span', { className: 'dim' }, 'Transaction hash, known before signing: '), mono(toHex(txHash(tx)))));

export const NOT_MOVED = 'But the token did not report this transfer. Check your token balance before you repeat it.';
/** Follows a transaction in the background until it is settled, and says how it ended. `done` reads back what it did. */
export async function settle(wallet: Wallet, address: Bytes, pending: Pending, state: HTMLElement, done: (r: Receipt, on: string) => Promise<string>, back: () => unknown) {
  for (;;) {
    const o = await wallet.follow(address, pending).catch(() => ({ is: 'waiting' }) as const);
    if (o.is === 'waiting') {
      const left = Math.ceil((pending.expiry - Date.now() / 1000) / 60);
      state.textContent = left > 0 ? `Waiting for a block. If it is not in one within ${left} min, it can no longer happen.` : 'It has run out. Making sure it was not mined…';
      await wallet.rpc.pace.wait(2000);
      continue;
    }
    state.parentElement!.querySelector('.refusal')?.remove(); // what a node said before no longer matters
    const error = errorLine();
    const on = 'receipt' in o ? ` in block ${o.receipt.block}. It used ${o.receipt.gasUsed} gas.` : '';
    state.textContent = o.is === 'done' ? await done(o.receipt, on)
      : o.is === 'failed' ? `It was mined${on.replace('. It', ' but did not work. It')} Nothing moved, only the fee was paid. Before you repeat it, check the receiver on the explorer.`
      : o.is === 'expired' ? 'It was never mined and now it never can be. Nothing happened. You can try again.'
      : 'We cannot tell. The account did send something, but this node has no trace of this transaction. It may have happened. Look at the explorer before you repeat it.';
    state.dataset.is = o.is;
    state.parentElement!.append(p(h('span', { className: 'dim' }, 'This is what one node says. For anything important, compare with the explorer.')), button('Back to the account', back, error), error);
    return;
  }
}

export const { store, kept } = makeStore();
export const rpc = new Rpc(net.rpc);

/** The relay, and the choice of an own node. */
export function connection(): HTMLElement {
  const own = field('rpc', 'Address of the node', { value: net.rpc });
  const error = errorLine();
  const status = h('p', { className: 'dim', id: 'rpc-status' });
  const use = async (url: string) => {
    if (url !== net.rpc && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(url)) throw new Error('only the relay, or a node on this computer: http://localhost:8545');
    const id = await new Rpc(url).chainId();
    if (id !== net.chainId) throw new Error(`that node is on another network (${id})`);
    rpc.url = url;
    rpc.seen = 0;
    status.textContent = `In use: ${url}`;
  };
  return h('details', {}, h('summary', {}, `Connection: ${net.name}`),
    p('By default the page talks to the network through a small relay that we run. It exists only because the test network’s own RPC does not let other web pages read it. It passes on what is signed and never gets your key, but whoever runs it can see your address and IP, and any node can lie about balances and results. It runs on the same server as this page: whoever controls that server could change the page itself, and with it take your key when you next pay. You can use your own node on this computer instead.'),
    own.box, button('Use this node', () => use(own.input.value.trim()), error, false), error, status);
}

// A page brought back by the Back button would still hold the open account.
addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });
