/**
 * The process that holds the keys. It listens on a socket file in its private folder: no web page can reach that, and no
 * other program can take its place and collect the tokens.
 *   POST /draft {draft, note}       the only way to a signature
 *   POST /instruction {text, ...}   owner only    POST /cancel {id}   owner only    GET /status, /check
 *   POST /stop                      owner only
 *   POST /key {place, code}         owner only: the new key's code, read on the new device
 *   POST /paper                     owner only: the paper key was read and compared today
 * Two tokens tell the callers apart: the paying agent has one, the owner has the other.
 */
import { execFile } from 'node:child_process';
import { timingSafeEqual, createHash } from 'node:crypto';
import { chmodSync, lstatSync, readFileSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { LeanSphincs } from '../src/leansphincs.ts';
import { pqSeed } from '../src/keys.ts';
import type { Key } from '../src/wallet.ts';
import { Guard } from './guard.ts';
import { modelJudge } from './judge.ts';
import { isFrozen, Ledger, loadConfig, markFrozen, readPrivate, type Config } from './state.ts';
import { checkVault, describeAddKeys, describeVault, readVault } from '../vault/vault.ts';
import type { Vault } from './vault.ts';

const BODY_LIMIT = 200_000; // three proofs in hex and a note

/** The build puts the file in here; from the sources it is read from disk. */
declare const WASM: string | undefined;
export const loadLean = () => LeanSphincs.load(typeof WASM === 'string' ? Buffer.from(WASM, 'base64') : readFileSync(new URL('../src/leansphincs.wasm', import.meta.url)));
/** Errors here must not quote the file. */
export function readWords(dir: string): string[] {
  const text = readPrivate(join(dir, 'words.json'));
  try {
    const x = JSON.parse(text);
    if (Array.isArray(x) && x.length && x.every((w) => typeof w === 'string')) return x;
  } catch { /* below */ }
  throw new Error('words.json is damaged: restore it from the paper copy');
}
/** `words.json`: one 24-word phrase per key. A key change adds one; the old one stays until the chain has moved on. */
export const loadKeys = (dir: string, lean: LeanSphincs): Key[] =>
  readWords(dir).map((w) => {
    const seed = pqSeed(w);
    return { seed, publicKey: lean.publicKey(seed) };
  });

const same = (a: string, b: string) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

export const socketPath = (dir: string) => process.env.GUARD_SOCKET ?? join(dir, 'signer.sock');
export const notifier = (c: Config) => (text: string) => {
  console.error(text); // stdout is for the one JSON answer
  // No shell: the text is one argument.
  if (c.notify.length) execFile(c.notify[0], [...c.notify.slice(1), text], { timeout: 30_000 }, (e) => e && console.error(`notice not delivered: ${e.message}`));
};

/** Which program this is. The commands and the signer are one file, so after an update the two differ. */
export const BUILD = (() => { try { return createHash('sha256').update(readFileSync(process.argv[1])).digest('hex'); } catch { return 'unknown'; } })();

export function serve(ready: Guard | Promise<Guard>, tokens: { agent: string; owner: string }, stop?: () => void): Server {
  return createServer(async (req, res) => {
    const answer = (code: number, body: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json', connection: 'close' });
      res.end(JSON.stringify(body));
    };
    try {
      const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
      const owner = same(token, tokens.owner);
      if (!owner && !same(token, tokens.agent)) return answer(401, { error: 'unknown caller', build: BUILD });
      const guard = await ready;
      if (req.method === 'GET' && req.url === '/status') return answer(200, await guard.status());
      if (req.method === 'GET' && req.url === '/check') return answer(200, { problems: await guard.check() });
      if (req.method !== 'POST') return answer(404, { error: 'no such thing' });
      let text = '';
      req.setEncoding('utf8');
      for await (const part of req) if ((text += part).length > BODY_LIMIT) return answer(413, { error: 'too long' });
      const body = JSON.parse(text);
      if (req.url === '/draft') return answer(200, await guard.draft(body.draft, typeof body.note === 'string' ? body.note : '', owner));
      // Stopping needs no owner. Only going on does.
      if (req.url === '/freeze') return answer(200, guard.freeze());
      if (!owner) return answer(403, { error: 'only the owner can do this' });
      if (req.url === '/instruction') return answer(200, guard.instruct(String(body.text ?? ''), body));
      if (req.url === '/cancel') return answer(200, guard.revoke(String(body.id)));
      if (req.url === '/key') return answer(200, guard.confirmKey(String(body.place), String(body.code)));
      if (req.url === '/paper') return answer(200, { at: (guard.paperChecked(), guard.now()) });
      if (req.url === '/stop') {
        // The queue finishes first, so that no signature is cut in half.
        await guard.idle();
        answer(200, { stopped: true, pid: process.pid });
        return void stop?.();
      }
      return answer(404, { error: 'no such thing' });
    } catch (e) {
      if (!res.headersSent) answer(400, { error: e instanceof Error ? e.message : 'bad request' });
    }
  });
}

export const vault: Vault = {
  describe: describeVault,
  describeJoin: describeAddKeys,
  read: readVault,
  check: (tx, net, state, now) => checkVault(describeVault(tx, net, now), state as Awaited<ReturnType<typeof readVault>>, now),
};

export async function start(dir: string): Promise<Server> {
  const at = socketPath(dir);
  const tokens = { agent: readPrivate(join(dir, 'agent.token')).trim(), owner: readPrivate(join(dir, 'owner.token')).trim() };
  if (tokens.agent.length < 32 || tokens.owner.length < 32 || tokens.agent === tokens.owner) throw new Error('the token files are damaged');
  if (await new Promise((ok) => { const s = connect(at, () => { s.destroy(); ok(true); }); s.once('error', () => ok(false)); })) throw new Error('a signer is running already');
  rmSync(at, { force: true });
  let begin!: (g: Guard) => void;
  const server = serve(new Promise<Guard>((ok) => { begin = ok; }), tokens, () => setTimeout(() => process.exit(), 50));
  await new Promise<void>((ok, no) => server.once('error', no).listen(at, ok));
  const socket = () => { const s = lstatSync(at, { bigint: true, throwIfNoEntry: false }); return s && `${s.ino}:${s.birthtimeNs}`; }, mine = socket();
  try {
    chmodSync(at, process.env.GUARD_SOCKET ? 0o660 : 0o600);
    // Everything is read only now. Whoever changes a setting from here on finds this signer and stops it, so none starts with old ones.
    const c = loadConfig(join(dir, 'config.json')), lean = await loadLean(), keys = loadKeys(dir, lean), notify = notifier(c);
    // If two start at the same moment, the one that listens last is found by the commands. The other one ends here.
    if (socket() !== mine) throw new Error('another signer has started at the same time');
    // If one still runs, it stops at the ledger.
    const guard = new Guard(c, new Ledger(join(dir, 'ledger.jsonl')), keys, lean, c.judge && modelJudge(c.judge), vault, notify);
    guard.isFrozen = () => isFrozen(dir);
    guard.markFrozen = () => markFrozen(dir);
    begin(guard);
    // Nothing that goes wrong in a reminder may end the signer.
    const remind = () => guard.check().then((xs) => xs.forEach((x) => notify(`Guard: ${x}`))).catch((e: Error) => console.error(`reminder: ${e.message}`));
    void remind();
    setInterval(remind, 86_400_000).unref();
    return server;
  } catch (e) {
    // Not to be left listening without an answer for anybody. Closing removes the path, so only while it is this one's.
    server.closeAllConnections();
    if (socket() === mine) server.close();
    else server.unref();
    throw e;
  }
}
