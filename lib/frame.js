// WebSocket framing (RFC 6455 §5). Zero dependencies, browser-safe.
//
// Wire layout of a frame:
//
//   0               1               2               3
//   0 1 2 3 4 5 6 7 0 1 2 3 4 5 6 7 0 1 2 3 4 5 6 7 0 1 2 3 4 5 6 7
//  +-+-+-+-+-------+-+-------------+-------------------------------+
//  |F|R|R|R| op    |M| Payload len | Extended payload length ...   |
//  |I|S|S|S| code  |A| (7)         | (16 or 64 bit, if 126 / 127)  |
//  |N|V|V|V|       |S|             |                               |
//  | |1|2|3|       |K|             |                               |
//  +-+-+-+-+-------+-+-------------+ - - - - - - - - - - - - - - - +
//  | Masking-key (4 bytes, if MASK=1)  | Payload data ...          |
//  +-----------------------------------+---------------------------+

export const OPCODES = {
  CONTINUATION: 0x0,
  TEXT: 0x1,
  BINARY: 0x2,
  CLOSE: 0x8,
  PING: 0x9,
  PONG: 0xa,
};
export const OPCODE_NAMES = Object.fromEntries(Object.entries(OPCODES).map(([k, v]) => [v, k]));

const isControl = (opcode) => (opcode & 0x8) !== 0;

function toBytes(data) {
  if (data == null) return new Uint8Array(0);
  if (data instanceof Uint8Array) return data;
  if (typeof data === "string") return new TextEncoder().encode(data);
  if (Array.isArray(data)) return Uint8Array.from(data);
  throw new TypeError("payload must be a string or Uint8Array");
}

/** XOR a payload with a 4-byte masking key in place of a copy (RFC 6455 §5.3). */
export function mask(payload, key) {
  const out = new Uint8Array(payload.length);
  for (let i = 0; i < payload.length; i++) out[i] = payload[i] ^ key[i & 3];
  return out;
}

/**
 * Encode one frame.
 * @param {object} o
 * @param {number} o.opcode      one of OPCODES
 * @param {string|Uint8Array} [o.payload]
 * @param {boolean} [o.fin=true] final fragment?
 * @param {boolean} [o.mask=false] mask the payload? (clients MUST mask; servers MUST NOT)
 * @param {Uint8Array} [o.maskKey] 4 bytes; generated if masking and omitted
 * @returns {Uint8Array}
 */
export function encodeFrame({ opcode, payload, fin = true, mask: doMask = false, maskKey } = {}) {
  if (opcode == null) throw new TypeError("opcode is required");
  const body = toBytes(payload);
  if (isControl(opcode)) {
    if (!fin) throw new RangeError("control frames must not be fragmented (FIN=1)");
    if (body.length > 125) throw new RangeError("control frame payload must be ≤ 125 bytes");
  }

  const len = body.length;
  let lenBytes;
  let len7;
  if (len < 126) { len7 = len; lenBytes = new Uint8Array(0); }
  else if (len < 0x10000) {
    len7 = 126;
    lenBytes = new Uint8Array(2);
    new DataView(lenBytes.buffer).setUint16(0, len, false);
  } else {
    len7 = 127;
    lenBytes = new Uint8Array(8);
    const dv = new DataView(lenBytes.buffer);
    dv.setUint32(0, Math.floor(len / 0x100000000), false);
    dv.setUint32(4, len >>> 0, false);
  }

  const key = doMask ? (maskKey || randomKey()) : null;
  const header = new Uint8Array(2 + lenBytes.length + (key ? 4 : 0));
  header[0] = (fin ? 0x80 : 0) | (opcode & 0x0f);
  header[1] = (key ? 0x80 : 0) | len7;
  header.set(lenBytes, 2);
  if (key) header.set(key, 2 + lenBytes.length);

  const data = key ? mask(body, key) : body;
  const frame = new Uint8Array(header.length + data.length);
  frame.set(header, 0);
  frame.set(data, header.length);
  return frame;
}

function randomKey() {
  const k = new Uint8Array(4);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) crypto.getRandomValues(k);
  else for (let i = 0; i < 4; i++) k[i] = (Math.random() * 256) | 0;
  return k;
}

/**
 * Decode one frame from the front of `bytes`.
 * Returns the frame plus `bytesUsed`, or null if the buffer does not yet hold a
 * whole frame (the caller should wait for more data). Unmasks automatically.
 */
export function decodeFrame(bytes) {
  if (bytes.length < 2) return null;
  const fin = (bytes[0] & 0x80) !== 0;
  const rsv = (bytes[0] & 0x70) >> 4;
  const opcode = bytes[0] & 0x0f;
  const masked = (bytes[1] & 0x80) !== 0;
  let len = bytes[1] & 0x7f;
  let off = 2;

  if (len === 126) {
    if (bytes.length < off + 2) return null;
    len = new DataView(bytes.buffer, bytes.byteOffset + off, 2).getUint16(0, false);
    off += 2;
  } else if (len === 127) {
    if (bytes.length < off + 8) return null;
    const dv = new DataView(bytes.buffer, bytes.byteOffset + off, 8);
    const hi = dv.getUint32(0, false), lo = dv.getUint32(4, false);
    len = hi * 0x100000000 + lo;
    if (len > Number.MAX_SAFE_INTEGER) throw new RangeError("frame too large");
    off += 8;
  }

  let key;
  if (masked) {
    if (bytes.length < off + 4) return null;
    key = bytes.subarray(off, off + 4);
    off += 4;
  }

  if (bytes.length < off + len) return null; // payload not fully arrived
  let payload = bytes.subarray(off, off + len);
  if (masked) payload = mask(payload, key);

  return {
    fin,
    rsv,
    opcode,
    opcodeName: OPCODE_NAMES[opcode] || `OP_${opcode.toString(16)}`,
    masked,
    length: len,
    payload,
    bytesUsed: off + len,
  };
}

/** Build a CLOSE frame body: 2-byte big-endian status code + optional UTF-8 reason (§5.5.1). */
export function closePayload(code = 1000, reason = "") {
  const r = new TextEncoder().encode(reason);
  const out = new Uint8Array(2 + r.length);
  new DataView(out.buffer).setUint16(0, code, false);
  out.set(r, 2);
  return out;
}

/** Parse a CLOSE frame body back into { code, reason }. */
export function parseClose(payload) {
  if (!payload || payload.length < 2) return { code: 1005, reason: "" };
  const code = new DataView(payload.buffer, payload.byteOffset, 2).getUint16(0, false);
  const reason = new TextDecoder().decode(payload.subarray(2));
  return { code, reason };
}
