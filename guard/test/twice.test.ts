/**
 * Two `pay` commands with the same words at the same moment, as when a shell gave up on the first one and ran it again. The owner
 * said it once, so it is paid once. Real commands, a real signer, and a node that holds back one answer.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import * as A from '../../src/account.ts';
import { checksum, concat, fromHex, keccak, toHex, uintBytes } from '../../src/bytes.ts';
import { decodeTx, txHash } from '../../src/frametx.ts';
import { newPhrase, pqSeed } from '../../src/keys.ts';
import { NETWORKS } from '../../src/network.ts';
import { loadLean } from '../server.ts';

const net = NETWORKS.local;
const CLI = process.env.CLI ?? new URL('../cli.ts', import.meta.url).pathname;
const run = promisify(execFile);
const later = <T>(p: Promise<T>, ms: number, what: string) => Promise.race([
  p, new Promise<T>((_, no) => setTimeout(() => no(new Error('timeout: ' + what)), ms).unref()),
]);

test('the same words twice at the same moment pay once', { timeout: 180_000 }, async () => {
  const lean = await loadLean();
  const phrases = [newPhrase(), newPhrase()];
  const pocketPub = lean.publicKey(pqSeed(phrases[1]));
  const pocket = keccak(uintBytes(4242, 8)).slice(12);
  const bob = keccak(uintBytes(31337, 8)).slice(12);
  const bobText = checksum(bob);
  const word = concat(net.leansphincsVerifier, Uint8Array.of(40), pocketPub);

  // ---- a node that keeps one account and mines every transaction it is given ----
  let height = 1, nonce = 5n, balance = 10n ** 18n, mode = 'warm';
  const paid = new Map<string, bigint>(), receipts = new Map<string, unknown>();
  let wakeWarm!: () => void, wakeHeld!: () => void;
  const warm = new Promise<void>((ok) => (wakeWarm = ok)), isHeld = new Promise<void>((ok) => (wakeHeld = ok));
  let arm = true, armed = false, gateUsed = false, held: (() => void) | null = null;
  const read = (method: string, params: any[]): unknown => {
    switch (method) {
      case 'eth_chainId': return '0x' + net.chainId.toString(16);
      case 'eth_blockNumber': return '0x' + height.toString(16);
      case 'eth_getBalance': return '0x' + balance.toString(16);
      case 'eth_getTransactionCount': return '0x' + nonce.toString(16);
      case 'eth_getCode': return toHex(A.keyedCode(net));
      case 'eth_getStorageAt': return toHex(BigInt(params[1]) === net.keySlot ? word.slice(0, 32) : concat(word.slice(32), new Uint8Array(3)));
      case 'eth_getBlockByNumber': return { number: '0x' + height.toString(16), timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16), baseFeePerGas: '0x1' };
      case 'eth_getTransactionReceipt': return receipts.get(String(params[0]).toLowerCase()) ?? null;
      case 'eth_sendRawTransaction': {
        const tx = decodeTx(fromHex(String(params[0])));
        if (tx.nonce !== nonce) throw new Error('nonce too low: account is at ' + nonce + ', this is ' + tx.nonce);
        nonce++; height++;
        const { action } = A.describe(tx, net);
        if (action.do === 'send-eth') {
          balance -= action.amount + 10n ** 13n;
          paid.set(toHex(action.to), (paid.get(toHex(action.to)) ?? 0n) + action.amount);
        }
        const hash = toHex(txHash(tx));
        receipts.set(hash, { transactionHash: hash, blockNumber: '0x' + height.toString(16), status: '0x1', gasUsed: '0x0', logs: [], frameReceipts: [{ status: 1, executionGasUsed: '0x0', stateGasUsed: '0x0' }] });
        if (held) { held(); held = null; } // the first command may go on once the second is mined
        return hash;
      }
      default: return '0x' + '00'.repeat(32);
    }
  };
  const server = createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const p of req) parts.push(p as Buffer);
    const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
    const reply = (x: object) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, ...x })); };
    if (mode === 'warm') { wakeWarm(); return reply({ error: { code: -32000, message: 'warming up' } }); }
    const method = String(body.method), params = body.params ?? [];
    try {
      if (method === 'eth_getBlockByNumber' && arm && !armed && !gateUsed) { arm = false; armed = true; }
      const value = read(method, params);
      if (method === 'eth_blockNumber' && armed && !gateUsed) {
        gateUsed = true; armed = false;
        held = () => reply({ result: '0x' + height.toString(16) }); // answered with the height of the moment it is let go
        wakeHeld();
        return;
      }
      reply({ result: value });
    } catch (e) {
      reply({ error: { code: -32000, message: (e as Error).message } });
    }
  });
  const url = await new Promise<string>((ok) => server.listen(0, '127.0.0.1', () => ok('http://127.0.0.1:' + (server.address() as any).port)));

  // ---- the agent's folder: its key, the pocket's key, the tokens ----
  const dir = join(mkdtempSync(join(tmpdir(), 'guard-')), 'g');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const put = (name: string, text: string) => { writeFileSync(join(dir, name), text, { mode: 0o600 }); chmodSync(join(dir, name), 0o600); };
  put('words.json', JSON.stringify(phrases));
  put('agent.token', 'a'.repeat(64));
  put('owner.token', 'b'.repeat(64));
  put('config.json', JSON.stringify({ network: 'local', rpc: url, main: null, joined: false, pocket: checksum(pocket), judge: null, tokens: [], people: [], mainPerDay: null, mainPercent: 20, waitHours: 24, notify: [] }));
  const env = { ...process.env, GUARD_HOME: dir };
  const cli = async (...args: string[]) => {
    try { return JSON.parse((await run('node', [CLI, ...args], { env })).stdout); }
    catch (e: any) { try { return JSON.parse(e.stdout); } catch { return { error: String(e.stderr ?? e).slice(-400) }; } }
  };

  try {
    await cli('status'); // starts the signer
    await later(warm, 30_000, 'the signer checks the pocket at start');
    mode = 'normal';

    const words = 'send 0.001 ETH to ' + bobText;
    // First command: its instruction is made, then its read of the account is held before it can sign.
    const first = cli('pay', bobText, '0.001', '--asked', words);
    await later(isHeld, 30_000, 'the first pay reaches the node after its instruction');
    assert.match(readFileSync(join(dir, 'ledger.jsonl'), 'utf8'), /"is":"instruction"/, 'the first command has its instruction');
    // Second command, same words, while the first one is still waiting for the node.
    const second = cli('pay', bobText, '0.001', '--asked', words);
    void second.then(() => { held?.(); held = null; }); // a second one that pays nothing lets the first go on
    const [a, b] = await later(Promise.all([first, second]), 90_000, 'both pay commands');
    const done = [a, b].filter((x) => x?.result === 'done').length;
    assert.equal(done, 1, 'the owner said it once: one payment. first=' + JSON.stringify(a) + ' second=' + JSON.stringify(b));
    assert.equal(paid.get(toHex(bob)) ?? 0n, 10n ** 15n, 'the owner said it once: one payment reached the recipient');
    assert.match(b.error, /still running, or was cut off/);
    // Said again a moment later it is still the same payment. With --again it is a new one.
    assert.match((await cli('pay', bobText, '0.001', '--asked', words)).error, /a few minutes ago/);
    assert.equal((await cli('pay', bobText, '0.001', '--asked', words, '--again')).result, 'done');
    assert.equal(paid.get(toHex(bob)), 2n * 10n ** 15n);
  } finally {
    await cli('stop').catch(() => {});
    server.close();
  }
});
