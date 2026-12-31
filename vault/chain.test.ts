/** RPC_URL=http://127.0.0.1:18645 node --test vault/chain.test.ts, with MANUAL=1 scripts/local-node.sh running. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CREATION, RUNTIME } from './code.ts';
import { suite } from './chain.ts';

test('two of three on a local chain', { timeout: 600_000 }, async () => {
  assert.deepEqual(await suite(CREATION, RUNTIME, console.log), []);
});
