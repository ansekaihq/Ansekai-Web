import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { createClient, memoryStorage } from "../dist/index.js";

// A server from before networks has no home to tell, the client stays where it was pointed
const alone = (fetch) => (url, init) => (String(url).endsWith("/api/network/home") ? Promise.resolve(new Response("{}", { status: 404 })) : fetch(url, init));

const node = (path, value, version) => ({ path, value, version, updatedAt: "2026-03-21T10:00:00Z", access: "public" });

// Stands for the server end of a socket, every test says what the calls answer
class FakeSocket extends EventTarget {
  static all = [];
  static answers = {};
  OPEN = 1;
  readyState = 1;
  bufferedAmount = 0;
  sent = [];

  constructor(url) {
    super();
    this.url = url;
    FakeSocket.all.push(this);
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
  }

  send(text) {
    const call = JSON.parse(text);

    // What a new connection asks before it takes a call
    if (Array.isArray(call)) {
      queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", { data: '{"id":null,"reply":{"status":400,"body":{"error":"invalid_request"}}}' })));
      return;
    }

    this.sent.push(call);

    const reply = FakeSocket.answers[call.method]?.(call) ?? { status: 200, body: {} };

    if (reply !== "silent") {
      queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id: call.id, reply }) })));
    }
  }

  push(change) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ event: "realtime", deleted: false, ...change }) }));
  }

  close() {
    this.readyState = 3;
    queueMicrotask(() => this.dispatchEvent(new Event("close")));
  }
}

const realSocket = globalThis.WebSocket;
const wait = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

// Everything that waits for no time ran, for the tests that hold the clock
async function settled() {
  for (let turn = 0; turn < 10; turn++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function client(fetch = async () => new Response("{}")) {
  return createClient({ url: "http://game.test", gameKey: "the key", storage: memoryStorage(), fetch: alone(fetch) });
}

beforeEach(() => {
  FakeSocket.all = [];
  FakeSocket.answers = { "realtime.subscribe": () => ({ status: 200, body: { entries: [], next: null, revision: 1 } }) };
  globalThis.WebSocket = FakeSocket;
});

afterEach(() => {
  globalThis.WebSocket = realSocket;
});

test("get works without a player and a missing path is null", async () => {
  const calls = [];
  const ansekai = client(async (url, init) => {
    calls.push({ path: new URL(url).pathname, headers: init.headers });

    return new Response(JSON.stringify(calls.length === 1 ? { node: node("config/version", "1.0.0", 3) } : { error: "path_not_found" }), { status: calls.length === 1 ? 200 : 404 });
  });

  assert.equal((await ansekai.realtime.get("config/version")).value, "1.0.0");
  assert.equal(calls[0].path, "/api/realtime/get");
  assert.equal(calls[0].headers.Authorization, undefined);
  assert.equal(await ansekai.realtime.get("nothing"), null);
});

test("set needs a player", async () => {
  await assert.rejects(client().realtime.set("rooms/1", 1), { code: "not_signed_in" });
});

test("subscribe opens a socket with the key in the address and shows what is there", async () => {
  FakeSocket.answers["realtime.subscribe"] = () => ({ status: 200, body: { entries: [node("config/version", "1.0.0", 3)], next: null, revision: 3 } });

  const ansekai = client();
  const heard = [];

  ansekai.realtime.subscribe("config", (change) => heard.push(change));
  await wait();

  assert.equal(FakeSocket.all.length, 1);
  assert.equal(FakeSocket.all[0].url, "ws://game.test/api/socket?key=the+key&module=realtime");
  assert.equal(ansekai.protocolOf("realtime"), "websocket");
  assert.equal(ansekai.protocolOf("auth"), "http");
  assert.deepEqual(heard, [{ path: "config/version", value: "1.0.0", deleted: false, revision: 3 }]);
  ansekai.close();
});

test("changes reach the right listeners once and old ones are dropped", async () => {
  const ansekai = client();
  const config = [];
  const version = [];

  ansekai.realtime.subscribe("config", (change) => config.push(change.value));
  ansekai.realtime.subscribe("config/version", (change) => version.push(change.value));
  await wait();

  const socket = FakeSocket.all[0];

  socket.push({ path: "config/version", value: "a", revision: 5 });
  socket.push({ path: "config/version", value: "a", revision: 5 });
  socket.push({ path: "config/version", value: "old", revision: 4 });
  socket.push({ path: "config/other", value: "b", revision: 6 });
  socket.push({ path: "configs", value: "c", revision: 7 });

  assert.deepEqual(config, ["a", "b"]);
  assert.deepEqual(version, ["a"]);
  assert.equal(FakeSocket.all.length, 1);
  ansekai.close();
});

test("the last stop closes the socket, a listener that left hears nothing", async () => {
  const ansekai = client();
  const heard = [];
  const stop = ansekai.realtime.subscribe("config", (change) => heard.push(change.value));

  await wait();
  stop();

  assert.equal(FakeSocket.all[0].readyState, 3);
  assert.equal(ansekai.protocolOf("realtime"), "http");
});

test("one of two stops only asks the server to forget that path", async () => {
  const ansekai = client();
  const stop = ansekai.realtime.subscribe("a", () => {});

  ansekai.realtime.subscribe("b", () => {});
  await wait();
  stop();
  await wait();

  assert.ok(FakeSocket.all[0].sent.some((call) => call.method === "realtime.unsubscribe" && call.params.path === "a"));
  assert.equal(FakeSocket.all[0].readyState, 1);
  ansekai.close();
});

test("a lost connection comes back, listens again and reports what was deleted", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });

  let round = 0;

  FakeSocket.answers["realtime.subscribe"] = () => {
    round++;

    return { status: 200, body: { entries: round === 1 ? [node("a/1", 1, 2), node("a/2", 2, 3)] : [node("a/1", 9, 8)], next: null, revision: round === 1 ? 3 : 8 } };
  };

  const ansekai = client();
  const heard = [];

  ansekai.realtime.subscribe("a", (change) => heard.push([change.path, change.value, change.deleted]));

  await settled();
  FakeSocket.all[0].close();
  await settled();

  assert.equal(ansekai.protocolOf("realtime"), "http");
  t.mock.timers.tick(1000);
  await settled();

  assert.equal(FakeSocket.all.length, 2);
  assert.deepEqual(heard, [
    ["a/1", 1, false],
    ["a/2", 2, false],
    ["a/1", 9, false],
    ["a/2", null, true],
  ]);
  ansekai.close();
});

