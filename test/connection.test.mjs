import assert from "node:assert/strict";
import { test } from "node:test";

import { createClient, memoryStorage } from "../dist/index.js";
import { AnsekaiError } from "../dist/errors.js";
import { Connection } from "../dist/transport.js";

// Which connection a module gets after one failed, for it or for all, and when it is tried again

const later = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

// The clock of the client goes on by this much
function skip(t) {
  const real = performance.now.bind(performance);
  let more = 0;

  performance.now = () => real() + more;
  t.after(() => {
    performance.now = real;
  });

  return (ms) => (more += ms);
}

// A server over HTTP that sends every module to tcp with a WebSocket behind it, open says what happens there
function modules(open) {
  const opened = [];
  const answer = async (call) => ({ body: call.method, protocol: "tcp", browser: ["websocket"] });
  const connection = new Connection(
    { protocol: "http", close() {}, send: answer },
    async (protocol, module) => {
      opened.push(`${module} ${protocol}`);
      open(protocol, module);

      return { protocol, close() {}, listen() {}, send: answer };
    },
    ["websocket", "tcp", "udp"],
  );

  return { connection, opened };
}

test("an answer that refuses a connection to one module leaves it to the others", async () => {
  for (const error of [new AnsekaiError("rate_limited", 429, 1), new AnsekaiError("invalid_public_key", 400), new AnsekaiError("unsupported_encryption")]) {
    const { connection, opened } = modules((protocol, module) => {
      if (protocol === "tcp" && module === "data") {
        throw error;
      }
    });

    for (const method of ["data.get", "cache.get", "data.get", "cache.get"]) {
      await connection.send({ method });
      await later();
    }

    assert.equal(connection.protocolOf("data"), "websocket", error.code);
    assert.equal(connection.protocolOf("cache"), "tcp", error.code);
    assert.deepEqual(opened, ["data tcp", "data websocket", "cache tcp"], error.code);
  }
});

test("a connection the network swallows isn't tried for the other modules, and again after a minute", async (t) => {
  const forward = skip(t);
  let blocked = true;
  const { connection, opened } = modules((protocol) => {
    if (protocol === "tcp" && blocked) {
      throw new AnsekaiError("no_answer");
    }
  });

  for (const method of ["data.get", "cache.get", "data.get"]) {
    await connection.send({ method });
    await later();
  }

  assert.deepEqual(opened, ["data tcp", "data websocket", "cache websocket"]);
  blocked = false;
  forward(61000);
  await connection.send({ method: "data.get" });
  await later();
  assert.equal(connection.protocolOf("data"), "tcp");
});

test("a connection that falls silent again and again rests longer each time, and shortly again after one that worked for long", async (t) => {
  const forward = skip(t);
  const opened = [];
  let events;
  const answer = async (call) => ({ body: call.method, protocol: "tcp", browser: ["websocket"] });
  const connection = new Connection(
    { protocol: "http", close() {}, send: answer },
    async (protocol) => {
      if (protocol === "tcp") {
        opened.push(Math.round(performance.now() / 1000));
      }

      return { protocol, close() {}, send: answer, quietMs: () => 10000, listen: (given) => protocol === "tcp" && given && (events = given) };
    },
    ["websocket", "tcp"],
  );
  // Asked every ten seconds, how long until tcp is tried again
  const wait = async () => {
    const before = opened.length;
    const began = performance.now();

    while (opened.length === before && performance.now() - began < 20 * 60000) {
      await connection.send({ method: "data.get" });
      await later(1);
      forward(10000);
    }

    return Math.round((performance.now() - began) / 60000);
  };
  const waits = [];

  await wait();

  for (let turn = 0; turn < 6; turn++) {
    // Three calls waited in vain on the same connection
    events.lost(true);
    events.lost(true);
    events.lost(true);
    waits.push(await wait());
  }

  assert.deepEqual(waits, [1, 2, 4, 8, 15, 15]);
  forward(10 * 60000);
  events.lost(true);
  assert.equal(await wait(), 1);
  connection.close();
});

// A WebTransport of the browser whose first answers take as long as slow says, against a server that only speaks HTTP and WebTransport beside it
function browser(t, slow, info = async () => new Response(JSON.stringify({ webtransport: { port: 4433, certificateHash: null } }))) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const realTransport = globalThis.WebTransport;
  const realSocket = globalThis.WebSocket;
  let opened = 0;

  globalThis.WebTransport = class {
    ready = Promise.resolve();
    closed = new Promise(() => {});
    waitMs = slow(opened++);

    close() {}

    async createBidirectionalStream() {
      let out;
      const readable = new ReadableStream({ start: (controller) => (out = controller) });
      const writable = new WritableStream({
        write: (bytes) => {
          const message = JSON.parse(decoder.decode(bytes.slice(1 << (bytes[0] >> 6))));
          const reply = Array.isArray(message) ? { id: null, reply: { status: 400, body: {} } } : { id: message.id, reply: { status: 200, body: {} } };
          const text = encoder.encode(JSON.stringify(reply));

          setTimeout(() => out.enqueue(Uint8Array.of(0x40 | (text.length >> 8), text.length & 255, ...text)), this.waitMs);
        },
      });

      return { readable, writable };
    }
  };
  globalThis.WebSocket = class extends EventTarget {
    constructor() {
      super();
      queueMicrotask(() => this.dispatchEvent(new Event("error")));
    }
  };
  t.after(() => {
    globalThis.WebTransport = realTransport;
    globalThis.WebSocket = realSocket;
  });

  const fetch = async (url) => {
    const { pathname } = new URL(url);

    return pathname.endsWith("/home") ? new Response("{}", { status: 404 }) : pathname.endsWith("/link/webtransport") ? info() : new Response("{}", { headers: { "X-Ansekai-Protocol": "webtransport" } });
  };
  const ansekai = createClient({ url: `http://game${Math.random()}.test`, gameKey: "key", storage: memoryStorage(), fetch });

  t.after(() => ansekai.close());

  return { ansekai, count: () => opened };
}

