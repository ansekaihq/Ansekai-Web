import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";

import { createClient, memoryStorage } from "../dist/index.js";

// Networks that let a connection open and swallow what goes on it, against a server of the test with real sockets

const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A frame of a server, and the texts of the masked frames a client sent
function frame(text) {
  const size = Buffer.byteLength(text);

  return Buffer.concat([size < 126 ? Buffer.from([0x81, size]) : Buffer.from([0x81, 126, size >> 8, size & 255]), Buffer.from(text)]);
}

function texts(state, data) {
  const found = [];

  state.rest = Buffer.concat([state.rest, data]);

  for (;;) {
    const short = state.rest[1] & 0x7f;
    const head = short === 126 ? 4 : 2;
    const size = short === 126 && state.rest.length >= 4 ? state.rest.readUInt16BE(2) : short;

    if (state.rest.length < head + 4 + size || state.rest.length < 2) {
      return found;
    }

    const mask = state.rest.subarray(head, head + 4);

    if ((state.rest[0] & 0x0f) === 1) {
      found.push(Buffer.from(state.rest.subarray(head + 4, head + 4 + size).map((byte, index) => byte ^ mask[index % 4])).toString());
    }

    state.rest = state.rest.subarray(head + 4 + size);
  }
}

// It counts the calls that reach it over HTTP and WebSocket. on.wish is the connection every module asks for, on.udp and on.socket say what happens there
async function serve(t, on, timeoutMs = 6000) {
  const udp = createSocket("udp4");
  const came = { calls: [], sessions: 0, sockets: 0, joins: 0, tickets: [] };
  const sockets = new Set();
  let files = 0;
  const server = createServer(async (request, response) => {
    const path = new URL(request.url, "http://localhost").pathname;
    let text = "";

    for await (const chunk of request) {
      text += chunk;
    }

    const say = (body, status = 200, headers = {}) => response.writeHead(status, headers).end(JSON.stringify(body));

    if (path === "/api/network/home") {
      return say({}, 404);
    }

    if (path === "/api/players/login") {
      return say({ token: "abc", player: { id: "1", email: "hero@example.com" }, expiresAt: null });
    }

    if (path === "/api/link/session" || path === "/api/rooms/link") {
      came.sessions++;

      if (on.noLink) {
        return say({ error: "tls_required" }, 403);
      }

      return say({ sessionId: "21".repeat(16), key: "42".repeat(32), encryption: "chacha20_poly1305", tcpPort: 1, udpPort: udp.address().port });
    }

    if (path === "/api/rooms/join") {
      came.joins++;
      return say({ ticket: `t${came.joins}`, room: { id: "r1", format: "json", connection: { mode: on.room ?? "udp", keyExchange: "tls", encryption: "chacha20_poly1305" } }, webtransport: null });
    }

    if (on.strict) {
      return say({ error: "wrong_connection" }, 403, { "X-Ansekai-Protocol": on.wish, "X-Ansekai-Browser": "websocket" });
    }

    came.calls.push(path.replace("/api/", "").replace("/", "."));

    if (path === "/api/storage/file") {
      return on.halfFile ? on.halfFile(response.writeHead(200, { "Content-Length": "18" })) : response.end("over http");
    }

    if (on.files) {
      return say(path === "/api/storage/upload" ? { file: { id: "over http" } } : { files: [], folders: [], next: null }, 200, { "X-Ansekai-Files": on.files });
    }

    say({}, 200, { "X-Ansekai-Protocol": on.wish, "X-Ansekai-Browser": "websocket" });
  });

  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
  });
  server.on("upgrade", (request, socket) => {
    const accept = createHash("sha1").update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    const state = { rest: Buffer.alloc(0) };

    if (on.file && request.url.startsWith("/api/socket/file")) {
      files++;

      // The first one is only asked whether anybody is there
      if (on.closed && files > on.closed) {
        return socket.destroy();
      }

      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      socket.on("data", (data) => {
        for (const text of texts(state, data)) {
          // The question whether anybody is heard, or the head of a file
          if (text === "[]") {
            socket.write(frame('{"status":400,"headers":{},"body":{"error":"bad_request"}}'));
          } else {
            void on.file(socket);
          }
        }
      });
      return;
    }

    came.sockets++;
    came.tickets.push(new URL(request.url, "http://localhost").searchParams.get("ticket"));
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.on("data", (data) => {
      for (const text of on.socket === "silent" ? [] : texts(state, data)) {
        if (on.deafRoom && !text.includes('"hello"')) {
          continue;
        }

        const message = JSON.parse(text);

        // What a new connection asks is a list and no call
        if (Array.isArray(message)) {
          socket.write(frame('{"id":null,"reply":{"status":400,"body":{"error":"invalid_request"}}}'));
          continue;
        }

        const { id, method, type } = message;

        if (method) {
          came.calls.push(method);
        }

        socket.write(frame(JSON.stringify({ id, reply: { status: 200, body: type === "hello" ? { room: "r1", players: ["1"] } : {}, ...(method ? { protocol: on.wish, browser: ["websocket"] } : {}) } })));
      }
    });
  });

  udp.bind(0, "127.0.0.1");
  server.listen(0, "127.0.0.1");
  await Promise.all([once(udp, "listening"), once(server, "listening")]);

  const ansekai = createClient({ url: `http://127.0.0.1:${server.address().port}`, gameKey: "key", storage: memoryStorage(), timeoutMs });

  t.after(() => {
    ansekai.close();
    udp.close();
    server.close();
    sockets.forEach((socket) => socket.destroy());
  });
  await ansekai.auth.login("hero@example.com", "a good password");

  return { ansekai, came };
}

