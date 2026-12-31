/** A payment whose end nobody saw is not made a second time: the real command line, the real signer process, a made-up node. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newPhrase } from '../../src/keys.ts';
import { NETWORKS } from '../../src/network.ts';
import * as A from '../../src/account.ts';
import { decodeTx, txHash } from '../../src/frametx.ts';
import { concat, fromHex, keccak, toHex, uintBytes, leftPad32 } from '../../src/bytes.ts';
import { loadKeys, loadLean } from '../server.ts';
const net = NETWORKS.local, lean = await loadLean(), ETH = 10n ** 18n, CLI = new URL('../cli.ts', import.meta.url).pathname;
const addr = (n: number) => keccak(uintBytes(n, 8)).slice(12);
const [pocket, bob, usd] = [21, 22, 24].map(addr), TRANSFER = keccak(new TextEncoder().encode('Transfer(address,address,uint256)'));
const hex = (n: bigint | number) => '0x' + n.toString(16), ends: (() => void)[] = [];
after(() => ends.forEach((f) => f()));
async function world() {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-')), put = (n: string, x: string) => writeFileSync(join(dir, n), x, { mode: 0o600 });
  put('words.json', JSON.stringify([newPhrase()])); put('agent.token', 'a'.repeat(64)); put('owner.token', 'b'.repeat(64)); put('shift', '0');
  put('clock.mjs', `import { readFileSync } from 'node:fs'; const real = Date.now; Date.now = () => { let s = 0; try { s = Number(readFileSync(${JSON.stringify(join(dir, 'shift'))}, 'utf8')) || 0; } catch {} return real() + s * 1000; };`);
  const key = loadKeys(dir, lean)[0].publicKey, word = concat(net.leansphincsVerifier, Uint8Array.of(40), key);
  // mode: mine | silent (accepts, mines nothing) | refuse (error and nothing) | refuse-mine (error, but mines) | revert | nomove
  const n = { mode: 'mine', nonce: 5n, eth: 10n * ETH, usd: 2_000_000_000n, block: 100, sent: [] as string[], receipts: new Map<string, any>(), shift: 0 };
  const time = () => Math.floor(Date.now() / 1000) + n.shift;
  const srv = createServer(async (q, r) => {
    let t = ''; for await (const x of q) t += x;
    const { method, params, id } = JSON.parse(t); let result: any = null, error: any;
    if (method === 'eth_chainId') result = hex(net.chainId);
    else if (method === 'eth_blockNumber') result = hex(n.block);
    else if (method === 'eth_getBlockByNumber') result = { number: hex(n.block), timestamp: hex(time()), baseFeePerGas: '0x7' };
    else if (method === 'eth_getBalance') result = hex(n.eth);
    else if (method === 'eth_getTransactionCount') result = hex(n.nonce);
    else if (method === 'eth_getCode') result = toHex(A.keyedCode(net));
    else if (method === 'eth_getStorageAt') result = toHex(BigInt(params[1]) === net.keySlot ? word.slice(0, 32) : concat(word.slice(32), new Uint8Array(3)));
    else if (method === 'eth_call') result = toHex(uintBytes(n.usd, 32));
    else if (method === 'eth_getTransactionReceipt') result = n.receipts.get(params[0]) ?? null;
    else if (method === 'eth_sendRawTransaction') {
      const tx = decodeTx(fromHex(params[0])), h = toHex(txHash(tx)), d = A.describe(tx, net), a: any = d.action;
      n.sent.push(`${a.do} ${a.amount} to ${toHex(a.to) === toHex(bob) ? 'Bob' : toHex(a.to).slice(0, 10)} #${tx.nonce}`);
      result = h;
      if (['mine', 'refuse-mine', 'revert', 'nomove'].includes(n.mode)) {
        n.nonce++; n.block++; const bad = n.mode === 'revert';
        if (!bad && a.do === 'send-eth') n.eth -= a.amount;
        const logs = a.do === 'send-token' && n.mode === 'mine' ? [{ address: toHex(a.token), topics: [toHex(TRANSFER), toHex(leftPad32(tx.sender)), toHex(leftPad32(a.to))], data: toHex(uintBytes(a.amount, 32)) }] : [];
        n.receipts.set(h, { transactionHash: h, blockNumber: hex(n.block), gasUsed: '0x5208', payer: null, frameReceipts: tx.frames.map(() => ({ status: bad ? '0x0' : '0x1', executionGasUsed: '0x1', stateGasUsed: '0x0' })), logs });
      }
      if (n.mode.startsWith('refuse')) { result = undefined; error = { code: -32000, message: 'no' }; }
    }
    r.end(JSON.stringify({ jsonrpc: '2.0', id, ...(error ? { error } : { result }) }));
  });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  put('config.json', JSON.stringify({ network: 'local', rpc: `http://127.0.0.1:${(srv.address() as any).port}`, pocket: toHex(pocket), people: [{ name: 'Bob', address: toHex(bob) }], tokens: [{ address: toHex(usd), symbol: 'USDX', decimals: 6, mainPerDay: '100' }] }));
  const cli = (...args: string[]) => new Promise<any>((ok) => execFile('node', [CLI, ...args], { env: { ...process.env, GUARD_HOME: dir, NODE_OPTIONS: `--import=${join(dir, 'clock.mjs')}` }, timeout: 100_000 }, (e, out, err) => { try { ok(JSON.parse(out)); } catch { ok({ raw: (out + err).slice(-300), code: (e as any)?.code }); } }));
  const shift = (s: number) => { n.shift = s; put('shift', String(s)); };
  ends.push(() => { srv.close(); srv.closeAllConnections(); });
  const stop = async () => { try { const { request } = await import('node:http'); await new Promise((ok) => { const q = request({ socketPath: join(dir, 'signer.sock'), path: '/stop', method: 'POST', headers: { authorization: 'Bearer ' + 'b'.repeat(64) } }, (r) => { r.resume(); r.on('end', ok); }); q.on('error', ok); q.end('{}'); }); } catch {} };
  return { dir, n, cli, shift, stop, put };
}

test('after "unclear" the same payment needs --again, however the words are written', { timeout: 200_000 }, async () => {
  // The first payment is mined. The node shows the new number of the account but not the receipt.
  const w = await world(), pay = (...x: string[]) => w.cli('pay', 'Bob', '1', '--asked', ...x);
  setTimeout(() => w.shift(700), 9000);
  w.n.receipts.set = () => w.n.receipts;
  const one = await pay('pay Bob 1 ETH');
  delete (w.n.receipts as any).set;
  assert.equal(one.result, 'unclear', JSON.stringify(one));
  assert.match(one.next, /Look at the account/);
  assert.doesNotMatch(JSON.stringify(one), /cancel/i);
  for (const words of ['pay Bob 1 ETH', 'Pay  Bob 1 ETH.', 'send Bob 1 ETH']) {
    const two = await pay(words);
    assert.match(two.error ?? two.reason, /expired or unclear.*--again/, JSON.stringify(two));
  }
  assert.equal(w.n.sent.length, 1, w.n.sent.join(', '));
  assert.equal((await pay('pay Bob 1 ETH', '--again')).result, 'done');
  assert.equal(w.n.sent.length, 2);
  // Paid and done: the same words in another spelling are still the same words.
  for (const words of ['pay Bob 1 ETH', 'PAY  bob 1ETH !']) assert.match((await pay(words)).error, /same words/, words);
  await w.stop();
});
