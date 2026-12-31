/**
 * EIP-8141 frame transactions as hegota-devnet-1 runs them (EIP commit 19ca3abf): encoding, the signature hash, the
 * static validity rules and the gas formulas. Written from the EIP text; checked against its official vectors.
 *
 *   tx    = 0x06 || rlp([chain_id, nonce_keys, nonce, sender, frames, [max_fee, max_priority_fee], blob_hashes])
 *   frame = [mode, flags, target, [execution, state], value, data]
 */
import { shake256 } from '@noble/hashes/sha3.js';
import { concat, equal, isZero, toBig, uintBytes, type Bytes } from './bytes.ts';
import { decode as rlpDecode, encode as rlpEncode, int, type Rlp } from './rlp.ts';
import type { Profile } from './network.ts';

export const FRAME_TX_TYPE = 0x06;
export const Mode = { DEFAULT: 0, VERIFY: 1, SENDER: 2, PROOF: 3 } as const;
export const MODE_NAMES = ['DEFAULT', 'VERIFY', 'SENDER', 'PROOF'] as const;
export const APPROVE_EXECUTION = 2;
export const APPROVE_BOTH = 3;
export const ATOMIC_BATCH = 4;
const ELIDED = 0x40;
const MAX_FRAMES = 64;
const TX_MAX_GAS = 16_777_216n;
const TX_MAX_TOTAL_GAS = 4_294_967_295n;

export type Frame = {
  mode: number;
  flags: number;
  /** null resolves to the sender. */
  target: Bytes | null;
  execution: bigint;
  state: bigint;
  value: bigint;
  data: Bytes;
};

export type FrameTx = {
  chainId: bigint;
  nonce: bigint;
  sender: Bytes;
  frames: Frame[];
  maxFee: bigint;
  maxPriorityFeePerGas: bigint;
  blobHashes: Bytes[];
};

// ---- claims ----

/** The length of the claim `k || m || key || msg` that opens a proof frame's data. Throws if it is malformed. */
export function claimLength(data: Bytes): number {
  if (data.length < 2) throw new Error('claim: too short');
  const [k, m] = data;
  if (k < 32 || k > 64 || m < 32 || m > 64) throw new Error('claim: key and message must have 32 to 64 bytes');
  const end = 2 + k + m;
  if (data.length < end) throw new Error('claim: too short');
  if (isZero(data.subarray(2, 2 + k))) throw new Error('claim: the key is zero');
  return end;
}

export const claim = (key: Bytes, msg: Bytes): Bytes => concat(Uint8Array.of(key.length, msg.length), key, msg);

// ---- encoding ----

const frameRlp = (f: Frame): Rlp[] => [
  int(f.mode),
  int(f.flags),
  f.target ?? new Uint8Array(0),
  [int(f.execution), int(f.state)],
  int(f.value),
  f.data,
];

const serialize = (tx: FrameTx, frames: Frame[]): Bytes =>
  concat(
    Uint8Array.of(FRAME_TX_TYPE),
    rlpEncode([
      int(tx.chainId),
      [],
      int(tx.nonce),
      tx.sender,
      frames.map(frameRlp),
      [int(tx.maxFee), int(tx.maxPriorityFeePerGas)],
      tx.blobHashes,
    ]),
  );

export const encodeTx = (tx: FrameTx): Bytes => serialize(tx, tx.frames);

function elide(f: Frame): Frame {
  if (f.mode !== Mode.PROOF || f.flags & ELIDED) return f;
  const end = claimLength(f.data);
  return { ...f, flags: f.flags | ELIDED, data: concat(f.data.subarray(0, end), uintBytes(f.data.length - end, 4)) };
}

/** What every signer signs, before hashing: proofs are replaced by their lengths. */
export const signingPreimage = (tx: FrameTx): Bytes => serialize(tx, tx.frames.map(elide));
export const sigHash40 = (tx: FrameTx): Bytes => shake256(signingPreimage(tx), { dkLen: 40 });
/** The transaction hash is the first 32 bytes of the signature hash: it is known before any proof exists. */
export const txHash = (tx: FrameTx): Bytes => sigHash40(tx).slice(0, 32);

const asBytes = (x: Rlp, what: string, length?: number): Bytes => {
  if (!(x instanceof Uint8Array)) throw new Error(`${what}: expected bytes`);
  if (length !== undefined && x.length !== length) throw new Error(`${what}: expected ${length} bytes`);
  return x;
};
const asList = (x: Rlp, what: string, length?: number): Rlp[] => {
  if (x instanceof Uint8Array) throw new Error(`${what}: expected a list`);
  if (length !== undefined && x.length !== length) throw new Error(`${what}: expected ${length} items`);
  return x;
};
const asInt = (x: Rlp, what: string): bigint => {
  const b = asBytes(x, what);
  if (b.length && b[0] === 0) throw new Error(`${what}: leading zero`);
  if (b.length > 32) throw new Error(`${what}: too large`); // a huge number would also take seconds to read
  return toBig(b);
};
const asSmall = (x: Rlp, what: string): number => {
  const v = asInt(x, what);
  if (v > 255n) throw new Error(`${what}: too large`);
  return Number(v);
};

