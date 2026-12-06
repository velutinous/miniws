// A WebSocket server over raw TCP (Node `net`), RFC 6455. Zero dependencies.
//
// This is the transport half — it needs real sockets, so it runs in Node only.
// The handshake and framing it uses (lib/handshake.js, lib/frame.js) are the same
// pure modules the browser demo imports.

import net from "node:net";
import { EventEmitter } from "node:events";
import { handshakeResponse } from "./handshake.js";
import {
  OPCODES, encodeFrame, decodeFrame, closePayload, parseClose,
} from "./frame.js";

const MAX_MESSAGE = 16 * 1024 * 1024; // guard against unbounded reassembly

function concat(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0); out.set(b, a.length);
  return out;
}

/** One live connection. Emits: 'message'(data, isBinary), 'ping', 'pong', 'close'(code, reason), 'error'. */
export class Connection extends EventEmitter {
  constructor(socket, { protocol } = {}) {
    super();
    this.socket = socket;
    this.protocol = protocol;
    this.closed = false;
    this._closing = false;
    this._buf = new Uint8Array(0);
    this._frag = null; // { opcode, chunks:[], size }

    socket.on("data", (chunk) => this._onData(new Uint8Array(chunk)));
    socket.on("close", () => { if (!this.closed) { this.closed = true; this.emit("close", 1006, ""); } });
    socket.on("error", (err) => this.emit("error", err));
  }

  _onData(chunk) {
    this._buf = this._buf.length ? concat(this._buf, chunk) : chunk;
    for (;;) {
      let frame;
      try { frame = decodeFrame(this._buf); }
      catch (err) { this.close(1009, "frame too large"); this.emit("error", err); return; }
      if (!frame) return; // need more bytes
      this._buf = this._buf.subarray(frame.bytesUsed);
      try { this._onFrame(frame); }
      catch (err) { this.emit("error", err); return; }
      if (this.closed) return;
    }
  }

  _onFrame(frame) {
    const { opcode, fin, payload } = frame;
    // RFC 6455 §5.1: every frame from a client MUST be masked.
    if (!frame.masked) return this.close(1002, "client frames must be masked");

    switch (opcode) {
      case OPCODES.PING:
        this.emit("ping", payload);
        this._send(OPCODES.PONG, payload); // auto-pong (§5.5.2)
        return;
      case OPCODES.PONG:
        this.emit("pong", payload);
        return;
      case OPCODES.CLOSE: {
        const { code, reason } = parseClose(payload);
        if (!this._closing) this._send(OPCODES.CLOSE, closePayload(code === 1005 ? 1000 : code)); // echo close
        this._finish(code, reason);
        return;
      }
      case OPCODES.TEXT:
      case OPCODES.BINARY:
        if (this._frag) return this.close(1002, "expected continuation, got a new data frame");
        if (fin) return this._deliver(opcode, payload);
        this._frag = { opcode, chunks: [payload], size: payload.length };
        return;
      case OPCODES.CONTINUATION:
        if (!this._frag) return this.close(1002, "continuation with nothing to continue");
        this._frag.chunks.push(payload);
        this._frag.size += payload.length;
        if (this._frag.size > MAX_MESSAGE) return this.close(1009, "message too large");
        if (fin) {
          const { opcode: op, chunks } = this._frag;
          this._frag = null;
          this._deliver(op, concatAll(chunks));
        }
        return;
      default:
        return this.close(1002, `unknown opcode 0x${opcode.toString(16)}`);
    }
  }

  _deliver(opcode, payload) {
    if (opcode === OPCODES.TEXT) this.emit("message", new TextDecoder().decode(payload), false);
    else this.emit("message", payload, true);
  }

  _send(opcode, payload) {
    if (this.socket.destroyed) return;
    this.socket.write(encodeFrame({ opcode, payload, mask: false })); // servers MUST NOT mask
  }

  /** Send a text or binary message. */
  send(data) {
    const binary = data instanceof Uint8Array;
    this._send(binary ? OPCODES.BINARY : OPCODES.TEXT, data);
  }
  ping(data) { this._send(OPCODES.PING, data); }
  pong(data) { this._send(OPCODES.PONG, data); }

  /** Start the closing handshake (§5.5.1). */
  close(code = 1000, reason = "") {
    if (this._closing || this.closed) return;
    this._closing = true;
    this._send(OPCODES.CLOSE, closePayload(code, reason));
    this.socket.end();
  }

  _finish(code, reason) {
    if (this.closed) return;
    this.closed = true;
    this.socket.end();
    this.emit("close", code, reason);
  }
}

function concatAll(chunks) {
  let size = 0;
  for (const c of chunks) size += c.length;
  const out = new Uint8Array(size);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

/**
 * Create a WebSocket server.
 * @param {object} [opts]
 * @param {string[]} [opts.protocols] subprotocols the server supports
 * @param {(info:{path:string,headers:object}) => boolean} [opts.verifyClient]
 * @returns an EventEmitter that emits 'connection'(Connection, req), plus Node server passthroughs.
 */
export function createServer(opts = {}) {
  const emitter = new EventEmitter();
  const server = net.createServer((socket) => {
    let head = "";
    const onHead = (chunk) => {
      head += chunk.toString("latin1");
      const end = head.indexOf("\r\n\r\n");
      if (end === -1) { if (head.length > 16384) socket.destroy(); return; }

      socket.removeListener("data", onHead);
      const reqText = head.slice(0, end + 4);
      const leftover = Buffer.from(head.slice(end + 4), "latin1");

      const result = handshakeResponse(reqText, { protocols: opts.protocols });
      if (!result.ok) {
        socket.end(`HTTP/1.1 ${result.status} ${result.reason}\r\nConnection: close\r\n\r\n`);
        return;
      }
      if (opts.verifyClient) {
        const info = reqInfo(reqText);
        if (!opts.verifyClient(info)) { socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); return; }
      }

      socket.write(result.response);
      const conn = new Connection(socket, { protocol: result.protocol });
      emitter.emit("connection", conn, reqInfo(reqText));
      if (leftover.length) conn._onData(new Uint8Array(leftover)); // frames pipelined after the handshake
    };
    socket.on("data", onHead);
    socket.on("error", () => {});
  });

  emitter.listen = (...args) => (server.listen(...args), emitter);
  emitter.close = (cb) => server.close(cb);
  emitter.address = () => server.address();
  emitter._server = server;
  return emitter;
}

function reqInfo(reqText) {
  const firstLine = reqText.split("\r\n")[0] || "";
  const path = firstLine.split(" ")[1] || "/";
  const headers = {};
  for (const line of reqText.split("\r\n").slice(1)) {
    const i = line.indexOf(":");
    if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return { path, headers };
}
