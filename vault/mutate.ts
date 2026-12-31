/**
 * Breaks the contract on purpose, one place at a time, and checks that the chain suite notices.
 *   RPC_URL=... ENGINE_URL=... node vault/mutate.ts [part/parts]
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { suite } from './chain.ts';

const dir = new URL('../contracts/', import.meta.url).pathname;
const geas = process.env.GEAS ?? new URL('../.tools/geas', import.meta.url).pathname;
const swaps: Record<string, string[]> = {
  eq: ['xor'], xor: ['eq', 'or'], lt: ['gt'], gt: ['lt', 'eq'], or: ['and', 'xor'], add: ['or', 'and'], iszero: ['pop\npush 0', 'pop\npush 1'], shr: ['shl'], shl: ['shr'], caller: ['origin'], address: ['caller'],
};
type Mutant = { file: string; line: number; was: string; now: string };
const mutants: Mutant[] = [];
for (const file of ['vault.geas', 'create.geas'])
  readFileSync(dir + file, 'utf8').split('\n').forEach((text, line) => {
    const code = text.replace(/;.*/, '').trim();
    const add = (now: string) => mutants.push({ file, line, was: code, now });
    if (!code || code.startsWith('#')) return;
    if (/^jumpi @\.?fail$/.test(code)) add('pop'), add(`iszero\n${code}`);
    else if (code.startsWith('jumpi ')) add(`iszero\n${code}`), add('pop'), add(code.replace('jumpi', 'pop\njump'));
    const label = /^push (.*[@$].*)$/.exec(code);
    if (label) add(`push ${label[1]}+1`);
    const n = /^push (0x[0-9a-f]+|\d+)$/.exec(code);
    if (n) {
      const v = Number(n[1]);
      for (const x of new Set([v + 1, v - 1, 0])) if (x >= 0 && x !== v) add(`push ${x}`);
    }
    for (const s of swaps[code] ?? []) add(s);
    if (/^%(not_stored|differ)\(/.test(code)) add('');
    const stored = /^%(stored_signed|not_stored|store)\((\d)\)$/.exec(code);
    if (stored) for (const i of [0, 1, 2, 3]) if (i !== Number(stored[2])) add(`%${stored[1]}(${i})`);
  });

const [part, parts] = (process.argv[2] ?? '0/1').split('/').map(Number);
const only = process.env.ONLY?.split(',').map(Number);
let alive = 0;
const work = mkdtempSync(join(tmpdir(), 'vault-mutants-'));
const assemble = (f: string) => '0x' + execFileSync(geas, ['-no-nl', '-no-stackcheck', f], { cwd: work, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
for (const [i, m] of mutants.entries()) {
  if (only ? !only.includes(i) : i % parts !== part) continue;
  for (const f of ['vault.geas', 'create.geas']) {
    const lines = readFileSync(dir + f, 'utf8').split('\n');
    if (f === m.file) lines[m.line] = m.now;
    writeFileSync(join(work, f), lines.join('\n'));
  }
  let end: string;
  try {
    const failed = await suite(assemble('create.geas'), assemble('vault.geas'), () => {}, true);
    end = failed.length ? `caught by: ${failed[0]}` : 'ALIVE';
  } catch (e: any) {
    end = e.message.slice(0, 160).replace(/\n/g, ' ');
  }
  if (end === 'ALIVE') alive++;
  console.log(`${i}/${mutants.length} ${m.file}:${m.line + 1} ${JSON.stringify(m.was)} -> ${JSON.stringify(m.now)}  ${end}`);
}
console.log(`${alive} alive`);
