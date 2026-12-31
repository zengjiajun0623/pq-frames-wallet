/**
 * The account and the four things it can do. `build` writes the one transaction for an action; `describe` reads an
 * action back out of a transaction and rebuilds it, and refuses anything that is not byte for byte one of the four.
 * `sign` signs only what `describe` accepts, so no other transaction can ever be signed, whoever built it.
 */
import { concat, equal, isZero, leftPad32, toBig, toHex, uintBytes, type Bytes } from './bytes.ts';
import * as F from './frametx.ts';
import { ecdsaAddress, ecdsaSign } from './keys.ts';
import { MESSAGE_BYTES, PUBLIC_KEY_BYTES, SIGNATURE_BYTES, type LeanSphincs } from './leansphincs.ts';
import type { Profile } from './network.ts';
import type { Rpc } from './rpc.ts';

const { Mode } = F;
const NONE = new Uint8Array(0);

/** No transaction of this wallet can cost more than this, whatever the network claims the fees are. */
export const MAX_FEE = 20_000_000_000_000_000n; // 0.02 ETH
/** What the block producer gets per gas: 0.01 gwei. On hegota-devnet-1 a tenth of this was mined in the next block too. */
export const TIP = 10_000_000n;
/** A transaction that is not mined within this time can never be mined. */
export const LIFETIME = 600;

// ---- state ----

/**
 * unused: no code and no transaction yet    ecdsa: no code, the old key is in control
 * pq:     the protocol's default account with a leanSPHINCS key; ECDSA is off
 * other:  a contract, a delegated account or a keyed account with another kind of key. The wallet leaves it alone.
 */
export type Account = { address: Bytes; balance: bigint; nonce: bigint; kind: 'unused' | 'ecdsa' | 'pq' | 'other'; key: Bytes | null };

/** `0xef0101 || DEFAULT_ACCOUNT`: ECDSA is off and the protocol's default account runs, with a key in storage. */
export const keyedCode = (net: Profile) => concat(Uint8Array.of(0xef, 0x01, 0x01), net.defaultAccount);

export async function readAccount(rpc: Rpc, net: Profile, address: Bytes): Promise<Account> {
  // One height for every read, so that the answers belong together.
  const block = await rpc.height();
  const [balance, nonce, code] = await Promise.all([rpc.balance(address, block), rpc.nonce(address, block), rpc.code(address, block)]);
  const base = { address, balance, nonce, key: null };
  if (code.length === 0) return { ...base, kind: nonce ? 'ecdsa' : 'unused' };
  if (!equal(code, keyedCode(net))) return { ...base, kind: 'other' };
  // verifier (20) || length (1) || key (40), in two words.
  const data = concat(await rpc.storage(address, net.keySlot, block), await rpc.storage(address, net.keySlot + 1n, block));
  if (!equal(data.slice(0, 20), net.leansphincsVerifier) || data[20] !== PUBLIC_KEY_BYTES) return { ...base, kind: 'other' };
  return { ...base, kind: 'pq', key: data.slice(21, 21 + PUBLIC_KEY_BYTES) };
}

// ---- actions ----

export type Action =
  | { do: 'upgrade'; newKey: Bytes }
  | { do: 'change-key'; key: Bytes; newKey: Bytes }
  | { do: 'send-eth'; key: Bytes; to: Bytes; amount: bigint }
  | { do: 'send-token'; key: Bytes; token: Bytes; to: Bytes; amount: bigint };

/** The numbers around an action. `expiry` is a Unix time in seconds. */
export type Terms = { nonce: bigint; maxFee: bigint; tip: bigint; expiry: bigint };

const TRANSFER = Uint8Array.of(0xa9, 0x05, 0x9c, 0xbb);
const SET_KEY = 0x01;

