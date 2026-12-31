/**
 * A place where a phone and an agent leave messages for each other, because a half-signed transaction is too long for
 * most chats. Whoever has the link can read and write the box; the server has only the id and encrypted bytes. It can
 * delay or drop a message, never read or change one. Each slot is written once. All of it is gone after ten minutes.
 */
import { concat, toHex, type Bytes } from '../src/bytes.ts';
import { sha256 } from '@noble/hashes/sha2.js';
import { Pace } from '../src/rpc.ts';

export const BOX_SERVER = 'https://pq-frames-box.bitllm.workers.dev';
const MAX_TEXT = 400_000;
const utf8 = new TextEncoder();
const part = (name: string, secret: Bytes) => sha256(concat(utf8.encode(`pq-frames box ${name}`), secret));
const pipe = (b: Bytes, s: CompressionStream | DecompressionStream) => new Blob([b as BlobPart]).stream().pipeThrough(s as ReadableWritablePair<Uint8Array, Uint8Array>);

/** Reads a stream, but never more than `limit` bytes of it. */
async function readAll(stream: ReadableStream<Uint8Array>, limit: number): Promise<Bytes> {
  const reader = stream.getReader();
  let all: Bytes = new Uint8Array(0);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return all;
    if ((all = concat(all, value)).length > limit) {
      void reader.cancel().catch(() => {});
      throw new Error('a message in the drop box is too long');
    }
  }
}

export class Box {
  /** 32 hex digits. Belongs behind the # of a link, which browsers do not send to servers. */
  secret: string;
  #url: string;
  #key: Promise<CryptoKey>;
  pace = new Pace();

  constructor(secret = toHex(crypto.getRandomValues(new Uint8Array(16))).slice(2), server = BOX_SERVER) {
    if (!/^[0-9a-f]{32}$/.test(secret)) throw new Error('this link is not complete');
    const raw = Uint8Array.from(secret.match(/../g)!, (x) => parseInt(x, 16));
    this.secret = secret;
    this.#url = `${server}/${toHex(part('id', raw)).slice(2, 34)}`;
    this.#key = crypto.subtle.importKey('raw', part('key', raw) as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt']);
  }

  /** The slot name is authenticated, so the server cannot pass one message off as another. */
  #params = (iv: Bytes, slot: string) => ({ name: 'AES-GCM', iv: iv as BufferSource, additionalData: utf8.encode(slot) });

  async put(slot: string, message: unknown): Promise<void> {
    const packed = new Uint8Array(await new Response(pipe(utf8.encode(JSON.stringify(message)), new CompressionStream('gzip'))).arrayBuffer());
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = new Uint8Array(await crypto.subtle.encrypt(this.#params(iv, slot), await this.#key, packed));
    const r = await fetch(`${this.#url}/${slot}`, { method: 'PUT', body: concat(iv, sealed) as BodyInit, signal: AbortSignal.timeout(20_000) });
    if (r.status === 409) throw new Error('this link has been used already');
    if (!r.ok) throw new Error(`the drop box did not take the message (HTTP ${r.status})`);
  }

  /** The message in a slot, or null if there is none yet. What it says is still untrusted: anybody with the link can write. */
  async get(slot: string): Promise<unknown> {
    const r = await fetch(`${this.#url}/${slot}`, { signal: AbortSignal.timeout(20_000) }).catch((e) => { this.pace.note(false); throw e; });
    this.pace.note(r.status !== 429);
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`the drop box did not answer (HTTP ${r.status})`);
    const b = await readAll(r.body!, 64_000);
    const packed = await crypto.subtle.decrypt(this.#params(b.slice(0, 12), slot), await this.#key, b.slice(12) as BufferSource)
      .catch(() => { throw new Error('a message in the drop box was damaged'); });
    return JSON.parse(new TextDecoder().decode(await readAll(pipe(new Uint8Array(packed), new DecompressionStream('gzip')), MAX_TEXT)));
  }

  /** Waits for a slot to be filled. */
  async wait(slot: string, until: number, every = 2000): Promise<unknown> {
    for (;;) {
      const m = await this.get(slot).catch((e: Error) => { if (/damaged|too long|JSON/.test(e.message)) throw e; return null; });
      if (m !== null) return m;
      if (Date.now() > until) throw new Error('no answer came in time: start again with a new link');
      await this.pace.wait(every);
    }
  }
}

/** Twelve characters (60 bits) that stand for a public key. The owner compares them on both devices. */
export const pairingCode = (publicKey: Bytes) => code('pairing', publicKey);
/** The same for a wallet: the owner reads it to the agent, so that the agent knows whose wallet it has joined. */
export const walletCode = (address: Bytes) => code('wallet', address);
function code(what: string, data: Bytes): string {
  const bits = Array.from(sha256(concat(utf8.encode(`pq-frames ${what}`), data)), (b) => b.toString(2).padStart(8, '0')).join('');
  const text = Array.from({ length: 12 }, (_, i) => 'abcdefghijkmnpqrstuvwxyz23456789'[parseInt(bits.slice(5 * i, 5 * i + 5), 2)]).join('');
  return text.replace(/(....)(?=.)/g, '$1-');
}
