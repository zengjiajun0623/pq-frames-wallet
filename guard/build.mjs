/** Builds dist/pq-guard.mjs: the agent's signer and command line in one file. Same sources, same bytes. */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';

/** Where the page, llms.txt and the signer are served. */
const origin = (process.env.ORIGIN ?? /SITE = '([^']+)'/.exec(readFileSync('src/network.ts', 'utf8'))[1]).replace(/\/$/, '');

const { outputFiles } = await build({
  entryPoints: ['guard/cli.ts'], bundle: true, write: false, format: 'esm', platform: 'node', target: 'node22', charset: 'ascii', legalComments: 'none', tsconfigRaw: {},
  define: { ORIGIN: JSON.stringify(origin), WELCOME_AT: JSON.stringify(process.env.WELCOME ?? 'https://pq-frames-welcome.bitllm.workers.dev'), WASM: JSON.stringify(readFileSync('src/leansphincs.wasm').toString('base64')) },
});
// The bundler names the folder each library came from. That differs between machines, and the hash must not.
const text = outputFiles[0].text.replace(/^\/\/ \S*node_modules\/\S*\n/gm, ''), sha = createHash('sha256').update(text).digest('hex');
mkdirSync('dist', { recursive: true });
writeFileSync('dist/pq-guard.mjs', text);
writeFileSync('dist/pq-guard.mjs.sha256', `${sha}  pq-guard.mjs\n`);
const llms = readFileSync('guard/llms.txt', 'utf8').replaceAll('{ORIGIN}', origin).replaceAll('{SHA256}', sha);
writeFileSync('dist/llms.txt', llms);
writeFileSync('dist/AGENTS.md', readFileSync('guard/AGENTS.md'));
console.log(`dist/pq-guard.mjs ${text.length} characters, sha256 ${sha}`);