const proof = (verifier: Bytes, key: Bytes, message: number, length: number, execution: bigint): F.Frame => ({
  mode: Mode.PROOF, flags: 0, target: verifier, execution, state: 0n, value: 0n,
  data: concat(F.claim(key, new Uint8Array(message)), new Uint8Array(length)),
});
/** An empty leanSPHINCS proof over the signature hash, for `key` to fill in. */
export const pqProof = (key: Bytes, net: Profile) => proof(net.leansphincsVerifier, key, MESSAGE_BYTES, SIGNATURE_BYTES, 23_600n);
const ecdsaProof = (address: Bytes, net: Profile) => proof(net.secp256k1Verifier, leftPad32(address), 32, 65, 3_100n);

/** Makes the transaction invalid after `expiry`, a Unix time in seconds. */
export const expiryFrame = (expiry: bigint, net: Profile): F.Frame => ({
  mode: Mode.VERIFY, flags: 0, target: net.expiryVerifier, execution: 5_000n, state: 0n, value: 0n, data: uintBytes(expiry, 8),
});

const act = (target: Bytes | null, value: bigint, data: Bytes, execution: bigint, state: bigint): F.Frame => ({
  mode: Mode.SENDER, flags: 0, target, execution, state, value, data,
});

function actionFrame(a: Action, net: Profile): F.Frame {
  switch (a.do) {
    case 'upgrade':
    case 'change-key':
      return act(null, 0n, concat(Uint8Array.of(SET_KEY), net.leansphincsVerifier, a.newKey), 100_000n, 400_000n);
    case 'send-eth':
      return act(a.to, a.amount, NONE, 60_000n, 183_600n); // the state gas of a new account
    case 'send-token':
      return act(a.token, 0n, concat(TRANSFER, leftPad32(a.to), uintBytes(a.amount, 32)), 300_000n, 400_000n);
  }
}

function check(sender: Bytes, a: Action, t: Terms): void {
  const need = (ok: boolean, what: string) => {
    if (!ok) throw new Error(what);
  };
  const goodKey = (k: Bytes) => k.length === PUBLIC_KEY_BYTES && !isZero(k);
  if ('key' in a) need(goodKey(a.key), 'bad key');
  if ('newKey' in a) need(goodKey(a.newKey), 'bad new key');
  if (a.do === 'change-key') need(!equal(a.key, a.newKey), 'the new key is the same as the old one');
  if ('to' in a) {
    need(a.amount > 0n, 'the amount is zero');
    need(!isZero(a.to), 'the zero address would destroy the money');
    need(!equal(a.to, sender), 'this is the address you are sending from');
  }
  if (a.do === 'send-token') {
    need(!equal(a.to, a.token), 'this is the address of the token itself: the tokens would be lost');
    need(!equal(a.token, sender), 'this is your own address, not a token');
  }
  need(t.maxFee <= MAX_FEE, 'the network asks for more than this wallet will ever pay in fees');
  need(t.tip <= t.maxFee, 'bad tip');
}

/** The unsigned transaction: its proof frames hold zeros of the right length. */
export function build(sender: Bytes, a: Action, t: Terms, net: Profile): F.FrameTx {
  check(sender, a, t);
  const proofs = a.do === 'upgrade' ? [ecdsaProof(sender, net), pqProof(a.newKey, net)]
    : a.do === 'change-key' ? [pqProof(a.key, net), pqProof(a.newKey, net)] : [pqProof(a.key, net)];
  // Two proofs, the expiry and this frame stay under the 100,000 gas that public nodes allow for validation.
  const approve: F.Frame = {
    mode: Mode.VERIFY, flags: F.APPROVE_BOTH, target: null, execution: 45_000n, state: 0n, value: 0n, data: NONE,
  };
  const tx: F.FrameTx = {
    chainId: net.chainId, nonce: t.nonce, sender, frames: [...proofs, expiryFrame(t.expiry, net), approve, actionFrame(a, net)],
    maxFee: t.maxFee, maxPriorityFeePerGas: t.tip, blobHashes: [],
  };
  F.checkStatic(tx, net);
  return tx;
}

