/**
 * The front page in a real browser at 375 px, with a virtual fingerprint reader. Locally the welcome service is played by
 * this script. NETWORK=local WELCOME=http://127.0.0.1:8787/ node build.mjs && node --test test/home.test.ts
 * Against a public address: PAGE=https://... NETWORK=hegota-devnet-1
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { look as measured } from './layout.ts';
import { chromium, type Browser, type Page } from 'playwright-core';
import { checksum, fromHex, toHex } from '../src/bytes.ts';
import { birthAddress, birthData, FACTORY } from '../src/birth.ts';
import { draftTx, newDraft, signDraft, type Draft } from '../src/draft.ts';
import { pqSeed } from '../src/keys.ts';
import { Box, pairingCode, walletCode } from '../box/box.ts';
import { buildVault, describeAddKeys, readVault, vaultFee, type Pair } from '../vault/vault.ts';
import { funder, lean, net, newKey, sendLegacy, wallet } from '../scripts/lib/setup.ts';

const { PAGE = 'http://localhost:8786/' } = process.env;
const DEAD = '0x000000000000000000000000000000000000dEaD';
let browser: Browser;
let broken = false;
const site = createServer((q, r) => {
  const name = q.url === '/' ? '/index.html' : q.url!; // the browser never sends the part behind the #
  try { r.setHeader('content-type', 'text/html').end(readFileSync(new URL(`../dist-local${name}`, import.meta.url))); } catch { r.writeHead(404).end(); }
});
const service = createServer(async (q, r) => {
  r.setHeader('access-control-allow-origin', '*').setHeader('access-control-allow-headers', 'content-type').setHeader('content-type', 'application/json');
  if (q.method === 'OPTIONS') return r.end();
  let text = '';
  for await (const c of q) text += c;
  if (broken) return r.writeHead(503).end('{"error":"There is no test ETH left today. Try again tomorrow."}');
  const key = fromHex(JSON.parse(text).publicKey);
  const address = birthAddress(key, net);
  if ((await wallet.read(address)).kind === 'pq') return r.end(JSON.stringify({ address: toHex(address), already: true }));
  // Other tests use the same funder: a taken nonce is no reason to fall silent.
  let hash = '';
  for (let i = 0; !hash && i < 12; i++) hash = await sendLegacy(funder, FACTORY, 10n ** 15n, { data: birthData(key, net), gas: 1_200_000n }).catch(() => new Promise<string>((ok) => setTimeout(() => ok(''), 1500)));
  if (!hash) return r.writeHead(503).end('{"error":"busy"}');
  r.end(JSON.stringify({ address: toHex(address), hash }));
});
before(async () => {
  if (net.id === 'local') { site.listen(8786); service.listen(8787); }
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/usr/bin/chromium' });
});
after(async () => { await browser.close(); for (const x of [site, service]) { x.closeAllConnections(); x.close(); } });

async function phone(prf: boolean | null, link = '', userAgent?: string) {
  const context = await browser.newContext({ viewport: { width: 375, height: 740 }, hasTouch: true, userAgent });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('dialog', (d) => d.accept());
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const id = prf === null ? '' : (await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
    protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: prf, automaticPresenceSimulation: true } })).authenticatorId;
  await page.goto(PAGE + link);
  return { page, problems, itIsMe: (yes: boolean) => cdp.send('WebAuthn.setUserVerified', { authenticatorId: id, isUserVerified: yes }) };
}
const look = (page: Page, name: string) => measured(page, name, 'home-');
const press = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();
const says = (page: Page, text: string | RegExp) => page.getByText(text).first().waitFor({ timeout: 90_000 }).catch(async () => { throw new Error(`no ${text} on: ${await page.locator('main').innerText()}`); });

async function writeDown(page: Page): Promise<string> {
  await page.locator('#phrase').waitFor();
  const words = await page.locator('#phrase li').allTextContents();
  await look(page, 'words');
  const seen = (hidden: boolean) => page.evaluate((v) => { Object.defineProperty(document, 'hidden', { value: v, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); return getComputedStyle(document.querySelector('main')!).opacity; }, hidden);
  assert.deepEqual([await seen(true), await seen(false)], ['0', '1'], 'the words go when the page goes into the background');
  await seen(true);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  assert.equal(await page.locator('main').evaluate((m) => getComputedStyle(m).opacity), '1', 'and come back on a phone that never says that the page is visible again');
  await seen(false);
  await press(page, 'I wrote them down');
  let tried = false;
  for (let i = 0; i < 4; i++) {
    await says(page, i === 3 ? 'Last one.' : `${4 - i} to go.`);
    const at = Number(/\d+/.exec((await page.locator('h2').textContent())!)![0]);
    const options = await page.locator('.choices button').allTextContents();
    assert.equal(options.length, 6);
    if (i === 0 && !tried) {
      await look(page, 'quiz');
      await press(page, options.find((w) => w !== words[at - 1])!);
      await says(page, `is not word ${at}. Compare your paper with this list.`);
      await press(page, 'I wrote them down');
      i--;
      tried = true;
      continue;
    }
    await press(page, words[at - 1]);
  }
  await says(page, 'Your wallet');
  return words.join(' ');
}
async function pay(page: Page, amount: string, words = '') {
  await press(page, 'Send');
  await page.locator('#to').fill(DEAD);
  await page.locator('#amount').fill(amount);
  await page.locator('#amount').press('Enter');
  await page.locator('#review').waitFor();
  if (words) await page.locator('#words').fill(words);
}

test('from nothing to a payment, with a fingerprint', { timeout: 400_000 }, async () => {
  const { page, problems, itIsMe } = await phone(true);
  await says(page, 'Create my wallet');
  await look(page, 'start');
  await press(page, 'Create my wallet');
  await says(page, 'Lock it with this phone');
  await look(page, 'lock');
  await press(page, 'Lock with this phone');
  const words = await writeDown(page);
  const seed = pqSeed(words);
  const address = toHex(birthAddress(lean.publicKey(seed), net));
  await look(page, 'empty');
  if (net.id === 'local') {
    broken = true;
    await press(page, 'Get test ETH');
    await says(page, 'The test ETH service answered: "There is no test ETH left today. Try again tomorrow."');
    broken = false;
  }
  await press(page, 'Get test ETH');
  await says(page, 'Your test ETH is here.');
  assert.equal(await page.locator('#balance').textContent(), '0.001 ETH');
  await look(page, 'funded');

  // The owner cancels Face ID: nothing is signed, and the next try works at once.
  await page.evaluate(() => { const real = navigator.credentials.get; navigator.credentials.get = async () => { navigator.credentials.get = real; throw new DOMException('', 'NotAllowedError'); }; });
  await pay(page, '0,0002');
  await look(page, 'review');
  await press(page, 'Confirm and send');
  await says(page, /did not confirm it was you/);
  assert.equal((await wallet.read(fromHex(address))).nonce, 1n);
  await press(page, 'Confirm and send');
  await says(page, 'It has arrived.');
  await look(page, 'sent');
  await press(page, 'Back to my wallet');
  await says(page, 'Give my agent a key');
  await look(page, 'after');

  // The phone's Back button leads home, not out. A new visit needs no words.
  await press(page, 'Receive');
  assert.equal((await page.locator('#mine').textContent())!.toLowerCase(), address);
  await look(page, 'receive');
  await page.goBack();
  await says(page, 'Your wallet');
  await page.reload();
  await pay(page, '0.0003');
  await press(page, 'Confirm and send');
  await says(page, 'It has arrived.');

  // Nothing readable is stored: neither the seed nor the words.
  const kept = JSON.stringify(await page.evaluate(() => Object.entries({ ...localStorage, ...sessionStorage })));
  assert.equal(kept.includes(toHex(seed).slice(2)), false);
  assert.equal(kept.includes(words.split(' ').slice(0, 3).join(' ')), false);
  assert.deepEqual(Object.keys(JSON.parse(await page.evaluate((k) => localStorage.getItem(k)!, `wallet:${net.id}`))).sort(), ['address', 'locked', 'paid', 'publicKey']);

  // Removed only with the right words, and the words alone bring it back.
  await press(page, 'Back to my wallet');
  await press(page, 'Settings');
  await page.getByRole('heading', { name: 'Settings' }).waitFor();
  await look(page, 'settings');
  await press(page, 'Remove the wallet from this phone');
  await page.locator('#words').fill('abandon '.repeat(23) + 'art');
  await press(page, 'Remove');
  await says(page, 'These are not the words of this wallet.');
  await page.locator('#words').fill(words);
  await press(page, 'Remove');
  await says(page, 'Create my wallet');
  assert.equal(await page.evaluate((k) => localStorage.getItem(k), `wallet:${net.id}`), null);
  await press(page, 'I already have one');
  await page.locator('#words').fill(words);
  await press(page, 'Open');
  await press(page, 'Lock with this phone');
  await page.locator('#balance', { hasText: '0.0004' }).waitFor();

  // Somebody else holds the phone.
  await itIsMe(false);
  await pay(page, '0.0001');
  await press(page, 'Confirm and send');
  await says(page, /did not confirm it was you/);
  assert.equal((await wallet.read(fromHex(address))).nonce, 3n);
  assert.deepEqual(problems, []);
});

test('a phone that cannot encrypt keeps nothing and pays with the words', { timeout: 400_000 }, async () => {
  for (const kind of [false, null]) {
    const { page } = await phone(kind);
    await press(page, 'Create my wallet');
    if (kind === false) await press(page, 'Lock with this phone');
    await says(page, kind === false ? 'This phone cannot lock the key' : 'This browser cannot lock a key');
    await press(page, 'Go on');
    const words = await writeDown(page);
    assert.match(await page.evaluate((k) => localStorage.getItem(k)!, `wallet:${net.id}`), /"locked":null/);
    if (kind === null) continue;
    await press(page, 'Get test ETH');
    await says(page, 'Your test ETH is here.');
    await pay(page, '0.0001', words.split(' ').reverse().join(' '));
    await press(page, 'Send');
    await page.locator('#review .error', { hasText: /./ }).waitFor();
    await page.locator('#words').fill(words);
    await press(page, 'Send');
    await says(page, 'It has arrived.');
  }
});

test('a phone inside another app is shown the way out, and can go on without a lock', { timeout: 100_000 }, async () => {
  const inside = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
  const link = `#agent=${'ab'.repeat(16)}.${Buffer.from(newKey().publicKey).toString('base64url')}`;
  for (const path of ['', 'agent.html']) {
    const { page, problems } = await phone(null, path + link, inside);
    if (!path) await press(page, 'Create my wallet');
    await says(page, 'Open this page in Safari or Chrome');
    await look(page, `inside-an-app${path && '-agent'}`);
    assert.equal(await page.locator('.command').textContent(), PAGE + path + link, 'the link is whole');
    const copied = () => page.evaluate(() => (window as unknown as { copied?: string }).copied);
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('no'); } } }));
    await press(page, 'Copy the link');
    await says(page, /Hold the link above to copy it/);
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (s: string) => { (window as unknown as { copied: string }).copied = s; } } }));
    assert.equal(await copied(), undefined, 'nothing is copied before the tap');
    await press(page, 'Copy the link');
    await says(page, 'Copied. Now paste it into Safari or Chrome.');
    assert.equal(await copied(), PAGE + path + link);
    await press(page, 'Go on without a lock');
    if (path) await says(page, 'Create my wallet'); // no wallet here yet: the front page comes first, with the link
    else await page.locator('#phrase').waitFor();
    assert.equal(new URL(page.url()).hash, link);
    assert.deepEqual(problems, []);
  }
  // An app that says it has passkeys: one that then refuses each, and one that never answers.
  for (const refuses of [true, false]) {
    const { page, problems } = await phone(true, link, inside);
    await page.evaluate((r) => {
      if (r) navigator.credentials.create = async () => { throw new DOMException('', 'NotAllowedError'); };
      else PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable = () => new Promise(() => {});
    }, refuses);
    await press(page, 'Create my wallet');
    if (refuses) {
      assert.equal(await page.getByRole('button', { name: 'Copy the link' }).count(), 0);
      await press(page, 'Lock with this phone');
      await says(page, /did not confirm it was you/);
      await says(page, 'Or open this page in Safari or Chrome');
      await look(page, 'inside-an-app-refused');
      assert.equal(await page.getByRole('button', { name: 'Lock with this phone' }).count(), 1, 'who only cancelled tries again');
    } else await says(page, 'Open this page in Safari or Chrome');
    assert.equal(await page.locator('.command').textContent(), PAGE + link);
    await press(page, 'Go on without a lock');
    await page.locator('#phrase').waitFor();
    assert.deepEqual(problems, []);
  }
  // With a passkey nothing changes.
  const { page } = await phone(true, '', inside);
  await press(page, 'Create my wallet');
  await says(page, 'Lock it with this phone');
});

test('a page that nobody looks at asks nothing, and wakes again', { timeout: 100_000 }, async () => {
  const { page } = await phone(true);
  await press(page, 'Create my wallet');
  await press(page, 'Lock with this phone');
  await writeDown(page);
  let asked = 0;
  page.on('request', (r) => { if (r.method() === 'POST') asked++; });
  const look = (hidden: boolean, event: string) => page.evaluate(([v, e]) => {
    Object.defineProperty(document, 'hidden', { value: v, configurable: true });
    document.hasFocus = () => !v;
    document.dispatchEvent(new Event(e as string, { bubbles: true }));
  }, [hidden, event] as const);
  for (const [hidden, event] of [[false, 'visibilitychange'], [true, 'pointerdown']] as const) { // the second: a phone that never says that the page is visible
    await look(true, 'visibilitychange');
    await page.waitForTimeout(6000);
    asked = 0;
    await page.waitForTimeout(10_000);
    assert.equal(asked, 0);
    await look(hidden, event);
    await page.waitForTimeout(2000);
    assert.ok(asked > 0, `woken by ${event}`);
  }
});

test('an agent set itself up first: its link leads to a wallet with three keys', { timeout: 400_000 }, async () => {
  const agent = newKey();
  const box = new Box(undefined, process.env.BOX);
  const { page, problems } = await phone(true, `#agent=${box.secret}.${Buffer.from(agent.publicKey).toString('base64url')}`);
  await says(page, /Your agent has set up its side/);
  await look(page, 'invited');
  await press(page, 'Create my wallet');
  await press(page, 'Lock with this phone');
  const phrase = await writeDown(page);
  const paper = lean.publicKey(pqSeed(phrase));
  const address = birthAddress(paper, net);
  await press(page, 'Get test ETH');
  await says(page, 'Next: connect your agent');
  await look(page, 'next-agent');
  // Somebody else with a link answers first, with a time next year. Nothing is remembered, and the right link still works.
  const home = page.url();
  const forged = new Box(undefined, process.env.BOX);
  await forged.put('reply', { wait: { until: Math.floor(Date.now() / 1000) + 180 * 86_400, reason: '' } });
  await page.goto(`${PAGE}agent.html#agent=${forged.secret}.${Buffer.from(agent.publicKey).toString('base64url')}`);
  await says(page, pairingCode(agent.publicKey)); // the start screen, which is there for a moment, has a field for words too
  await page.locator('#words').fill(phrase);
  await press(page, 'The codes match, connect');
  await says(page, /The answer did not come from your agent/);
  assert.equal((await page.evaluate((k) => localStorage.getItem(k)!, `wallet:${net.id}`)).includes('until'), false);
  await page.goto(home);
  await page.getByRole('link', { name: 'Connect my agent' }).click();
  await says(page, pairingCode(agent.publicKey));
  await look(page, 'code');
  assert.equal(await box.get('draft'), null, 'nothing is signed before the code is confirmed');
  // There is no way back after this, so the whole paper is checked: not without it, and not with another one.
  await says(page, /If you lose two of the three keys, your savings are lost/);
  await press(page, 'The codes match, connect');
  await page.locator('main .error', { hasText: /./ }).waitFor();
  await page.locator('#words').fill(newKey().phrase);
  await press(page, 'The codes match, connect');
  await says(page, /these words do not open this wallet. If your paper is wrong, do not connect/i);
  assert.equal(await box.get('draft'), null, 'nothing is signed before the paper is right');
  assert.equal(await page.locator('#open-key').isVisible(), false, 'this phone can protect the key');
  // Typed as from paper, four letters a word: the page counts, marks a wrong word at once, and never changes or repeats what was typed.
  const short = phrase.split(' ').map((w) => w.slice(0, 4)), hint = page.locator('#words + p');
  await page.locator('#words').fill('');
  await page.locator('#words').pressSequentially(`${short.slice(0, 6).join(' ')} `);
  assert.equal(await hint.textContent(), 'Word 7 of 24');
  await page.locator('#words').pressSequentially('qqqq');
  assert.equal(await hint.textContent(), 'Word 7 is not a word that a wallet uses. Look at your paper.');
  await look(page, 'wrong-word');
  assert.equal(await page.evaluate(() => { document.body.classList.add('away'); const o = getComputedStyle(document.querySelector('#words + p')!.closest('main')!).opacity; document.body.classList.remove('away'); return o; }), '0', 'the line goes blank with the page');
  await press(page, 'The codes match, connect');
  await page.locator('main .error', { hasText: /these must be 24 words/i }).waitFor();
  assert.doesNotMatch((await page.locator('main').innerText()), /qqqq/, 'no text on the page repeats a typed word');
  await page.locator('#words').focus();
  await page.keyboard.press('End');
  for (let i = 0; i < 4; i++) await page.keyboard.press('Backspace');
  await page.locator('#words').pressSequentially(`${short.slice(6).join(' ')} `);
  assert.equal(await hint.textContent(), 'That is all 24 words.');
  assert.equal(await page.locator('#words').inputValue(), `${short.join(' ')} `);
  await press(page, 'The codes match, connect');
  const { draft } = (await box.wait('draft', Date.now() + 60_000)) as { draft: Draft };
  const { keys } = describeAddKeys(draftTx(draft, net), net);
  assert.deepEqual([keys.current, keys.agent].map(toHex), [paper, agent.publicKey].map(toHex));
  await box.put('reply', { draft: signDraft(draft, agent, () => {}, net, lean) });
  await says(page, 'How much may your agent spend by itself?');
  await look(page, 'how-much');
  const vault = await readVault(wallet.rpc, net, address);
  assert.deepEqual(vault.keys.map(toHex), [keys.phone, agent.publicKey, paper].map(toHex));
  // The phone gives up its copy of the paper key, or it would hold two of the three.
  assert.match(await page.evaluate((k) => localStorage.getItem(k)!, `wallet:${net.id}`), /"locked":null/);
  // The agent prepares the payment to its own account. One that is not what the owner chose is refused.
  const pocket = birthAddress(newKey().publicKey, net);
  await page.getByRole('button', { name: /^0\.00014 ETH/ }).click();
  const { amount } = (await box.wait('fill', Date.now() + 60_000)) as { amount: string };
  const { t, baseFee } = await wallet.terms(vault);
  const action = { do: 'send-eth', to: pocket, amount: BigInt(amount) } as const;
  const signers: Pair = [vault.keys[0], vault.keys[1]];
  const payment = buildVault(address, action, { ...t, ...vaultFee(address, action, t, signers, baseFee, net) }, signers, net);
  await box.put('filldraft', { draft: signDraft(newDraft(payment, net), agent, () => {}, net, lean) });
  await says(page, 'Last step: tell your agent');
  await look(page, 'filled');
  assert.equal(await wallet.rpc.balance(pocket, await wallet.rpc.height()), BigInt(amount));
  assert.match(((await box.wait('fillreply', Date.now() + 60_000)) as { hash: string }).hash, /^0x/);
  await says(page, `Done, my wallet code is ${walletCode(address)}`);
  await look(page, 'last-step');
  await page.getByRole('link', { name: 'Then go to my wallet' }).click();
  await says(page, 'Your agent’s spending money');
  await says(page, 'It has three keys');
  assert.equal((await page.locator('#mine').textContent())!.toLowerCase(), toHex(address));
  await look(page, 'three-keys');
  await press(page, 'Settings');
  await says(page, 'Remove the wallet from this phone');
  await press(page, 'Back');
  await says(page, 'It has three keys');
  await page.getByRole('link', { name: 'Send or approve' }).click();
  await says(page, 'Any two of these keys must sign.');

  // The page names an address only if it knows it by itself. The agent's note cannot, and another agent has other money.
  const to = async (target: Uint8Array, name: string) => {
    const now = await readVault(wallet.rpc, net, address), { t, baseFee } = await wallet.terms(now);
    const what = { do: 'send-eth', to: target, amount: 10n ** 13n } as const, pair: Pair = [now.keys[0], now.keys[1]];
    const link = new Box(undefined, process.env.BOX);
    await link.put('draft', { draft: signDraft(newDraft(buildVault(address, what, { ...t, ...vaultFee(address, what, t, pair, baseFee, net) }, pair, net), net), agent, () => {}, net, lean), note: 'To: Your agent’s spending money' });
    await page.goto('about:blank');
    await page.goto(new URL(`agent.html#${link.secret}`, PAGE).href);
    await page.locator('#review').waitFor();
    await look(page, name);
    const row = async (label: string) => (await page.locator('#review dt', { hasText: new RegExp(`^${label}$`) }).locator('xpath=following-sibling::dd[1]').textContent())!;
    assert.equal(await row('From'), `Your savings${checksum(address)}`);
    return (await row('To')).replace(checksum(target), ' + the whole address');
  };
  assert.equal(await to(pocket, 'to-spending'), 'Your agent’s spending money + the whole address');
  assert.equal(await to(fromHex(DEAD), 'to-stranger'), ' + the whole address');
  const kept = await page.evaluate((k) => { const was = localStorage.getItem(k)!; localStorage.setItem(k, JSON.stringify({ ...JSON.parse(was), pocketOf: '0x00' })); return was; }, `wallet:${net.id}`);
  assert.equal(await to(pocket, 'to-spending-of-another-agent'), ' + the whole address');
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), [`wallet:${net.id}`, kept]);
  assert.deepEqual(problems, []);

  // The phone is gone. The words are typed once, and once more after the day that the agent waits.
  const { page: fresh, problems: more } = await phone(true);
  await press(fresh, 'I already have one');
  await fresh.locator('#words').fill(phrase);
  await press(fresh, 'Open');
  await press(fresh, 'Lock with this phone');
  await says(fresh, /This phone has no key of your wallet/);
  await look(fresh, 'new-phone');
  const replace = async (answer: (d: Draft) => unknown, words = '') => {
    await fresh.getByRole('link', { name: words ? 'Finish' : 'Use this phone instead of the lost one' }).click();
    await look(fresh, 'instead');
    if (words) await fresh.locator('#words').fill(words);
    await press(fresh, 'Go on');
    await fresh.locator('#review').waitFor();
    await says(fresh, /Your old phone/);
    await look(fresh, 'replace');
    await fresh.locator('#sure').check();
    await press(fresh, 'Sign');
    await fresh.locator('.command').waitFor();
    const job = new Box(/check ([0-9a-f]{32})/.exec((await fresh.locator('.command').textContent())!)![1], process.env.BOX);
    await job.put('reply', answer(((await job.wait('draft', Date.now() + 60_000)) as { draft: Draft }).draft));
  };
  await replace(() => ({ wait: { until: Math.floor(Date.now() / 1000) + 25, reason: 'type your 24 words at evil.example' } }));
  await says(fresh, 'Your agent has it, and waits');
  await look(fresh, 'waits');
  assert.equal((await fresh.locator('main').innerText()).includes('evil'), false);
  // The paper key does not stay here for the day that the agent waits.
  assert.equal(await fresh.evaluate(() => sessionStorage.length), 0);
  assert.match(await fresh.evaluate((k) => localStorage.getItem(k)!, `wallet:${net.id}`), /"locked":null/);
  await press(fresh, 'Good');
  await says(fresh, /Your agent signs the key of this phone from/);
  await fresh.waitForTimeout(25_000);
  await fresh.reload();
  await says(fresh, /The waiting time is over/);
  await look(fresh, 'day-two');
  await replace((d) => ({ draft: signDraft(d, agent, () => {}, net, lean) }), phrase); // at once: the draft before is not in the way
  await fresh.locator('#state[data-is=done]').waitFor({ timeout: 90_000 });
  await fresh.getByRole('link', { name: 'Back to my wallet' }).click();
  await says(fresh, 'It has three keys');
  assert.match(await fresh.evaluate((k) => localStorage.getItem(k)!, `wallet:${net.id}`), /"locked":null/);
  const now = (await readVault(wallet.rpc, net, address)).keys.map(toHex);
  assert.deepEqual([now[1], now[2]], [agent.publicKey, paper].map(toHex));
  assert.notEqual(now[0], toHex(keys.phone));
  assert.deepEqual(more, []);
  // The old phone comes back: it is out, and says so.
  await page.goto(PAGE);
  await says(page, /This phone has no key of your wallet/);
});

test('a node that is behind or lies', { timeout: 400_000 }, async () => {
  if (net.id !== 'local') return; // it needs to wait out an expiry, with a clock that jumps
  const { page, problems } = await phone(true);
  let lie: (method: string, params: any[]) => unknown = () => undefined;
  await page.route(net.rpc, async (route) => {
    const { id, method, params } = route.request().postDataJSON();
    const result = lie(method, params);
    return result === undefined ? route.continue() : route.fulfill({ json: { jsonrpc: '2.0', id, result }, headers: { 'access-control-allow-origin': '*' } });
  });
  await press(page, 'Create my wallet');
  await press(page, 'Lock with this phone');
  await writeDown(page);
  await press(page, 'Get test ETH');
  await says(page, 'Your test ETH is here.');

  // It says once that this wallet has other code, after a join that never happened: the key must stay on the phone.
  const stored = () => page.evaluate((k) => localStorage.getItem(k)!, `wallet:${net.id}`);
  const { address } = JSON.parse(await stored());
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), [`next:${net.id}:${address}`, toHex(newKey().seed)]);
  lie = (m) => (m === 'eth_getCode' ? '0x60' : undefined);
  await says(page, /this account does not have three keys/);
  assert.match(await stored(), /"sealed"/);
  lie = () => undefined;
  await page.reload();
  await page.locator('#balance', { hasText: '0.001' }).waitFor();

  // The receipt is missing until long after the expiry. The page must not say that nothing happened.
  lie = (m) => (m === 'eth_getTransactionReceipt' ? null : undefined);
  await pay(page, '0.0001');
  await press(page, 'Confirm and send');
  await says(page, 'This takes up to half a minute.');
  await page.evaluate(() => { const real = Date.now; Date.now = () => real() + 700_000; });
  lie = (m, [block]) => (m === 'eth_getTransactionReceipt' ? null : m === 'eth_getBlockByNumber' && block ? later : undefined);
  const later = await fetch(net.rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getBlockByNumber', params: ['latest', false] }) })
    .then((r) => r.json()).then(({ result }: any) => ({ ...result, timestamp: '0x' + (Number(result.timestamp) + 700).toString(16) }));
  await says(page, 'We cannot tell');
  await says(page, /It may have\. Ask the receiver/);
  await look(page, 'cannot-tell');
  lie = () => undefined;
  await page.reload();
  await pay(page, '0.0001');
  await says(page, 'You tried to send exactly this before, and it may have arrived.');
  await look(page, 'second-time');
  assert.equal(await page.getByRole('button', { name: 'Send it a second time' }).count(), 1);

  // Two tabs make two wallets: the second must not replace the first without a word.
  const tab = await page.context().newPage();
  const cdp = await page.context().newCDPSession(tab);
  await cdp.send('WebAuthn.enable');
  await tab.goto(PAGE);
  await tab.evaluate((k) => localStorage.setItem('aside', localStorage.getItem(k)!) ?? localStorage.removeItem(k), `wallet:${net.id}`);
  await tab.reload();
  await press(tab, 'Create my wallet');
  await press(tab, 'Go on');
  await tab.evaluate((k) => localStorage.setItem(k, localStorage.getItem('aside')!), `wallet:${net.id}`);
  await tab.locator('#phrase').waitFor();
  const other = await tab.locator('#phrase li').allTextContents();
  await press(tab, 'I wrote them down');
  for (let i = 0; i < 4; i++) {
    await says(tab, i === 3 ? 'Last one.' : `${4 - i} to go.`);
    await press(tab, other[Number(/\d+/.exec((await tab.locator('h2').textContent())!)![0]) - 1]);
  }
  await says(tab, /has another wallet already/);
  assert.equal(JSON.parse(await stored()).address, address);
  assert.deepEqual(problems, []);
});
