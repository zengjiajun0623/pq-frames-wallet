/**
 * The relay. hegota-devnet-1's public RPC lets browsers read its answers only on ethpandaops.io pages, so the wallet
 * needs something in between. This passes on the calls the wallet makes, to that one RPC, and adds the header. It keeps
 * nothing and logs nothing, and it never sees a key. Whoever runs it can see addresses and IPs, and could lie, as any RPC could.
 */
const UPSTREAM = 'https://rpc.hegota-devnet-1.ethpandaops.io';
const METHODS = new Set([
  'eth_chainId', 'eth_blockNumber', 'eth_getBalance', 'eth_getTransactionCount', 'eth_getCode', 'eth_getStorageAt',
  'eth_getBlockByNumber', 'eth_call', 'eth_getTransactionReceipt', 'eth_sendRawTransaction',
]);
const MAX_BODY = 60_000; // two leanSPHINCS signatures are about 28,000 hex digits
const CORS = {
  'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type',
  'access-control-max-age': '86400', 'cache-control': 'no-store', 'content-type': 'application/json',
};
/** One address, or for IPv6 the /64 network, since that is what one user has. */
const place = (ip) => {
  if (!ip.includes(':')) return ip;
  const [head, tail] = ip.split('::').map((x) => x.split(':').filter(Boolean));
  return [...head, ...Array(tail ? 8 - head.length - tail.length : 0).fill('0'), ...(tail ?? [])].slice(0, 4).join(':');
};
const fail = (status, message) => new Response(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message } }), { status, headers: CORS });

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== '/rpc') return env.ASSETS.fetch(request);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (request.method !== 'POST') return fail(405, 'relay: POST only');
    const { success } = await env.LIMIT.limit({ key: place(request.headers.get('cf-connecting-ip') ?? 'none') });
    if (!success) return fail(429, 'relay: too many requests, wait a minute');
    if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY) return fail(413, 'relay: too large');
    const text = await request.text();
    if (text.length > MAX_BODY) return fail(413, 'relay: too large');
    let call;
    try {
      call = JSON.parse(text);
    } catch {
      return fail(400, 'relay: not JSON');
    }
    // One call at a time, rebuilt from its parts: nothing else of the request reaches the upstream.
    if (!call || !METHODS.has(call.method) || !Array.isArray(call.params)) return fail(403, 'relay: method not allowed');
    const params = call.method === 'eth_call' ? [{ to: call.params[0]?.to, data: call.params[0]?.data }, call.params[1]]
      : call.method === 'eth_getBlockByNumber' ? [call.params[0], false] : call.params.slice(0, 3);
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: call.method, params });
    if (body.length > MAX_BODY) return fail(413, 'relay: too large');
    try {
      const answer = await fetch(UPSTREAM, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(15_000) });
      return new Response(answer.body, { status: answer.ok ? 200 : 502, headers: CORS });
    } catch {
      return fail(502, 'relay: the devnet RPC did not answer');
    }
  },
};
