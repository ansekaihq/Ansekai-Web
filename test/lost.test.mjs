import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import { afterEach, beforeEach, test } from "node:test";

import { createClient, memoryStorage } from "../dist/index.js";

// Calls and files whose answer never comes: what goes again, what doesn't, and what the game hears

test("over http a write that reached the server goes once and says so, one that never left says that too", async (t) => {
  const came = [];
  const server = createServer((socket) => {
    socket.on("error", () => {});
    socket.on("data", (data) => {
      const path = String(data).split(" ")[1];

      came.push(path);

      if (path === "/api/network/home" || path === "/api/players/guest") {
        const body = path === "/api/players/guest" ? '{"token":"t","player":{"id":"1"}}' : '{"home":""}';

        socket.end(`HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: ${body.length}\r\n\r\n${body}`);
      } else {
        socket.destroy();
      }
    });
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  const ansekai = createClient({ url: `http://127.0.0.1:${server.address().port}`, gameKey: "key", storage: memoryStorage(), timeoutMs: 2000 });

  t.after(() => server.close());
  await ansekai.auth.guest();
  await assert.rejects(ansekai.data.increment("coins", 100), { code: "connection_lost", unsure: true });
  assert.equal(came.filter((path) => path === "/api/data/increment").length, 1);

  server.close();
  await assert.rejects(ansekai.data.increment("coins", 100), { code: "network_error", unsure: false });
});

// A server of files: it takes the whole body, or closes after its first piece, and answers nothing
class FileSocket extends EventTarget {
  static all = [];
  static early = false;
  OPEN = 1;
  readyState = 1;
  bufferedAmount = 0;
  bytes = 0;

  constructor(url) {
    super();
    this.url = url;
    FileSocket.all.push(this);
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
  }

  send(data) {
    if (typeof data === "string") {
      // The question whether a WebSocket gets through at all
      if (data === "[]") {
        FileSocket.all.splice(FileSocket.all.indexOf(this), 1);
        queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", { data: '{"status":400,"headers":{},"body":{"error":"bad_request"}}' })));
      }

      this.size = JSON.parse(data).size;

      return;
    }

    this.bytes += data.length;

    if (FileSocket.early || this.bytes === this.size) {
      queueMicrotask(() => this.close());
    }
  }

  close() {
    if (this.readyState === 1) {
      this.readyState = 3;
      queueMicrotask(() => this.dispatchEvent(new Event("close")));
    }
  }
}

const realSocket = globalThis.WebSocket;

beforeEach(() => {
  FileSocket.all = [];
  globalThis.WebSocket = FileSocket;
});

afterEach(() => {
  globalThis.WebSocket = realSocket;
});

test("a file that left whole goes once, one that didn't goes over http", async () => {
  const stored = [];
  const fetch = async (url) => {
    const path = new URL(url).pathname;

    if (path === "/api/storage/upload") {
      stored.push(path);
    }

    const body = { "/api/network/home": { home: "" }, "/api/players/guest": { token: "t", player: { id: "1" } }, "/api/storage/upload": { file: { id: "over http" } } }[path] ?? { files: [], folders: [], next: null };

    return new Response(JSON.stringify(body), { headers: path.startsWith("/api/storage") ? { "X-Ansekai-Files": "websocket" } : {} });
  };
  const ansekai = createClient({ url: "http://game.test", gameKey: "key", storage: memoryStorage(), fetch });

  await ansekai.auth.guest();
  await ansekai.storage.list();

  FileSocket.early = false;
  await assert.rejects(ansekai.storage.upload(new Uint8Array(100000), { name: "a" }), { code: "connection_lost", unsure: true });
  assert.equal(FileSocket.all.length, 1);
  assert.equal(stored.length, 0);

  FileSocket.early = true;
  assert.equal((await ansekai.storage.upload(new Uint8Array(100000), { name: "a" })).id, "over http");
  assert.equal(stored.length, 1);
});