test("on a network that swallows udp every write arrives once, and none waits long", async (t) => {
  const { ansekai, came } = await serve(t, { wish: "udp" });
  let slowest = 0;

  for (let turn = 0; turn < 6; turn++) {
    const began = performance.now();

    await ansekai.data.increment("coins", 1);
    slowest = Math.max(slowest, performance.now() - began);
    await later(700);
  }

  assert.equal(came.calls.filter((method) => method === "data.increment").length, 6);
  assert.ok(slowest < 1500, `the slowest write took ${Math.round(slowest)} ms`);

  // The udp session was tried once for auth and data together or once for each, then it rests and the WebSocket stands in
  assert.ok(came.sessions <= 2, `${came.sessions} sessions`);
  assert.equal(ansekai.protocolOf("data"), "websocket");
});

test("where a proxy opens the WebSocket and swallows it, HTTP goes on", async (t) => {
  const { ansekai, came } = await serve(t, { wish: "websocket", socket: "silent" });

  for (let turn = 0; turn < 6; turn++) {
    await ansekai.data.increment("coins", 1);
    await later(700);
  }

  assert.equal(came.calls.filter((method) => method === "data.increment").length, 6);
  assert.ok(came.sockets <= 2, `${came.sockets} sockets`);
  assert.equal(ansekai.protocolOf("data"), "http");
});

test("a module that takes nothing but udp has its first calls on what stands in, all of them once", async (t) => {
  const { ansekai, came } = await serve(t, { wish: "udp", strict: true });
  const began = performance.now();

  await Promise.all([ansekai.data.increment("coins", 1), ansekai.data.increment("coins", 1)]);
  assert.ok(performance.now() - began < 4500);
  assert.equal(came.calls.filter((method) => method === "data.increment").length, 2);
});

test("realtime hears over the WebSocket where udp is swallowed", async (t) => {
  const { ansekai, came } = await serve(t, { wish: "udp" });

  await ansekai.realtime.get("a").catch(() => {});
  ansekai.realtime.subscribe("a", () => {});

  for (let turn = 0; turn < 60 && !came.calls.includes("realtime.subscribe"); turn++) {
    await later(100);
  }

  assert.ok(came.calls.includes("realtime.subscribe"));
  assert.equal(ansekai.protocolOf("realtime"), "websocket");
});

