/** The welcome service: POST {"publicKey":"0x…"}, with "pocket":true for an agent's small account, creates the account born from that key, with a little test ETH. It logs nothing. */
import { DurableObject } from 'cloudflare:workers';
import { fromHex, isZero, toHex } from '../src/bytes.ts';
import { PUBLIC_KEY_BYTES } from '../src/leansphincs.ts';
import { NETWORKS } from '../src/network.ts';
import { BUSY, GIFT, HurriedRpc, PUBLIC, TESTS, Till, TOO_MANY, type Answer } from './till.ts';

type Size = keyof typeof GIFT;
type Env = {
  /** TEST_KEY pays for our own testers, who come from TEST_PLACES (comma-separated), so that they never use up the public money or limits. */
  FUNDER_KEY: string; TEST_KEY?: string; TEST_PLACES?: string; NETWORK: string; RPC_URL: string;
  LIMIT: { limit(o: { key: string }): Promise<{ success: boolean }> };
  TILL: { idFromName(name: string): unknown; get(id: unknown): { welcome(key: string, place: string, size: Size, tests: boolean): Promise<Answer> } };
};
const CORS = {
  'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type',
  'access-control-max-age': '86400', 'cache-control': 'no-store', 'content-type': 'application/json',
};
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: CORS });
/** One address, or for IPv6 the /64 network, since that is what one user has. */
const place = (ip: string) => {
  if (!ip.includes(':')) return ip;
  const [head, tail] = ip.split('::').map((x) => x.split(':').filter(Boolean));
  return [...head, ...Array(tail ? 8 - head.length - tail.length : 0).fill('0'), ...(tail ?? [])].slice(0, 4).map((x) => parseInt(x, 16)).join(':');
};

/** One line for everybody, and a second one for the testers, each with its own key, money and counts. */
export class Counter extends DurableObject<Env> {
  #till: Till | undefined;
  #open(tests: boolean): Till {
    const { FUNDER_KEY, TEST_KEY, RPC_URL, NETWORK } = this.env;
    return (this.#till ??= new Till(this.ctx.storage, new HurriedRpc(RPC_URL), NETWORKS[NETWORK], fromHex((tests ? TEST_KEY! : FUNDER_KEY).trim(), 32), tests ? TESTS : PUBLIC, async () => {
      await this.ctx.storage.put('tests', tests);
      await this.ctx.storage.setAlarm(Date.now() + 25_000);
    }));
  }
  async welcome(key: string, from: string, size: Size, tests: boolean): Promise<Answer> {
    return this.#open(tests).welcome(fromHex(key), from, size);
  }
  async alarm() {
    const left = await this.#open(!!(await this.ctx.storage.get('tests'))).settle().catch(() => [0]);
    if (left.length) await this.ctx.storage.setAlarm(Date.now() + 12_000);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (new URL(request.url).pathname !== '/' || request.method !== 'POST') return reply(404, { error: 'There is nothing here. This service only answers the wallet.' });
    const from = place(request.headers.get('cf-connecting-ip') ?? 'none');
    if (!(await env.LIMIT.limit({ key: from })).success) return reply(429, { error: TOO_MANY });
    let key: Uint8Array;
    let size: Size;
    try {
      if (Number(request.headers.get('content-length') ?? 1000) > 500) throw 0;
      const asked = JSON.parse(await request.text());
      key = fromHex(asked.publicKey, PUBLIC_KEY_BYTES);
      size = asked.pocket === true ? 'pocket' : 'main';
      if (isZero(key)) throw 0;
    } catch {
      return reply(400, { error: 'This is not a public key of this wallet.' });
    }
    const tests = !!env.TEST_KEY && (env.TEST_PLACES ?? '').split(',').includes(from);
    try {
      const { status, body } = await env.TILL.get(env.TILL.idFromName(tests ? 'tests' : 'one')).welcome(toHex(key), from, size, tests);
      return reply(status, body);
    } catch {
      return reply(503, { error: BUSY });
    }
  },
};
