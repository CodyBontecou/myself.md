// Runtime checks for per-account artifact encryption (worker/cloud/crypto.js), with
// synthetic bytes and a throwaway master key.
import assert from 'node:assert/strict';
import {
  decryptArtifact,
  encryptArtifact,
  newWrappedDataKey,
  sha256Hex,
  unwrapDataKey,
} from '../worker/cloud/crypto.js';

const master = 'ab'.repeat(32);
const otherMaster = 'cd'.repeat(32);
const bytes = new TextEncoder().encode('{"schema":"synthetic","value":1}');
const artifactId = await sha256Hex(bytes);
assert.match(artifactId, /^[0-9a-f]{64}$/);

const wrapped = await newWrappedDataKey(master, 'acct_a');
const key = await unwrapDataKey(master, 'acct_a', wrapped);
const sealed = await encryptArtifact(key, 'acct_a', artifactId, bytes);
assert.notDeepEqual(sealed.subarray(13, 13 + bytes.length), bytes, 'ciphertext differs');
assert.deepEqual(await decryptArtifact(key, 'acct_a', artifactId, sealed), bytes);

// Same bytes encrypt differently each time (random IV).
assert.notDeepEqual(await encryptArtifact(key, 'acct_a', artifactId, bytes), sealed);

// Associated data binds account and artifact; tampering and wrong keys fail.
await assert.rejects(decryptArtifact(key, 'acct_b', artifactId, sealed));
await assert.rejects(decryptArtifact(key, 'acct_a', 'f'.repeat(64), sealed));
const tampered = sealed.slice();
tampered[20] = (tampered[20] ?? 0) ^ 1;
await assert.rejects(decryptArtifact(key, 'acct_a', artifactId, tampered));
await assert.rejects(unwrapDataKey(otherMaster, 'acct_a', wrapped));
await assert.rejects(unwrapDataKey(master, 'acct_b', wrapped));
const otherKey = await unwrapDataKey(master, 'acct_a', await newWrappedDataKey(master, 'acct_a'));
await assert.rejects(decryptArtifact(otherKey, 'acct_a', artifactId, sealed));
await assert.rejects(newWrappedDataKey('short', 'acct_a'));

console.log('cloud crypto checks passed');
