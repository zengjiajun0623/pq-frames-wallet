/** What the guard needs from the three-key account in vault/. The guard never looks inside such a transaction itself. */
import type { Bytes } from '../src/bytes.ts';
import type { Terms } from '../src/account.ts';
import type { FrameTx } from '../src/frametx.ts';
import type { Profile } from '../src/network.ts';
import type { Rpc } from '../src/rpc.ts';

export type VaultAction =
  | { do: 'send-eth'; to: Bytes; amount: bigint }
  | { do: 'send-token'; token: Bytes; to: Bytes; amount: bigint }
  | { do: 'replace-key'; slot: 0 | 1 | 2; newKey: Bytes };
export type VaultState = { balance: bigint; nonce: bigint; keys: Bytes[] };
export type Vault = {
  describe(tx: FrameTx, net: Profile, now: number): { action: VaultAction; terms: Terms; signers: Bytes[] };
  describeJoin(tx: FrameTx, net: Profile, now: number): { keys: { current: Bytes; phone: Bytes; agent: Bytes }; terms: Terms };
  read(rpc: Rpc, net: Profile, address: Bytes): Promise<VaultState>;
  /** Throws unless both signers are keys of this vault and the nonce is the next one. */
  check(tx: FrameTx, net: Profile, state: VaultState, now: number): void;
};
