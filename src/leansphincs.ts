/**
 * leanSPHINCS (160-bit): 40-byte key, 40-byte message, 6772-byte signature. The arithmetic is leanVM's own crate at
 * bindings-v0.25.0, compiled to WebAssembly (see signer/). This file only moves bytes in and out and wipes them.
 */
import { equal, type Bytes } from './bytes.ts';

export const SEED_BYTES = 32;
export const PUBLIC_KEY_BYTES = 40;
export const MESSAGE_BYTES = 40;
export const SIGNATURE_BYTES = 6772;

const PK = SEED_BYTES;
const MSG = PK + PUBLIC_KEY_BYTES;
const SIG = MSG + MESSAGE_BYTES;
const LEN = SIG + SIGNATURE_BYTES;

type Exports = {
  memory: WebAssembly.Memory;
  buffer(): number;
  buffer_len(): number;
  keygen(): void;
  sign(): void;
  verify(): number;
  wipe(): void;
};

export class LeanSphincs {
  #x: Exports;
  private constructor(x: Exports) {
    this.#x = x;
  }

  static async load(wasm: BufferSource): Promise<LeanSphincs> {
    const { instance } = await WebAssembly.instantiate(wasm, {});
    const x = instance.exports as unknown as Exports;
    if (x.buffer_len() !== LEN) throw new Error('leanSPHINCS: this wasm has other parameters');
    return new LeanSphincs(x);
  }

  // The view is made after every call into wasm: its memory may have moved.
  #view = (): Bytes => new Uint8Array(this.#x.memory.buffer, this.#x.buffer(), LEN);

  publicKey(seed: Bytes): Bytes {
    if (seed.length !== SEED_BYTES) throw new Error('leanSPHINCS: a seed has 32 bytes');
    try {
      this.#view().set(seed, 0);
      this.#x.keygen();
      return this.#view().slice(PK, MSG);
    } finally {
      this.#x.wipe();
    }
  }

  /**
   * Signs and then verifies the result. `expected` is the key the caller believes the seed has: a signature is
   * returned only if it is under that key. Counting the request against the key's limit is the caller's duty and
   * must happen before this call.
   */
  sign(seed: Bytes, message: Bytes, expected: Bytes): Bytes {
    if (seed.length !== SEED_BYTES) throw new Error('leanSPHINCS: a seed has 32 bytes');
    if (message.length !== MESSAGE_BYTES) throw new Error('leanSPHINCS: a message has 40 bytes');
    let signature: Bytes;
    try {
      this.#view().set(seed, 0);
      this.#view().set(message, MSG);
      this.#x.sign();
      if (!equal(this.#view().slice(PK, MSG), expected)) throw new Error('leanSPHINCS: the seed has another key');
      signature = this.#view().slice(SIG, LEN);
    } finally {
      this.#x.wipe();
    }
    if (!this.verify(expected, message, signature)) throw new Error('leanSPHINCS: the signature does not verify');
    return signature;
  }

  verify(publicKey: Bytes, message: Bytes, signature: Bytes): boolean {
    if (publicKey.length !== PUBLIC_KEY_BYTES || message.length !== MESSAGE_BYTES || signature.length !== SIGNATURE_BYTES)
      return false;
    try {
      this.#view().set(publicKey, PK);
      this.#view().set(message, MSG);
      this.#view().set(signature, SIG);
      return this.#x.verify() === 1;
    } finally {
      this.#x.wipe();
    }
  }
}
