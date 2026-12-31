/**
 * The second page in a real browser, with an agent played by this script. Needs the local node and a drop box:
 *   (cd box && npx wrangler dev --port 8799) and BOX=http://127.0.0.1:8799 for the build and the test.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { look as measured } from './layout.ts';
import { chromium, type Browser, type Page } from 'playwright-core';
import { readFileSync } from 'node:fs';
import { encode, int } from '../src/rlp.ts';
import { checksum, concat, equal, fromHex, keccak, leftPad32, toHex, uintBytes, type Bytes } from '../src/bytes.ts';
import { draftTx, newDraft, signDraft, type Draft } from '../src/draft.ts';
import { ecdsaAddress, newEcdsaKey } from '../src/keys.ts';
import { Box, BOX_SERVER, pairingCode } from '../box/box.ts';
import { buildVault, checkVault, describeAddKeys, describeVault, readVault, vaultFee, type VaultAction } from '../vault/vault.ts';
import { fund, funder, go, lean, mined, net, newKey, rpc, sendLegacy, show, wallet } from '../scripts/lib/setup.ts';

const BOX = process.env.BOX ?? BOX_SERVER;
const PAGE = process.env.PAGE ?? new URL('../dist-local/agent.html', import.meta.url).href;
const DEAD = '0x000000000000000000000000000000000000dEaD';
let browser: Browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/usr/bin/chromium' }); });
after(() => browser.close());

const press = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();
const look = (page: Page, name: string) => measured(page, name, 'agent-');
async function signIt(page: Page, name: string) {
  await page.locator('#review').waitFor();
  await look(page, name);
  assert.equal(await page.getByRole('button', { name: 'Sign', exact: true }).isDisabled(), true);
  await page.locator('#sure').check();
  await press(page, 'Sign');
}
async function settled(page: Page, want: RegExp) {
  await page.locator('#state[data-is]').waitFor({ timeout: 120_000 });
  assert.match((await page.locator('#state').textContent())!, want);
}
const boxOf = async (page: Page, word: string) => {
  await page.locator('.command').waitFor();
  return new Box(new RegExp(`${word} ([0-9a-f]{32})`).exec((await page.locator('.command').textContent())!)![1], BOX);
};
const soon = () => Date.now() + 60_000;
type Msg = { draft: Draft };

test('one key becomes three, both sides pay, and lost keys are replaced', { timeout: 600_000 }, async () => {
  const ecdsa = newEcdsaKey(), paper = newKey(), account = ecdsaAddress(ecdsa);
  await fund(account, process.env.AMOUNT ?? '0.05');
  await go('upgrade', await wallet.plan(await wallet.read(account), { do: 'upgrade', newKey: paper.publicKey }), { ecdsa, pq: [paper] });
  const context = await browser.newContext({ viewport: { width: 375, height: 800 } });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto(PAGE);
  await page.locator('#address').fill(checksum(account));
  await page.locator('#words').fill(newKey().phrase);
  await look(page, 'start');
  await press(page, 'Go on');
  await page.getByText(/these words do not control/i).waitFor();

  let agent = newKey();
  const pair = async () => {
    const box = await boxOf(page, 'pair');
    assert.deepEqual(await box.wait('hello', soon()), { kind: 'pair', network: net.id, account: checksum(account), version: 1 });
    await look(page, 'line');
    await box.put('key', { publicKey: toHex(agent.publicKey) });
    await page.locator('#code').waitFor();
    assert.equal(await page.locator('#code').textContent(), pairingCode(agent.publicKey));
    await look(page, 'code');
    assert.equal(await box.get('draft'), null, 'no draft before the owner has compared the codes');
    await press(page, 'The codes match');
    return box;
  };
  const cosign = async (box: Box, read: (d: Draft) => void) => {
    const { draft } = (await box.wait('draft', soon())) as Msg;
    read(draft);
    await box.put('reply', { draft: signDraft(draft, agent, () => {}, net, lean) });
  };

  // This browser cannot protect a key. Nothing goes on, and nothing is stored, before the owner has said that the agent is elsewhere.
  const unprotected = async (on: Page, name: string) => {
    assert.equal(await on.locator('#open-key').isVisible(), false);
    await press(on, name);
    await on.getByText(/this browser cannot protect a key/i).waitFor();
    assert.equal(await on.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith('next:') || k.startsWith('phone:'))), false);
    await look(on, 'cannot-protect');
    await on.locator('#open-key').check();
    await press(on, name);
  };
  // Join.
  await page.locator('#words').fill(paper.phrase);
  await unprotected(page, 'Go on');
  let box = await pair();
  await signIt(page, 'join');
  await cosign(box, (d) => assert.ok(equal(describeAddKeys(draftTx(d, net), net).keys.agent, agent.publicKey)));
  await settled(page, /Two of your three keys must sign/);
  let vault = await readVault(rpc, net, account);
  assert.deepEqual([vault.keys[1], vault.keys[2]], [agent.publicKey, paper.publicKey]);
  await press(page, 'Back to the account');
  await page.locator('#balance').waitFor();
  await look(page, 'account');

  // Begun on the phone. A refusal first: the account then waits until that draft is void, so it is tested last.
  const heir = async () => '0x' + Buffer.from(crypto.getRandomValues(new Uint8Array(20))).toString('hex');
  const first = await heir();
  await page.locator('#to').fill(first);
  await page.locator('#amount').fill('0.001');
  await press(page, 'Review');
  await signIt(page, 'send');
  box = await boxOf(page, 'check');
  await look(page, 'ask-agent');
  await cosign(box, (d) => checkVault(describeVault(draftTx(d, net), net), vault));
  await settled(page, /^Done/);
  assert.equal(await rpc.balance(fromHex(first), await rpc.height()), 10n ** 15n);

  // Begun by the agent, opened from its link.
  const propose = async (action: VaultAction, by = agent) => {
    vault = await readVault(rpc, net, account);
    const { t, baseFee } = await wallet.terms(vault);
    const pairOf: [Bytes, Bytes] = [vault.keys[1], vault.keys[0]];
    const tx = buildVault(account, action, { ...t, ...vaultFee(account, action, t, pairOf, baseFee, net) }, pairOf, net);
    const b = new Box(undefined, BOX);
    await b.put('draft', { draft: by === agent ? signDraft(newDraft(tx, net), by, () => {}, net, lean) : newDraft(tx, net), note: '<b>rent</b> for January' });
    return b;
  };
  const visit = async (b: Box) => { await page.goto('about:blank'); await page.goto(`${PAGE}#${b.secret}`); };
  const second = await heir();
  box = await propose({ do: 'send-eth', to: fromHex(second), amount: 2n * 10n ** 15n });
  await visit(box);
  await page.locator('#review').waitFor({ timeout: 8000 }).catch(async () => { throw new Error('screen: ' + await page.locator('main').textContent()); });
  assert.doesNotMatch((await page.locator('body').textContent())!, /January/, 'no text from a link is shown');
  assert.equal(page.url().includes(box.secret), false, 'the secret does not stay in the address bar');
  await signIt(page, 'approve');
  await settled(page, /^Done/);
  assert.match((await box.get('reply') as { hash: string }).hash, /^0x[0-9a-f]{64}$/);
  assert.equal(await rpc.balance(fromHex(second), await rpc.height()), 2n * 10n ** 15n);

  // Declined, unsigned by the agent, and a link that is not there.
  box = await propose({ do: 'send-eth', to: fromHex(DEAD), amount: 1n });
  await visit(box);
  await page.locator('#review').waitFor();
  await press(page, 'Refuse');
  assert.deepEqual(await box.wait('reply', soon()), { refused: 'the owner said no' });
  await visit(await propose({ do: 'send-eth', to: fromHex(DEAD), amount: 1n }, newKey()));
  await page.getByText(/your agent has not signed this/i).waitFor();
  await visit(new Box(undefined, BOX));
  await page.getByText(/nothing at this link/).waitFor();
  await press(page, 'Back');

  // An agent that asks for a second key, and a second link in the same tab.
  await visit(await propose({ do: 'replace-key', slot: 2, newKey: newKey().publicKey }));
  await page.getByText(/may not ask for a key change/).waitFor().catch(async () => { throw new Error('screen: ' + await page.locator('main').textContent()); });
  assert.equal(await page.locator('#review').count(), 0);
  box = await propose({ do: 'send-eth', to: fromHex(first), amount: 77n });
  await page.evaluate((s) => { location.hash = s; }, box.secret);
  await page.locator('#review').waitFor();
  // Somebody else with the link answers first: refusing still leaves the screen.
  await box.put('reply', { refused: 'forged' });
  await press(page, 'Refuse');
  await page.getByText('Accounts on this phone').waitFor();

  // Phone and paper pay without the agent. While the node is slow there is nothing left to cancel.
  await page.route(net.rpc, async (route) => {
    if (route.request().postDataJSON().method === 'eth_sendRawTransaction') await new Promise((ok) => setTimeout(ok, 4000));
    await route.continue();
  });
  await page.getByRole('button', { name: checksum(account).slice(0, 10) }).click();
  await page.locator('#to').fill(first);
  await page.locator('#amount').fill('0.001');
  await page.locator('#more summary').click();
  await page.locator('#words').fill(paper.phrase);
  await press(page, 'Review');
  await signIt(page, 'paper');
  await page.locator('#progress').waitFor({ timeout: 3500 });
  assert.equal(await page.locator('#review').count(), 0);
  await settled(page, /^Done/);

  // Another agent.
  await press(page, 'Back to the account');
  agent = newKey();
  await page.locator('#more summary').click();
  await page.locator('#words').fill(paper.phrase);
  await press(page, 'Replace the agent’s key');
  box = await pair();
  await signIt(page, 'new-agent');
  await cosign(box, (d) => assert.equal(describeVault(draftTx(d, net), net).action.do, 'replace-key'));
  await settled(page, /^Done/);
  assert.ok(equal((await readVault(rpc, net, account)).keys[1], agent.publicKey));

  // A token, and a node whose word on decimals is not enough.
  const nonce = await rpc.nonce(ecdsaAddress(funder), await rpc.height());
  await mined('token', await sendLegacy(funder, null, 0n, { data: concat(fromHex(readFileSync(new URL('fixtures/TestToken.hex', import.meta.url), 'utf8').trim()), uintBytes(0, 32)), gas: 6_000_000n }));
  const token = keccak(encode([ecdsaAddress(funder), int(nonce)])).slice(12);
  await mined('mint', await sendLegacy(funder, token, 0n, { data: concat(fromHex('0x40c10f19'), leftPad32(account), uintBytes(5_000_000, 32)) }));
  await press(page, 'Back to the account');
  await page.locator('#to').fill(first);
  await page.locator('#amount').fill('1.5');
  await page.locator('#more summary').click();
  await page.locator('#token').fill(toHex(token));
  await page.locator('#decimals').fill('8');
  await page.locator('#words').fill(paper.phrase);
  await press(page, 'Review');
  await page.getByText(/this node says the token has 6 decimals/i).waitFor();
  await page.locator('#decimals').fill('6');
  await press(page, 'Review');
  await page.getByText('1500000 base units').waitFor();
  await signIt(page, 'token');
  await settled(page, /^Done/);
  assert.equal((await wallet.token(token, account)).balance, 3_500_000n);

  // A browser that forgot everything.
  const other = await (await browser.newContext({ viewport: { width: 375, height: 800 } })).newPage();
  await other.goto(PAGE);
  await other.locator('#address').fill(checksum(account));
  await other.locator('#words').fill(paper.phrase);
  await unprotected(other, 'This phone lost its key');
  await signIt(other, 'lost');
  await cosign(await boxOf(other, 'check'), (d) => assert.equal(describeVault(draftTx(d, net), net).action.do, 'replace-key'));
  await settled(other, /^This phone is now your key/);
  // The old phone is out.
  await press(page, 'Back to the account');
  await page.getByText('Use this phone instead of the lost one').waitFor();

  // An agent that waits, then the account is closed until that draft is void.
  await press(other, 'Back to the account');
  await other.locator('#to').fill(first);
  await other.locator('#amount').fill('0.001');
  await press(other, 'Review');
  await signIt(other, 'waits');
  await (await boxOf(other, 'check')).put('reply', { wait: { until: Math.floor(Date.now() / 1000) + 86_400, reason: 'a new address' } });
  await other.getByText('Your agent has it, and waits').waitFor();
  assert.equal((await other.locator('#main').textContent())!.includes('a new address'), false); // anybody with the link could have written it

  // The replaced phone may come back, but with a new key, never with the old one.
  const before = await page.evaluate(() => Object.entries(localStorage).find(([k]) => k.startsWith('phone:'))![1]);
  await page.reload();
  await page.locator('#address').fill(checksum(account));
  await page.locator('#words').fill(paper.phrase);
  await press(page, 'Go on');
  await page.getByText(/already has three keys/).waitFor();
  await press(page, 'This phone lost its key');
  await page.getByText(/this browser cannot protect a key/i).waitFor();
  await page.locator('#open-key').check();
  await press(page, 'This phone lost its key');
  await page.locator('#review').waitFor();
  assert.equal((await page.locator('#review').textContent())!.includes(pairingCode(lean.publicKey(fromHex(before as string)))), false);

  assert.deepEqual(problems, []);
  assert.deepEqual((await page.evaluate(() => Object.keys(localStorage))).filter((k) => !/^(address|(signatures|(phone|next|old|aside):local|pending:local):0x[0-9a-f]+)$/.test(k)), []);
  assert.equal(JSON.stringify(await page.evaluate(() => ({ ...localStorage }))).includes(toHex(paper.seed).slice(2)), false);
  await show('end', account);
});
