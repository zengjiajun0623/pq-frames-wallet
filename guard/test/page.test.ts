/**
 * The real page, the real drop box and the real command line on the public devnet. Costs a little test ETH:
 *   NETWORK=hegota-devnet-1 PAYER=<GUARD_HOME of a guard with a funded pocket> CLI=<pq-guard.mjs> PAGE=<url of the page> node --test guard/test/page.test.ts
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { chromium, type Page } from 'playwright-core';
import { checksum, equal, fromHex } from '../../src/bytes.ts';
import { ecdsaAddress, newEcdsaKey } from '../../src/keys.ts';
import { readVault } from '../../vault/vault.ts';
import { go, log, net, newKey, rpc, wallet } from '../../scripts/lib/setup.ts';

const { CLI, PAGE, PAYER } = process.env as Record<string, string>;
const run = promisify(execFile);
const guard = (home: string) => async (...args: string[]) => {
  const env = { ...process.env, GUARD_HOME: home, GUARD_PAGE: PAGE };
  const out = await run('node', [CLI, ...args], { env }).then((x) => x.stdout, (e) => e.stdout as string);
  log(`agent: ${args[0]}`, out.replace(/\s+/g, ' ').slice(0, 220));
  return JSON.parse(out);
};
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium' });
const press = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();
async function signIt(page: Page) {
  await page.locator('#review').waitFor();
  await page.locator('#sure').check();
  await press(page, 'Sign');
}
const settled = async (page: Page, want: RegExp) => {
  await page.locator('#state[data-is]').waitFor({ timeout: 120_000 });
  assert.match((await page.locator('#state').textContent())!, want);
};
const word = async (page: Page, w: string) => {
  await page.locator('.command').waitFor();
  return new RegExp(`${w} ([0-9a-f]{32})`).exec((await page.locator('.command').textContent())!)![1];
};
const homes = [1, 2].map((i) => join(mkdtempSync(join(tmpdir(), 'guard-page-')), String(i)));
const [first, second] = homes.map(guard), payer = guard(PAYER);
after(async () => { await browser.close(); await second('stop'); });

test('page and agent on the public devnet', { timeout: 900_000 }, async () => {
  const ecdsa = newEcdsaKey(), paper = newKey(), account = ecdsaAddress(ecdsa), text = checksum(account);
  const pocket = (await payer('status')).spending.address;
  assert.equal((await payer('pay', text, '0.06', '--asked', `Send 0.06 ETH to my new test account ${text}`)).result, 'done');
  await payer('stop');
  await go('upgrade', await wallet.plan(await wallet.read(account), { do: 'upgrade', newKey: paper.publicKey }), { ecdsa, pq: [paper] });

  const page = await (await browser.newContext({ viewport: { width: 375, height: 800 } })).newPage();
  await page.goto(PAGE);
  await page.locator('#address').fill(text);
  await page.locator('#words').fill(paper.phrase);
  await press(page, 'Go on');
  const pair = async (agent: typeof first) => {
    const { code } = await agent('pair', await word(page, 'pair'));
    await page.locator('#code').waitFor();
    assert.equal(await page.locator('#code').textContent(), code);
    await press(page, 'The codes match');
    const joined = agent('join');
    await signIt(page);
    assert.equal((await joined).result, 'done');
  };
  await pair(first);
  await settled(page, /Two of your three keys must sign/);
  await press(page, 'Back to the account');

  // A contact added by command counts after 24 hours. One the owner writes into the file himself counts at once.
  await first('stop');
  const file = join(homes[0], 'config.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), people: [{ name: 'Pocket', address: pocket }] }));
  const a = await first('pay', pocket, '0.001', '--savings');
  const following = first('follow', a.link);
  await page.goto('about:blank');
  await page.goto(a.link);
  await page.getByText('back to the pocket').waitFor();
  await signIt(page);
  await settled(page, /^Done/);
  assert.equal((await following).result, 'done');

  await press(page, 'Back to the account');
  await page.locator('#to').fill(pocket);
  await page.locator('#amount').fill('0.001');
  await press(page, 'Review');
  await signIt(page);
  const link = await word(page, 'check');
  const { does, id } = await first('check', link);
  assert.match(does, /^pay 0\.001 ETH/);
  assert.equal((await first('cosign', link, id)).decision, 'sign');
  await settled(page, /^Done/);

  // Another agent takes over, on another machine.
  await first('stop');
  await press(page, 'Back to the account');
  await page.locator('#words').fill(paper.phrase);
  await press(page, 'Replace the agent’s key');
  await pair(second);
  const now = await readVault(rpc, net, account), { keys } = await second('status');
  assert.ok(equal(now.keys[1], fromHex(keys[0].publicKey)));
  log('account', text);
});
