/**
 * The vault: an account with three keys, of which any two sign (contracts/vault.geas). An account with one key becomes
 * one, at the same address. Like src/account.ts, each `build` writes the one transaction for an action, and each
 * `describe` reads the action back out and throws unless the transaction is byte for byte the one it would have
 * written. Signing goes through src/draft.ts.
 */
import { build, expiryFrame, pqProof, LIFETIME, MAX_FEE, type Terms, TIP } from '../src/account.ts';
import { concat, equal, fromHex, isZero, keccak, leftPad32, toBig, toHex, type Bytes } from '../src/bytes.ts';
import * as F from '../src/frametx.ts';
import { PUBLIC_KEY_BYTES } from '../src/leansphincs.ts';
import type { Profile } from '../src/network.ts';
import type { Rpc } from '../src/rpc.ts';
import { CREATION, RUNTIME } from './code.ts';

export type Slot = 0 | 1 | 2;
/** In this order: phone, agent, paper. The contract treats them alike. */
export type Keys = [Bytes, Bytes, Bytes];
export type Pair = [Bytes, Bytes];
export type VaultAction =
  | { do: 'send-eth'; to: Bytes; amount: bigint }
  | { do: 'send-token'; token: Bytes; to: Bytes; amount: bigint }
  | { do: 'replace-key'; slot: Slot; newKey: Bytes };

/** Public nodes allow 100,000 gas up to and including this frame. Three proofs and the expiry leave 24,200 for it. */
const APPROVE_GAS = 24_000n;
/** The CREATE2 factory of EIP-7997, part of the chain's genesis. */
const FACTORY = fromHex('0x4e59b44847b379578588920cA78FbF26c0B4956C');
const DELEGATED = Uint8Array.of(0xef, 0x01, 0x01);
const SET_DELEGATE = 0x00;

const need = (ok: boolean, what: string) => {
  if (!ok) throw new Error(what);
};
const goodKey = (k: Bytes) => k.length === PUBLIC_KEY_BYTES && !isZero(k.slice(0, 32));
const distinct = (keys: Bytes[]) => new Set(keys.map(toHex)).size === keys.length;

// ---- state ----

export type Vault = { address: Bytes; balance: bigint; nonce: bigint; keys: Keys };

/**
 * Throws unless the account runs exactly the vault's code and holds three different keys. All of it is the node's word.
 * A lying node can show an account with one key as one with three. A device that signed the step to three keys should
 * remember the address: that step cannot be undone, and from then on the contract itself asks for two keys.
 */
export async function readVault(rpc: Rpc, net: Profile, address: Bytes): Promise<Vault> {
  const block = await rpc.height();
  const [code, balance, nonce, ...words] = await Promise.all([
    rpc.code(address, block), rpc.balance(address, block), rpc.nonce(address, block),
    ...[0n, 1n, 2n, 3n, 4n, 5n].map((s) => rpc.storage(address, s, block)),
  ]);
  need(code.length === 23 && equal(code.slice(0, 3), DELEGATED), 'this account does not have three keys');
  need(!equal(code.slice(3), net.defaultAccount), 'this account has one key, not three');
  need(equal(await rpc.code(code.slice(3), block), fromHex(RUNTIME)), 'this account runs other code than the vault');
  const keys = [0, 2, 4].map((i) => concat(words[i], words[i + 1].slice(0, 8))) as Keys;
  need(keys.every(goodKey) && distinct(keys), 'this vault is damaged: it does not have three different keys');
  return { address, balance, nonce, keys };
}

// ---- shared parts of a transaction ----

const act = (target: Bytes | null, data: Bytes, execution: bigint, state: bigint): F.Frame => ({
  mode: F.Mode.SENDER, flags: 0, target, execution, state, value: 0n, data,
});

/** Proofs, expiry, approval, then the frames that act. */
function assemble(account: Bytes, signers: Bytes[], frames: F.Frame[], t: Terms, net: Profile): F.FrameTx {
  need(t.maxFee <= MAX_FEE && t.tip <= t.maxFee, 'the fee is too high');
  const approve: F.Frame = {
    mode: F.Mode.VERIFY, flags: F.APPROVE_BOTH, target: null, execution: APPROVE_GAS, state: 0n, value: 0n, data: new Uint8Array(0),
  };
  const tx: F.FrameTx = {
    chainId: net.chainId, nonce: t.nonce, sender: account,
    frames: [...signers.map((k) => pqProof(k, net)), expiryFrame(t.expiry, net), approve, ...frames],
    maxFee: t.maxFee, maxPriorityFeePerGas: t.tip, blobHashes: [],
  };
  F.checkStatic(tx, net);
  return tx;
}