test("a ping shows a change that went missing", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });

  FakeSocket.answers["realtime.ping"] = () => ({ status: 200, body: { revision: 9 } });
  FakeSocket.answers["realtime.sync"] = (call) => {
    assert.equal(call.params.since, 1);

    return { status: 200, body: { revision: 9, reset: false, changes: [{ path: "a/1", value: 7, deleted: false, revision: 9 }] } };
  };

  const ansekai = client();
  const heard = [];

  ansekai.realtime.subscribe("a", (change) => heard.push(change.value));
  await wait();
  t.mock.timers.tick(20000);
  await wait();

  assert.deepEqual(heard, [7]);
  ansekai.close();
});

test("a listen that stops and starts again at once hears every change and comes back after a cut", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });

  const ansekai = client();
  const heard = [];
  const stop = ansekai.realtime.subscribe("a", (change) => heard.push(["first", change.value]));

  // Like an effect of React in development, before the connection is there
  stop();
  ansekai.realtime.subscribe("a", (change) => heard.push(["second", change.value]));
  await settled();

  assert.equal(FakeSocket.all.filter((socket) => socket.readyState === 1).length, 1);
  FakeSocket.all.at(-1).push({ path: "a/1", value: 7, revision: 5 });
  assert.deepEqual(heard, [["second", 7]]);
  assert.equal(ansekai.protocolOf("realtime"), "websocket");

  FakeSocket.all.at(-1).close();
  await settled();
  t.mock.timers.tick(1000);
  await settled();

  assert.equal(ansekai.protocolOf("realtime"), "websocket");
  FakeSocket.all.at(-1).push({ path: "a/1", value: 8, revision: 6 });
  assert.deepEqual(heard.at(-1), ["second", 8]);
  ansekai.close();
});

test("a listen that stops before its connection is there leaves none open", async () => {
  const ansekai = client();

  ansekai.realtime.subscribe("a", () => {})();
  await wait();

  assert.ok(FakeSocket.all.every((socket) => socket.readyState === 3));
  assert.equal(ansekai.protocolOf("realtime"), "http");
  assert.equal(FakeSocket.all.flatMap((socket) => socket.sent).length, 0);
  ansekai.close();
});

test("another listener on a path starts with what is there now, the first one hears nothing twice", async () => {
  FakeSocket.answers["realtime.subscribe"] = () => ({ status: 200, body: { entries: [node("a/1", 1, 2)], next: null, revision: 3 } });

  const ansekai = client();
  const heard = [];

  ansekai.realtime.subscribe("a", (change) => heard.push(["first", change.value]));
  await wait();
  ansekai.realtime.subscribe("a", (change) => heard.push(["second", change.value]));
  await wait();

  assert.deepEqual(heard, [["first", 1], ["second", 1]]);
  FakeSocket.all[0].push({ path: "a/1", value: 2, revision: 4 });
  assert.deepEqual(heard.slice(2), [["first", 2], ["second", 2]]);
  ansekai.close();
});