test("a room on a network that swallows udp is joined over its WebSocket with a ticket of its own, and nobody hears that it was lost", async (t) => {
  const { ansekai, came } = await serve(t, { wish: "http" });
  let lost = 0;

  // The second join knows already that nobody is heard over udp here
  for (const most of [5500, 1000]) {
    const began = performance.now();
    const room = await ansekai.rooms.join("r1", { format: "json" });

    room.on("lost", () => lost++);
    assert.ok(performance.now() - began < most, `${Math.round(performance.now() - began)} ms`);
    assert.deepEqual(room.players, ["1"]);
  }

  assert.equal(came.joins, 3);
  assert.equal(came.sessions, 1);
  assert.deepEqual(came.tickets, ["t2", "t3"]);
  await later(300);
  assert.equal(lost, 0);
});

test("a room whose link the server doesn't give is joined over its WebSocket", async (t) => {
  const { ansekai, came } = await serve(t, { wish: "http", noLink: true });
  const room = await ansekai.rooms.join("r1", { format: "json" });

  assert.equal(room.protocol, "websocket");
  assert.equal(came.sessions, 1);
});

test("a room whose WebSocket opens and stays silent ends the join", { timeout: 20000 }, async (t) => {
  const { ansekai } = await serve(t, { wish: "http", socket: "silent", room: "websocket" });

  await assert.rejects(ansekai.rooms.join("r1", { format: "json" }), { code: "timeout" });
});

test("a file isn't given to a WebSocket that opens and stays silent, it goes over HTTP once", async (t) => {
  const { ansekai, came } = await serve(t, { wish: "http", socket: "silent", files: "websocket" });

  await ansekai.storage.list();

  for (let turn = 0; turn < 2; turn++) {
    assert.equal((await ansekai.storage.upload(new Uint8Array(1000), { name: "a" })).id, "over http");
  }

  assert.equal(came.calls.filter((method) => method === "storage.upload").length, 2);
  assert.equal(came.sockets, 1);
});

test("a call to a room that fell silent ends with its time", async (t) => {
  const { ansekai } = await serve(t, { wish: "http", noLink: true, deafRoom: true }, 1000);
  const room = await ansekai.rooms.join("r1", { format: "json" });

  await assert.rejects(room.send({ any: 1 }), { code: "timeout", unsure: true });
});

test("a download isn't given to a WebSocket that opens and stays silent, HTTP takes it soon and the next one at once", async (t) => {
  const { ansekai, came } = await serve(t, { wish: "http", socket: "silent", files: "websocket" });

  await ansekai.storage.list();

  for (const most of [3500, 700]) {
    const began = performance.now();

    assert.equal(new TextDecoder().decode(await ansekai.storage.download("f")), "over http");
    assert.ok(performance.now() - began < most, `${Math.round(performance.now() - began)} ms`);
  }

  assert.equal(came.sockets, 1);
});

test("a download that gets no first answer ends with the time of a call and goes over HTTP", async (t) => {
  const { ansekai } = await serve(t, { wish: "http", files: "websocket", file: () => {} }, 1500);

  await ansekai.storage.list();

  const began = performance.now();

  assert.equal(new TextDecoder().decode(await ansekai.storage.download("f")), "over http");
  assert.ok(performance.now() - began < 4000);
});

// The clock of the client runs faster by this much, and it looks at a file as much more often: one may stand still for two minutes
function hurry(t, times) {
  const real = performance.now.bind(performance);
  const interval = globalThis.setInterval;
  const from = real();

  performance.now = () => from + (real() - from) * times;
  globalThis.setInterval = (run, ms) => interval(run, ms / times);
  t.after(() => {
    performance.now = real;
    globalThis.setInterval = interval;
  });
}

test("an upload on a WebSocket that dies under it ends one day and says that it may have run", async (t) => {
  const { ansekai } = await serve(t, { wish: "http", files: "websocket", file: () => {} });

  await ansekai.storage.list();
  hurry(t, 40);
  await assert.rejects(ansekai.storage.upload(new Uint8Array(1000), { name: "a" }), { code: "timeout", unsure: true });
});

