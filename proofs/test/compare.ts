/**
 * Runs the same inputs on a real client (ethrex as hegota-devnet-1 runs it, a chain of our own) and writes down what
 * happened, so that the Lean model can be asked the same (Replay.lean) and the answers compared (test/diff.py).
 *   node compare.ts genesis <base genesis> <out>      accounts with any code and storage are put into the genesis block
 *   node compare.ts run <out file>
 * All randomness comes from SEED, so both steps make the same accounts.
 */
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
const W = process.env.WALLET ?? '/wallet';
const { concat, fromHex, toHex, uintBytes, keccak } = await import(W + '/src/bytes.ts');
const F = await import(W + '/src/frametx.ts');
const { ecdsaAddress } = await import(W + '/src/keys.ts');
const { LeanSphincs } = await import(W + '/src/leansphincs.ts');
const { RUNTIME } = await import(W + '/vault/code.ts');
type Bytes = Uint8Array;

const SEED = Number(process.env.SEED ?? 1), N = Number(process.env.N ?? 300);
let state = BigInt(SEED) * 0x9e3779b97f4a7c15n;
const rnd = (n: number): number => { // splitmix64
  state = (state + 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn;
  let z = state;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & 0xffffffffffffffffn;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & 0xffffffffffffffffn;
  return Number((z ^ (z >> 31n)) % BigInt(n));
};
const pick = <T>(xs: T[]): T => xs[rnd(xs.length)];
const bytes = (n: number) => Uint8Array.from({ length: n }, () => rnd(256));
const hex = (b: Bytes) => toHex(b).slice(2);
const word = (x: bigint) => uintBytes(x & (2n ** 256n - 1n), 32) as Bytes;

const lean = await LeanSphincs.load(readFileSync(W + '/src/leansphincs.wasm'));
const keys = Array.from({ length: 7 }, () => { const seed = bytes(32); return { seed, pub: lean.publicKey(seed) as Bytes }; });
const vault = fromHex(RUNTIME) as Bytes;

type Account = { address: Bytes; code: Bytes; runs: Bytes; storage: Map<bigint, bigint>; balance: bigint; secret?: Bytes };
const accounts: Account[] = [];
const account = (runs: Bytes, storage = new Map<bigint, bigint>(), o: Partial<Account> = {}): Account => {
  const a = { address: bytes(20), code: runs, runs, storage, balance: 10n ** 21n, ...o };
  accounts.push(a);
  return a;
};
const toWords = (k: Bytes, tail = new Uint8Array(24)) => [BigInt(toHex(k.slice(0, 32))), BigInt(toHex(concat(k.slice(32), tail)))];
const keyStorage = (ks: (Bytes | null)[], tails: (Bytes | undefined)[] = []) => {
  const m = new Map<bigint, bigint>();
  ks.forEach((k, i) => { if (k) toWords(k, tails[i]).forEach((v, j) => v && m.set(BigInt(2 * i + j), v)); });
  return m;
};
const T = account(vault); // the shared copy that delegated vaults run
const delegated = (kind: number) => concat(Uint8Array.of(0xef, 0x01, kind), T.address) as Bytes;

// ---- vaults: mostly three good keys, sometimes empty slots, the same key twice, or rubbish behind a key ----
type Vault = Account & { has: number[] };
const makeVault = (): Vault => {
  const order = keys.map((_, i) => i).sort(() => rnd(3) - 1);
  const has = order.slice(0, 3);
  const slots: (Bytes | null)[] = has.map((i) => keys[i].pub);
  const tails: (Bytes | undefined)[] = [];
  if (rnd(6) === 0) slots[rnd(3)] = null;
  if (rnd(6) === 0) slots[rnd(3)] = slots[rnd(3)];
  if (rnd(6) === 0) { const t = new Uint8Array(24); t[pick([0, 1, 22, 23])] = 1 + rnd(255); tails[rnd(3)] = t; }
  const a = account(vault, keyStorage(slots, tails), rnd(2) ? { code: delegated(1) } : {});
  if (rnd(12) === 0) a.balance = 10n ** 14n; // cannot pay max_cost
  return Object.assign(a, { has });
};
const vaults = Array.from({ length: N }, makeVault);

// ---- programs: every opcode of the model, results written to storage ----
const EDGE = [0n, 1n, 2n, 3n, 31n, 32n, 40n, 41n, 247n, 248n, 249n, 255n, 256n, 257n, 2n ** 64n, 2n ** 255n, 2n ** 256n - 1n, 2n ** 256n - 2n, 2n ** 160n];
const num = () => (rnd(3) ? pick(EDGE) : BigInt(toHex(bytes(1 + rnd(32)))));
const push = (x: bigint | number, wide = false): number[] => {
  const b = [...(word(BigInt(x)))];
  let i = b.findIndex((v) => v); if (i < 0) i = 32;
  if (wide || rnd(5) === 0) i = rnd(i + 1);
  return [0x5f + 32 - i, ...b.slice(i)];
};
const small = () => push(rnd(140));
const store = (slot: number) => [...push(slot), 0x55];
const BIN = [0x01, 0x10, 0x11, 0x14, 0x16, 0x17, 0x18, 0x1b, 0x1c];
const claimMemory = (): number[] => { // a claim in memory: right, or wrong in one place
  const k = pick(keys).pub, c = concat(Uint8Array.of(40, 40), k, new Uint8Array(40)) as Bytes;
  if (rnd(3) === 0) c[rnd(82)] ^= 1 << rnd(8);
  const at = pick([0, 0, 0, 5, 33]);
  const out: number[] = [];
  for (let i = 0; i < 82; i += 32) { const w = new Uint8Array(32); w.set(c.slice(i, i + 32)); out.push(...push(BigInt(toHex(w))), ...push(at + i), 0x52); }
  const n = rnd(4) ? 82 : pick([0, 65, 66, 81, 83, 130, 131]);
  return [...out, ...push(n), ...push(rnd(5) ? at : at + 1), ...push(rnd(6) ? 0x81a3n : pick([0x81a1n, 0x81a3n + 2n ** 160n, 0n])), 0xb4];
};
const piece = (slot: number, here: number): number[] => {
  switch (rnd(15)) {
    case 0: case 1: case 2: return [...push(num()), ...push(num()), pick(BIN), ...store(slot)];
    case 3: return [...push(num()), 0x15, ...store(slot)];
    case 4: return [pick([0x30, 0x33, 0x36]), ...store(slot)];
    case 5: return [...push(rnd(3) ? BigInt(rnd(80)) : num()), 0x35, ...store(slot)];
    case 6: return [...push(num()), ...small(), 0x52, ...push(num()), ...small(), 0x52, ...small(), 0x51, ...store(slot)];
    case 7: return [...push(rnd(8)), 0x54, ...store(slot)];
    case 8: { const d = rnd(16); return [...Array.from({ length: d + 1 - (rnd(20) ? 0 : 1) }, () => push(num())).flat(), 0x80 + d, ...store(slot)]; }
    case 9: { const d = rnd(16); return [...Array.from({ length: d + 2 }, () => push(num())).flat(), 0x90 + d, ...store(slot), ...store(slot + 1)]; }
    case 10: { // a jump over a piece; sometimes to a wrong place or into push data
      const body = [...push(num()), ...push(slot), 0x55], cond = rnd(2) === 1;
      const head = cond ? 1 + 1 + 2 + 1 : 2 + 1; // PUSH1 x PUSH1 dest JUMPI / PUSH1 dest JUMP
      const skip = here + (cond ? 5 : 3) + body.length;
      const dest = rnd(8) ? skip : pick([skip + 1, skip - 1, 255, here]);
      return [...(cond ? [0x60, rnd(2)] : []), 0x60, dest & 255, cond ? 0x57 : 0x56, ...body, 0x5b, ...(head ? [] : [])];
    }
    case 11: case 12: return [...claimMemory(), ...store(slot)];
    case 13: return [...push(0x0a), 0xb0, ...store(slot)];
    default: return [...push(2), ...push(rnd(4) ? rnd(12) : num()), 0xb3, ...store(slot)];
  }
};
const program = (): Bytes => {
  if (rnd(5) === 0) { // opcodes in any order, without those that take a memory offset
    const ops = [0x00, ...BIN, 0x15, 0x30, 0x33, 0x35, 0x36, 0x50, 0x54, 0x56, 0x57, 0x5b, 0x5b, 0x5f, 0x60, 0x60, 0x60, 0x61, 0x80, 0x81, 0x90, 0x91, 0x55];
    return Uint8Array.from({ length: 5 + rnd(50) }, () => (rnd(4) ? pick(ops) : rnd(64))).map((b) => (KNOWN.has(b) ? b : 0x5b));
  }
  const out: number[] = [];
  for (let i = 0, n = 1 + rnd(4); i < n; i++) out.push(...piece(2 * i, out.length));
  out.push(...pick([[0x00], [], [0x5f, 0x5f, 0xfd], [0xfd], [0x61, 0x01], [...push(pick([0, 1, 2, 3, 4, 7])), 0x5f, 0x5f, 0xaa], [0x00], [0x00], [0x00], []]));
  return Uint8Array.from(out);
};
const KNOWN = new Set([0x00, ...BIN, 0x15, 0x30, 0x33, 0x35, 0x36, 0x50, 0x54, 0x55, 0x56, 0x57, 0x5b, ...Array.from({ length: 33 }, (_, i) => 0x5f + i), ...Array.from({ length: 32 }, (_, i) => 0x80 + i), 0xaa, 0xb0, 0xb3, 0xb4, 0xfd]);
const programs = Array.from({ length: N * 4 }, () => account(program(), new Map(Array.from({ length: rnd(4) }, () => [BigInt(rnd(8)), num()] as [bigint, bigint]).filter(([, v]) => v))));

// target (32 bytes) || data: calls the target with the data, passes the value on, and fails if the call fails
const relayCode = (op: number) => Uint8Array.from([0x60, 0x20, 0x36, 0x03, 0x60, 0x20, 0x5f, 0x37, 0x5f, 0x5f, 0x60, 0x20, 0x36, 0x03, 0x5f, ...(op === 0xf1 ? [0x34] : []), 0x5f, 0x35, 0x5a, op, 0x60, op === 0xf1 ? 26 : 25, 0x57, 0x5f, 0x5f, 0xfd, 0x5b, 0x00]);
const relays = [account(relayCode(0xf1)), account(relayCode(0xfa))];
// accounts whose old key still works, delegated to the vault
const old = Array.from({ length: Math.ceil(N / 10) }, () => { const secret = bytes(32); const v = makeVault(); v.code = delegated(0); v.secret = secret; v.address = ecdsaAddress(secret); v.balance = 10n ** 21n; return v; });

if (process.argv[2] === 'genesis') {
  const g = JSON.parse(readFileSync(process.argv[3], 'utf8'));
  for (const a of accounts) g.alloc[toHex(a.address)] = {
    balance: '0x' + a.balance.toString(16), nonce: '0x1', code: toHex(a.code),
    storage: Object.fromEntries([...a.storage].map(([k, v]) => [toHex(word(k)), toHex(word(v))])),
  };
  writeFileSync(process.argv[4], JSON.stringify(g));
  console.log(`${accounts.length} accounts`);
  process.exit();
}

// ---- running ----
const { Rpc } = await import(W + '/src/rpc.ts');
const { include } = await import(W + '/scripts/lib/builder.ts');
const { signLegacy } = await import(W + '/scripts/lib/legacy.ts');
const rpc = new Rpc(process.env.RPC_URL!);
const out = process.argv[3];
writeFileSync(out, '');
const chainId = await rpc.chainId();
type Fr = { mode: number; flags: number; target: Bytes | null; data: Bytes; value?: bigint; via?: Account; to?: Account };
const NIL = new Uint8Array(0);
const same = (a: Bytes, b: Bytes) => hex(a) === hex(b);

const storageOf = async (a: Account): Promise<string> => {
  const h = await rpc.height();
  const at = new Set([...a.storage.keys(), 0n, 1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n, 9n]);
  const vs = await Promise.all([...at].map(async (s) => [s, BigInt(toHex(await rpc.storage(a.address, s, h)))] as const));
  return vs.filter(([, v]) => v).sort((x, y) => (x[0] < y[0] ? -1 : 1)).map(([k, v]) => `${k.toString(16)}=${v.toString(16)}`).join(',') || '-';
};
/** Everything the transaction wrote, as the node's own tracer sees it, so a write to an unexpected place is noticed. */
const written = async (hash: string): Promise<string> => {
  const d: any = await rpc.call('debug_traceTransaction', [hash, { tracer: 'prestateTracer', tracerConfig: { diffMode: true } }]);
  const w: string[] = [];
  for (const side of ['pre', 'post']) for (const [a, x] of Object.entries<any>(d[side] ?? {}))
    for (const k of Object.keys(x.storage ?? {})) w.push(`${a.slice(2).toLowerCase()}:${BigInt(k).toString(16)}`);
  return [...new Set(w)].sort().join(',') || '-';
};
const lineA = (a: Account) => `A ${hex(a.address)} ${hex(a.runs) || '-'} ${[...a.storage].map(([k, v]) => `${k.toString(16)}=${v.toString(16)}`).join(',') || '-'}`;

let id = 0;
async function frameTx(kind: string, sender: Account, signers: number[], body: Fr[], literal = -1) {
  const proofs: Fr[] = signers.map((i, n) => ({ mode: 3, flags: 0, target: fromHex('0x00000000000000000000000000000000000081a3'),
    data: concat(Uint8Array.of(40, 40), keys[i].pub, n === literal ? uintBytes(7n, 40) : new Uint8Array(40), new Uint8Array(6772)) }));
  const frames = [...proofs, ...body];
  const h = await rpc.height();
  let tx: any = {
    chainId, nonce: await rpc.nonce(sender.address, h), sender: sender.address, maxFee: 10n ** 18n, maxPriorityFeePerGas: 10n ** 9n, blobHashes: [],
    frames: frames.map((f) => ({ mode: f.mode, flags: f.flags, target: f.target, value: f.value ?? 0n, data: f.data,
      execution: f.mode === 3 ? 23_600n : f.mode === 1 ? 40_000n : 220_000n, state: f.mode === 3 || f.mode === 1 ? 0n : 800_000n })),
  };
  const hash = F.sigHash40(tx) as Bytes;
  tx = { ...tx, frames: tx.frames.map((f: any, n: number) => (f.mode !== 3 ? f : { ...f, data: concat(f.data.slice(0, 82), lean.sign(keys[signers[n]].seed, n === literal ? uintBytes(7n, 40) : hash, keys[signers[n]].pub)) })) };
  const touched = [...new Set([sender, ...body.map((f) => f.to!)])].filter(Boolean);
  const covers = (await rpc.balance(sender.address, h)) >= 10n ** 18n;
  const lines = [`T ${id++} ${kind} ${hex(sender.address)} ${hex(hash)} ${covers ? 1 : 0}`, ...touched.map(lineA),
    ...frames.map((f) => `F ${f.mode} ${f.flags} ${f.target ? hex(f.target) : '-'} ${hex(f.data.slice(0, f.mode === 3 ? 82 : undefined)) || '-'} ${f.via ? (f.via === relays[0] ? 'call' : 'static') : '-'}`)];
  let got: string[];
  try {
    await include(rpc, [F.encodeTx(tx)]);
    const r = (await rpc.receipt(toHex(F.txHash(tx))))!;
    got = [`R ok ${r.frames.slice(signers.length).map((f: any) => f.status).join('')}`, ...await Promise.all(touched.map(async (a) => `S ${hex(a.address)} ${await storageOf(a)}`)), `W ${await written(toHex(F.txHash(tx)))}`];
  } catch (e: any) {
    if (!/left the transaction out|INVALID/.test(e.message) && !/node answered/.test(e.message)) throw e;
    got = [`R refused ${e.message.replace(/\s+/g, ' ').slice(0, 160)}`];
  }
  appendFileSync(out, [...lines, ...got, 'E'].join('\n') + '\n');
  // later cases start from what the chain has now
  if (got[0].startsWith('R ok')) for (const [n, a] of touched.entries()) a.storage = new Map(got[n + 1].split(' ')[2].split(',').filter((x) => x !== '-').map((x) => x.split('=').map((y) => BigInt('0x' + y)) as [bigint, bigint]));
}
async function plainTx(kind: string, from: Account & { secret?: Bytes }, to: Account, data: Bytes, value: bigint) {
  const h = await rpc.height();
  const { baseFee } = await rpc.head();
  const raw = signLegacy(from.secret!, { chainId, nonce: await rpc.nonce(from.address, h), tip: 10n ** 9n, maxFee: baseFee * 2n + 10n ** 9n, gas: 2_000_000n, to: to.address, value, data });
  const lines = [`P ${id++} ${kind} ${hex(from.address)} ${hex(to.address)} ${hex(data) || '-'}`, lineA(to)];
  await include(rpc, [raw]);
  const r = (await rpc.receipt(toHex(keccak(raw))))!;
  appendFileSync(out, [...lines, `R ok ${r.ok ? 1 : 0}`, `S ${hex(to.address)} ${await storageOf(to)}`, `W ${await written(toHex(keccak(raw)))}`, 'E'].join('\n') + '\n');
}

const approve = (flags = 3, target: Bytes | null = null, data: Bytes = NIL): Fr => ({ mode: 1, flags, target, data });
/** Data for the vault: a proper key write, or one that is off by a little, or anything. */
const vaultData = (signers: number[], fresh: number[] = []): Bytes => {
  const k = fresh.length && rnd(2) ? keys[pick(fresh)].pub : signers.length && rnd(3) ? keys[pick(signers)].pub : rnd(4) ? pick(keys).pub : pick([new Uint8Array(40), bytes(40)]);
  const slot = rnd(5) ? rnd(3) : pick([3, 4, 127, 128, 255]);
  const d = concat(Uint8Array.of(slot), k) as Bytes;
  switch (rnd(12)) {
    case 0: return d.slice(0, pick([0, 1, 2, 32, 33, 40]));
    case 1: return concat(d, new Uint8Array(pick([1, 23, 24, 55]))) as Bytes;
    case 2: return bytes(rnd(100));
    default: return d;
  }
};
const subset = (n: number) => keys.map((_, i) => i).sort(() => rnd(3) - 1).slice(0, n);
const started = Date.now();
let done = 0;
for (const v of vaults) {
  // two rounds on each vault: what the first one wrote is the start of the second
  for (let round = 0; round < 2; round++) {
    v.has = [0n, 2n, 4n].map((x) => keys.findIndex((k) => toWords(k.pub)[0] === v.storage.get(x))).filter((x) => x >= 0);
    const mine = rnd(6) ? v.has.slice().sort(() => rnd(3) - 1).slice(0, rnd(4) ? 2 + rnd(2) : 1) : [];
    const signers = [...new Set([...mine, ...subset(rnd(4))])];
    if (rnd(10) === 0 && signers.length) signers.push(signers[0]);
    const first = rnd(8) ? approve(3, rnd(3) ? null : v.address, rnd(3) ? NIL : bytes(rnd(60)))
      : pick([approve(1), approve(2), approve(0), { ...approve(3), mode: 0 }, approve(1, pick(vaults).address)]);
    if (first.target && !same(first.target, v.address)) first.to = vaults.find((x) => same(x.address, first.target!));
    else first.to = v;
    const body: Fr[] = Array.from({ length: rnd(9) }, () => {
      const d = vaultData(signers, signers.filter((x) => !v.has.includes(x)));
      switch (rnd(9)) {
        case 0: return { mode: 0, flags: 0, target: v.address, data: d, to: v };
        case 1: { const via = pick(relays); return { mode: pick([0, 2]), flags: 0, target: via.address, data: concat(uintBytes(BigInt(toHex(v.address)), 32), d), to: v, via }; }
        case 2: return { mode: 2, flags: 0, target: v.address, data: d, to: v, value: BigInt(rnd(1000)) };
        case 3: { const o = pick(vaults); return { mode: 2, flags: 0, target: o.address, data: d, to: o, value: BigInt(rnd(1000)) }; }
        default: return { mode: 2, flags: 0, target: null, data: d, to: v };
      }
    });
    await frameTx('vault', v, signers, [first, ...body], rnd(12) === 0 ? 0 : -1);
  }
  if (++done % 25 === 0) console.log(`${done} vaults, ${id} transactions, ${Math.round((Date.now() - started) / 1000)} s`);
}
// programs, 20 at a time, in transactions of an account with three known keys
const host = vaults.find((v) => v.balance > 10n ** 20n && !v.storage.get(6n) && [0, 1, 2].every((i) => (v.storage.get(BigInt(2 * i + 1)) ?? 0n) !== 0n && !((v.storage.get(BigInt(2 * i + 1)) ?? 0n) & (2n ** 192n - 1n))))!;
const hostKeys = () => [0, 1, 2].map((i) => keys.findIndex((k) => toWords(k.pub)[0] === host.storage.get(BigInt(2 * i))));
for (let i = 0; i < programs.length; i += 12) {
  const signers = [...new Set([...hostKeys(), ...subset(rnd(3))])].filter((x) => x >= 0);
  await frameTx('program', host, signers, [{ ...approve(), to: host }, ...programs.slice(i, i + 12).map((p): Fr => ({ mode: pick([0, 2]), flags: 0, target: p.address, data: bytes(rnd(70)), to: p }))]);
}
// ordinary transactions: from strangers, and from an account to itself with its old key
for (const o of old) {
  const v = pick(vaults);
  await plainTx('stranger', o, v, vaultData([]), BigInt(rnd(5)));
  await plainTx('old-key-to-itself', o, o, concat(Uint8Array.of(rnd(3)), pick(keys).pub) as Bytes, 0n);
}
console.log(`done: ${id} transactions in ${Math.round((Date.now() - started) / 1000)} s`);
