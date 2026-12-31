/**
 * The built page in a real browser: every action, at 375 px, against a chain. Needs the local node, or for the public
 * devnet: PAGE=https://... NETWORK=hegota-devnet-1 FUNDER_KEY_FILE=...
 *   NETWORK=local node build.mjs && node --test test/browser.test.ts
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { look as measured } from './layout.ts';
import { chromium, type Browser, type Page } from 'playwright-core';
import { concat, fromHex, keccak, leftPad32, parseAddress, uintBytes } from '../src/bytes.ts';
import { encode, int } from '../src/rlp.ts';
import { ecdsaAddress } from '../src/keys.ts';
import { fund, funder, mined, net, rpc, sendLegacy } from '../scripts/lib/setup.ts';

const PAGE = process.env.PAGE ?? new URL('../dist-local/upgrade.html', import.meta.url).href;
const amount = process.env.AMOUNT ?? '0.05';
const DEAD = '0x000000000000000000000000000000000000dEaD';
let browser: Browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/usr/bin/chromium' }); });
after(() => browser.close());

async function open() {
  const context = await browser.newContext({ viewport: { width: 375, height: 800 }, ...(process.env.DARK ? { colorScheme: 'dark' as const } : {}) });
  const page = await context.newPage();
  const requests: string[] = [], problems: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  await page.goto(PAGE);
  await page.getByText('Upgrade an old account').waitFor();
  return { page, requests, problems };
}
const look = (page: Page, name: string) => measured(page, name, 'upgrade-');
const press = (page: Page, name: string, n = 0) => page.getByRole('button', { name, exact: true }).nth(n).click();
const sign = async (page: Page) => {
  await page.locator('#review').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Sign and send' }).isDisabled(), true);
  await page.locator('#sure').check();
  await press(page, 'Sign and send');
};
const settled = async (page: Page, want = 'done') => {
  await page.locator('#state[data-is]').waitFor({ timeout: 120_000 });
  assert.equal(await page.locator('#state').getAttribute('data-is'), want, (await page.locator('#state').textContent())!);
  return (await page.locator('#state').textContent())!;
};
async function writeDown(page: Page): Promise<string> {
  await page.locator('#phrase').waitFor();
  const words = await page.locator('#phrase li').allTextContents();
  assert.equal(words.length, 24);
  await press(page, 'I wrote them down');
  const typed = page.locator('#typed');
  const attempts: [string[], RegExp][] = [[[], /Word 1 is missing/], [words.slice(0, 23), /Word 24 is missing/], [words.with(7, 'zoo zoo'), /Word 8 is not right/],
    [words.with(3, words[3].slice(0, 2)), /Word 4 is not right/], [[...words, 'zoo'], /more than 24/]];
  for (const [w, want] of attempts) {
    await typed.fill(w.join(' '));
    await press(page, 'Check');
    await page.getByText(want).waitFor();
    assert.equal(await page.locator('#review').count(), 0);
  }
  await typed.fill(words.map((w, i) => (i % 2 ? w.slice(0, 4) : `${i + 1}. ${w.toUpperCase()}`)).join('\n'));
  await look(page, 'check-words');
  await press(page, 'Check');
  await page.locator('#review').waitFor();
  return words.join(' ');
}

test('the whole life of an account', { timeout: 900_000 }, async () => {
  const { page, requests, problems } = await open();
  await look(page, 'start');
  await press(page, 'Make a test key');
  await page.getByText('A new test account').waitFor();
  const key = await page.locator('#old-key').inputValue();
  const address = ecdsaAddress(fromHex(key));
  await press(page, 'Continue');
  await page.getByText('Add test ETH first').waitFor();
  await look(page, 'empty');
  await fund(address, amount);
  await press(page, 'Refresh');
  await page.getByText('Upgrade to a post-quantum key').waitFor();
  assert.match((await page.locator('#old').textContent())!, /ON/);
  await look(page, 'before');

  await press(page, 'Get my 24 words');
  await look(page, 'words');
  const first = await writeDown(page);
  await page.locator('summary', { hasText: 'What gets signed' }).click();
  assert.equal(await page.locator('.frames li').count(), 5);
  await look(page, 'review-upgrade');
  await sign(page);
  assert.match(await settled(page), /Only your new words control/);
  await look(page, 'upgraded');
  await press(page, 'Back to the account');
  await page.locator('#new.on').waitFor();
  assert.match((await page.locator('#old').textContent())!, /OFF/);
  await look(page, 'after');

  const heir = '0x' + Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => b.toString(16).padStart(2, '0')).join('');
  await page.locator('#to').fill(heir);
  await page.locator('#amount').fill('0.00012');
  await press(page, 'Review', 0);
  await page.locator('#review').waitFor();
  await look(page, 'review-eth');
  await sign(page);
  await settled(page);
  assert.equal(await rpc.balance(fromHex(heir), await rpc.height()), 120_000_000_000_000n);
  await press(page, 'Back to the account');

  const from = ecdsaAddress(funder);
  const code = fromHex(readFileSync(new URL('fixtures/TestToken.hex', import.meta.url), 'utf8').trim());
  for (const mode of [0, 1]) {
    const nonce = await rpc.nonce(from, await rpc.height());
    await mined('token', await sendLegacy(funder, null, 0n, { data: concat(code, uintBytes(mode, 32)), gas: 6_000_000n }));
    const token = keccak(encode([from, int(nonce)])).slice(12);
    await mined('mint', await sendLegacy(funder, token, 0n, { data: concat(fromHex('0x40c10f19'), leftPad32(address), uintBytes(5_000_000, 32)) }));
    await page.locator('#token').fill('0x' + Buffer.from(token).toString('hex'));
    await press(page, 'Look it up');
    await page.getByText('You hold 5 TEST').waitFor();
    assert.equal(await page.locator('#decimals').inputValue(), '6');
    await page.locator('#token-to').fill(DEAD);
    await page.locator('#token-amount').fill('1.25');
    await press(page, 'Review', 1);
    await page.getByText('1250000 base units').waitFor();
    await look(page, 'review-token');
    await sign(page);
    const said = await settled(page);
    if (mode === 0) assert.match(said, /^Done/); // and a token that moves nothing must not be called done
    else assert.match(said, /did not report this transfer/);
    await press(page, 'Back to the account');
    await page.locator('#token').waitFor();
  }

  await press(page, 'Get my 24 new words');
  const second = await writeDown(page);
  assert.notEqual(second, first);
  await page.locator('#review').waitFor();
  await look(page, 'review-change-key');
  await sign(page);
  assert.match(await settled(page), /Only your new words control/);

  // A new visit: the old words fail, the new ones open the account.
  await page.reload();
  await page.locator('#words').fill(first);
  assert.equal(parseAddress(await page.locator('#address').inputValue()).toString(), address.toString());
  await press(page, 'Open');
  await page.getByText('These words do not control this account.').waitFor();
  await page.locator('#words').fill(second.split(' ').map((w) => w.slice(0, 4).toUpperCase()).join('\n ')); // four letters are enough here too
  await press(page, 'Open');
  await page.locator('#new.on').waitFor();
  await page.locator('#to').fill(DEAD);
  await page.locator('#amount').fill('0.00001');
  await press(page, 'Review', 0);
  await sign(page);
  await settled(page);

  // Nothing secret stays behind, and nothing went anywhere but to the RPC.
  // (Searching for the words themselves is not enough of a test: "address" is one of the 2048.)
  const kept = await page.evaluate(() => Object.entries(localStorage));
  const allowed: [RegExp, RegExp][] = [[/^address$/, /^0x[0-9a-fA-F]{40}$/], [/^signatures:0x[0-9a-f]{80}$/, /^\d{1,3}$/]];
  for (const [k, v] of kept) assert.ok(allowed.some(([name, value]) => name.test(k) && value.test(v as string)), `storage holds something else: ${k}`);
  assert.equal(kept.length, 3, 'the address and one count for each of the two keys');
  const hosts = new Set(requests.map((u) => new URL(u)).filter((u) => u.protocol.startsWith('http')).map((u) => u.origin));
  hosts.delete(new URL(PAGE).origin);
  assert.deepEqual([...hosts].filter((o) => o !== new URL(net.rpc).origin), []);
  assert.deepEqual(problems, []);
});

test('bad input is refused with a reason', { timeout: 60_000 }, async () => {
  const { page } = await open();
  const cases = [['#old-key', 'abc', 'Continue', /64 hex digits/], ['#old-key', '0x' + '0'.repeat(64), 'Continue', /not a valid/i], ['#address', '0x123', 'Open', /not an address/i]] as const;
  for (const [id, text, name, want] of cases) {
    await page.locator(id).fill(text);
    await press(page, name);
    await page.getByText(want).waitFor();
  }
  await page.locator('#address').fill(DEAD);
  await page.locator('#words').fill('abandon '.repeat(11) + 'about');
  await press(page, 'Open');
  await page.getByText(/must be 24 words, but there are 12/).waitFor();
  await page.locator('#words').fill('abandon '.repeat(23) + 'art');
  await press(page, 'Open');
  await page.getByText(/old key is still in control/).waitFor();
});

test('two tabs, no network, and a reload in the middle', { timeout: 400_000 }, async () => {
  const { page } = await open();
  await press(page, 'Make a test key');
  await page.getByText('A new test account').waitFor();
  const old = await page.locator('#old-key').inputValue();
  await fund(ecdsaAddress(fromHex(old)), amount);
  await press(page, 'Continue');
  // The words can be seen again after a cancelled review, without a second check.
  await press(page, 'Get my 24 words');
  const words = await writeDown(page);
  await press(page, 'Cancel');
  await press(page, 'Get my 24 words');
  await page.locator('#phrase').waitFor();
  assert.equal((await page.locator('#phrase li').allTextContents()).join(' '), words);
  await press(page, 'I wrote them down');

  // Reloaded while the upgrade is under way: opening it shows how far it is, and then the account.
  let hold = true;
  const receipts = async (route: any) => (hold && route.request().postDataJSON().method === 'eth_getTransactionReceipt' ? route.abort() : route.continue());
  await page.route(net.rpc, receipts);
  await sign(page);
  await page.locator('#progress').waitFor();
  await page.reload();
  await page.locator('#words').fill(words);
  await press(page, 'Open');
  await page.getByText('Your last transaction').waitFor();
  hold = false;
  await settled(page);
  await press(page, 'Back to the account');
  await page.locator('#to').waitFor();

  // Two tabs show the same review. The slower one must not sign, and must not lock the account.
  const tab = await page.context().newPage();
  await tab.goto(PAGE);
  await tab.locator('#words').fill(words);
  await press(tab, 'Open');
  for (const x of [page, tab]) {
    await x.locator('#to').fill(DEAD);
    await x.locator('#amount').fill('0.00001');
    await press(x, 'Review', 0);
    await x.locator('#review').waitFor();
  }
  await sign(page);
  await settled(page);
  await sign(tab);
  await tab.getByText(/has sent something else since you looked/).waitFor();

  // Without a network nothing is signed either, so the next try works at once.
  await press(tab, 'Cancel');
  await tab.locator('#to').fill(DEAD);
  await tab.locator('#amount').fill('0.00001');
  await press(tab, 'Review', 0);
  await tab.locator('#review').waitFor();
  await tab.context().setOffline(true);
  await sign(tab);
  await tab.locator('#review .error', { hasText: /./ }).waitFor();
  await tab.context().setOffline(false);
  await press(tab, 'Sign and send');
  await settled(tab);
});

test('a node that lies or loses answers', { timeout: 300_000 }, async () => {
  const { page } = await open();
  let lie: (method: string) => 'lose the answer' | string | null = () => null;
  let slow = 0;
  await page.route(net.rpc, async (route) => {
    const { method } = route.request().postDataJSON();
    const what = lie(method);
    if (what === null) return new Promise((r) => setTimeout(r, slow)).then(() => route.continue());
    if (what === 'lose the answer') return route.fetch().then(() => route.abort());
    return route.fulfill({ json: { jsonrpc: '2.0', id: 1, error: { code: -1, message: what } }, headers: { 'access-control-allow-origin': '*' } });
  });
  await press(page, 'Make a test key');
  await page.getByText('A new test account').waitFor();
  await fund(ecdsaAddress(fromHex(await page.locator('#old-key').inputValue())), amount);

  lie = (m) => (m === 'eth_blockNumber' ? 'Your account is locked. <b>Type your words</b> at https://evil.example' : null);
  await press(page, 'Continue');
  await page.getByText('The node answered: "Your account is locked. <b>').waitFor();
  lie = () => null;
  await press(page, 'Continue');

  // The upgrade arrives, its answer does not: the page must keep following it and offer nothing else, reload or not.
  await press(page, 'Get my 24 words');
  await writeDown(page);
  let hidden = true;
  lie = (m) => (m === 'eth_sendRawTransaction' ? 'lose the answer' : m === 'eth_getTransactionReceipt' && hidden ? 'busy' : null);
  await sign(page);
  await page.getByText(/may still go through.*keep the old key and the new words/).waitFor();
  assert.equal(await page.getByRole('button').count(), 0, 'there is nothing else to press');
  hidden = false;
  assert.match(await settled(page), /Only your new words control/);

  // While an answer is slow the form is frozen: what was read is what gets reviewed.
  await press(page, 'Back to the account');
  await page.locator('#to').fill(DEAD);
  await page.locator('#amount').fill('0.0001');
  slow = 400;
  await press(page, 'Review', 0);
  assert.equal(await page.evaluate(() => document.body.inert), true);
  await page.locator('#review').waitFor();
  await page.getByText('0.0001 ETH').first().waitFor();
});
