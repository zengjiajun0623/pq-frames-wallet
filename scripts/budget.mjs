/** The limits this wallet set itself. CI fails when one is broken; raising one needs its reason in the README. */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { build } from 'esbuild';

// 1,500 was the limit for the first page alone. Splitting out the screen code that both pages share cost it 21 lines,
// and what a first user stumbled over (four-letter words, stale tabs, a reload in the middle of an upgrade) about 30.
const LINES = { simple: 1640, agent: 760, home: 900 };
const DEPENDENCIES = { '@noble/curves': 1, '@noble/hashes': 1, '@scure/bip39': 1 };
let failed = false;
const check = (what, ok, detail) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}: ${detail}`); failed ||= !ok; };

const inputsOf = async (entry) => Object.keys((await build({
  entryPoints: [entry], bundle: true, write: false, metafile: true, preserveSymlinks: true, loader: { '.wasm': 'binary' }, define: { NETWORK: '""', BOX: '""', GUARD_SHA256: '""', WELCOME: '""', ORIGIN: '""' },
})).metafile.inputs);
const count = (files) => files.reduce((n, f) => n + readFileSync(f, 'utf8').trimEnd().split('\n').length, 0);
const ours = (files) => files.filter((f) => !f.includes('node_modules/') && f.endsWith('.ts'));
const inputs = await inputsOf('web/page.ts');
const simple = [...ours(inputs), 'web/page.html', 'web/page.css', 'relay.js'];
check('lines of the simple wallet, relay included', count(simple) <= LINES.simple, `${count(simple)} of ${LINES.simple} in ${simple.length} files`);
const extra = [...ours(await inputsOf('web/agent.ts')).filter((f) => !simple.includes(f)), 'box/worker.js'];
const shared = extra.filter((f) => /^(vault|src)\//.test(f));
const own = extra.filter((f) => !shared.includes(f));
check('lines the agent page adds, drop box and passkey lock included', count(own) <= LINES.agent, `${count(own)} of ${LINES.agent}, and ${count(shared)} in ${shared.join(', ')}`);
const front = ours(await inputsOf('web/home.ts')).filter((f) => !simple.includes(f));
check('lines the front page adds', count(front) <= LINES.home, `${count(front)} of ${LINES.home}: ${front.join(', ')}`);

const { dependencies } = JSON.parse(readFileSync('package.json', 'utf8'));
check('dependencies', Object.keys(dependencies).every((d) => DEPENDENCIES[d]) && Object.values(dependencies).every((v) => /^\d+\.\d+\.\d+$/.test(v)), JSON.stringify(dependencies));
const shipped = new Set(inputs.filter((f) => f.includes('node_modules/')).map((f) => f.split('node_modules/')[1].split('/').slice(0, 2).join('/')));
check('packages in the page', [...shipped].every((d) => DEPENDENCIES[d] || d === '@scure/base'), [...shipped].join(', '));

const FILES = ['agent.html', 'index.html', 'upgrade.html', 'pq-guard.mjs'];
const TEXTS = ['AGENTS.md', 'llms.txt'];
const run = () => { execFileSync('node', ['build.mjs'], { env: { ...process.env, NETWORK: 'hegota-devnet-1' } }); return FILES.map((f) => readFileSync(`dist/${f}`)); };
const first = run();
const second = run();
FILES.forEach((f, i) => check(`same bytes twice, ${f}`, first[i].equals(second[i]), createHash('sha256').update(first[i]).digest('hex')));
check('nothing else is served', readdirSync('dist').sort().join() === ['_headers', ...TEXTS, ...FILES.flatMap((f) => [f, `${f}.sha256`])].sort().join(), readdirSync('dist').join(', '));
check('no outside files in the style', !/@import|url\(/.test(readFileSync('web/page.css', 'utf8')), 'web/page.css');
const site = /SITE = '([^']+)'/.exec(readFileSync('src/network.ts', 'utf8'))[1], relay = `${site}/rpc`;
const named = readFileSync('README.md', 'utf8').match(/(?<=\*\*|for us: |curl -s )https:\/\/[^\s"*/]+/g);
check('README names the address of src/network.ts', named.length === 4 && named.every((x) => x === site), `${named.length} times ${site}`);
const local = 'http://localhost:* http://127.0.0.1:*';
for (const [i, connect] of [[2, `${relay} ${local}`], [1, `${relay} https://pq-frames-welcome.bitllm.workers.dev/ ${local}`], [0, `${relay} https://pq-frames-box.bitllm.workers.dev/ ${local}`]]) {
  const text = first[i].toString();
  const markup = text.slice(0, text.indexOf('<style>')) + text.slice(text.indexOf('<body>'), text.indexOf('<script>'));
  check(`nothing loaded from outside, ${FILES[i]}`, !/<(script|link|img|iframe)[^>]+(src|href)=(?!"data:|"\/llms\.txt")/i.test(markup), 'scripts, styles, fonts and pictures are inside');
  const got = /connect-src ([^;]*)/.exec(text)[1];
  check(`network, ${FILES[i]}`, got === connect, got);
}
process.exit(failed ? 1 : 0);
