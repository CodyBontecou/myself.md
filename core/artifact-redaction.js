// Redacting an artifact for a partial delete (docs/cloud/storage-api.md, Delete). Each deleted
// record's value is replaced with null at its locator, so every other record keeps its locator
// (and its record id): JSON pointers and NDJSON line numbers don't move. A kept record whose value
// would change (its locator sits inside a deleted one) is reported, and is deleted as well.
import { recordValues } from './agent-data-records.js';

/** @typedef {import('./agent-data-records.js').RecordLocator} RecordLocator */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Set the value at a JSON pointer to null. Returns false if the pointer doesn't resolve.
 * @param {unknown} document @param {string} pointer */
function nullAt(document, pointer) {
  if (!pointer.startsWith('/')) return false;
  const tokens = pointer
    .slice(1)
    .split('/')
    .map((raw) => raw.replaceAll('~1', '/').replaceAll('~0', '~'));
  const last = /** @type {string} */ (tokens.pop());
  /** @type {unknown} */
  let parent = document;
  for (const token of tokens) {
    if (Array.isArray(parent) && /^(?:0|[1-9]\d*)$/.test(token)) parent = parent[Number(token)];
    else if (isObject(parent) && Object.hasOwn(parent, token)) parent = parent[token];
    else return false;
  }
  if (Array.isArray(parent) && /^(?:0|[1-9]\d*)$/.test(last) && Number(last) < parent.length)
    parent[Number(last)] = null;
  else if (isObject(parent) && Object.hasOwn(parent, last)) parent[last] = null;
  else return false;
  return true;
}

/**
 * @param {string} text the artifact as stored (UTF-8 text of an indexed artifact)
 * @param {readonly RecordLocator[]} removed locators of the records to delete
 * @param {readonly {id:string, locator:RecordLocator}[]} kept the artifact's other records
 * @returns {{text:string|null, lost:string[]}} text null when nothing remains worth keeping
 *   (a root record was deleted); `lost` lists kept records whose value would change
 */
export function redactArtifact(text, removed, kept) {
  const pointers = removed.flatMap((l) => (l.type === 'json_pointer' ? [l.pointer] : []));
  const lines = new Set(removed.flatMap((l) => (l.type === 'ndjson_line' ? [l.line] : [])));
  if (pointers.includes('')) return { text: null, lost: kept.map((record) => record.id) };
  let redacted = text;
  if (pointers.length) {
    const document = /** @type {unknown} */ (JSON.parse(text));
    for (const pointer of pointers) nullAt(document, pointer);
    redacted = JSON.stringify(document);
  }
  if (lines.size) {
    const parts = redacted.split('\n').map((part, index) => {
      if (!lines.has(index + 1)) return part;
      const cr = part.endsWith('\r') ? '\r' : '';
      const body = cr ? part.slice(0, -1) : part;
      const wrapper = /** @type {unknown} */ (JSON.parse(body));
      return (isObject(wrapper) ? JSON.stringify({ ...wrapper, record: null }) : 'null') + cr;
    });
    redacted = parts.join('\n');
  }
  // Each text parsed once (not once per kept record: that was quadratic in the file's records).
  const before = recordValues(text);
  const after = recordValues(redacted);
  const lost = kept
    .filter(
      (record) => JSON.stringify(before(record.locator)) !== JSON.stringify(after(record.locator)),
    )
    .map((record) => record.id);
  return { text: redacted, lost };
}