test("a change that got lost comes although another path was asked for after it", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });

  let revision = 4;

  FakeSocket.answers["realtime.subscribe"] = () => ({ status: 200, body: { entries: [], next: null, revision } });
  FakeSocket.answers["realtime.ping"] = () => ({ status: 200, body: { revision } });
  FakeSocket.answers["realtime.sync"] = (call) => {
    assert.equal(call.params.since, 4);

    return { status: 200, body: { revision, reset: false, changes: [{ path: "a/1", value: 7, deleted: false, revision: 5 }] } };
  };

  const ansekai = client();
  const heard = [];

  ansekai.realtime.subscribe("a", (change) => heard.push(change.value));
  await wait();

  // Nobody tells of the change at 5
  revision = 5;
  ansekai.realtime.subscribe("b", () => {});
  await wait();
  t.mock.timers.tick(20000);
  await wait();
  t.mock.timers.tick(20000);
  await wait();

  assert.deepEqual(heard, [7]);
  assert.equal(FakeSocket.all[0].sent.filter((call) => call.method === "realtime.sync").length, 1);
  ansekai.close();
});

test("a game that counts from the beginning again is heard again", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });

  let revision = 90;

  FakeSocket.answers["realtime.subscribe"] = () => ({ status: 200, body: { entries: [node("a/1", revision, revision)], next: null, revision } });
  FakeSocket.answers["realtime.ping"] = () => ({ status: 200, body: { revision } });

  const ansekai = client();
  const heard = [];

  ansekai.realtime.subscribe("a", (change) => heard.push(change.value));
  await wait();
  revision = 2;
  t.mock.timers.tick(20000);
  await wait();
  FakeSocket.all[0].push({ path: "a/1", value: 3, revision: 3 });

  assert.deepEqual(heard, [90, 2, 3]);
  ansekai.close();
});

test("a call on the connection a module leaves still gets its answer", async () => {
  FakeSocket.answers["data.get"] = () => ({ status: 200, body: { entry: { value: 1 } }, protocol: "http" });
  FakeSocket.answers["data.increment"] = () => "silent";

  const calls = [];
  const ansekai = client(async (url) => {
    const path = new URL(url).pathname;

    calls.push(path);

    return new Response(JSON.stringify(path === "/api/players/guest" ? { token: "t", player: { id: "1" } } : { entry: { value: 1 } }), { headers: path.startsWith("/api/data") ? { "X-Ansekai-Protocol": "websocket" } : {} });
  });

  await ansekai.auth.guest();
  await ansekai.data.get("coins");
  await wait();

  const [socket] = FakeSocket.all;
  const added = ansekai.data.increment("coins", 100);

  await wait();
  await ansekai.data.get("coins");
  assert.equal(ansekai.protocolOf("data"), "http");
  assert.equal(socket.readyState, 1);

  const { id } = socket.sent.find((call) => call.method === "data.increment");

  socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id, reply: { status: 200, body: { entry: { value: 101 } } } }) }));
  assert.equal((await added).value, 101);
  await wait();
  assert.equal(socket.readyState, 3);
  assert.ok(!calls.includes("/api/data/increment"));
  ansekai.close();
});

test("a write whose connection broke says that the server may have done it, a read doesn't", async () => {
  FakeSocket.answers["data.increment"] = FakeSocket.answers["data.get"] = () => "silent";

  const ansekai = client(async (url) => new Response(JSON.stringify(String(url).endsWith("/guest") ? { token: "t", player: { id: "1" } } : { entry: { value: 1 } }), { headers: String(url).includes("/data/") ? { "X-Ansekai-Protocol": "websocket" } : {} }));

  await ansekai.auth.guest();
  await ansekai.data.get("coins");
  await wait();

  const added = assert.rejects(ansekai.data.increment("coins"), { code: "connection_lost", unsure: true });
  const read = assert.rejects(ansekai.data.get("coins"), { code: "network_error", unsure: false });

  await wait();
  FakeSocket.all[0].close();
  await Promise.all([added, read]);
  ansekai.close();
});

test("a ping that gets no answer starts over, a refusal doesn't", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });

  FakeSocket.answers["realtime.ping"] = () => ({ status: 403, body: { error: "sdk_disabled" } });

  const ansekai = client();

  ansekai.realtime.subscribe("a", () => {});
  await wait();
  t.mock.timers.tick(20000);
  await wait();

  assert.equal(FakeSocket.all[0].readyState, 1);
  ansekai.close();
});

test("a server that wants http doesn't end a live connection", async () => {
  FakeSocket.answers["realtime.get"] = () => ({ status: 200, body: { node: node("a", 1, 2) }, protocol: "http" });

  const ansekai = client();

  ansekai.realtime.subscribe("a", () => {});
  await wait();
  await ansekai.realtime.get("a");
  await wait();

  assert.equal(ansekai.preferredProtocolOf("realtime"), "http");
  assert.equal(ansekai.protocolOf("realtime"), "websocket");
  assert.equal(FakeSocket.all[0].readyState, 1);
  ansekai.close();
});

