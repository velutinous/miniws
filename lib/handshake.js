// WebSocket opening handshake (RFC 6455 §4). Zero dependencies, browser-safe.
import { sha1 } from "./sha1.js";

// The magic GUID a server appends to the client's key before hashing (§1.3).
export const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

const te = new TextEncoder();

function base64(bytes) {
  if (typeof btoa === "function") {
    let s = "";
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s);
  }
  return Buffer.from(bytes).toString("base64"); // Node fallback
}

/**
 * Compute Sec-WebSocket-Accept for a client's Sec-WebSocket-Key.
 * accept = base64( sha1( key + WS_GUID ) )   (RFC 6455 §4.2.2 step 5)
 */
export function acceptKey(key) {
  return base64(sha1(te.encode(key + WS_GUID)));
}

/** Parse an HTTP request head (the text up to the blank line) into method, path, headers. */
export function parseHttpHead(text) {
  const lines = text.split("\r\n");
  const [method, path, version] = lines[0].split(" ");
  const headers = {};
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) break;
    const idx = lines[i].indexOf(":");
    if (idx === -1) continue;
    headers[lines[i].slice(0, idx).trim().toLowerCase()] = lines[i].slice(idx + 1).trim();
  }
  return { method, path, version, headers };
}

/**
 * Validate an upgrade request and build the 101 response.
 * Returns { ok:true, response } or { ok:false, status, reason }.
 */
export function handshakeResponse(reqText, { protocols } = {}) {
  const { method, headers } = parseHttpHead(reqText);
  if (method !== "GET") return { ok: false, status: 405, reason: "method must be GET" };
  if ((headers.upgrade || "").toLowerCase() !== "websocket")
    return { ok: false, status: 400, reason: "missing Upgrade: websocket" };
  if (!/\bupgrade\b/i.test(headers.connection || ""))
    return { ok: false, status: 400, reason: "missing Connection: Upgrade" };
  const key = headers["sec-websocket-key"];
  if (!key) return { ok: false, status: 400, reason: "missing Sec-WebSocket-Key" };
  if (headers["sec-websocket-version"] !== "13")
    return { ok: false, status: 426, reason: "unsupported Sec-WebSocket-Version (need 13)" };

  const lines = [
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${acceptKey(key)}`,
  ];

  // Optional subprotocol negotiation: echo the first offered protocol we support.
  let chosen;
  const offered = (headers["sec-websocket-protocol"] || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (protocols && protocols.length && offered.length) {
    chosen = offered.find((p) => protocols.includes(p));
    if (chosen) lines.push(`Sec-WebSocket-Protocol: ${chosen}`);
  }

  return { ok: true, response: lines.join("\r\n") + "\r\n\r\n", protocol: chosen, key };
}
