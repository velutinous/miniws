import { test } from "node:test";
import assert from "node:assert/strict";
import {
  OPCODES, encodeFrame, decodeFrame, mask, closePayload, parseClose,
} from "../lib/frame.js";

const te = (s) => new TextEncoder().encode(s);
const td = (b) => new TextDecoder().decode(b);

test("masking is its own inverse", () => {
  const key = Uint8Array.from([0x37, 0xfa, 0x21, 0x3d]);
  const data = te("Hello");
  const masked = mask(data, key);
  assert.notDeepEqual([...masked], [...data]);
  assert.deepEqual([...mask(masked, key)], [...data]);
});

test("RFC 6455 §5.7 example: a single-frame masked 'Hello' from a client", () => {
  // The spec's worked example of a masked text frame.
  const key = Uint8Array.from([0x37, 0xfa, 0x21, 0x3d]);
  const frame = encodeFrame({ opcode: OPCODES.TEXT, payload: "Hello", mask: true, maskKey: key });
  assert.deepEqual(
    [...frame],
    [0x81, 0x85, 0x37, 0xfa, 0x21, 0x3d, 0x7f, 0x9f, 0x4d, 0x51, 0x58],
  );
  const dec = decodeFrame(frame);
  assert.equal(dec.opcode, OPCODES.TEXT);
  assert.equal(dec.masked, true);
  assert.equal(td(dec.payload), "Hello");
});

test("RFC 6455 §5.7 example: an unmasked 'Hello' from a server", () => {
  const frame = encodeFrame({ opcode: OPCODES.TEXT, payload: "Hello", mask: false });
  assert.deepEqual([...frame], [0x81, 0x05, 0x48, 0x65, 0x6c, 0x6c, 0x6f]);
});

test("round-trips payloads across the 7 / 16 / 64-bit length boundaries", () => {
  for (const n of [0, 1, 125, 126, 127, 65535, 65536, 200000]) {
    const payload = new Uint8Array(n).map((_, i) => i & 0xff);
    const frame = encodeFrame({ opcode: OPCODES.BINARY, payload, mask: true });
    // Check the length form chosen is the minimal one.
    const len7 = frame[1] & 0x7f;
    if (n < 126) assert.equal(len7, n);
    else if (n < 65536) assert.equal(len7, 126);
    else assert.equal(len7, 127);
    const dec = decodeFrame(frame);
    assert.equal(dec.length, n);
    assert.deepEqual([...dec.payload], [...payload]);
  }
});

test("decodeFrame returns null until the whole frame has arrived", () => {
  const frame = encodeFrame({ opcode: OPCODES.TEXT, payload: "streaming", mask: true });
  for (let cut = 1; cut < frame.length; cut++) {
    assert.equal(decodeFrame(frame.subarray(0, cut)), null, `partial at ${cut} should be null`);
  }
  assert.ok(decodeFrame(frame));
});

test("bytesUsed lets a reader peel frames off a concatenated buffer", () => {
  const a = encodeFrame({ opcode: OPCODES.TEXT, payload: "one", mask: true });
  const b = encodeFrame({ opcode: OPCODES.TEXT, payload: "two", mask: true });
  const buf = new Uint8Array(a.length + b.length);
  buf.set(a); buf.set(b, a.length);
  const f1 = decodeFrame(buf);
  assert.equal(td(f1.payload), "one");
  const f2 = decodeFrame(buf.subarray(f1.bytesUsed));
  assert.equal(td(f2.payload), "two");
  assert.equal(f1.bytesUsed + f2.bytesUsed, buf.length);
});

test("control frames reject fragmentation and oversized payloads", () => {
  assert.throws(() => encodeFrame({ opcode: OPCODES.PING, fin: false }), /fragment/);
  assert.throws(
    () => encodeFrame({ opcode: OPCODES.CLOSE, payload: new Uint8Array(126) }),
    /125/,
  );
});

test("CLOSE payload carries a big-endian code and a UTF-8 reason", () => {
  const body = closePayload(1001, "going away");
  assert.equal(body[0], 0x03);
  assert.equal(body[1], 0xe9); // 1001
  assert.deepEqual(parseClose(body), { code: 1001, reason: "going away" });
  assert.deepEqual(parseClose(new Uint8Array(0)), { code: 1005, reason: "" });
});
