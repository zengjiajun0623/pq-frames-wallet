/**
 * People come from X or Telegram, whose built-in browsers have no passkeys. There the page must send them to Safari or Chrome.
 * Everybody else sees exactly what they saw before. WebKit and Chromium at 375 px, against real files under the real address:
 * PAGE=https://pqacc.org/ [DIST=dist] [BEFORE=dist-before] NETWORK=hegota-devnet-1 node --test test/inapp.test.ts
 * DIST: these files stand in for the live ones. BEFORE: the build before the change, compared word for word.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, webkit, type Browser, type Page } from 'playwright-core';
import { toHex } from '../src/bytes.ts';
import { net, newKey, sleep, wallet } from '../scripts/lib/setup.ts';
import { birthAddress } from '../src/birth.ts';
import { look } from './layout.ts';

const { PAGE = 'https://pqacc.org/', DIST, BEFORE, WELCOME = 'https://pq-frames-welcome.bitllm.workers.dev/' } = process.env;
const AGENT = `#agent=${'ab'.repeat(16)}.${Buffer.from(new Uint8Array(40).fill(251)).toString('base64url')}`; // with - and _ in it
const HELP = /Safari.*Chrome|Chrome.*Safari/s, COPY = 'Copy the link', ON = 'Go on without a lock';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 9 Build/BP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Safari/605.1.15';

type Kind = { engine: 'chromium' | 'webkit'; ua: string; phone: boolean; touch?: boolean; passkey: 'works' | 'cannot encrypt' | 'none' | 'off' | 'refused' | 'silent' };
const HELPED: Record<string, Kind> = {
  'X on iPhone': { engine: 'webkit', ua: `${IPHONE} Mobile/15E148 Twitter for iPhone/11.40`, phone: true, passkey: 'none' },
  'Telegram on Android': { engine: 'chromium', ua: ANDROID, phone: true, passkey: 'none' },
  'iPhone, passkeys there but not usable': { engine: 'webkit', ua: `${IPHONE} Mobile/15E148`, phone: true, passkey: 'off' },
};
const SAME: Record<string, Kind> = {
  'phone with a passkey': { engine: 'chromium', ua: ANDROID.replace('; wv', ''), phone: true, passkey: 'works' },
  'desktop with a passkey': { engine: 'chromium', ua: WINDOWS, phone: false, passkey: 'works' },
  'desktop without a passkey': { engine: 'chromium', ua: WINDOWS, phone: false, passkey: 'none' },
  'laptop with a touch screen, no passkey': { engine: 'chromium', ua: WINDOWS, phone: false, touch: true, passkey: 'none' },
  'Mac with Safari, no passkey': { engine: 'webkit', ua: MAC, phone: false, passkey: 'off' },
};

const browsers: Partial<Record<Kind['engine'], Browser>> = {};
let account: { address: string; publicKey: string; locked: null };
before(async () => {
  browsers.chromium = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/usr/bin/chromium' });
  browsers.webkit = await webkit.launch();
  // A wallet with one key, as the page keeps it on a phone without a lock.
  const key = newKey(), address = birthAddress(key.publicKey, net);
  const r = await fetch(WELCOME, { method: 'POST', headers: { origin: new URL(PAGE).origin, 'content-type': 'application/json' }, body: JSON.stringify({ publicKey: toHex(key.publicKey) }) });
  assert.equal(r.status, 200, 'the welcome service made no account');
  for (let i = 0; (await wallet.read(address)).kind !== 'pq'; i++) { assert(i < 45, 'the account did not appear'); await sleep(2000); }
  account = { address: toHex(address), publicKey: toHex(key.publicKey), locked: null };
});
after(async () => { for (const b of Object.values(browsers)) await b.close(); });

async function open(kind: Kind, path = '', { files = DIST, clipboard = 'works', wallet: has = false } = {}) {
  const context = await browsers[kind.engine]!.newContext({ viewport: kind.phone ? { width: 375, height: 740 } : { width: 1280, height: 800 }, userAgent: kind.ua, hasTouch: kind.phone || !!kind.touch, isMobile: kind.phone, locale: 'en-US' });
  if (files) await context.route((u) => u.origin === new URL(PAGE).origin && !u.pathname.startsWith('/rpc'), (r) => {
    const name = new URL(r.request().url()).pathname.slice(1) || 'index.html';
    try { return r.fulfill({ contentType: 'text/html', body: readFileSync(`${files}/${name.includes('.') ? name : `${name}.html`}`) }); } catch { return r.fulfill({ status: 404 }); }
  });
  await context.addInitScript(({ passkey, clipboard, slot, record }) => {
    const w = window as unknown as { copied: string[]; PublicKeyCredential?: unknown };
    w.copied = [];
    if (passkey === 'none') { delete w.PublicKeyCredential; Object.defineProperty(navigator, 'credentials', { value: undefined, configurable: true }); }
    if (passkey === 'off') w.PublicKeyCredential = Object.assign(function () {}, { isUserVerifyingPlatformAuthenticatorAvailable: async () => false });
    if (passkey === 'refused') {
      w.PublicKeyCredential = Object.assign(function () {}, { isUserVerifyingPlatformAuthenticatorAvailable: async () => true });
      const no = async () => { throw new DOMException('not allowed here', 'NotAllowedError'); };
      Object.defineProperty(navigator, 'credentials', { configurable: true, value: { create: no, get: no } });
    }
    if (passkey === 'silent') w.PublicKeyCredential = Object.assign(function () {}, { isUserVerifyingPlatformAuthenticatorAvailable: () => new Promise(() => {}) });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard === 'missing' ? undefined : { writeText: async (t: string) => { if (clipboard === 'refused') throw new DOMException('no', 'NotAllowedError'); w.copied.push(t); } } });
    if (record && !localStorage.getItem(slot)) localStorage.setItem(slot, record);
  }, { passkey: kind.passkey, clipboard, slot: `wallet:${net.id}`, record: has ? JSON.stringify(account) : '' });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  if (kind.passkey === 'works' || kind.passkey === 'cannot encrypt') {
    const cdp = await context.newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: kind.passkey === 'works', automaticPresenceSimulation: true } });
  }
  await page.goto(PAGE + path);
  return { page, problems, close: () => context.close() };
}
const text = async (page: Page) => (await page.locator('main').innerText()).replace(/\s+/g, ' ').trim();
const buttons = (page: Page) => page.getByRole('button').allTextContents();
const copied = (page: Page) => page.evaluate(() => (window as unknown as { copied: string[] }).copied);
const press = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();
const appears = (page: Page, what: string | RegExp) => page.getByText(what).first().waitFor().catch(async () => { throw new Error(`no ${what} on: ${await text(page)}`); });
/** The help may stand on the first screen already, or come after "Create my wallet". */
async function toHelp(page: Page) {
  await page.getByRole('button').first().waitFor();
  const create = page.getByRole('button', { name: 'Create my wallet', exact: true });
  if (!(await page.getByRole('button', { name: COPY, exact: true }).count()) && (await create.count())) await create.click();
  await page.getByRole('button', { name: COPY, exact: true }).waitFor().catch(async () => { throw new Error(`no "${COPY}" on: ${await text(page)}`); });
  assert.match(await text(page), HELP);
  const names = await buttons(page);
  assert(names.indexOf(COPY) < names.indexOf(ON), `the copy button comes first, the other one second: ${names}`);
}
const full = (hash = '') => new URL(PAGE).href + hash;

