/** The drop box server: box/<id>/<slot> holds up to 64 kB, is written once, and is deleted ten minutes after the first write. */
import { DurableObject } from 'cloudflare:workers';

const MAX = 64_000;
const SLOTS = 8;
const LIFE = 600_000;
const HEADERS = {
  'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, PUT', 'access-control-max-age': '86400',
  'cache-control': 'no-store', 'content-type': 'application/octet-stream', 'x-content-type-options': 'nosniff',
};
/** One address, or for IPv6 the /64 network, since that is what one user has. */
const place = (ip) => {
  if (!ip.includes(':')) return ip;
  const [head, tail] = ip.split('::').map((x) => x.split(':').filter(Boolean));
  return [...head, ...Array(tail ? 8 - head.length - tail.length : 0).fill('0'), ...(tail ?? [])].slice(0, 4).join(':');
};
const reply = (status, body = null) => new Response(body, { status, headers: HEADERS });

export class Mailbox extends DurableObject {
  async put(slot, bytes) {
    const slots = await this.ctx.storage.list();
    if (slots.has(slot)) return 409;
    if (slots.size >= SLOTS) return 413;
    if (!slots.size) await this.ctx.storage.setAlarm(Date.now() + LIFE);
    await this.ctx.storage.put(slot, bytes);
    return 204;
  }
  async get(slot) {
    return (await this.ctx.storage.get(slot)) ?? null;
  }
  async alarm() {
    await this.ctx.storage.deleteAll();
  }
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return reply(204);
    const at = /^\/([0-9a-f]{32})\/([a-z]{1,16})$/.exec(new URL(request.url).pathname);
    if (!at) return reply(404);
    const key = place(request.headers.get('cf-connecting-ip') ?? 'none');
    const { success } = await (request.method === 'PUT' ? env.WRITES : env.READS).limit({ key });
    if (!success) return reply(429);
    const box = env.BOX.get(env.BOX.idFromName(at[1]));
    if (request.method === 'GET') {
      const bytes = await box.get(at[2]);
      return bytes ? reply(200, bytes) : reply(404);
    }
    if (request.method !== 'PUT') return reply(405);
    if (Number(request.headers.get('content-length') ?? MAX + 1) > MAX) return reply(413);
    const bytes = await request.arrayBuffer();
    return reply(bytes.byteLength > MAX || !bytes.byteLength ? 413 : await box.put(at[2], bytes));
  },
};
