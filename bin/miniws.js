#!/usr/bin/env node
// miniws — run a WebSocket server built from scratch.
//
//   miniws echo [--port 8080]       Echo every message back to its sender.
//   miniws chat [--port 8080]       Broadcast every message to all clients.
//
// Connect from a browser console:  new WebSocket("ws://localhost:8080")

import { createServer } from "../lib/server.js";

const args = process.argv.slice(2);
const mode = args[0] === "chat" ? "chat" : args[0] === "echo" ? "echo" : null;
if (!mode || args.includes("-h") || args.includes("--help")) {
  console.log(`miniws — a WebSocket server built from scratch (RFC 6455)

  miniws echo [--port N]   echo each message back to the sender
  miniws chat [--port N]   broadcast each message to every connected client

Then, from any browser console or another miniws:
  const ws = new WebSocket("ws://localhost:8080");
  ws.onmessage = (e) => console.log(e.data);
  ws.onopen = () => ws.send("hello");`);
  process.exit(mode ? 0 : 1);
}

const pIdx = args.findIndex((a) => a === "--port" || a === "-p");
const port = pIdx !== -1 ? Number(args[pIdx + 1]) : 8080;

const clients = new Set();
const server = createServer();

server.on("connection", (conn, req) => {
  clients.add(conn);
  const who = `${req.headers.host || "?"}${req.path}`;
  console.log(`+ client connected (${who}) — ${clients.size} online`);
  if (mode === "chat") broadcast(`* someone joined — ${clients.size} online`, conn);

  conn.on("message", (data, isBinary) => {
    const text = isBinary ? `<${data.length} binary bytes>` : data;
    console.log(`  ${who}: ${text}`);
    if (mode === "echo") conn.send(data);
    else broadcast(isBinary ? data : String(text), conn);
  });
  conn.on("close", (code, reason) => {
    clients.delete(conn);
    console.log(`- client left (${code}${reason ? " " + reason : ""}) — ${clients.size} online`);
    if (mode === "chat") broadcast(`* someone left — ${clients.size} online`);
  });
  conn.on("error", () => {});
});

function broadcast(msg, except) {
  for (const c of clients) if (c !== except) c.send(msg);
}

server.listen(port, () => {
  console.log(`miniws ${mode} server listening on ws://localhost:${port}`);
  console.log("press Ctrl-C to stop");
});
