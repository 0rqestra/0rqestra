/* eslint-disable @typescript-eslint/no-require-imports -- a plain script, run by node as it is, with no build and nothing to install */
// A multiplayer game server with nothing to install: every player sends where they are, and every other player is told.
// A minimal WebSocket (RFC 6455) in the standard library, so the test needs no package.
const http = require("node:http");
const crypto = require("node:crypto");
const players = new Map();
let next = 1;

const frame = (text) => {
  const body = Buffer.from(text);
  const head = body.length < 126 ? Buffer.from([0x81, body.length]) : Buffer.from([0x81, 126, body.length >> 8, body.length & 255]);
  return Buffer.concat([head, body]);
};

const server = http.createServer((req, res) => {
  if (req.url === "/players") return res.end(JSON.stringify({ players: players.size }));
  res.setHeader("content-type", "text/html");
  res.end("<!doctype html><title>Game</title><canvas id=c></canvas><script>const ws=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/play');ws.onmessage=e=>console.log(e.data)</script>");
});

server.on("upgrade", (req, socket) => {
  const key = req.headers["sec-websocket-key"];
  if (!key || req.url.split("?")[0] !== "/play") return socket.destroy();
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: ${crypto.createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64")}\r\n\r\n`);
  const id = next++;
  players.set(id, socket);
  socket.write(frame(JSON.stringify({ hello: id, players: players.size })));
  let buffer = Buffer.alloc(0);
  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (buffer.length < 2) return;
      const op = buffer[0] & 15;
      let len = buffer[1] & 127;
      let at = 2;
      if (len === 126) { if (buffer.length < 4) return; len = buffer.readUInt16BE(2); at = 4; }
      const masked = (buffer[1] & 128) !== 0;
      if (buffer.length < at + (masked ? 4 : 0) + len) return;
      const mask = masked ? buffer.subarray(at, at + 4) : null;
      at += masked ? 4 : 0;
      const payload = Buffer.from(buffer.subarray(at, at + len));
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
      buffer = buffer.subarray(at + len);
      if (op === 8) return socket.end();
      if (op === 1) for (const [other, s] of players) if (other !== id) s.write(frame(JSON.stringify({ from: id, move: JSON.parse(payload.toString()) })));
    }
  });
  const gone = () => players.delete(id);
  socket.on("close", gone);
  socket.on("error", gone);
});
server.listen(Number(process.env.PORT) || 3000, process.env.HOST || "0.0.0.0", () => console.log(`listening ${server.address().port}`));
