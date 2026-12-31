/** Type 2 and type 4 (EIP-7702) transactions, never in the wallet: for tests, and for the welcome service, which pays from an ordinary account. */
import { concat, keccak, toHex, type Bytes } from '../../src/bytes.ts';
import { encode, int, type Rlp } from '../../src/rlp.ts';
import { ecdsaAddress, ecdsaSign } from '../../src/keys.ts';
import type { Rpc } from '../../src/rpc.ts';

const split = (sig: Bytes): Rlp[] => [int(sig[0]), int(BigInt(toHex(sig.slice(1, 33)))), int(BigInt(toHex(sig.slice(33))))];

export const authorization = (secret: Bytes, chainId: bigint, delegate: Bytes, nonce: bigint): Rlp => {
  const digest = keccak(Uint8Array.of(5), encode([int(chainId), delegate, int(nonce)]));
  return [int(chainId), delegate, int(nonce), ...split(ecdsaSign(secret, digest, ecdsaAddress(secret)))];
};

export async function legacyTx(rpc: Rpc, secret: Bytes, to: Bytes | null, value: bigint, o: { data?: Bytes; auths?: Rlp[]; gas?: bigint } = {}) {
  const from = ecdsaAddress(secret);
  const [chainId, nonce, { baseFee }] = [await rpc.chainId(), await rpc.nonce(from, await rpc.height()), await rpc.head()];
  const tip = 1_000_000_000n;
  return signLegacy(secret, { chainId, nonce, tip, maxFee: baseFee * 2n + tip, gas: o.gas ?? 500_000n, to, value, data: o.data ?? new Uint8Array(0), auths: o.auths });
}

export type Legacy = { chainId: bigint; nonce: bigint; tip: bigint; maxFee: bigint; gas: bigint; to: Bytes | null; value: bigint; data: Bytes; auths?: Rlp[] };
export function signLegacy(secret: Bytes, t: Legacy): Bytes {
  const body: Rlp[] = [int(t.chainId), int(t.nonce), int(t.tip), int(t.maxFee), int(t.gas), t.to ?? new Uint8Array(0), int(t.value), t.data, [], ...(t.auths ? [t.auths] : [])];
  const type = Uint8Array.of(t.auths ? 4 : 2);
  return concat(type, encode([...body, ...split(ecdsaSign(secret, keccak(type, encode(body)), ecdsaAddress(secret)))]));
}
