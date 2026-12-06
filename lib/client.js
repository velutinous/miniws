// A minimal WebSocket client over raw TCP (Node `net`), RFC 6455. Zero deps.
// Companion to lib/server.js — it masks every frame (clients MUST, §5.3) and
// verifies the server's Sec-WebSocket-Accept before delivering any message.

import net from "node:net";
import { EventEmitter } from "node:events";
import { acceptKey } from "./handshake.js";
import {
  OPCODES, encodeFrame, decodeFrame, closePayload, parseClose,
} from "./frame.js";

function randomKeyB64() {
  const k = new Uint8Array(16);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) crypto.getRandomValues(k);
  else for (let i = 0; i < 16; i++) k[i] = (Math.random() * 256) | 0;
  return Buffer.from(k).toString("base64");
}

function concat(a, b) { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; }

/**
 * Connect to ws://host:port/path.
 * Emits: 'open', 'message'(data, isBinary), 'pong', 'close'(code, reason), 'error'.
 */
export class Client extends EventEmitter {
  constructor(url, { protocols } = {}) {
    super();
    const u = new URL(url);
    if (u.protocol !== "ws:") throw new Error("only ws:// is supported");
    this.open = false;
    this._buf = new Uint8Array(0);
    this._handshook = false;
    this._pending = "";
    this._frag = null;
    const key = randomKeyB64();
    this._expectAccept = acceptKey(key);

    this.socket = net.connect(Number(u.port || 80), u.hostname, () => {
      const lines = [
        `GET ${u.pathname + u.search || "/"} HTTP/1.1`,
        `Host: ${u.host}`,
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Key: ${key}`,
        "Sec-WebSocket-Version: 13",
      ];
      if (protocols && protocols.length) lines.push(`Sec-WebSocket-Protocol: ${protocols.join(", ")}`);
      this.socket.write(lines.join("\r\n") + "\r\n\r\n");
    });
    this.socket.on("data", (c) => this._onData(c));
    this.socket.on("close", () => { if (this.open) { this.open = false; this.emit("close", 1006, ""); } });
    this.socket.on("error", (e) => this.emit("error", e));
  }

  _onData(chunk) {
    if (!this._handshook) {
      this._pending += chunk.toString("latin1");
      const end = this._pending.indexOf("\r\n\r\n");
      if (end === -1) return;
      const head = this._pending.slice(0, end);
      const rest = Buffer.from(this._pending.slice(end + 4), "latin1");
      const headers = {};
      for (const line of head.split("\r\n").slice(1)) {
        const i = line.indexOf(":");
        if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
      }
      if (!/ 101 /.test(head.split("\r\n")[0])) return this._fail("handshake not 101");
      if (headers["sec-websocket-accept"] !== this._expectAccept) return this._fail("bad Sec-WebSocket-Accept");
      this._handshook = this.open = true;
      this.protocol = headers["sec-websocket-protocol"];
      this.emit("open");
      if (rest.length) this._feed(new Uint8Array(rest));
      return;
    }
    this._feed(new Uint8Array(chunk));
  }

  _feed(bytes) {
    this._buf = this._buf.length ? concat(this._buf, bytes) : bytes;
    for (;;) {
      const frame = decodeFrame(this._buf);
      if (!frame) return;
      this._buf = this._buf.subarray(frame.bytesUsed);
      this._onFrame(frame);
      if (!this.open) return;
    }
  }

  _onFrame(frame) {
    const { opcode, fin, payload } = frame;
    switch (opcode) {
      case OPCODES.PING: this._send(OPCODES.PONG, payload); return;
      case OPCODES.PONG: this.emit("pong", payload); return;
      case OPCODES.CLOSE: {
        const { code, reason } = parseClose(payload);
        this.open = false; this.socket.end();
        this.emit("close", code, reason);
        return;
      }
      case OPCODES.TEXT:
      case OPCODES.BINARY:
        if (fin) return this._deliver(opcode, payload);
        this._frag = { opcode, chunks: [payload] };
        return;
      case OPCODES.CONTINUATION:
        if (!this._frag) return;
        this._frag.chunks.push(payload);
        if (fin) { const f = this._frag; this._frag = null; this._deliver(f.opcode, concatAll(f.chunks)); }
        return;
    }
  }

  _deliver(opcode, payload) {
    if (opcode === OPCODES.TEXT) this.emit("message", new TextDecoder().decode(payload), false);
    else this.emit("message", payload, true);
  }

  _send(opcode, payload) {
    if (this.socket.destroyed) return;
    this.socket.write(encodeFrame({ opcode, payload, mask: true })); // clients MUST mask
  }

  send(data) { this._send(data instanceof Uint8Array ? OPCODES.BINARY : OPCODES.TEXT, data); }
  ping(data) { this._send(OPCODES.PING, data); }
  close(code = 1000, reason = "") { if (this.open) { this._send(OPCODES.CLOSE, closePayload(code, reason)); this.socket.end(); } }

  _fail(msg) { this.emit("error", new Error(msg)); this.socket.destroy(); }
}

function concatAll(chunks) {
  let s = 0; for (const c of chunks) s += c.length;
  const o = new Uint8Array(s); let off = 0;
  for (const c of chunks) { o.set(c, off); off += c.length; }
  return o;
}

export function connect(url, opts) { return new Client(url, opts); }
