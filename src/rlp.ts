/** Recursive Length Prefix, strict in both directions: the decoder accepts only the one canonical encoding. */
import { concat, uintBytes, type Bytes } from './bytes.ts';

export type Rlp = Bytes | Rlp[];

const minimal = (n: number): Bytes => {
  let len = 0;
  for (let v = n; v > 0; v = Math.floor(v / 256)) len++;
  return uintBytes(n, len);
};

function prefix(length: number, offset: number): Bytes {
  if (length <= 55) return Uint8Array.of(offset + length);
  const len = minimal(length);
  return concat(Uint8Array.of(offset + 55 + len.length), len);
}

export function encode(item: Rlp): Bytes {
  if (item instanceof Uint8Array) {
    if (item.length === 1 && item[0] < 0x80) return item;
    return concat(prefix(item.length, 0x80), item);
  }
  const body = concat(...item.map(encode));
  return concat(prefix(body.length, 0xc0), body);
}

/** An integer: minimal big-endian bytes, zero is the empty string. */
export function int(n: bigint | number): Bytes {
  const v = BigInt(n);
  if (v < 0n) throw new Error('negative integer');
  let len = 0;
  for (let x = v; x > 0n; x >>= 8n) len++;
  return uintBytes(v, len);
}

export function decode(data: Bytes): Rlp {
  const [item, end] = read(data, 0, data.length, 0);
  if (end !== data.length) throw new Error('RLP: trailing bytes');
  return item;
}

function read(d: Bytes, at: number, limit: number, depth: number): [Rlp, number] {
  if (depth > 16) throw new Error('RLP: nested too deep');
  if (at >= limit) throw new Error('RLP: unexpected end');
  const b = d[at];
  if (b < 0x80) return [d.slice(at, at + 1), at + 1];
  const list = b >= 0xc0;
  const short = b - (list ? 0xc0 : 0x80);
  let start = at + 1;
  let length = short;
  if (short > 55) {
    const n = short - 55;
    if (start + n > limit) throw new Error('RLP: unexpected end');
    if (d[start] === 0) throw new Error('RLP: length has a leading zero');
    length = 0;
    for (let i = 0; i < n; i++) length = length * 256 + d[start + i];
    if (length <= 55 || !Number.isSafeInteger(length)) throw new Error('RLP: length is not canonical');
    start += n;
  }
  const end = start + length;
  if (end > limit) throw new Error('RLP: unexpected end');
  if (!list) {
    if (length === 1 && short === 1 && d[start] < 0x80) throw new Error('RLP: single byte is not canonical');
    return [d.slice(start, end), end];
  }
  const items: Rlp[] = [];
  for (let p = start; p < end; ) {
    const [item, next] = read(d, p, end, depth + 1);
    items.push(item);
    p = next;
  }
  return [items, end];
}