type Unpriced = Omit<Terms, 'maxFee' | 'tip'>;
type Price = Pick<Terms, 'maxFee' | 'tip'>;
/**
 * A fee with room for the base fee to double. What is not used comes back. When fees are so high that this would pass
 * the wallet's limit, the room shrinks first: replacing a lost key must not become impossible any sooner than it has to.
 */
function feeFor(make: (t: Terms) => F.FrameTx, t: Unpriced, baseFee: bigint, net: Profile): Price {
  const tip = TIP;
  const gas = F.gasOf(make({ ...t, maxFee: MAX_FEE, tip }), net).max;
  const [least, wanted] = [gas * (baseFee + tip), gas * (2n * baseFee + tip)];
  need(least <= MAX_FEE, 'fees on the network are above what this wallet will ever pay: try again later');
  return { tip, maxFee: wanted < MAX_FEE ? wanted : MAX_FEE };
}

function termsOf(tx: F.FrameTx, expiry: F.Frame): Terms {
  need(expiry.data.length === 8, 'refused: no expiry');
  return { nonce: tx.nonce, maxFee: tx.maxFee, tip: tx.maxPriorityFeePerGas, expiry: toBig(expiry.data) };
}
/** Proofs already filled in do not matter: `signingPreimage` skips them, and they are blank in what we build. */
const mustEqual = (tx: F.FrameTx, rebuilt: F.FrameTx) =>
  need(equal(F.signingPreimage(rebuilt), F.signingPreimage(tx)), 'refused: this is not a transaction a vault makes');
const keyOf = (f: F.Frame) => f.data.slice(2, 2 + PUBLIC_KEY_BYTES);

/** A half-signed transaction must not lie around, waiting for its second key. Who wants to wait drafts it again later. */
const MAX_AHEAD = LIFETIME + 60; // a minute for clocks that differ
function checkExpiry(t: Terms, now: number): void {
  need(Number(t.expiry) > now, 'this has expired');
  need(Number(t.expiry) <= now + MAX_AHEAD, 'this stays valid for longer than eleven minutes');
}

function writeKey(slot: Slot, key: Bytes): F.Frame {
  need(slot === 0 || slot === 1 || slot === 2, 'a vault has key slots 0, 1 and 2');
  need(goodKey(key), 'bad new key');
  return act(null, concat(Uint8Array.of(slot), key), 60_000n, 0n);
}

// ---- from one key to three ----

/** `current` is the account's only key and becomes the paper key. `salt` has 32 random bytes. */
export type AddKeys = { current: Bytes; phone: Bytes; agent: Bytes; salt: Bytes };

/** Only this account can deploy this. Otherwise anybody who sees the transaction could block it by deploying first. */
const creationOf = (account: Bytes): Bytes => concat(fromHex(CREATION), leftPad32(account));
/** Where the account's own copy of the code will be. */
export const codeAddress = (account: Bytes, salt: Bytes): Bytes => keccak(Uint8Array.of(0xff), FACTORY, salt, keccak(creationOf(account))).slice(12);

/**
 * The one transaction that gives an account with one key three, at the same address. All three keys sign it.
 * Everything after the approval is one atomic batch: a copy of the code is deployed, the account moves to it, and the
 * three keys are written. If any step fails, all of it is undone and the account still has its one key.
 * The copy is deployed here, not looked up, because a call to an address without code succeeds: if a shared copy were
 * missing, which a lying node can hide, the account would be lost.
 */
export function buildAddKeys(account: Bytes, a: AddKeys, t: Terms, net: Profile): F.FrameTx {
  const keys: Keys = [a.phone, a.agent, a.current];
  need(keys.every(goodKey) && distinct(keys), 'the three keys must be different');
  need(a.salt.length === 32, 'the salt has 32 bytes');
  const steps = [
    act(FACTORY, concat(a.salt, creationOf(account)), 200_000n, 560_000n),
    act(null, concat(Uint8Array.of(SET_DELEGATE), codeAddress(account, a.salt)), 30_000n, 0n),
    ...keys.map((k, i) => ({ ...writeKey(i as Slot, k), state: 210_000n })), // two new storage words each
  ];
  const batch = steps.map((f, i) => (i < steps.length - 1 ? { ...f, flags: F.ATOMIC_BATCH } : f));
  return assemble(account, [a.current, a.phone, a.agent], batch, t, net);
}
export const addKeysFee = (account: Bytes, a: AddKeys, t: Unpriced, baseFee: bigint, net: Profile): Price =>
  feeFor((x) => buildAddKeys(account, a, x, net), t, baseFee, net);