test("a first answer that comes too late once doesn't turn WebTransport off", async (t) => {
  const forward = skip(t);
  const { ansekai, count } = browser(t, (turn) => (turn === 0 ? 2600 : 1));

  await ansekai.realtime.get("a").catch(() => {});
  await later(2300);
  assert.equal(ansekai.protocolOf("realtime"), "http");
  assert.equal(count(), 1);
  forward(61000);
  await ansekai.realtime.get("a").catch(() => {});
  await later(100);
  assert.equal(ansekai.protocolOf("realtime"), "webtransport");
});

test("a server that was away when it was asked for WebTransport is asked again", async (t) => {
  const forward = skip(t);
  let away = true;
  const { ansekai } = browser(
    t,
    () => 1,
    async () => {
      if (away) {
        throw new TypeError("fetch failed");
      }

      return new Response(JSON.stringify({ webtransport: { port: 4433, certificateHash: null } }));
    },
  );

  await ansekai.realtime.get("a").catch(() => {});
  await later(50);
  away = false;
  forward(61000);
  await ansekai.realtime.get("a").catch(() => {});
  await later(100);
  assert.equal(ansekai.protocolOf("realtime"), "webtransport");
});

test("a second file doesn't cut the first one off its session, however long an answer takes on a full line", async (t) => {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const realTransport = globalThis.WebTransport;
  const forward = skip(t);
  const sessions = [];
  const files = [];
  let finish;
  const full = new Promise((resolve) => (finish = resolve));

  globalThis.WebTransport = class {
    ready = Promise.resolve();
    closed = new Promise(() => {});
    streams = 0;

    constructor() {
      sessions.push(this);
    }

    close() {
      this.dead = true;
    }

    async createBidirectionalStream() {
      const calls = this.streams++ === 0;
      let out;
      let size = null;
      const framed = (value) => {
        const text = encoder.encode(JSON.stringify(value));

        out.enqueue(Uint8Array.of(0x40 | (text.length >> 8), text.length & 255, ...text));
      };
      const readable = new ReadableStream({ start: (controller) => (out = controller) });
      const writable = new WritableStream({
        write: async (bytes) => {
          // No question is answered while the line is full
          if (calls) {
            return void (sessions.length === 1 && size === null && files.length === 0 && !this.busy && framed({ id: null, reply: { status: 400, body: {} } }));
          }

          if (size === null) {
            size = JSON.parse(decoder.decode(bytes.slice(1 + (1 << (bytes[1] >> 6))))).size;
            this.busy = true;
          } else if (size > 1000) {
            await full;
          }

          if (this.dead) {
            throw new Error("closed");
          }
        },
        close: () => {
          files.push(size);
          framed({ status: 201, headers: {}, body: { file: { id: `${size} over wt` } } });
          out.close();
        },
      });

      return { readable, writable };
    }
  };
  t.after(() => {
    globalThis.WebTransport = realTransport;
  });

  const fetch = async (url) => {
    const { pathname } = new URL(url);

    return pathname.endsWith("/home")
      ? new Response("{}", { status: 404 })
      : pathname.endsWith("/link/webtransport")
        ? new Response(JSON.stringify({ webtransport: { port: 4433, certificateHash: null } }))
        : new Response(JSON.stringify(pathname.endsWith("/guest") ? { token: "t", player: { id: "1" }, expiresAt: null } : { files: [], folders: [], next: null, file: { id: "over http" } }), { headers: { "X-Ansekai-Files": "webtransport" } });
  };
  const ansekai = createClient({ url: "http://files.test", gameKey: "key", storage: memoryStorage(), fetch });

  t.after(() => ansekai.close());
  await ansekai.auth.guest();
  await ansekai.storage.list();

  const big = ansekai.storage.upload(new Uint8Array(200000), { name: "big" });

  await later(50);
  forward(41000);

  const small = await ansekai.storage.upload(new Uint8Array(1000), { name: "small" });

  finish();
  assert.equal(small.id, "1000 over wt");
  assert.equal((await big).id, "200000 over wt");
  assert.equal(sessions.length, 1);
});
