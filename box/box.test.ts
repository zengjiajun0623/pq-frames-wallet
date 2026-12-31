/** Against a running box: BOX=http://127.0.0.1:8787 node --test box/box.test.ts */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Box, BOX_SERVER, pairingCode } from './box.ts';

const server = process.env.BOX ?? BOX_SERVER;
test('messages cross, once, and only with the secret', async () => {
  const a = new Box(undefined, server), b = new Box(a.secret, server);
  assert.equal(await b.get('hello'), null);
  const big = { text: '0x' + '00'.repeat(60_000), n: 1 };
  await a.put('hello', big);
  assert.deepEqual(await b.wait('hello', Date.now() + 5000), big);
  await assert.rejects(b.put('hello', 1), /used already/);
  await b.put('reply', { ok: true });
  assert.deepEqual(await a.get('reply'), { ok: true });
  assert.equal(await new Box(undefined, server).get('hello'), null);
  const noise = Array.from({ length: 200_000 }, () => Math.random().toString(36)[3]).join('');
  const bomb = new Box(undefined, server);
  await bomb.put('bomb', '0'.repeat(20_000_000));
  await assert.rejects(bomb.get('bomb'), /too long/);
  await assert.rejects(a.put('noise', noise), /413/);
  assert.throws(() => new Box('abc', server), /not complete/);
});
test('the server cannot swap or change messages', async () => {
  const stored = new Map<string, Uint8Array>();
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, o: any) => {
    if (o.method === 'PUT') { stored.set(url, new Uint8Array(o.body)); return new Response(null, { status: 204 }); }
    return stored.has(url) ? new Response(stored.get(url) as BodyInit) : new Response(null, { status: 404 });
  }) as any;
  try {
    const a = new Box(undefined, 'http://x');
    await a.put('one', 'first');
    const [url, bytes] = [...stored][0];
    assert.ok(!url.includes(a.secret));
    stored.set(url.replace(/one$/, 'two'), bytes);
    await assert.rejects(a.get('two'), /damaged/);
    bytes[30] ^= 1;
    await assert.rejects(a.get('one'), /damaged/);
  } finally {
    globalThis.fetch = real;
  }
});
test('a message without end is cut off', async () => {
  const real = globalThis.fetch;
  let sent = 0;
  globalThis.fetch = (async () => new Response(new ReadableStream({ pull(c) { sent += 10_000; c.enqueue(new Uint8Array(10_000)); } }))) as any;
  try {
    await assert.rejects(new Box(undefined, 'http://x').get('one'), /too long/);
    assert.ok(sent < 200_000);
  } finally {
    globalThis.fetch = real;
  }
});
test('a pairing code covers the whole key', () => {
  const k = new Uint8Array(40).fill(7);
  const code = pairingCode(k);
  assert.match(code, /^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
  for (const i of [0, 20, 39]) { const o = k.slice(); o[i] ^= 1; assert.notEqual(pairingCode(o), code); }
});