test("a module that refuses http moves the call to its connection and sends it again", async () => {
  FakeSocket.answers["realtime.get"] = () => ({ status: 200, body: { node: node("a", 1, 2) } });

  const calls = [];
  const ansekai = client(async (url) => {
    calls.push(new URL(url).pathname);

    return new Response(JSON.stringify({ error: "wrong_connection", protocol: "websocket" }), { status: 403, headers: { "X-Ansekai-Protocol": "websocket" } });
  });

  assert.equal((await ansekai.realtime.get("a")).value, 1);
  assert.deepEqual(calls, ["/api/realtime/get"]);
  assert.equal(ansekai.protocolOf("realtime"), "websocket");
  ansekai.close();
});

test("a connection that can't be reached gives the error once", async () => {
  const calls = [];
  const ansekai = client(async (url) => {
    calls.push(new URL(url).pathname);

    return new Response(JSON.stringify({ error: "wrong_connection", protocol: "udp" }), { status: 403, headers: { "X-Ansekai-Protocol": "udp" } });
  });

  // A server that hands out no key and takes no WebSocket either
  globalThis.WebSocket = class extends EventTarget {
    constructor() {
      super();
      queueMicrotask(() => this.dispatchEvent(new Event("error")));
    }
  };

  await assert.rejects(ansekai.realtime.get("a"), { code: "wrong_connection" });

  // Node tries to open the udp session, the call itself never goes twice
  assert.equal(calls.filter((path) => path === "/api/realtime/get").length, 1);
  ansekai.close();
});

test("where udp can't be had the WebSocket stands in, in node too", async () => {
  FakeSocket.all = [];
  FakeSocket.answers = { "realtime.get": () => ({ status: 200, body: { node: node("a", 5, 1) }, protocol: "udp" }) };

  let sessions = 0;
  const ansekai = client(async (url) => {
    sessions += new URL(url).pathname === "/api/link/session" ? 1 : 0;

    return new Response(JSON.stringify({ error: "wrong_connection", protocol: "udp", browser: ["websocket"] }), { status: 403, headers: { "X-Ansekai-Protocol": "udp" } });
  });

  globalThis.WebSocket = FakeSocket;

  for (let turn = 0; turn < 3; turn++) {
    assert.equal((await ansekai.realtime.get("a")).value, 5);
    await wait(20);
  }

  // The udp session rests after it was refused, and the road that stands in stays the same
  assert.equal(sessions, 1);
  assert.equal(FakeSocket.all.length, 1);
  assert.equal(ansekai.protocolOf("realtime"), "websocket");
  ansekai.close();
});

test("a new path on a connection that worked for long doesn't make the next wait longer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });

  const real = performance.now.bind(performance);
  let more = 0;

  performance.now = () => real() + more;
  t.after(() => {
    performance.now = real;
  });

  const ansekai = client();

  ansekai.realtime.subscribe("a", () => {});
  await settled();

  // Every connection lives for a while and the game listens to one more path shortly before it ends
  for (let cut = 1; cut <= 4; cut++) {
    more += 20000;
    ansekai.realtime.subscribe(`more/${cut}`, () => {});
    await settled();
    more += 1000;
    FakeSocket.all.at(-1).close();
    await settled();
    t.mock.timers.tick(1000);
    await settled();
    assert.equal(FakeSocket.all.length, cut + 1, `the wait after cut ${cut}`);
  }

  ansekai.close();
});

test("a connection that ends is asked again with longer waits, however far it came", async () => {
  // It ends at once, after its first answer, or after a subscription
  const ends = { open: 0, answer: 0, subscription: 0 };
  const clients = [];

  for (const end of Object.keys(ends)) {
    globalThis.WebSocket = class extends FakeSocket {
      constructor(url) {
        super(url);
        ends[end]++;

        if (end === "open") {
          this.addEventListener("open", () => this.close());
        }
      }

      send(text) {
        const { method } = JSON.parse(text);

        super.send(text);

        if (end === "answer" || method === "realtime.subscribe") {
          setTimeout(() => this.close(), 1);
        }
      }
    };
    FakeSocket.answers = { "realtime.subscribe": () => ({ status: 200, body: { entries: [], next: null, revision: 1 } }) };

    const ansekai = client(async () => new Response("{}"));

    clients.push(ansekai);
    ansekai.realtime.subscribe("a", () => {});
    ansekai.realtime.subscribe("b", () => {});
    await wait(5000);
  }

  for (const [end, count] of Object.entries(ends)) {
    assert.ok(count >= 2 && count <= 6, `${count} connections in 5 seconds that end after ${end}`);
  }

  clients.forEach((ansekai) => ansekai.close());
});
