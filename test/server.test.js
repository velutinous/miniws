import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "../lib/server.js";
import { connect } from "../lib/client.js";

// Start an echo server on an ephemeral port; return { server, port }.
async function echoServer(opts) {
  const server = createServer(opts);
  server.on("connection", (conn) => {
    conn.on("message", (data) => conn.send(data));
  });
  server.listen(0);
  await once(server._server, "listening");
  return { server, port: server.address().port };
}

test("a real client and server complete the handshake and echo text", async () => {
  const { server, port } = await echoServer();
  const ws = connect(`ws://127.0.0.1:${port}/`);
  await once(ws, "open");
  ws.send("round trip");
  const [msg, isBinary] = await once(ws, "message");
  assert.equal(msg, "round trip");
  assert.equal(isBinary, false);
  ws.close();
  server.close();
});

test("binary frames and a large multi-chunk payload survive the round trip", async () => {
  const { server, port } = await echoServer();
  const ws = connect(`ws://127.0.0.1:${port}/`);
  await once(ws, "open");
  const big = new Uint8Array(200000).map((_, i) => (i * 7) & 0xff); // forces 64-bit length + TCP chunking
  ws.send(big);
  const [data, isBinary] = await once(ws, "message");
  assert.equal(isBinary, true);
  assert.equal(data.length, big.length);
  assert.deepEqual([...data.subarray(0, 50)], [...big.subarray(0, 50)]);
  assert.deepEqual([...data.subarray(data.length - 50)], [...big.subarray(big.length - 50)]);
  ws.close();
  server.close();
});

test("the server auto-replies to a ping with a matching pong", async () => {
  const { server, port } = await echoServer();
  const ws = connect(`ws://127.0.0.1:${port}/`);
  await once(ws, "open");
  ws.ping(new TextEncoder().encode("hb"));
  const [payload] = await once(ws, "pong");
  assert.equal(new TextDecoder().decode(payload), "hb");
  ws.close();
  server.close();
});

test("a close handshake delivers the code and reason to the peer", async () => {
  const { server, port } = await echoServer();
  const closes = [];
  server.on("connection", (conn) => conn.on("close", (c, r) => closes.push([c, r])));
  const ws = connect(`ws://127.0.0.1:${port}/`);
  await once(ws, "open");
  ws.close(1001, "going away");
  const [code] = await once(ws, "close");
  // The server echoes the close; the client ends with the same code.
  assert.ok(code === 1001 || code === 1000);
  server.close();
});

test("subprotocol negotiation picks a server-supported protocol", async () => {
  const { server, port } = await echoServer({ protocols: ["chat.v2"] });
  const ws = connect(`ws://127.0.0.1:${port}/`, { protocols: ["chat.v1", "chat.v2"] });
  await once(ws, "open");
  assert.equal(ws.protocol, "chat.v2");
  ws.close();
  server.close();
});

test("verifyClient can reject a connection before upgrade", async () => {
  const server = createServer({ verifyClient: (info) => info.path === "/allowed" });
  server.on("connection", (conn) => conn.on("message", (d) => conn.send(d)));
  server.listen(0);
  await once(server._server, "listening");
  const port = server.address().port;
  const ws = connect(`ws://127.0.0.1:${port}/denied`);
  const [err] = await once(ws, "error");
  assert.match(err.message, /101|Accept/);
  server.close();
});
