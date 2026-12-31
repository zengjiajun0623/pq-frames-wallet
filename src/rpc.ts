/** The few JSON-RPC calls the wallet needs. A node's answer is data: nothing it says is ever signed unchecked. */
import { fromHex, toBig, toHex, uintBytes, type Bytes } from './bytes.ts';

export class RpcError extends Error {
  code: number | undefined;
  constructor(message: string, code?: number) {
    super(message);
    this.code = code;
  }
}

export type Log = { address: Bytes; topics: Bytes[]; data: Bytes };

export type Receipt = {
  hash: string;
  block: number;
  payer: string | null;
  gasUsed: bigint;
  /** Per frame: 0 failed, 1 succeeded, 2 skipped. Empty for other transaction types. */
  frames: { status: number; execution: bigint; state: bigint }[];
  ok: boolean;
  logs: Log[];
};

/** How long a loop waits before it asks again: after every failure longer, up to a minute. A server that is asked too much is never asked faster. */
export class Pace {
  extra = 0;
  note = (answered: boolean) => void (this.extra = answered ? 0 : Math.min(Math.max(this.extra * 2, 4000), 60_000));
  wait = (ms: number) => new Promise((r) => setTimeout(r, Math.max(ms, this.extra)));
}

export class Rpc {
  url: string;
  #id = 0;
  /** The highest block this client has seen. A public RPC spreads calls over nodes that lag each other. */
  seen = 0;
  pace = new Pace();
  constructor(url: string) {
    this.url = url;
  }

  async call<T = any>(method: string, params: unknown[] = [], tries = 3): Promise<T> {
    let response: Response;
    try {
      response = await fetch(this.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++this.#id, method, params }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      this.pace.note(false); // also what a browser sees when the relay's server has used up its day
      throw new RpcError(`the network did not answer (${method}): ${(e as Error).message}`);
    }
    this.pace.note(response.status !== 429);
    if (response.status === 429 && tries > 0) { // too many requests: this one went no further, not even one that sends
      await this.pace.wait(0);
      return this.call(method, params, tries - 1);
    }
    const body = await response.json().catch(() => null);
    if (body?.error) throw new RpcError(`the node answered: "${String(body.error.message).replace(/[^ -~]/g, '').slice(0, 150)}"`, body.error.code);
    if (!body || !('result' in body)) throw new RpcError(`the network gave no usable answer (HTTP ${response.status})`);
    return body.result as T;
  }

  chainId = async () => BigInt(await this.call('eth_chainId'));

  /** The current height, never lower than what was seen before. */
  height = async () => this.#saw(await this.call('eth_blockNumber'));
  #saw(block: unknown): number {
    if (!Number.isSafeInteger(Number(block ?? NaN))) throw new RpcError('the network gave no usable block number');
    return (this.seen = Math.max(this.seen, Number(block)));
  }

  /** A state read at one height. A node that does not have that block yet answers with an error: ask again. */
  async #at(method: string, params: unknown[], block: number): Promise<string> {
    for (let i = 0; ; i++) {
      try {
        const v = await this.call(method, [...params, '0x' + block.toString(16)]);
        if (typeof v === 'string') return v;
        throw new RpcError(`${method}: no value`);
      } catch (e) {
        if (i >= 12 || this.pace.extra > 4000) throw e;
        await this.pace.wait(700);
      }
    }
  }
  /** The latest block's time in seconds, and its base fee. */
  async head(): Promise<{ time: number; baseFee: bigint }> {
    const b = await this.call('eth_getBlockByNumber', ['latest', false]);
    this.#saw(b.number);
    return { time: Number(b.timestamp), baseFee: BigInt(b.baseFeePerGas) };
  }

  /** The result of a read-only call to a contract. */
  view = async (to: Bytes, data: Bytes, block: number) => fromHex(await this.#at('eth_call', [{ to: toHex(to), data: toHex(data) }], block));
  balance = async (a: Bytes, block: number) => BigInt(await this.#at('eth_getBalance', [toHex(a)], block));
  nonce = async (a: Bytes, block: number) => BigInt(await this.#at('eth_getTransactionCount', [toHex(a)], block));
  code = async (a: Bytes, block: number) => fromHex(await this.#at('eth_getCode', [toHex(a)], block));
  storage = async (a: Bytes, slot: bigint, block: number) =>
    uintBytes(toBig(fromHex(await this.#at('eth_getStorageAt', [toHex(a), toHex(uintBytes(slot, 32))], block))), 32);
  send = (raw: Bytes) => this.call<string>('eth_sendRawTransaction', [toHex(raw)]);

  async receipt(hash: string): Promise<Receipt | null> {
    const r = await this.call('eth_getTransactionReceipt', [hash]);
    if (!r) return null;
    if (String(r.transactionHash).toLowerCase() !== hash) throw new RpcError('the node answered with the receipt of another transaction');
    const frames = (r.frameReceipts ?? []).map((f: any) => ({
      status: Number(f.status), execution: BigInt(f.executionGasUsed), state: BigInt(f.stateGasUsed),
    }));
    return {
      hash,
      block: this.#saw(r.blockNumber) && Number(r.blockNumber),
      payer: r.payer ?? null,
      gasUsed: BigInt(r.gasUsed),
      frames,
      ok: frames.length ? frames.every((f: { status: number }) => f.status === 1) : Number(r.status) === 1,
      logs: (r.logs ?? []).map((l: any) => ({ address: fromHex(l.address), topics: l.topics.map((t: string) => fromHex(t)), data: fromHex(l.data) })),
    };
  }
}
