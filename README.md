# miniws

**A WebSocket server and client, built from the bytes up.** No `ws`, no libraries —
miniws does the [RFC 6455](https://www.rfc-editor.org/rfc/rfc6455) opening handshake,
frames and masks every message by hand, and even carries its own from-scratch SHA-1 for
the handshake digest. It runs on raw TCP sockets in Node, and the framing code runs
unchanged in the browser.

🔎 **Live demo — [watch a WebSocket frame become its exact bytes](https://velutinous.github.io/miniws/demo/)**

```js
import { createServer, connect } from "miniws";

// A broadcast chat server, in six lines.
const clients = new Set();
const server = createServer();
server.on("connection", (conn) => {
  clients.add(conn);
  conn.on("message", (msg) => { for (const c of clients) if (c !== conn) c.send(msg); });
  conn.on("close", () => clients.delete(conn));
});
server.listen(8080);
```

```bash
$ miniws chat --port 8080
miniws chat server listening on ws://localhost:8080
```

Then, from any browser console:

```js
const ws = new WebSocket("ws://localhost:8080");
ws.onmessage = (e) => console.log(e.data);
ws.onopen = () => ws.send("hello from the browser");
```

## Why

WebSocket feels like magic: you call `new WebSocket(url)` and messages just flow. Underneath
it is a small, legible protocol — an HTTP upgrade sealed with a SHA-1 of the client's key,
then length-prefixed frames with a 4-byte XOR mask. miniws implements that protocol in a few
hundred lines you can actually read, and a demo that shows the bytes the browser hides.

## What's inside

| Module | What it does |
|---|---|
| `lib/frame.js` | Encode/decode frames (RFC 6455 §5): FIN, opcodes, the 7/16/64-bit length forms, masking, fragmentation. Pure `Uint8Array` — runs in the browser. |
| `lib/handshake.js` | The opening handshake (§4): validates the upgrade request and computes `Sec-WebSocket-Accept`. |
| `lib/sha1.js` | SHA-1 (RFC 3174) from scratch, so the handshake needs no crypto library and works in the browser too. |
| `lib/server.js` | A server on Node `net`: handshake, frame buffering across TCP chunks, fragmentation reassembly, auto-pong, and the close handshake. |
| `lib/client.js` | A matching client that masks every frame and verifies the server's accept value. |
| `bin/miniws.js` | A CLI: `miniws echo` or `miniws chat`. |

## Install

```bash
npm install -g miniws     # the CLI
npm install miniws        # the library
```

Node ≥ 20. Zero dependencies.

## Library

```js
import {
  createServer, connect,          // transport (Node)
  encodeFrame, decodeFrame,       // the frame codec (browser-safe)
  acceptKey, sha1,                // the handshake pieces
} from "miniws";

// Compute a handshake accept value yourself:
acceptKey("dGhlIHNhbXBsZSBub25jZQ==");   // "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="

// Build the exact bytes of a masked text frame:
encodeFrame({ opcode: 0x1, payload: "Hi", mask: true });
```

A `Connection` (server side) and a `Client` both emit `message`, `ping`, `pong`, `close`
and `error`, and expose `send`, `ping` and `close(code, reason)`.

## What it is not

Not a drop-in replacement for `ws`, and not a full Autobahn-passing implementation: there are
no extensions (no `permessage-deflate`), no TLS (`wss://`) — put it behind a terminating proxy
for that — and no browser-side transport (the browser already has `WebSocket`; miniws brings
the framing so you can *see* it). It is a correct, readable, dependency-free take on the core
protocol, with a server, a client, a CLI and a live demo.

## Tests

```bash
npm test     # node --test — 19 tests
```

The suite checks SHA-1 against the RFC 3174 vectors, the handshake against the RFC 6455 §1.3
worked example, framing against the §5.7 byte-for-byte examples and across every length
boundary, and stands up a real server and client that talk over TCP — echo, a 200 KB binary
message split across chunks, ping/pong, the close handshake, and subprotocol negotiation.

## License

MIT © Luca
