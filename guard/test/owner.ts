/**
 * Plays the owner on the real page, at 375 px with a virtual fingerprint reader:
 *   node guard/test/owner.ts "<link the agent gave>" "<code the agent gave>"
 * WELCOME_STANDIN=<url> answers for the welcome service while it is not there.
 */
import { chromium, type Page } from 'playwright-core';

const [link, code] = process.argv.slice(2), { WELCOME_STANDIN, SHOTS } = process.env;
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium' });
const context = await browser.newContext({ viewport: { width: 375, height: 740 }, hasTouch: true }), page = await context.newPage();
const press = (name: string) => page.getByRole('button', { name, exact: true }).click({ timeout: 30_000 });
const says = (p: Page, text: string | RegExp) => p.getByText(text).first().waitFor({ timeout: 120_000 });
page.on('pageerror', (e) => console.log('page error:', e.message));
const cdp = await context.newCDPSession(page);
await cdp.send('WebAuthn.enable');
await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });
if (WELCOME_STANDIN) await context.route(/welcome/, async (route) => {
  if (route.request().method() !== 'POST') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type' } });
  const r = await fetch(WELCOME_STANDIN, { method: 'POST', headers: { 'content-type': 'application/json' }, body: route.request().postData() });
  await route.fulfill({ status: r.status, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: await r.text() });
});
try {
  await page.goto(link);
  await says(page, /Your agent has set up its side/);
  await press('Create my wallet');
  await press('Lock with this phone');
  await page.locator('#phrase').waitFor();
  const words = await page.locator('#phrase li').allTextContents();
  await press('I wrote them down');
  for (let i = 0; i < 4; i++) {
    await says(page, i === 3 ? 'Last one.' : `${4 - i} to go.`);
    await press(words[Number(/\d+/.exec((await page.locator('h2').textContent())!)![0]) - 1]);
  }
  await press('Get test ETH');
  await says(page, 'Next: connect your agent');
  await page.getByRole('link', { name: 'Connect my agent' }).click();
  // The owner compares. A code that is not on the screen ends it here.
  await page.getByText(code).first().waitFor({ timeout: 20_000 }).catch(() => { throw new Error('the phone shows another code'); });
  await press('The codes match, connect');
  await says(page, 'How much may your agent spend by itself?');
  if (process.env.SPEND !== 'no') {
    // It offers about 15% and about 5% of the balance.
    await page.getByRole('button', { name: /^[\d.]+ ETH$/ }).first().click();
    await says(page, /Your agent got .* to spend by itself/);
    console.log('spending:', await page.getByText(/Your agent got/).first().textContent());
  } else await press('Nothing for now');
  // The owner sends this line to the agent, as it stands on the last screen.
  console.log('SEND:', await page.getByText(/Done, my wallet code is/).first().textContent());
  await page.getByRole('link', { name: 'Then go to my wallet' }).click();
  await says(page, '0x');
  console.log('the phone shows:', (await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 600));
} catch (e) {
  console.log('STOPPED:', (e as Error).message.split('\n')[0], '| screen:', (await page.locator('main').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 500));
  process.exitCode = 1;
}
if (SHOTS) await page.screenshot({ path: `${SHOTS}/owner-end.png`, fullPage: true });
await browser.close();
