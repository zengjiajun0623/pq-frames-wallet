/** The birth against the words of the spec (EIP-8141, "Delegating to the default code"), computed a second way. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { birthAddress, birthData, birthInitcode, FACTORY } from '../src/birth.ts';
import { checksum, equal, fromHex, keccak, toHex } from '../src/bytes.ts';
import { NETWORKS } from '../src/network.ts';

const net = NETWORKS['hegota-devnet-1'];
const key = Uint8Array.from({ length: 40 }, (_, i) => i + 1);

/** Runs the few opcodes the creation code may use, and says what it stores and which address it delegates itself to. */
function run(code: Uint8Array) {
  const [stack, storage] = [[] as bigint[], new Map<bigint, bigint>()];
  let delegate: bigint | null = null;
  for (let i = 0; i < code.length; i++) {
    const op = code[i];
    if (op >= 0x60 && op <= 0x7f) {
      const n = op - 0x5f;
      stack.push(BigInt(toHex(code.slice(i + 1, i + 1 + n))));
      i += n;
    } else if (op === 0x55) storage.set(stack.pop()!, stack.pop()!);
    else if (op === 0xa7) delegate = stack.pop()!;
    else assert.fail(`opcode ${op.toString(16)}`);
  }
  assert.equal(stack.length, 0);
  return { storage, delegate };
}

test('it stores verifier, length and key at KEY_SLOT and delegates to DEFAULT_ACCOUNT, nothing else', () => {
  const { storage, delegate } = run(birthInitcode(key, net));
  const packed = '00000000000000000000000000000000000081a3' + '28' + toHex(key).slice(2) + '000000';
  assert.deepEqual([...storage], [[net.keySlot, BigInt('0x' + packed.slice(0, 64))], [net.keySlot + 1n, BigInt('0x' + packed.slice(64))]]);
  assert.equal(delegate, 0x8141n);
});

test('the address is the CREATE2 address of the EIP-7997 factory with salt zero', () => {
  assert.equal(checksum(FACTORY), '0x4e59b44847b379578588920cA78FbF26c0B4956C');
  const preimage = '0xff' + '4e59b44847b379578588920ca78fbf26c0b4956c' + '00'.repeat(32) + toHex(keccak(birthInitcode(key, net))).slice(2);
  assert.ok(equal(birthAddress(key, net), keccak(fromHex(preimage)).slice(12)));
  assert.equal(toHex(birthData(key, net)), '0x' + '00'.repeat(32) + toHex(birthInitcode(key, net)).slice(2));
});

test('another key gives another address, and a bad key gives none', () => {
  assert.ok(!equal(birthAddress(key, net), birthAddress(key.map((x) => x ^ 1), net)));
  for (const bad of [key.slice(1), new Uint8Array(40), new Uint8Array(41).fill(1)]) assert.throws(() => birthAddress(bad, net), /bad key/);
});