/** A fee with room for the base fee to double. What is not used comes back. */
export function maxFeeFor(sender: Bytes, a: Action, t: Omit<Terms, 'maxFee' | 'tip'>, baseFee: bigint, net: Profile): Pick<Terms, 'maxFee' | 'tip'> {
  const tip = TIP;
  const gas = F.gasOf(build(sender, a, { ...t, maxFee: MAX_FEE, tip }, net), net).max;
  const roomy = gas * (2n * baseFee + tip);
  // When fees are high, a key change must still be possible: take less room rather than refuse.
  return { tip, maxFee: roomy > MAX_FEE && gas * (baseFee + tip) <= MAX_FEE ? MAX_FEE : roomy };
}

export type Described = { action: Action; terms: Terms; frames: F.Frame[] };

/** Reads the action out of a transaction, rebuilds the transaction from it, and throws unless the two are identical. */
export function describe(tx: F.FrameTx, net: Profile): Described {
  const no = (): never => {
    throw new Error('refused: this is not one of the four transactions this wallet makes');
  };
  const unsigned = { ...tx, frames: tx.frames.map((f) => (f.mode === Mode.PROOF ? { ...f, data: concat(f.data.slice(0, F.claimLength(f.data)), new Uint8Array(f.data.length - F.claimLength(f.data))) } : f)) };
  const frames = unsigned.frames;
  const last = frames.at(-1);
  const expiry = frames.at(-3);
  if (!last || !expiry || frames.length < 4 || expiry.data.length !== 8) return no();
  const key = frames[0].data.slice(2, 42);
  let action: Action;
  if (last.target === null) {
    const newKey = last.data.slice(21);
    action = equal(frames[0].target ?? NONE, net.secp256k1Verifier) ? { do: 'upgrade', newKey } : { do: 'change-key', key, newKey };
  } else if (last.data.length === 0) action = { do: 'send-eth', key, to: last.target, amount: last.value };
  else action = { do: 'send-token', key, token: last.target, to: last.data.slice(16, 36), amount: toBig(last.data.slice(36)) };
  const terms = { nonce: tx.nonce, maxFee: tx.maxFee, tip: tx.maxPriorityFeePerGas, expiry: toBig(expiry.data) };
  if (!equal(F.encodeTx(build(tx.sender, action, terms, net)), F.encodeTx(unsigned))) return no();
  return { action, terms, frames };
}

// ---- signing and sending ----

export type Secrets = { ecdsa?: Bytes; pq: { seed: Bytes; publicKey: Bytes }[] };

export function sign(tx: F.FrameTx, secrets: Secrets, net: Profile, lean: LeanSphincs): F.FrameTx {
  if (Number(describe(tx, net).terms.expiry) > Date.now() / 1000 + LIFETIME + 60) throw new Error('refused: it would stay valid for too long');
  const hash = F.sigHash40(tx);
  const frames = tx.frames.map((f) => {
    if (f.mode !== Mode.PROOF) return f;
    const claim = f.data.slice(0, F.claimLength(f.data));
    const key = claim.slice(2, 2 + claim[0]);
    if (equal(f.target!, net.secp256k1Verifier)) {
      if (!secrets.ecdsa || !equal(ecdsaAddress(secrets.ecdsa), tx.sender)) throw new Error('the old key is missing or belongs to another address');
      return { ...f, data: concat(claim, ecdsaSign(secrets.ecdsa, hash.slice(0, 32), tx.sender)) };
    }
    const own = secrets.pq.find((s) => equal(s.publicKey, key));
    if (!own) throw new Error('a post-quantum key this transaction needs is missing');
    return { ...f, data: concat(claim, lean.sign(own.seed, hash, key)) };
  });
  const signed = { ...tx, frames };
  if (!equal(F.sigHash40(signed), hash)) throw new Error('signing changed the transaction');
  return signed;
}

/** Hands a signed transaction to a node. An answer means only that this node took it, not that it will be mined. */
export async function send(rpc: Rpc, tx: F.FrameTx): Promise<string> {
  const expected = toHex(F.txHash(tx));
  const answered = await rpc.send(F.encodeTx(tx));
  if (answered.toLowerCase() !== expected) throw new Error('the node answered with the hash of another transaction');
  return expected;
}
