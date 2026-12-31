/**
 * What differs between networks. Both run EIP-8141 at commit 19ca3abf.
 */
import { fromHex, type Bytes } from './bytes.ts';

/** Where everything is served. The one place to change it: pages, signer and guides take it from here, the budget check compares README. */
export const SITE = 'https://pqacc.org';
/** Our own relay. The devnet's public RPC answers browsers only on its own domains, so a page has to go through one. */
export const RELAY = `${SITE}/rpc`;

export type Profile = {
  id: string;
  name: string;
  chainId: bigint;
  rpc: string;
  explorer: string | null;
  faucet: string | null;
  intrinsicGas: bigint;
  perFrameGas: bigint;
  proofFloorPerByte: bigint;
  secp256k1Verifier: Bytes;
  leansphincsVerifier: Bytes;
  defaultAccount: Bytes;
  keySlot: bigint;
  expiryVerifier: Bytes;
};

const devnet1Rules = {
  intrinsicGas: 12_000n,
  perFrameGas: 475n,
  proofFloorPerByte: 48n,
  secp256k1Verifier: fromHex('0x00000000000000000000000000000000000081a1'),
  leansphincsVerifier: fromHex('0x00000000000000000000000000000000000081a3'),
  defaultAccount: fromHex('0x0000000000000000000000000000000000008141'),
  keySlot: 0x4cf110af0614b7abfdf5bfd60516d2af6541bc1d8bea938b4179b8d8c495c500n,
  expiryVerifier: fromHex('0x81413f0cF12e9b6a49B1D0439E081c577D57FfFf'),
} as const;

export const NETWORKS: Record<string, Profile> = {
  'hegota-devnet-1': {
    id: 'hegota-devnet-1',
    name: 'hegota-devnet-1',
    chainId: 0x29e15438n,
    rpc: RELAY,
    explorer: 'https://dora.hegota-devnet-1.ethpandaops.io',
    faucet: 'https://faucet.hegota-devnet-1.ethpandaops.io',
    ...devnet1Rules,
  },
  local: {
    id: 'local',
    name: 'local chain',
    chainId: 8141001n,
    rpc: 'http://127.0.0.1:18545',
    explorer: null,
    faucet: null,
    ...devnet1Rules,
  },
};