test("a download over HTTP that stops in the middle ends one day too", async (t) => {
  const { ansekai } = await serve(t, { wish: "http", halfFile: (response) => response.write("only this") });

  hurry(t, 40);
  await assert.rejects(ansekai.storage.download("f"), { code: "timeout" });
});

test("a file goes on after a network that was away for more than a minute, over HTTP and on a WebSocket", async (t) => {
  const quiet = 70000 / 40;
  const { ansekai } = await serve(t, {
    wish: "http",
    halfFile: async (response) => {
      response.write("first half");
      await later(quiet);
      response.end("and rest");
    },
  });
  const socket = await serve(t, {
    wish: "http",
    files: "websocket",
    file: async (taken) => {
      await later(quiet);
      taken.write(frame(JSON.stringify({ status: 201, headers: {}, body: { file: { id: "over ws" } } })));
    },
  });

  await socket.ansekai.storage.list();
  hurry(t, 40);

  const [bytes, file] = await Promise.all([ansekai.storage.download("f"), socket.ansekai.storage.upload(new Uint8Array(200000), { name: "a" })]);

  assert.equal(new TextDecoder().decode(bytes), "first halfand rest");
  assert.equal(file.id, "over ws");
});

test("an empty file whose WebSocket never opened goes over HTTP", async (t) => {
  const { ansekai } = await serve(t, { wish: "http", files: "websocket", file: () => {}, closed: 1 });

  await ansekai.storage.list();
  assert.equal((await ansekai.storage.upload(new Uint8Array(0), { name: "a" })).id, "over http");
});

test("the first write after a quiet time isn't given to a connection that is gone", async (t) => {
  const on = { wish: "websocket" };
  const { ansekai, came } = await serve(t, on);

  await ansekai.data.increment("coins", 1);
  await later(300);
  assert.equal(ansekai.protocolOf("data"), "websocket");

  // The device slept for a minute and the network forgot its connections meanwhile
  const real = performance.now.bind(performance);

  performance.now = () => real() + 60000;
  t.after(() => {
    performance.now = real;
  });
  on.socket = "silent";
  await ansekai.data.increment("coins", 1);
  assert.equal(came.calls.filter((method) => method === "data.increment").length, 2);
});

test("a slow file that still moves is never cut", async (t) => {
  const { ansekai } = await serve(t, {
    wish: "http",
    files: "websocket",
    // A piece every 90 seconds on the clock of the client
    file: async (socket) => {
      await later(100);
      socket.write(frame(JSON.stringify({ status: 200, headers: {}, body: null, length: 3 })));

      for (const byte of "abc") {
        await later(90000 / 40);
        socket.write(Buffer.concat([Buffer.from([0x82, 1]), Buffer.from(byte)]));
      }
    },
  });

  await ansekai.storage.list();
  hurry(t, 40);
  assert.equal(new TextDecoder().decode(await ansekai.storage.download("f")), "abc");
});

test("a call to a module that takes nothing the network lets through ends in its time", async (t) => {
  const { ansekai, came } = await serve(t, { wish: "udp", strict: true, socket: "silent" }, 2500);
  const began = performance.now();
  const calls = await Promise.allSettled(Array.from({ length: 6 }, () => ansekai.data.increment("coins", 1)));

  assert.ok(performance.now() - began < 3000, `${Math.round(performance.now() - began)} ms`);
  assert.ok(calls.every((call) => call.reason?.code === "wrong_connection"));
  assert.equal(came.sessions, 1);
});

test("a client that closes while a connection opens keeps none", async (t) => {
  const { ansekai, came } = await serve(t, { wish: "websocket" });

  await ansekai.data.increment("coins", 1);
  ansekai.close();
  await later(500);
  assert.ok(came.sockets <= 2);
  assert.equal(ansekai.protocolOf("data"), "http");
});
