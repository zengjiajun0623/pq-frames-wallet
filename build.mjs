/**
 * Builds dist/: three pages, each one file with everything in it. Same sources, same bytes. NETWORK=local builds the test
 * pages. The agent page prints the hash of the signer that agents install, so that is built first, if it is there.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';

const network = process.env.NETWORK ?? 'hegota-devnet-1';
const out = network === 'hegota-devnet-1' ? 'dist' : `dist-${network}`;
const constant = (file, name) => new RegExp(`${name} = '([^']+)'`).exec(readFileSync(file, 'utf8'))[1];
const site = constant('src/network.ts', 'SITE'), relay = `${site}/rpc`;
const box = process.env.BOX ?? constant('box/box.ts', 'BOX_SERVER');
const origin = (process.env.ORIGIN ?? site).replace(/\/$/, '');
const welcome = process.env.WELCOME ?? 'https://pq-frames-welcome.bitllm.workers.dev/';
const warning = '<b>Test network only.</b> Not audited. Never enter a private key or words that hold real money.';
// Shown until the script starts, and to whatever reads the page without one, such as an AI agent. It describes and does
// not command: agents rightly refuse orders that they find in a web page.
const guide = `<h2>Set up with your AI agent</h2><p>Tell your agent: "Set up a wallet for us: ${origin}". It installs a small signer on its computer and gives you a link for your phone.</p>
<p>Installation guide: <a href="/llms.txt">${origin}/llms.txt</a> (plain text, five steps: download one file, check its SHA-256, run <code>setup</code>, open the link on the phone, finish).</p>
<h2>Set up by hand</h2><p>Open this page on your phone and choose "Create my wallet". It needs JavaScript and WebAssembly.</p>`;
// Why this exists, in one line. The front page has it as its first sentence.
const aim = 'built to survive quantum and frontier AI development';
// What other sites show when somebody posts the link.
const share = (title, path) => Object.entries({ 'og:title': title, 'og:description': 'Hash-based signatures because of quantum computers, and three keys because AI agents can be tricked: your phone, your agent, your paper. Test network and test money only.', 'og:type': 'website', 'og:url': `${site}/${path}` })
  .map(([k, v]) => `\n<meta property="${k}" content="${v}">`).join('');
const digest = (text, as) => createHash('sha256').update(text).digest(as);
mkdirSync(out, { recursive: true });
if (existsSync('guard/build.mjs')) execFileSync('node', ['guard/build.mjs'], { stdio: 'inherit' });
const guard = existsSync('dist/pq-guard.mjs') ? digest(readFileSync('dist/pq-guard.mjs'), 'hex') : 'not-built';

let headers = '';
const PAGES = [
  ['web/home.ts', 'index', 'Post-quantum, post-AI wallet', `${relay} ${welcome}`, 'Test network. Not audited.', share(`An Ethereum wallet ${aim}`, '')],
  ['web/page.ts', 'upgrade', 'Post-quantum, post-AI account', relay, warning, share(`Upgrade your Ethereum account: ${aim}`, 'upgrade')],
  ['web/agent.ts', 'agent', 'One account, three keys', `${relay} ${box}/`, warning, share(`One account, three keys: ${aim}`, 'agent')],
];
for (const [entry, name, title, connect, note, preview] of PAGES) {
  const { outputFiles } = await build({
    entryPoints: [entry], bundle: true, write: false, format: 'iife', target: 'es2022', charset: 'ascii', legalComments: 'none', tsconfigRaw: {},
    loader: { '.wasm': 'binary' }, define: { NETWORK: JSON.stringify(network), BOX: JSON.stringify(box), WELCOME: JSON.stringify(welcome), ORIGIN: JSON.stringify(origin), GUARD_SHA256: JSON.stringify(guard) },
  });
  const js = outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  const css = readFileSync('web/page.css', 'utf8');
  const csp = [
    "default-src 'none'", `script-src 'sha256-${digest(js, 'base64')}' 'wasm-unsafe-eval'`, `style-src 'sha256-${digest(css, 'base64')}'`, 'img-src data:',
    `connect-src ${connect} http://localhost:* http://127.0.0.1:*`, "base-uri 'none'", "form-action 'none'", "require-trusted-types-for 'script'",
  ].join('; ');
  const parts = { CSP: csp, CSS: css, JS: js, TITLE: title, NOTE: note, GUIDE: name === 'index' ? guide : '', SHARE: preview, AIM: name === 'index' ? '' : `\n  <p class="dim">B${aim.slice(1)}.</p>`, NAME: name === 'index' ? 'home' : name, LICENSES: readFileSync('THIRD-PARTY.txt', 'utf8') };
  const html = readFileSync('web/page.html', 'utf8').replace(/\{\{(\w+)\}\}/g, (_, part) => parts[part]);
  writeFileSync(`${out}/${name}.html`, html);
  writeFileSync(`${out}/${name}.html.sha256`, `${digest(html, 'hex')}  ${name}.html\n`);
  for (const path of name === 'index' ? ['/', '/index.html'] : [`/${name}`, `/${name}.html`]) headers += `${path}\n  Content-Security-Policy: ${csp}; frame-ancestors 'none'\n`;
  console.log(`${out}/${name}.html ${html.length} characters, sha256 ${digest(html, 'hex')}`);
}
writeFileSync(`${out}/_headers`, `${headers}/*
  X-Frame-Options: DENY
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Cross-Origin-Opener-Policy: same-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=()
  Strict-Transport-Security: max-age=31536000
  Cache-Control: no-cache, no-transform
`);
