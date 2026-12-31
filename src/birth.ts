/**
 * An account born with a post-quantum key: no old key ever controls it. Its address follows from the key alone, so the
 * words are enough to find it, and it can be paid before it exists. Anyone may create it on the chain: the address
 * commits to the key, and nothing in the creation code depends on who runs it.
 */
import { concat, isZero, keccak, uintBytes, type Bytes } from './bytes.ts';
import { PUBLIC_KEY_BYTES } from './leansphincs.ts';
import type { Profile } from './network.ts';

/** The CREATE2 factory of EIP-7997. It takes `salt || initcode` and passes the value on to the new account. */
export const FACTORY = Uint8Array.from([0x4e, 0x59, 0xb4, 0x48, 0x47, 0xb3, 0x79, 0x57, 0x85, 0x88, 0x92, 0x0c, 0xa7, 0x8f, 0xbf, 0x26, 0xc0, 0xb4, 0x95, 0x6c]);
const SALT = new Uint8Array(32);

/** Stores `verifier || length || key` in the two words at the key slot, then SETSELFDELEGATE(DEFAULT_ACCOUNT). */
export function birthInitcode(publicKey: Bytes, net: Profile): Bytes {
  if (publicKey.length !== PUBLIC_KEY_BYTES || isZero(publicKey)) throw new Error('bad key');
  const words = concat(net.leansphincsVerifier, Uint8Array.of(PUBLIC_KEY_BYTES), publicKey, new Uint8Array(3));
  const store = (i: number) => concat(Uint8Array.of(0x7f), words.slice(32 * i, 32 * i + 32), Uint8Array.of(0x7f), uintBytes(net.keySlot + BigInt(i), 32), Uint8Array.of(0x55));
  return concat(store(0), store(1), Uint8Array.of(0x61), net.defaultAccount.slice(18), Uint8Array.of(0xa7));
}
export const birthAddress = (publicKey: Bytes, net: Profile): Bytes =>
  keccak(Uint8Array.of(0xff), FACTORY, SALT, keccak(birthInitcode(publicKey, net))).slice(12);
/** What to send to the factory to create the account. */
export const birthData = (publicKey: Bytes, net: Profile): Bytes => concat(SALT, birthInitcode(publicKey, net));