export function decodeTx(raw: Bytes): FrameTx {
  if (raw[0] !== FRAME_TX_TYPE) throw new Error('not a frame transaction');
  const [chainId, keys, nonce, sender, frames, fees, blobs] = asList(rlpDecode(raw.subarray(1)), 'transaction', 7);
  if (asList(keys, 'nonce_keys').length) throw new Error('nonce_keys must be empty');
  const [maxFee, tip] = asList(fees, 'fees', 2);
  return {
    chainId: asInt(chainId, 'chain_id'),
    nonce: asInt(nonce, 'nonce'),
    sender: asBytes(sender, 'sender', 20),
    frames: asList(frames, 'frames').map((raw, i) => {
      const [mode, flags, target, limits, value, data] = asList(raw, `frame ${i}`, 6);
      const [execution, state] = asList(limits, `frame ${i} limits`, 2);
      const t = asBytes(target, `frame ${i} target`);
      if (t.length !== 0 && t.length !== 20) throw new Error(`frame ${i}: a target has 0 or 20 bytes`);
      return {
        mode: asSmall(mode, `frame ${i} mode`),
        flags: asSmall(flags, `frame ${i} flags`),
        target: t.length ? t : null,
        execution: asInt(execution, `frame ${i} execution limit`),
        state: asInt(state, `frame ${i} state limit`),
        value: asInt(value, `frame ${i} value`),
        data: asBytes(data, `frame ${i} data`),
      };
    }),
    maxFee: asInt(maxFee, 'max_fee'),
    maxPriorityFeePerGas: asInt(tip, 'max_priority_fee_per_gas'),
    blobHashes: asList(blobs, 'blob hashes').map((h) => asBytes(h, 'blob hash', 32)),
  };
}

// ---- gas ----

const tokens = (d: Bytes): bigint => BigInt(d.reduce((n, b) => n + (b ? 4 : 1), 0));

export type Gas = { intrinsic: bigint; floor: bigint; execution: bigint; state: bigint; max: bigint };

export function gasOf(tx: FrameTx, net: Profile): Gas {
  let intrinsic = net.intrinsicGas + BigInt(tx.frames.length) * net.perFrameGas;
  let floor = net.intrinsicGas;
  let limits = 0n;
  let state = 0n;
  for (const f of tx.frames) {
    let proof = 0;
    if (f.mode === Mode.PROOF) {
      const end = claimLength(f.data);
      const proofBytes = f.data.length - end;
      intrinsic += 4n * (tokens(f.data.subarray(0, end)) + 4n * BigInt(proofBytes));
      if (f.target && (equal(f.target, net.secp256k1Verifier) || equal(f.target, net.leansphincsVerifier)))
        proof = proofBytes;
    } else intrinsic += 4n * tokens(f.data);
    if (f.value > 0n && f.target && !equal(f.target, tx.sender)) intrinsic += 6_000n;
    floor += 64n * BigInt(rlpEncode(frameRlp(f)).length - proof) + net.proofFloorPerByte * BigInt(proof);
    limits += f.execution;
    state += f.state;
  }
  const execution = intrinsic + limits > floor ? intrinsic + limits : floor;
  return { intrinsic, floor, execution, state, max: execution + state };
}

// ---- static validity ----

/** The EIP's static constraints. Throws with the first one broken; the wallet never signs a transaction that fails. */
export function checkStatic(tx: FrameTx, net: Profile): void {
  const need = (ok: boolean, what: string) => {
    if (!ok) throw new Error(`invalid frame transaction: ${what}`);
  };
  need(tx.chainId === net.chainId, 'wrong chain id');
  need(tx.nonce < 2n ** 64n - 1n, 'nonce too large');
  need(tx.maxFee < 2n ** 128n && tx.maxPriorityFeePerGas < 2n ** 128n, 'fee too large');
  need(tx.frames.length > 0 && tx.frames.length <= MAX_FRAMES, '1 to 64 frames');
  need(tx.sender.length === 20, 'sender length');
  need(tx.blobHashes.every((h) => h.length === 32 && h[0] === 1), 'blob hash');
  let expiries = 0;
  tx.frames.forEach((f, i) => {
    const at = `frame ${i}`;
    const previous = tx.frames[i - 1];
    const next = tx.frames[i + 1];
    need(f.mode >= 0 && f.mode <= 3, `${at}: mode`);
    need(f.target === null || f.target.length === 20, `${at}: target length`);
    need(f.value >= 0n && f.value < 2n ** 256n, `${at}: value range`);
    need(f.mode === Mode.SENDER || f.value === 0n, `${at}: only SENDER frames carry value`);
    if (f.mode === Mode.PROOF) {
      need(i === 0 || previous.mode === Mode.PROOF, `${at}: proof frames come first`);
      need(f.flags === 0 && f.state === 0n, `${at}: a proof frame has no flags and no state gas`);
      claimLength(f.data);
    } else need((f.flags & ~(APPROVE_BOTH | ATOMIC_BATCH)) === 0, `${at}: reserved flags`);
    if (f.flags & APPROVE_EXECUTION) need(f.target === null || equal(f.target, tx.sender), `${at}: approval target`);
    if (f.flags & ATOMIC_BATCH)
      need(f.mode !== Mode.VERIFY && next !== undefined && next.mode !== Mode.VERIFY, `${at}: atomic batch`);
    if (f.flags & ATOMIC_BATCH || (previous && previous.flags & ATOMIC_BATCH))
      need((f.flags & APPROVE_BOTH) === 0, `${at}: approval inside a batch`);
    if (f.mode === Mode.VERIFY && f.target && equal(f.target, net.expiryVerifier)) {
      expiries++;
      need(f.flags === 0 && f.state === 0n && f.data.length === 8 && expiries === 1, `${at}: expiry frame`);
    }
  });
  const gas = gasOf(tx, net);
  need(gas.execution <= TX_MAX_GAS, 'execution gas above the transaction cap');
  need(gas.max <= TX_MAX_TOTAL_GAS, 'total gas above the cap');
}
