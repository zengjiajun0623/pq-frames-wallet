/** Byte helpers. Everything inside the library is a Uint8Array; hex appears only at the edges. */
import { keccak_256 } from '@noble/hashes/sha3.js';

export type Bytes = Uint8Array;

export const concat = (...parts: Bytes[]): Bytes => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

export const toHex = (b: Bytes): string => '0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** Strict: a 0x prefix, an even number of hex digits, nothing else. */
export function fromHex(h: string, length?: number): Bytes {
  if (typeof h !== 'string' || !/^0x([0-9a-fA-F]{2})*$/.test(h)) throw new Error('not a hex byte string');
  const out = new Uint8Array((h.length - 2) / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(2 + 2 * i, 4 + 2 * i), 16);
  if (length !== undefined && out.length !== length) throw new Error(`expected ${length} bytes, got ${out.length}`);
  return out;
}

/** Big-endian on exactly `length` bytes. Throws if it does not fit. */
export function uintBytes(n: bigint | number, length: number): Bytes {
  let v = BigInt(n);
  if (v < 0n || v >= 1n << BigInt(8 * length)) throw new Error(`${v} does not fit ${length} bytes`);
  const out = new Uint8Array(length);
  for (let i = length - 1; i >= 0; i--, v >>= 8n) out[i] = Number(v & 255n);
  return out;
}

export const toBig = (b: Bytes): bigint => (b.length ? BigInt(toHex(b)) : 0n);
export const equal = (a: Bytes, b: Bytes): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
export const isZero = (b: Bytes): boolean => b.every((x) => x === 0);
export const leftPad32 = (b: Bytes): Bytes => concat(new Uint8Array(32 - b.length), b);
export const keccak = (...parts: Bytes[]): Bytes => keccak_256(concat(...parts));

/** EIP-55 checksummed address. */
export function checksum(address: Bytes): string {
  if (address.length !== 20) throw new Error('an address has 20 bytes');
  const hex = toHex(address).slice(2);
  const hash = toHex(keccak(new TextEncoder().encode(hex))).slice(2);
  return '0x' + [...hex].map((c, i) => (parseInt(hash[i], 16) >= 8 ? c.toUpperCase() : c)).join('');
}

/** Parses an address. A mixed-case address must have a correct EIP-55 checksum. */
export function parseAddress(text: string): Bytes {
  const t = text.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(t)) throw new Error('this is not an address: it must start with 0x, with 40 letters and digits after it');
  const address = fromHex(t);
  const digits = t.slice(2);
  if (digits !== digits.toLowerCase() && digits !== digits.toUpperCase() && checksum(address) !== t)
    throw new Error('there is a typing mistake in this address (its checksum is wrong). Copy it again');
  return address;
}

/** A decimal amount as whole base units. No signs, no exponents, no rounding. */
export function parseUnits(text: string, decimals = 18): bigint {
  const m = /^(\d{1,60})(?:\.(\d+))?$/.exec(text.trim());
  if (!m) throw new Error('not an amount: write it like 0.25');
  if ((m[2] ?? '').length > decimals) throw new Error(`too many digits after the point: at most ${decimals}`);
  return BigInt(m[1] + (m[2] ?? '').padEnd(decimals, '0'));
}
export function formatUnits(n: bigint, decimals = 18): string {
  const s = n.toString().padStart(decimals + 1, '0');
  const frac = s.slice(s.length - decimals).replace(/0+$/, '');
  return s.slice(0, s.length - decimals) + (decimals && frac ? '.' + frac : '');
}