for (const [name, kind] of Object.entries(HELPED)) {
  test(`${name}, front page: go to Safari or Chrome, or go on without a lock`, async () => {
    const { page, problems, close } = await open(kind);
    await toHelp(page);
    await look(page, 'inapp', `${kind.engine}-`);
    assert.deepEqual(await copied(page), [], 'nothing is copied before the tap');
    await press(page, COPY);
    await page.waitForFunction(() => (window as unknown as { copied: string[] }).copied.length > 0);
    assert.deepEqual(await copied(page), [full()]);
    await press(page, ON);
    await appears(page, 'Write down these 24 words');
    assert.deepEqual(problems, []);
    await close();
  });
  test(`${name}, front page with an agent's link: the whole link is copied`, async () => {
    const { page, problems, close } = await open(kind, AGENT);
    await toHelp(page);
    assert.deepEqual(await copied(page), []);
    await press(page, COPY);
    await page.waitForFunction(() => (window as unknown as { copied: string[] }).copied.length > 0);
    assert.deepEqual(await copied(page), [full(AGENT)]);
    await press(page, ON);
    await appears(page, 'Write down these 24 words');
    assert.deepEqual(problems, []);
    await close();
  });
  test(`${name}, agent page with a link and a wallet: help comes before the words, the link stays whole`, async () => {
    const { page, problems, close } = await open(kind, `agent.html${AGENT}`, { wallet: true });
    await toHelp(page);
    assert.equal(await page.locator('#words:visible').count(), 0, 'no words are asked for yet');
    await look(page, 'inapp-agent', `${kind.engine}-`);
    assert.deepEqual(await copied(page), []);
    await press(page, COPY);
    await page.waitForFunction(() => (window as unknown as { copied: string[] }).copied.length > 0);
    const [link] = await copied(page);
    assert([full(AGENT), full(`agent.html${AGENT}`), full(`agent${AGENT}`)].includes(link), `not the whole link: ${link}`);
    await press(page, ON);
    await appears(page, 'Connect your agent');
    assert.equal(await page.evaluate(() => Object.keys(localStorage).filter((k) => /^(phone|next):/.test(k)).length), 0, 'no key is stored yet');
    assert.deepEqual(problems, []);
    await close();
  });
  for (const clipboard of ['refused', 'missing']) test(`${name}, clipboard ${clipboard}: the link can be read`, async () => {
    const { page, problems, close } = await open(kind, AGENT, { clipboard });
    await toHelp(page);
    await press(page, COPY);
    await appears(page, full(AGENT));
    assert.deepEqual(problems, []);
    await close();
  });
}

