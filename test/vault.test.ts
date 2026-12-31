/** The builders and decoders of vault/, without a chain. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { concat, equal, fromHex, keccak, uintBytes, type Bytes, toHex } from '../src/bytes.ts';
import { TIP } from '../src/account.ts';
import * as F from '../src/frametx.ts';
import { NETWORKS } from '../src/network.ts';
import { CREATION, RUNTIME } from '../vault/code.ts';
import { buildAddKeys, buildVault, checkVault, codeAddress, describeAddKeys, describeVault, vaultFee, type Keys, type VaultAction } from '../vault/vault.ts';

const net = NETWORKS['hegota-devnet-1'];
const k = (n: number): Bytes => new Uint8Array(40).fill(n);
const addr = (n: number): Bytes => new Uint8Array(20).fill(n);
const now = 1_800_000_000;
const terms = { nonce: 4n, tip: 10n ** 9n, maxFee: 10n ** 16n, expiry: BigInt(now + 600) };
const account = addr(9);
const join = { current: k(3), phone: k(1), agent: k(2), salt: new Uint8Array(32).fill(5) };
const actions: VaultAction[] = [
  { do: 'send-eth', to: addr(7), amount: 5n },
  { do: 'send-token', token: addr(8), to: addr(7), amount: 5n },
  { do: 'replace-key', slot: 2, newKey: k(4) },
];

test('every transaction reads back as what it was built from', () => {
  for (const a of actions) assert.deepEqual(describeVault(buildVault(account, a, terms, [k(1), k(2)], net), net, now), { action: a, terms, signers: [k(1), k(2)] });
  assert.deepEqual(describeAddKeys(buildAddKeys(account, join, terms, net), net, now), { keys: join, terms });
});

test('no field can be changed without being reported or refused', () => {
  const txs = [...actions.map((a) => buildVault(account, a, terms, [k(1), k(2)], net)), buildAddKeys(account, join, terms, net)];
  const read = (tx: F.FrameTx) => (tx.frames.length === 10 ? describeAddKeys(tx, net, now) : describeVault(tx, net, now));
  let refused = 0;
  for (const tx of txs) {
    const was = JSON.stringify(read(tx), (_, v) => (typeof v === 'bigint' ? String(v) : v));
    const attempt = (changed: F.FrameTx, what: string) => {
      let is: string;
      try {
        is = JSON.stringify(read(changed), (_, v) => (typeof v === 'bigint' ? String(v) : v));
      } catch {
        return void refused++;
      }
      assert.notEqual(is, was, what);
    };
    tx.frames.forEach((f, i) => {
      const put = (g: Partial<F.Frame>, what: string) => attempt({ ...tx, frames: tx.frames.map((x, j) => (i === j ? { ...x, ...g } : x)) }, `frame ${i}: ${what}`);
      for (const mode of [0, 1, 2, 3]) if (mode !== f.mode) put({ mode }, 'mode');
      for (const flags of [0, 1, 2, 3, 4, 7]) if (flags !== f.flags) put({ flags }, 'flags');
      put({ execution: f.execution + 1n }, 'execution'); put({ state: f.state + 1n }, 'state'); put({ value: f.value + 1n }, 'value');
      put({ target: f.target ? null : account }, 'target'); put({ target: addr(0x55) }, 'target');
      put({ data: concat(f.data, new Uint8Array(1)) }, 'longer data');
      if (f.data.length) put({ data: f.data.slice(0, -1) }, 'shorter data');
      const end = f.mode === F.Mode.PROOF ? 82 : f.data.length; // the proof itself is not signed
      for (let at = 0; at < end; at++) { const data = f.data.slice(); data[at] ^= 1; put({ data }, `data byte ${at}`); }
      attempt({ ...tx, frames: tx.frames.filter((_, j) => j !== i) }, `frame ${i} left out`);
      attempt({ ...tx, frames: tx.frames.flatMap((x, j) => (j === i ? [x, x] : [x])) }, `frame ${i} twice`);
      if (i) attempt({ ...tx, frames: tx.frames.map((x, j) => (j === i ? tx.frames[i - 1] : j === i - 1 ? f : x)) }, `frames ${i - 1} and ${i} swapped`);
    });
    attempt({ ...tx, chainId: tx.chainId + 1n }, 'chain');
    attempt({ ...tx, blobHashes: [concat(Uint8Array.of(1), new Uint8Array(31))] }, 'blobs');
    for (const change of [{ nonce: 5n }, { maxFee: 10n ** 16n + 1n }, { maxPriorityFeePerGas: 5n }]) attempt({ ...tx, ...change }, Object.keys(change)[0]);
  }
  assert.ok(refused > 1000, `${refused} refused`);
});

test('keys that cannot make two of three are refused', () => {
  for (const bad of [{ phone: k(3) }, { agent: k(3) }, { agent: k(1) }, { phone: k(0) }, { agent: k(1).slice(1) }, { salt: new Uint8Array(31) }])
    assert.throws(() => buildAddKeys(account, { ...join, ...bad }, terms, net));
  assert.throws(() => buildVault(account, actions[0], terms, [k(1), k(1)], net), /two different/);
  assert.throws(() => buildVault(account, { do: 'replace-key', slot: 0, newKey: k(2) }, terms, [k(1), k(2)], net), /already/);
  assert.throws(() => buildVault(account, { do: 'replace-key', slot: 3 as 0, newKey: k(4) }, terms, [k(1), k(2)], net), /slots/);
  assert.throws(() => buildVault(account, actions[0], { ...terms, maxFee: 10n ** 18n }, [k(1), k(2)], net));
});

test('checkVault: signers, nonce, expiry, money and the new key must fit the account', () => {
  const vault = { address: account, balance: 10n ** 17n, nonce: 4n, keys: [k(1), k(2), k(3)] as Keys };
  const d = (a: VaultAction, t = terms, pair: [Bytes, Bytes] = [k(1), k(2)]) => describeVault(buildVault(account, a, t, pair, net), net, now);
  for (const a of actions) checkVault(d(a), vault, now);
  assert.throws(() => checkVault(d(actions[0], terms, [k(1), k(6)]), vault, now), /does not belong/);
  assert.throws(() => checkVault(d(actions[0], { ...terms, nonce: 5n }), vault, now), /moved on/);
  assert.throws(() => checkVault(d(actions[0]), vault, now + 600), /expired/);
  assert.throws(() => checkVault(d(actions[0]), vault, now - 61), /eleven minutes/);
  assert.throws(() => checkVault(d(actions[0]), { ...vault, balance: 10n ** 16n }, now), /not enough/);
  assert.throws(() => checkVault(d({ do: 'replace-key', slot: 0, newKey: k(3) }), vault, now), /already/);
});

test('the code address is the CREATE2 address of the runtime code', () => {
  const factory = fromHex('0x4e59b44847b379578588920cA78FbF26c0B4956C');
  assert.ok(CREATION.endsWith(RUNTIME.slice(2)));
  assert.ok(equal(codeAddress(account, uintBytes(7, 32)), keccak(Uint8Array.of(0xff), factory, uintBytes(7, 32), keccak(concat(fromHex(CREATION), new Uint8Array(12), account))).slice(12)));
});

test('what is deployed is exactly the proved creation code and then the account as 32 bytes', () => {
  const a = { current: k(3), phone: k(1), agent: k(2), salt: uintBytes(7, 32) };
  const tx = buildAddKeys(account, a, terms, net);
  const [deploy, ...more] = tx.frames.filter((f) => f.target && toHex(f.target) === '0x4e59b44847b379578588920ca78fbf26c0b4956c');
  assert.equal(more.length, 0);
  assert.equal(toHex(deploy.data), toHex(a.salt) + CREATION.slice(2) + '00'.repeat(12) + toHex(account).slice(2));
});

test('a fee near the limit loses its headroom before it is refused, and a long life is refused by the decoder alone', () => {
  const t = { nonce: 4n, expiry: terms.expiry };
  const replace: VaultAction = { do: 'replace-key', slot: 0, newKey: k(4) };
  const fee = (gwei: bigint) => vaultFee(account, replace, t, [k(1), k(2)], gwei * 10n ** 9n, net).maxFee;
  assert.equal(fee(2n), 1_016_160n * (4n * 10n ** 9n + TIP));
  assert.equal(fee(15n), 20n * 10n ** 15n);
  assert.throws(() => fee(20n), /try again later/);
  const long = buildVault(account, replace, { ...terms, expiry: BigInt(now + 700) }, [k(1), k(2)], net);
  assert.throws(() => describeVault(long, net, now), /eleven minutes/);
});
