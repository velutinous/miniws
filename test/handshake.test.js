import { test } from "node:test";
import assert from "node:assert/strict";
import { sha1 } from "../lib/sha1.js";
import { acceptKey, handshakeResponse, parseHttpHead, WS_GUID } from "../lib/handshake.js";

const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const te = (s) => new TextEncoder().encode(s);

test("SHA-1 matches the RFC 3174 test vectors", () => {
  assert.equal(hex(sha1(te(""))), "da39a3ee5e6b4b0d3255bfef95601890afd80709");
  assert.equal(hex(sha1(te("abc"))), "a9993e364706816aba3e25717850c26c9cd0d89d");
  assert.equal(
    hex(sha1(te("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"))),
    "84983e441c3bd26ebaae4aa1f95129e5e54670f1",
  );
});

test("Sec-WebSocket-Accept matches the RFC 6455 §1.3 worked example", () => {
  assert.equal(WS_GUID, "258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
  assert.equal(acceptKey("dGhlIHNhbXBsZSBub25jZQ=="), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
});

test("parseHttpHead reads the request line and lowercased headers", () => {
  const head = "GET /chat HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\n\r\n";
  const r = parseHttpHead(head);
  assert.equal(r.method, "GET");
  assert.equal(r.path, "/chat");
  assert.equal(r.headers.upgrade, "websocket");
});

test("handshakeResponse builds a 101 and negotiates a subprotocol", () => {
  const req =
    "GET /chat HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
    "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n" +
    "Sec-WebSocket-Protocol: chat, superchat\r\n\r\n";
  const res = handshakeResponse(req, { protocols: ["superchat"] });
  assert.equal(res.ok, true);
  assert.match(res.response, /^HTTP\/1\.1 101 Switching Protocols\r\n/);
  assert.match(res.response, /Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=\r\n/);
  assert.match(res.response, /Sec-WebSocket-Protocol: superchat\r\n/);
  assert.equal(res.protocol, "superchat");
});

test("handshakeResponse rejects a wrong version and a non-upgrade request", () => {
  const bad =
    "GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
    "Sec-WebSocket-Key: k\r\nSec-WebSocket-Version: 8\r\n\r\n";
  assert.equal(handshakeResponse(bad).status, 426);
  assert.equal(handshakeResponse("GET / HTTP/1.1\r\nHost: x\r\n\r\n").ok, false);
});