for (const phone of [true, false]) test(`a passkey that cannot encrypt, on a ${phone ? 'phone: the same help' : 'desktop: as before'}`, async () => {
  const { page, problems, close } = await open({ engine: 'chromium', ua: phone ? ANDROID : WINDOWS, phone, passkey: 'cannot encrypt' }, AGENT);
  await press(page, 'Create my wallet');
  await press(page, 'Lock with this phone');
  if (phone) {
    await toHelp(page);
    await press(page, COPY);
    await page.waitForFunction(() => (window as unknown as { copied: string[] }).copied.length > 0);
    assert.deepEqual(await copied(page), [full(AGENT)]);
  } else assert.match(await (appears(page, 'This phone cannot lock the key').then(() => text(page))), /Its passkeys cannot encrypt, so the page will not keep your key\. You type your 24 words each time you pay\. Go on$/);
  await press(page, phone ? ON : 'Go on');
  await appears(page, 'Write down these 24 words');
  assert.deepEqual(problems, []);
  await close();
});

// Some apps say that they have passkeys and then refuse each one; the page cannot tell that from an owner who cancelled. So both ways are open: again, or out.
test('an app that refuses every passkey: try again, or the same help', async () => {
  const { page, problems, close } = await open({ engine: 'webkit', ua: HELPED['X on iPhone'].ua, phone: true, passkey: 'refused' }, AGENT);
  await press(page, 'Create my wallet');
  await press(page, 'Lock with this phone');
  await toHelp(page);
  assert((await buttons(page)).includes('Lock with this phone'), 'an owner who only cancelled can try again');
  await press(page, COPY);
  await page.waitForFunction(() => (window as unknown as { copied: string[] }).copied.length > 0);
  assert.deepEqual(await copied(page), [full(AGENT)]);
  await press(page, ON);
  await appears(page, 'Write down these 24 words');
  assert.deepEqual(problems, []);
  await close();
});
test('an app that never answers whether it has passkeys: the same help after some seconds', async () => {
  const { page, close } = await open({ engine: 'webkit', ua: HELPED['X on iPhone'].ua, phone: true, passkey: 'silent' }, AGENT);
  await toHelp(page);
  await close();
});

/** What everybody else sees: each screen's words and buttons. */
async function walk(kind: Kind, files?: string) {
  const seen: string[] = [];
  const note = async (page: Page) => { seen.push(`${await text(page)} | ${await buttons(page)}`); };
  for (const hash of ['', AGENT]) {
    const { page, problems, close } = await open(kind, hash, { files });
    await appears(page, 'Create my wallet');
    await note(page);
    await press(page, 'Create my wallet');
    await appears(page, kind.passkey === 'works' ? 'Lock it with this phone' : 'This browser cannot lock a key');
    await note(page);
    await press(page, kind.passkey === 'works' ? 'Lock with this phone' : 'Go on');
    await appears(page, 'Write down these 24 words');
    assert.deepEqual(problems, []);
    await close();
  }
  const { page, problems, close } = await open(kind, `agent.html${AGENT}`, { files, wallet: true });
  await appears(page, 'Connect your agent');
  await note(page);
  assert.deepEqual(problems, []);
  await close();
  return seen;
}
for (const [name, kind] of Object.entries(SAME)) test(`${name}: nothing has changed`, async () => {
  const now = await walk(kind);
  assert(!now.some((s) => s.includes(ON) || s.includes(COPY) || HELP.test(s)), now.join('\n'));
  if (kind.passkey !== 'works') assert.match(now[1], /This browser cannot lock a key So it will not keep yours\. You type your 24 words each time you pay\. On a phone with Face ID or a fingerprint you do not have to\. Go on \| Go on$/);
  else assert.match(now[1], /Lock it with this phone Your phone will ask for your face, fingerprint or screen lock each time this wallet signs\. Lock with this phone Back \| Lock with this phone,Back$/);
  if (BEFORE) assert.deepEqual(now, await walk(kind, BEFORE));
});
