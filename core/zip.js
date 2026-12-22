// Streaming zip writer pieces (PKWARE APPNOTE 6.3): local headers with data descriptors, so an
// entry can be written before its size and CRC are known, then a central directory. Pure byte
// builders; the caller compresses (deflate-raw) and stores the output. Plain zip, not ZIP64:
// callers keep every part under 4 GB (zipPartLimit).

/** Start a new part before its output passes this many bytes (well under the 4 GB zip limit). */
export const zipPartLimit = 2_000_000_000;
/** …and before it holds more entries than a plain zip can count (65,535). */
export const zipPartEntryLimit = 65_000;

/** @type {Uint32Array|null} */
let table = null;
function crcTable() {
  if (table) return table;
  table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xed_b8_83_20 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
}

/** CRC-32 of the uncompressed bytes, as zip stores it. @param {Uint8Array} bytes */
export function crc32(bytes) {
  const lookup = crcTable();
  let crc = 0xff_ff_ff_ff;
  for (const byte of bytes) crc = (lookup[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xff_ff_ff_ff) >>> 0;
}

/** UTF-8 bytes of a file name (core stays free of platform APIs). @param {string} text */
function utf8(text) {
  /** @type {number[]} */
  const out = [];
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x80) out.push(code);
    else if (code < 0x8_00) out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code < 0x1_00_00)
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    else
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
  }
  return Uint8Array.from(out);
}

/** @typedef {{name:string, method:0|8, crc:number, compressed:number, size:number, offset:number, modified:Date}} ZipEntry */

const utf8Flag = 0x08_00;
const descriptorFlag = 0x00_08;

/** DOS date and time fields. @param {Date} date */
function dosTime(date) {
  const year = Math.max(1980, date.getUTCFullYear());
  return {
    time: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1),
    day: ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
  };
}

/** @param {number} length @param {(view:DataView, bytes:Uint8Array)=>void} fill */
function build(length, fill) {
  const bytes = new Uint8Array(length);
  fill(new DataView(bytes.buffer), bytes);
  return bytes;
}

/** Local file header; size and CRC follow the data in a descriptor.
 * @param {string} name @param {0|8} method @param {Date} modified */
export function localHeader(name, method, modified) {
  const encoded = utf8(name);
  const { time, day } = dosTime(modified);
  return build(30 + encoded.length, (view, bytes) => {
    view.setUint32(0, 0x04_03_4b_50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, utf8Flag | descriptorFlag, true);
    view.setUint16(8, method, true);
    view.setUint16(10, time, true);
    view.setUint16(12, day, true);
    // CRC and sizes are zero here; the descriptor carries them.
    view.setUint16(26, encoded.length, true);
    bytes.set(encoded, 30);
  });
}

/** Data descriptor after an entry's data. @param {number} crc @param {number} compressed @param {number} size */
export function dataDescriptor(crc, compressed, size) {
  return build(16, (view) => {
    view.setUint32(0, 0x08_07_4b_50, true);
    view.setUint32(4, crc, true);
    view.setUint32(8, compressed, true);
    view.setUint32(12, size, true);
  });
}

/** Central directory and end record for the entries written so far.
 * @param {ZipEntry[]} entries @param {number} offset where the directory starts */
export function centralDirectory(entries, offset) {
  const records = entries.map((entry) => {
    const encoded = utf8(entry.name);
    const { time, day } = dosTime(entry.modified);
    return build(46 + encoded.length, (view, bytes) => {
      view.setUint32(0, 0x02_01_4b_50, true);
      view.setUint16(4, 20, true);
      view.setUint16(6, 20, true);
      view.setUint16(8, utf8Flag | descriptorFlag, true);
      view.setUint16(10, entry.method, true);
      view.setUint16(12, time, true);
      view.setUint16(14, day, true);
      view.setUint32(16, entry.crc, true);
      view.setUint32(20, entry.compressed, true);
      view.setUint32(24, entry.size, true);
      view.setUint16(28, encoded.length, true);
      view.setUint32(42, entry.offset, true);
      bytes.set(encoded, 46);
    });
  });
  const length = records.reduce((sum, record) => sum + record.length, 0);
  const end = build(22, (view) => {
    view.setUint32(0, 0x06_05_4b_50, true);
    view.setUint16(8, entries.length, true);
    view.setUint16(10, entries.length, true);
    view.setUint32(12, length, true);
    view.setUint32(16, offset, true);
  });
  return concat([...records, end]);
}

/** @param {Uint8Array[]} parts */
export function concat(parts) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
