import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";

import { openSocket } from "../dist/websocket.js";

const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A frame of a server, short ones only
const frame = (kind, text) => Buffer.concat([Buffer.from([0x80 | kind, text.length]), Buffer.from(text)]);

// The kind and the text of a short frame of a client, it is masked
function read(data) {
  const mask = data.subarray(2, 6);

  return { kind: data[0] & 0x0f, text: Buffer.from(data.subarray(6, 6 + (data[1] & 0x7f)).map((byte, index) => byte ^ mask[index % 4])).toString() };
}

test("a quiet socket answers the ping of the server, and a message that can't be read doesn't end it", async (t) => {
  const server = createServer();

  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  const upgraded = new Promise((resolve) =>
    server.once("upgrade", (request, socket) => {
      const accept = createHash("sha1").update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");

      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      resolve(socket);
    }),
  );
  const url = `http://127.0.0.1:${server.address().port}`;
  const opened = openSocket({ url, origin: url, gameKey: "key", timeoutMs: 1000 }, "realtime");
  const socket = await upgraded;
  const heard = [];

  // What a new connection asks before it takes a call
  assert.equal(read((await once(socket, "data"))[0]).text, "[]");
  socket.write(frame(0x1, '{"id":null,"reply":{"status":400,"body":{}}}'));

  const transport = await opened;

  t.after(() => {
    transport.close();
    socket.destroy();
    server.close();
  });
  transport.listen({ push: (text) => heard.push(text), lost: () => heard.push("lost") });

  const pong = once(socket, "data");

  socket.write(frame(0x9, "still here"));
  assert.deepEqual(read((await pong)[0]), { kind: 0xa, text: "still here" });

  socket.write(frame(0x1, "{broken"));
  socket.write(frame(0x1, "null"));
  socket.write(frame(0x1, '{"event":"change"}'));
  await later(20);
  assert.deepEqual(heard, ['{"event":"change"}']);
});
