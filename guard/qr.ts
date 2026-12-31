/** A QR code for one link, drawn with text. Always version 8, error correction L, mask 0: 49 by 49, up to 192 characters. */
const SIZE = 49, DATA = 97, EC = 24;
const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x > 127 ? 0x11d : 0);
}
const mul = (a: number, b: number) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
function correction(data: Uint8Array): Uint8Array {
  let g = Uint8Array.of(1);
  for (let i = 0; i < EC; i++) g = Uint8Array.from({ length: g.length + 1 }, (_, j) => (g[j] ?? 0) ^ mul(g[j - 1] ?? 0, EXP[i]));
  const r = new Uint8Array(DATA + EC);
  r.set(data);
  for (let i = 0; i < DATA; i++) for (let j = 1, f = r[i]; j <= EC; j++) r[i + j] ^= mul(g[j], f);
  return r.slice(DATA);
}

export function modules(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > 192) throw new Error('too long for this QR code');
  const bits = [0, 1, 0, 0, ...[bytes.length, ...bytes].flatMap((b) => [7, 6, 5, 4, 3, 2, 1, 0].map((i) => (b >> i) & 1)), 0, 0, 0, 0];
  const data = Uint8Array.from({ length: 2 * DATA }, (_, i) => (8 * i < bits.length ? parseInt(bits.slice(8 * i, 8 * i + 8).join(''), 2) : (i - bits.length / 8) % 2 ? 0x11 : 0xec));
  const blocks = [data.slice(0, DATA), data.slice(DATA)], ec = blocks.map(correction);
  const words = [...Array.from({ length: DATA }, (_, i) => blocks.map((b) => b[i])), ...Array.from({ length: EC }, (_, i) => ec.map((b) => b[i]))].flat();

  const m: (boolean | undefined)[][] = Array.from({ length: SIZE }, () => Array(SIZE).fill(undefined));
  const square = (row: number, col: number, r: number, dark: (d: number) => boolean) => {
    for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) if (m[row + y] && col + x >= 0 && col + x < SIZE) m[row + y][col + x] = dark(Math.max(Math.abs(x), Math.abs(y)));
  };
  for (const [r, c] of [[3, 3], [3, SIZE - 4], [SIZE - 4, 3]]) square(r, c, 4, (d) => d !== 2 && d !== 4);
  for (const r of [6, 24, 42]) for (const c of [6, 24, 42]) if (m[r][c] === undefined) square(r, c, 2, (d) => d !== 1);
  for (let i = 8; i < SIZE - 8; i++) m[6][i] = m[i][6] = i % 2 === 0;
  for (let i = 0; i < 18; i++) {
    const a = Math.floor(i / 3), b = SIZE - 11 + (i % 3);
    m[a][b] = m[b][a] = ((0x085bc >> i) & 1) === 1; // version 8
  }
  for (let i = 0; i < 15; i++) {
    const bit = ((0x77c4 >> i) & 1) === 1; // level L, mask 0
    m[i < 6 ? i : i < 8 ? i + 1 : SIZE - 15 + i][8] = bit;
    m[8][i < 8 ? SIZE - 1 - i : i < 9 ? 7 : 14 - i] = bit;
  }
  m[SIZE - 8][8] = true;
  let n = 0;
  for (let right = SIZE - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right--;
    for (let k = 0; k < SIZE; k++) for (const col of [right, right - 1]) {
      const row = up ? SIZE - 1 - k : k;
      if (m[row][col] !== undefined) continue;
      m[row][col] = (((words[n >> 3] ?? 0) >> (7 - (n & 7))) & 1) === 1 !== ((row + col) % 2 === 0);
      n++;
    }
  }
  return m as boolean[][];
}

/** Two rows per line, light on dark, as terminals and chats show it. */
export function qr(text: string): string {
  const m = modules(text), light = (r: number, c: number) => !m[r]?.[c];
  const lines: string[] = [];
  for (let r = -2; r < SIZE + 2; r += 2) lines.push(Array.from({ length: SIZE + 4 }, (_, i) => ' ▀▄█'[(light(r, i - 2) ? 1 : 0) + (light(r + 1, i - 2) ? 2 : 0)]).join(''));
  return lines.join('\n');
}