/** Reads it back, and throws unless the transaction is exactly what `buildAddKeys` writes and expires within minutes. */
export function describeAddKeys(tx: F.FrameTx, net: Profile, now = Date.now() / 1000): { keys: AddKeys; terms: Terms } {
  F.checkStatic(tx, net);
  need(tx.frames.length === 10, 'refused: this is not a transaction a vault makes');
  const [current, phone, agent] = tx.frames.map(keyOf);
  const keys = { current, phone, agent, salt: tx.frames[5].data.slice(0, 32) };
  const terms = termsOf(tx, tx.frames[3]);
  mustEqual(tx, buildAddKeys(tx.sender, keys, terms, net));
  checkExpiry(terms, now);
  return { keys, terms };
}

// ---- with three keys ----

/** The unsigned transaction. `signers` are the two keys that will sign: the hash covers them. A new key signs as well. */
export function buildVault(vault: Bytes, a: VaultAction, t: Terms, signers: Pair, net: Profile): F.FrameTx {
  need(signers.length === 2 && signers.every(goodKey) && distinct(signers), 'two different keys must sign');
  if (a.do === 'replace-key') {
    need(distinct([...signers, a.newKey]), 'the new key is already in the vault');
    return assemble(vault, [...signers, a.newKey], [writeKey(a.slot, a.newKey)], t, net);
  }
  // The wallet's own payment, checks included.
  return assemble(vault, signers, [build(vault, { ...a, key: signers[0] }, t, net).frames.at(-1)!], t, net);
}
export const vaultFee = (vault: Bytes, a: VaultAction, t: Unpriced, signers: Pair, baseFee: bigint, net: Profile): Price =>
  feeFor((x) => buildVault(vault, a, x, signers, net), t, baseFee, net);

export type DescribedVault = { action: VaultAction; terms: Terms; signers: Pair };

/**
 * Reads the action out of a transaction, rebuilds the transaction from it, and throws unless the two are identical and
 * it expires within minutes. It knows nothing about the chain. Before signing, check with `checkVault` that this is a vault and these its keys.
 */
export function describeVault(tx: F.FrameTx, net: Profile, now = Date.now() / 1000): DescribedVault {
  F.checkStatic(tx, net);
  const n = tx.frames.length;
  need(n === 5 || n === 6, 'refused: this is not a transaction a vault makes');
  const signers: Pair = [keyOf(tx.frames[0]), keyOf(tx.frames[1])];
  const last = tx.frames[n - 1];
  let action: VaultAction;
  if (last.target === null) action = { do: 'replace-key', slot: last.data[0] as Slot, newKey: last.data.slice(1) };
  else if (last.data.length === 0) action = { do: 'send-eth', to: last.target, amount: last.value };
  else action = { do: 'send-token', token: last.target, to: last.data.slice(16, 36), amount: toBig(last.data.slice(36)) };
  const terms = termsOf(tx, tx.frames[n - 3]);
  mustEqual(tx, buildVault(tx.sender, action, terms, signers, net));
  checkExpiry(terms, now);
  return { action, terms, signers };
}

/** Throws unless the transaction can work on this vault as it stands: its keys sign, its nonce is next, the new key is new. */
export function checkVault(d: DescribedVault, vault: Vault, now = Date.now() / 1000): void {
  checkExpiry(d.terms, now);
  need(d.signers.every((s) => vault.keys.some((k) => equal(k, s))), 'a key that signs does not belong to this vault');
  need(d.terms.nonce === vault.nonce, 'the vault has moved on since this was written');
  if (d.action.do === 'replace-key') {
    const { newKey } = d.action;
    need(!vault.keys.some((k) => equal(k, newKey)), 'the new key is already in the vault');
  }
  const spent = d.terms.maxFee + (d.action.do === 'send-eth' ? d.action.amount : 0n);
  need(vault.balance >= spent, 'there is not enough ETH for this and its fee');
}
