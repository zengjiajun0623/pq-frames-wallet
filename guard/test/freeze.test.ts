/**
 * `freeze` against real processes: whatever starts a signer next to it, it must hold when it says so. Needs no chain.
 *   CLI=<file> tests a built signer.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newPhrase } from '../../src/keys.ts';

const CLI = process.env.CLI ?? new URL('../cli.ts', import.meta.url).pathname;
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
function home() {
  const dir = mkdtempSync(join(tmpdir(), 'guard-freeze-')), put = (name: string, text: string) => writeFileSync(join(dir, name), text, { mode: 0o600 });
  put('words.json', JSON.stringify([newPhrase(), newPhrase()]));
  put('agent.token', 'a'.repeat(64));
  put('owner.token', 'b'.repeat(64));
  put('config.json', JSON.stringify({ network: 'local', rpc: 'http://127.0.0.1:1', pocket: '0x' + '11'.repeat(20), people: [], tokens: [] }));
  const cli = (args: string[], env: Record<string, string> = {}) => new Promise<any>((ok) => execFile('node', [CLI, ...args], { env: { ...process.env, GUARD_HOME: dir, ...env }, timeout: 60_000 }, (e, out, err) => {
    try { ok(JSON.parse(out)); } catch { ok({ killed: e?.killed, out, err }); }
  }));
  return { dir, put, cli };
}

test('another command starts a signer at the same moment', { timeout: 400_000 }, async () => {
  const { cli } = home();
  for (const gap of [0, 100, 200, 300, 400, 500, 600, 700, 800, 1000]) {
    assert.equal((await cli(['unfreeze'])).frozen, false);
    await cli(['stop']);
    const others = [cli(['status']), cli(['health'])];
    await sleep(gap);
    const f = await cli(['freeze']);
    assert.equal(f.frozen, true, `gap ${gap}: ${JSON.stringify(f)}`);
    assert.equal((await cli(['status'])).frozen, true, `gap ${gap}`);
    await Promise.all(others);
    await sleep(1200); // a slow one may take over now
    assert.equal((await cli(['status'])).frozen, true, `gap ${gap}, later`);
  }
  await cli(['stop']);
});

test('a freeze wins over an unfreeze that was started before it', { timeout: 400_000 }, async () => {
  const { dir, put, cli } = home(), shared = { GUARD_SOCKET: join(dir, 'shared.sock') }, lock = join(dir, 'lock');
  const agent = { ...shared, GUARD_HOME: join(dir, 'none'), GUARD_TOKEN_FILE: join(dir, 'agent.token') }; // the signer writes the mark
  const frozen = async () => (await cli(['status'], shared)).frozen, was = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
  // The unfreeze waits for a lock, and the freeze is given meanwhile: after an earlier one, after none, and after one of an earlier version.
  for (const [who, env] of [['the owner', shared], ['the agent as another user', agent]] as const) for (const first of ['frozen', 'open', 'old']) for (const times of [1, 2]) {
    const what = `${who}, before: ${first}, ${times} times`;
    if (first === 'frozen') assert.equal((await cli(['freeze'], env)).frozen, true, what);
    if (first === 'old') { await cli(['stop'], shared); put('config.json', JSON.stringify({ ...was, frozen: true })); }
    assert.equal(await frozen(), first !== 'open', what);
    mkdirSync(lock);
    const waiting = cli(['unfreeze'], shared);
    await sleep(1000);
    for (let i = 0; i < times; i++) assert.equal((await cli(['freeze'], env)).frozen, true, what);
    rmSync(lock, { recursive: true });
    const x = await waiting;
    assert.equal(x.frozen, true, `${what}: ${JSON.stringify(x)}`);
    assert.match(x.next, /still frozen/);
    assert.equal(await frozen(), true, what);
    // The other order: an unfreeze that is started after it ends all of them.
    assert.deepEqual(await cli(['unfreeze'], shared), { frozen: false }, what);
    assert.equal(await frozen(), false, what);
  }
  // Both at the same moment, without a lock.
  for (const env of [shared, agent]) for (const gap of [0, 20, 50, 100, 150, 200, 300, 500]) {
    await cli(['freeze'], env);
    const open = cli(['unfreeze'], shared);
    await sleep(gap);
    assert.equal((await cli(['freeze'], env)).frozen, true, `gap ${gap}`);
    await open;
    assert.equal(await frozen(), true, `gap ${gap}`);
    assert.equal((await cli(['unfreeze'], shared)).frozen, false, `gap ${gap}`);
  }
  await cli(['stop'], shared);
});

test('a changed setting is not lost to a signer that starts at the same moment', { timeout: 400_000 }, async () => {
  const { cli } = home();
  for (const [i, gap] of [100, 200, 300, 400, 500, 600, 800].entries()) {
    await cli(['stop']);
    const other = cli(['status']);
    await sleep(gap);
    const p = await cli(['person', `Name${i}`, '0x' + `${i + 2}${i + 2}`.repeat(20)]);
    assert.ok(!p.error && !p.killed, JSON.stringify(p));
    await other;
    await sleep(1200);
    assert.equal((await cli(['status'])).people.length, i + 1, `gap ${gap}`);
  }
  await cli(['stop']);
});

test('another socket, no owner, a lock left behind, damaged files', { timeout: 200_000 }, async () => {
  const { dir, put, cli } = home(), shared = { GUARD_SOCKET: join(dir, 'shared.sock') };
  // The running signer listens somewhere else than `freeze` thinks.
  assert.equal((await cli(['status'], shared)).frozen, false);
  assert.equal((await cli(['freeze'])).frozen, true);
  assert.equal((await cli(['status'], shared)).frozen, true);
  assert.equal((await cli(['unfreeze'])).frozen, false);
  await cli(['stop']);
  // The agent as another user: only its token and the socket.
  const agent = { ...shared, GUARD_HOME: join(dir, 'none'), GUARD_TOKEN_FILE: join(dir, 'agent.token') };
  assert.equal((await cli(['freeze'], agent)).frozen, true);
  assert.equal((await cli(['status'], shared)).frozen, true);
  assert.ok((await cli(['unfreeze'], agent)).error, 'the agent alone cannot end it');
  assert.equal((await cli(['status'], shared)).frozen, true);
  assert.equal((await cli(['unfreeze'], shared)).frozen, false);
  // A command that was killed left its lock.
  mkdirSync(join(dir, 'lock'));
  const t = Date.now();
  assert.equal((await cli(['freeze'], shared)).frozen, true);
  assert.ok(Date.now() - t < 20_000);
  rmSync(join(dir, 'lock'), { recursive: true });
  await cli(['unfreeze'], shared);
  await cli(['stop'], shared);
  // No signer can run, the ledger is damaged: it must not claim a success, and not hang. The mark is there for the next one.
  const was = readFileSync(join(dir, 'config.json'), 'utf8');
  put('ledger.jsonl', 'x\n');
  for (const c of ['status', 'freeze', 'stop']) {
    const t = Date.now(), x = await cli([c]);
    assert.ok(!x.killed && Date.now() - t < 10_000, `${c} hangs`);
    if (c !== 'stop') assert.match(x.error, /does not start: see/);
  }
  assert.ok(readdirSync(dir).some((x) => x.startsWith('frozen')));
  put('ledger.jsonl', '');
  put('config.json', '{');
  assert.match((await cli(['freeze'])).error, /not confirmed/);
  put('config.json', was);
  assert.equal((await cli(['status'])).frozen, true);
  await cli(['stop']);
});

test('the address book: a bad name is refused at once, anybody can be taken out', { timeout: 100_000 }, async () => {
  const { dir, cli } = home(), a = '0x' + '22'.repeat(20), b = '0x' + '33'.repeat(20), names = async () => (await cli(['status'])).people.map((p: any) => p.name);
  for (const bad of ['5 ETH', '1000', 'send', 'Studio 54', 'Half', '0x1234', 'my wallet', '-']) assert.ok((await cli(['person', bad, a])).error, bad);
  assert.equal((await cli(['person', 'O’Neil, Jean-Luc', a])).added, "O'Neil, Jean-Luc");
  assert.match((await cli(['person', "o'neil,  jean-luc", b])).error, /already/);
  assert.deepEqual(await names(), ["O'Neil, Jean-Luc"]);
  assert.match((await cli(['forget', 'Nobody'])).error, /not in the address book/);
  assert.equal((await cli(['forget', "O'Neil, Jean-Luc"])).address.toLowerCase(), a);
  assert.deepEqual(await names(), []);
  await cli(['person', 'Bob', a]);
  await cli(['instruct', 'pay Bob 0.01 ETH every month', '--times', '12']);
  await cli(['instruct', 'pay Carl 0.01 ETH every month', '--times', '12']);
  assert.deepEqual((await cli(['forget', 'Bob'])).cancelled, ['pay Bob 0.01 ETH every month']);
  assert.deepEqual((await cli(['status'])).instructions.map((i: any) => i.text), ['pay Carl 0.01 ETH every month']);
  // A new address for the same name waits like anybody new.
  await cli(['person', "O'Neil", b]);
  assert.ok(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).people[0].since > Date.now() / 1000 - 60);
  await cli(['stop']);
});

test('after an update the old signer does not go on', { timeout: 100_000 }, async (t) => {
  if (!process.env.CLI) return t.skip('needs a built signer: CLI=dist/pq-guard.mjs');
  const { dir, cli } = home(), env = { ...process.env, GUARD_HOME: dir }, file = join(dir, 'pq-guard.mjs');
  const run = (arg: string) => new Promise<any>((ok) => execFile('node', [file, arg], { env, timeout: 60_000 }, (_, out) => ok(JSON.parse(out))));
  const pid = () => Number(readFileSync(join(dir, 'signer.log'), 'utf8').match(/listening/g)?.length);
  copyFileSync(CLI, file);
  await run('status');
  await run('status');
  assert.equal(pid(), 1, 'the same program: the signer stays');
  writeFileSync(file, readFileSync(CLI, 'utf8') + '\n// a new version\n');
  await run('status');
  assert.equal(pid(), 2, 'another program: a new signer');
  await run('stop');
  void cli;
});

test('waiting for an owner: seldom after ten minutes, slower when the box is full, over after a day', { timeout: 100_000 }, async () => {
  const wait = async (status: number, minute: number, ms: number) => {
    const { put, cli } = home(), times: number[] = [];
    const box = createServer((_, r) => { times.push(Date.now()); r.statusCode = status; r.end(); });
    await new Promise<void>((ok) => box.listen(0, '127.0.0.1', ok));
    put('pairing', 'a'.repeat(32));
    const env = { GUARD_BOX: `http://127.0.0.1:${(box.address() as any).port}`, GUARD_TEST_MINUTE: String(minute) };
    const end = await Promise.race([cli(['await-owner'], env), sleep(ms).then(() => null)]);
    await cli(['stop']);
    box.closeAllConnections(); box.close();
    return { times: times.map((t) => (t - times[0]) / minute), end };
  };
  // A minute lasts 20 ms here, so a day lasts 29 seconds.
  const day = await wait(404, 20, 60_000);
  assert.match(day.end.result, /nobody came for a day/);
  assert.ok(day.times.at(-1)! <= 1445, 'it ends');
  assert.ok(day.times.length < 1600, `${day.times.length} requests in a day`);
  // Cloudflare's limits come as 429. A minute lasts 300 ms: never sooner than that, and longer each time up to ten.
  for (const status of [429, 503]) {
    const { times } = await wait(status, 300, 12_000);
    const gaps = times.slice(1).map((t, i) => t - times[i]);
    assert.ok(gaps.length >= 4 && gaps[0] >= 0.99 && gaps[1] >= 1.99 && gaps[2] >= 3.99 && gaps.slice(3).every((g) => g >= 7.99), JSON.stringify(gaps));
  }
});

test('no token takes the name of a contact, also not of one that could not be added any more', { timeout: 100_000 }, async () => {
  const { put, cli } = home(), a = '0x' + '22'.repeat(20), t = '0x' + '33'.repeat(20);
  put('config.json', JSON.stringify({ network: 'local', rpc: 'http://127.0.0.1:1', pocket: '0x' + '11'.repeat(20), people: ['Third', 'Ten', 'Half', 'Bob'].map((name) => ({ name, address: a })), tokens: [] }));
  for (const name of ['Third', 'ten', 'HALF', 'Bob']) assert.match((await cli(['token', t, name, '6'])).error, /in the address book could then be taken for this token/, name);
  assert.doesNotMatch((await cli(['token', t, 'TST', '6'])).error ?? '', /address book/);
  await cli(['stop']);
});
