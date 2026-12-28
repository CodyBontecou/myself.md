// Reads a few parts of a large JSON file without parsing the rest (day-timeline.js). A detailed
// Health.md day can be 30 MB, nearly all of it an archive the day page needs little of; parsing it
// whole would need several times that in memory, more than a Durable Object has. The files were
// checked as JSON when they were stored, so this only finds where values begin and end.

const quote = 0x22;
const backslash = 0x5c;
/** A Web API every runtime here has; core/ is typed without them. */
const decoder = new /** @type {any} */ (globalThis).TextDecoder();
/** @typedef {{bytes:Uint8Array, start:number, end:number}} Slice */

/** @param {Uint8Array} bytes @param {number} at */
function skipSpace(bytes, at) {
  let i = at;
  while (bytes[i] === 0x20 || bytes[i] === 0x0a || bytes[i] === 0x0d || bytes[i] === 0x09) i += 1;
  return i;
}
/** Past the string that starts at `at`. @param {Uint8Array} bytes @param {number} at */
function skipString(bytes, at) {
  let i = at + 1;
  while (i < bytes.length && bytes[i] !== quote) i += bytes[i] === backslash ? 2 : 1;
  return i + 1;
}
/** Past the value that starts at `at`. @param {Uint8Array} bytes @param {number} at */
function skipValue(bytes, at) {
  const first = bytes[at];
  if (first === quote) return skipString(bytes, at);
  let i = at;
  if (first === 0x7b || first === 0x5b) {
    let depth = 0;
    while (i < bytes.length) {
      const byte = bytes[i];
      if (byte === quote) {
        i = skipString(bytes, i);
        continue;
      }
      if (byte === 0x7b || byte === 0x5b) depth += 1;
      else if (byte === 0x7d || byte === 0x5d) {
        depth -= 1;
        if (depth === 0) return i + 1;
      }
      i += 1;
    }
    return i;
  }
  // A number, true, false or null.
  while (i < bytes.length && bytes[i] !== 0x2c && bytes[i] !== 0x7d && bytes[i] !== 0x5d) i += 1;
  return i;
}

/** The whole file. @param {Uint8Array} bytes @returns {Slice} */
export const wholeFile = (bytes) => ({ bytes, start: skipSpace(bytes, 0), end: bytes.length });

/**
 * An array's items, in order; none for anything else.
 * @param {Slice|null} slice
 * @yields {Slice}
 * @returns {Generator<Slice>}
 */
export function* items(slice) {
  if (!slice || slice.bytes[slice.start] !== 0x5b) return;
  const { bytes } = slice;
  let i = skipSpace(bytes, slice.start + 1);
  while (i < slice.end && bytes[i] !== 0x5d) {
    const end = skipValue(bytes, i);
    yield { bytes, start: i, end };
    i = skipSpace(bytes, end);
    if (bytes[i] === 0x2c) i = skipSpace(bytes, i + 1);
  }
}

/** The value at a path of object keys and array indexes, or null. @param {Slice|null} slice @param {...string} path @returns {Slice|null} */
export function member(slice, ...path) {
  /** @type {Slice|null} */
  let at = slice;
  for (const key of path) at = at && memberOf(at, key);
  return at;
}
/** @param {Slice} slice @param {string} wanted @returns {Slice|null} */
function memberOf({ bytes, start, end }, wanted) {
  if (bytes[start] === 0x5b) {
    let index = 0;
    for (const item of items({ bytes, start, end })) {
      if (String(index) === wanted) return item;
      index += 1;
    }
  }
  if (bytes[start] !== 0x7b) return null;
  let i = skipSpace(bytes, start + 1);
  while (i < end && bytes[i] === quote) {
    const keyEnd = skipString(bytes, i);
    const key = JSON.parse(decoder.decode(bytes.subarray(i, keyEnd)));
    const valueStart = skipSpace(bytes, skipSpace(bytes, keyEnd) + 1);
    const valueEnd = skipValue(bytes, valueStart);
    if (key === wanted) return { bytes, start: valueStart, end: valueEnd };
    i = skipSpace(bytes, valueEnd);
    if (bytes[i] === 0x2c) i = skipSpace(bytes, i + 1);
  }
  return null;
}

/** The slice parsed; undefined when there is none. @param {Slice|null} slice @returns {any} */
export const valueOf = (slice) =>
  slice ? JSON.parse(decoder.decode(slice.bytes.subarray(slice.start, slice.end))) : undefined;
