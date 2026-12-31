/**
 * For trying the agent's set-up before the real site is there: serves dist/ and stands in for the welcome service.
 *   NETWORK=hegota-devnet-1 FUNDER_KEY_FILE=... PORT=8765 node guard/test/site.ts
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { checksum, fromHex } from '../../src/bytes.ts';
import { birthAddress, birthData, FACTORY } from '../../src/birth.ts';
import { funder, net, sendLegacy } from '../../scripts/lib/setup.ts';

const HOME = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>pq-frames</title>
<link rel="alternate" type="text/plain" href="/llms.txt" title="Instructions for AI agents"></head>
<body><h1>Your wallet</h1><p>An Ethereum wallet built to survive quantum computers. Test network, test money only.</p>
<p>AI agents: read <a href="/llms.txt">/llms.txt</a> and follow it.</p><script src="/app.js"></script></body></html>`;
const made = new Map<string, string>();
createServer(async (req, res) => {
  console.log(new Date().toISOString().slice(11, 19), req.method, req.url, (req.headers['user-agent'] ?? '').slice(0, 60));
  const end = (code: number, type: string, body: string | Buffer) => { res.writeHead(code, { 'content-type': type }); res.end(body); };
  try {
    if (req.method === 'POST' && req.url === '/welcome') {
      let t = '';
      for await (const p of req) t += p;
      const { publicKey } = JSON.parse(t), key = fromHex(publicKey, 40);
      if (!made.has(publicKey)) made.set(publicKey, await sendLegacy(funder, FACTORY, 10n ** 16n, { data: birthData(key, net), gas: 1_200_000n }));
      return end(200, 'application/json', JSON.stringify({ address: checksum(birthAddress(key, net)), hash: made.get(publicKey) }));
    }
    if (req.url === '/') return end(200, 'text/html', HOME);
    if (['/llms.txt', '/AGENTS.md', '/pq-guard.mjs', '/pq-guard.mjs.sha256'].includes(req.url!)) return end(200, 'text/plain; charset=utf-8', readFileSync(new URL(`../../dist${req.url}`, import.meta.url)));
    end(404, 'text/plain', 'not here');
  } catch (e) {
    end(500, 'application/json', JSON.stringify({ error: (e as Error).message }));
  }
}).listen(Number(process.env.PORT ?? 8765), '127.0.0.1');
