// Per-account encryption for myself.md Cloud artifacts (design: Storage and isolation).
// A random 256-bit data key per account, wrapped by the master key in Workers Secrets
// (CLOUD_MASTER_KEY). Each artifact is AES-256-GCM with the account id and artifact id as
// associated data. Destroying the wrapped data key makes every stored copy unreadable.

import { webcrypto } from 'node:crypto';

const { subtle } = webcrypto;
const formatVersion = 1;
const encoder = new TextEncoder();

/** @param {string} hex */
async function masterKey(hex) {
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error('CLOUD_MASTER_KEY must be 32 bytes of hex.');
  const bytes = new Uint8Array(hex.match(/../g)?.map((pair) => parseInt(pair, 16)) ?? []);
  return subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** @param {webcrypto.CryptoKey} key @param {Uint8Array} plaintext @param {string} context */
async function seal(key, plaintext, context) {
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: encoder.encode(context) },
      key,
      plaintext,
    ),
  );
  const sealed = new Uint8Array(1 + iv.length + ciphertext.length);
  sealed[0] = formatVersion;
  sealed.set(iv, 1);
  sealed.set(ciphertext, 1 + iv.length);
  return sealed;
}

/** @param {webcrypto.CryptoKey} key @param {Uint8Array} sealed @param {string} context */
async function open(key, sealed, context) {
  if (sealed[0] !== formatVersion || sealed.length < 29) throw new Error('Unknown sealed format.');
  return new Uint8Array(
    await subtle.decrypt(
      { name: 'AES-GCM', iv: sealed.subarray(1, 13), additionalData: encoder.encode(context) },
      key,
      sealed.subarray(13),
    ),
  );
}

/** A new wrapped data key for an account. Store only the wrapped form.
 * @param {string} masterHex @param {string} accountId */
export async function newWrappedDataKey(masterHex, accountId) {
  const raw = webcrypto.getRandomValues(new Uint8Array(32));
  return seal(await masterKey(masterHex), raw, `myselfmd-cloud:data-key:v1:${accountId}`);
}

/** @param {string} masterHex @param {string} accountId @param {Uint8Array} wrapped */
export async function unwrapDataKey(masterHex, accountId, wrapped) {
  const raw = await open(
    await masterKey(masterHex),
    wrapped,
    `myselfmd-cloud:data-key:v1:${accountId}`,
  );
  return subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** @param {webcrypto.CryptoKey} dataKey @param {string} accountId @param {string} artifactId @param {Uint8Array} bytes */
export function encryptArtifact(dataKey, accountId, artifactId, bytes) {
  return seal(dataKey, bytes, `myselfmd-cloud:artifact:v1:${accountId}:${artifactId}`);
}

/** @param {webcrypto.CryptoKey} dataKey @param {string} accountId @param {string} artifactId @param {Uint8Array} sealed */
export function decryptArtifact(dataKey, accountId, artifactId, sealed) {
  return open(dataKey, sealed, `myselfmd-cloud:artifact:v1:${accountId}:${artifactId}`);
}

/** Lowercase hex SHA-256. @param {Uint8Array} bytes */
export async function sha256Hex(bytes) {
  const digest = new Uint8Array(await subtle.digest('SHA-256', bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
