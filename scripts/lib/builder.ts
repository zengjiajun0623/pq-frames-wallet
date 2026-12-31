/**
 * Local chain only (MANUAL=1 scripts/local-node.sh): put transactions in a block without the public mempool, as a
 * block builder may. It asks the node
 * for a block with exactly that transaction (testing_buildBlockV1) and imports it through the engine API, where the
 * node executes and validates it like any block from the network.
 */
import { createHmac } from 'node:crypto';
import { toHex, type Bytes } from '../../src/bytes.ts';
import type { Rpc } from '../../src/rpc.ts';

const ENGINE = process.env.ENGINE_URL ?? 'http://127.0.0.1:18651';
const b64 = (x: string | Buffer) => Buffer.from(x).toString('base64url');
async function engine(method: string, params: unknown[]) {
  const body = `${b64('{"alg":"HS256","typ":"JWT"}')}.${b64(JSON.stringify({ iat: Math.floor(Date.now() / 1000) }))}`;
  const token = `${body}.${b64(createHmac('sha256', Buffer.alloc(32)).update(body).digest())}`;
  const r = await fetch(ENGINE, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  }).then((x) => x.json());
  if (r.error) throw new Error(`${method}: ${r.error.message}`);
  return r.result;
}

export async function include(rpc: Rpc, raws: Bytes[]): Promise<string> {
  const head = await rpc.call('eth_getBlockByNumber', ['latest', false]);
  const attributes = {
    timestamp: '0x' + (BigInt(head.timestamp) + 1n).toString(16), prevRandao: '0x' + '00'.repeat(32),
    suggestedFeeRecipient: '0x' + '00'.repeat(20), withdrawals: [], parentBeaconBlockRoot: '0x' + '00'.repeat(32),
    slotNumber: '0x' + (BigInt(head.slotNumber ?? 0) + 1n).toString(16), targetGasLimit: head.gasLimit,
  };
  const built = await rpc.call('testing_buildBlockV1', [head.hash, attributes, raws.map(toHex)]);
  const p = built.executionPayload;
  if (p.transactions.length !== raws.length) throw new Error('the node left the transaction out of the block');
  let status = await engine('engine_newPayloadV5', [p, [], attributes.parentBeaconBlockRoot, built.executionRequests ?? []]);
  // A node that has never heard from a consensus client counts as syncing. Its own head as fork choice ends that.
  for (let i = 0; status.status === 'SYNCING' && i < 10; i++) {
    await engine('engine_forkchoiceUpdatedV4', [{ headBlockHash: head.hash, safeBlockHash: head.hash, finalizedBlockHash: '0x' + '00'.repeat(32) }, null]);
    await new Promise((r) => setTimeout(r, 1000));
    status = await engine('engine_newPayloadV5', [p, [], attributes.parentBeaconBlockRoot, built.executionRequests ?? []]);
  }
  if (status.status !== 'VALID') throw new Error(`block ${status.status}: ${status.validationError}`);
  const state = { headBlockHash: p.blockHash, safeBlockHash: p.blockHash, finalizedBlockHash: '0x' + '00'.repeat(32) };
  await engine('engine_forkchoiceUpdatedV4', [state, null]);
  return p.blockHash;
}
