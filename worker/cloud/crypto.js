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

/**
 * One small record value kept next to its series run (docs/cloud/series-index.md, "Sealed
 * values"), so a read needn't fetch and parse the whole file for it. The same data key and
 * AES-256-GCM as the file; the associated data binds it to the account, the file and the
 * record's locator, so a value can't be read as another record's or another file's.
 * @param {webcrypto.CryptoKey} dataKey @param {string} accountId @param {string} artifactId
 * @param {string} locator the record's locator as JSON @param {Uint8Array} bytes
 */
export function sealRecordValue(dataKey, accountId, artifactId, locator, bytes) {
  return seal(
    dataKey,
    bytes,
    `myselfmd-cloud:record-value:v1:${accountId}:${artifactId}:${locator}`,
  );
}

/** @param {webcrypto.CryptoKey} dataKey @param {string} accountId @param {string} artifactId
 * @param {string} locator @param {Uint8Array} sealed */
export function openRecordValue(dataKey, accountId, artifactId, locator, sealed) {
  return open(
    dataKey,
    sealed,
    `myselfmd-cloud:record-value:v1:${accountId}:${artifactId}:${locator}`,
  );
}

/** @param {string} accountId @param {string} date */
const noteContext = (accountId, date) => `myselfmd-cloud:day-note:v1:${accountId}:${date}`;
/** A day's note (explorer-store.js), bound to the account and its date.
 * @param {webcrypto.CryptoKey} dataKey @param {string} accountId @param {string} date @param {Uint8Array} bytes */
export const sealDayNote = (dataKey, accountId, date, bytes) =>
  seal(dataKey, bytes, noteContext(accountId, date));
/** @param {webcrypto.CryptoKey} dataKey @param {string} accountId @param {string} date @param {Uint8Array} sealed */
export const openDayNote = (dataKey, accountId, date, sealed) =>
  open(dataKey, sealed, noteContext(accountId, date));

/** Lowercase hex SHA-256. @param {Uint8Array} bytes */
export async function sha256Hex(bytes) {
  const digest = new Uint8Array(await subtle.digest('SHA-256', bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** @param {string} store @param {string} reference */
const tokenContext = (store, reference) => `myselfmd-cloud:purchase-token:v1:${store}:${reference}`;

/** A store purchase token sealed with the master key (base64), bound to its purchase, so the
 * re-check (purchase-recheck.js) can ask the store again. Store only this form.
 * @param {string} masterHex @param {string} store @param {string} reference @param {string} token */
export async function sealPurchaseToken(masterHex, store, reference, token) {
  const sealed = await seal(
    await masterKey(masterHex),
    encoder.encode(token),
    tokenContext(store, reference),
  );
  return btoa(String.fromCharCode(...sealed));
}

/** @param {string} masterHex @param {string} store @param {string} reference @param {string} sealed */
export async function openPurchaseToken(masterHex, store, reference, sealed) {
  const bytes = Uint8Array.from(atob(sealed), (char) => char.charCodeAt(0));
  return new TextDecoder().decode(
    await open(await masterKey(masterHex), bytes, tokenContext(store, reference)),
  );
}
