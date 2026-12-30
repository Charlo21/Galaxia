'use strict';

/**
 * Minimal CBOR codec for WebAuthn attestation objects and COSE keys.
 * Supports the types those payloads actually use: integers, bytes, text,
 * arrays, maps, tags (ignored), booleans, and null.
 */

function encodeHead(major, value) {
  if (value < 24) {
    return Buffer.from([(major << 5) | value]);
  }
  if (value < 256) {
    return Buffer.from([(major << 5) | 24, value]);
  }
  if (value < 65536) {
    const buf = Buffer.alloc(3);
    buf[0] = (major << 5) | 25;
    buf.writeUInt16BE(value, 1);
    return buf;
  }
  if (value <= 0xffffffff) {
    const buf = Buffer.alloc(5);
    buf[0] = (major << 5) | 26;
    buf.writeUInt32BE(value, 1);
    return buf;
  }
  throw new Error('CBOR integer too large');
}

function encode(value) {
  if (value === null || value === undefined) {
    return Buffer.from([0xf6]);
  }
  if (value === false) return Buffer.from([0xf4]);
  if (value === true) return Buffer.from([0xf5]);
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) {
      throw new Error('CBOR encoder supports integers only');
    }
    if (value >= 0) return encodeHead(0, value);
    return encodeHead(1, -1 - value);
  }
  if (typeof value === 'string') {
    const bytes = Buffer.from(value, 'utf8');
    return Buffer.concat([encodeHead(3, bytes.length), bytes]);
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    const bytes = Buffer.from(value);
    return Buffer.concat([encodeHead(2, bytes.length), bytes]);
  }
  if (Array.isArray(value)) {
    return Buffer.concat([encodeHead(4, value.length), ...value.map(encode)]);
  }
  if (value instanceof Map) {
    const parts = [encodeHead(5, value.size)];
    for (const [k, v] of value.entries()) {
      parts.push(encode(k), encode(v));
    }
    return Buffer.concat(parts);
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value);
    const parts = [encodeHead(5, keys.length)];
    for (const key of keys) {
      const numeric = Number(key);
      parts.push(encode(Number.isInteger(numeric) && String(numeric) === key ? numeric : key));
      parts.push(encode(value[key]));
    }
    return Buffer.concat(parts);
  }
  throw new Error('Unsupported CBOR value');
}

function readLength(buf, offset, additional) {
  if (additional < 24) return { length: additional, offset };
  if (additional === 24) {
    if (offset >= buf.length) throw new Error('Truncated CBOR');
    return { length: buf[offset], offset: offset + 1 };
  }
  if (additional === 25) {
    if (offset + 2 > buf.length) throw new Error('Truncated CBOR');
    return { length: buf.readUInt16BE(offset), offset: offset + 2 };
  }
  if (additional === 26) {
    if (offset + 4 > buf.length) throw new Error('Truncated CBOR');
    return { length: buf.readUInt32BE(offset), offset: offset + 4 };
  }
  throw new Error('Unsupported CBOR length');
}

function decodeAt(buf, offset) {
  if (offset >= buf.length) throw new Error('Truncated CBOR');
  const initial = buf[offset];
  const major = initial >> 5;
  const additional = initial & 0x1f;
  offset += 1;

  if (major === 7) {
    if (additional === 20) return { value: false, offset };
    if (additional === 21) return { value: true, offset };
    if (additional === 22) return { value: null, offset };
    throw new Error('Unsupported CBOR simple value');
  }

  const lenInfo = readLength(buf, offset, additional);
  offset = lenInfo.offset;
  const length = lenInfo.length;

  if (major === 0) return { value: length, offset };
  if (major === 1) return { value: -1 - length, offset };
  if (major === 2) {
    if (offset + length > buf.length) throw new Error('Truncated CBOR bytes');
    return { value: buf.subarray(offset, offset + length), offset: offset + length };
  }
  if (major === 3) {
    if (offset + length > buf.length) throw new Error('Truncated CBOR text');
    return { value: buf.subarray(offset, offset + length).toString('utf8'), offset: offset + length };
  }
  if (major === 4) {
    const items = [];
    for (let i = 0; i < length; i += 1) {
      const next = decodeAt(buf, offset);
      items.push(next.value);
      offset = next.offset;
    }
    return { value: items, offset };
  }
  if (major === 5) {
    const map = new Map();
    for (let i = 0; i < length; i += 1) {
      const key = decodeAt(buf, offset);
      offset = key.offset;
      const val = decodeAt(buf, offset);
      offset = val.offset;
      map.set(key.value, val.value);
    }
    return { value: map, offset };
  }
  if (major === 6) {
    return decodeAt(buf, offset);
  }
  throw new Error('Unsupported CBOR major type');
}

function decode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const { value, offset } = decodeAt(buf, 0);
  return { value, offset, rest: buf.subarray(offset) };
}

function mapGet(map, key) {
  if (map instanceof Map) {
    if (map.has(key)) return map.get(key);
    if (typeof key === 'number' && map.has(String(key))) return map.get(String(key));
    return undefined;
  }
  if (map && typeof map === 'object') {
    if (Object.prototype.hasOwnProperty.call(map, key)) return map[key];
    return map[String(key)];
  }
  return undefined;
}

module.exports = { encode, decode, mapGet };
