/** Shared by the end-to-end scripts and tests: network, signer, funding, logging. Never imported by the wallet. */
import { readFileSync } from 'node:fs';
import { checksum, formatUnits, fromHex, parseUnits, toHex, type Bytes } from '../../src/bytes.ts';
import { readAccount } from '../../src/account.ts';
import { newPhrase, pqSeed } from '../../src/keys.ts';
import { LeanSphincs } from '../../src/leansphincs.ts';
import { NETWORKS } from '../../src/network.ts';
import { Rpc } from '../../src/rpc.ts';
import { Wallet, type Key, type Plan, type Store } from '../../src/wallet.ts';
import type { Secrets } from '../../src/account.ts';
import { legacyTx } from './legacy.ts';

export const net = NETWORKS[process.env.NETWORK ?? 'local'];
/** Scripts are not browsers: they talk to the devnet's RPC directly, not through the relay. */
export const rpc = new Rpc(process.env.RPC_URL ?? (net.id === 'local' ? net.rpc : 'https://rpc.hegota-devnet-1.ethpandaops.io'));
export const lean = await LeanSphincs.load(readFileSync(new URL('../../src/leansphincs.wasm', import.meta.url)));
// The well-known public development key. It only has money on the local chain.
const DEV = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
export const funder = fromHex(process.env.FUNDER_KEY_FILE ? readFileSync(process.env.FUNDER_KEY_FILE, 'utf8').trim() : DEV);
export const sink = fromHex('0x000000000000000000000000000000000000dEaD');
export const log = (what: string, x: unknown = '') => console.log(what.padEnd(46), x);
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const memoryStore = (): Store => {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
};
export const wallet = new Wallet(net, rpc, lean, memoryStore());

export async function mined(what: string, hash: string, ok = true) {
  for (let i = 0; i < 120; i++, await sleep(1000)) {
    const r = await rpc.receipt(hash).catch(() => null);
    if (!r) continue;
    log(what, `${hash} block ${r.block} gas ${r.gasUsed} frames [${r.frames.map((f) => f.status)}]`);
    if (r.ok !== ok) throw new Error(`${what}: expected ${ok ? 'success' : 'failure'}`);
    return r;
  }
  throw new Error(`${what}: ${hash} was not mined within 2 minutes`);
}
export async function show(what: string, address: Bytes) {
  const s = await readAccount(rpc, net, address);
  log(what, `${checksum(address)} ${s.kind}, nonce ${s.nonce}, ${formatUnits(s.balance)} ETH`);
  return s;
}
export const sendLegacy = async (...a: Parameters<typeof legacyTx> extends [any, ...infer R] ? R : never) => rpc.send(await legacyTx(rpc, ...a));
export const fund = async (to: Bytes, eth: string) => mined(`fund ${checksum(to).slice(0, 10)}`, await sendLegacy(funder, to, parseUnits(eth)));
export const newKey = (): Key & { phrase: string } => {
  const phrase = newPhrase();
  const seed = pqSeed(phrase);
  return { phrase, seed, publicKey: lean.publicKey(seed) };
};
/** Confirms a plan and follows it to its end, as the page does. */
export async function go(what: string, plan: Plan, secrets: Secrets) {
  const p = await wallet.confirm(plan, secrets);
  const r = await mined(what, p.hash);
  const o = await wallet.follow(plan.sender, p);
  if (o.is !== 'done') throw new Error(`${what}: ${o.is}`);
  return r;
}
export { checksum, fromHex, legacyTx, toHex };
