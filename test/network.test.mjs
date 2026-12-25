import assert from "node:assert/strict";
import { test } from "node:test";

// What was heard over one network says nothing about the next one. Node tells nothing about its network, so the test is the page that does, before the SDK looks

const told = new EventTarget();
const link = Object.assign(new EventTarget(), { type: "wifi" });

globalThis.addEventListener = told.addEventListener.bind(told);
Object.defineProperty(globalThis, "navigator", { value: { connection: link }, configurable: true });

const { createClient, memoryStorage } = await import("../dist/index.js");
const { Quiet } = await import("../dist/network.js");

test("what was heard is forgotten when the network goes, comes back or becomes another one", () => {
  const quiet = new Quiet();

  assert.equal(quiet.ms(), Infinity);

  // A new guess of the speed is the same network
  quiet.heard();
  link.dispatchEvent(new Event("change"));
  assert.ok(quiet.ms() < 1000);

  for (const [target, name] of [[told, "offline"], [told, "online"], [link, "change"]]) {
    quiet.heard();
    assert.ok(quiet.ms() < 1000);
    link.type = "cellular";
    target.dispatchEvent(new Event(name));
    assert.equal(quiet.ms(), Infinity, name);
  }
});

test("an upload after a change of the network asks again whether anybody is heard on a WebSocket", async (t) => {
  const realSocket = globalThis.WebSocket;
  let deaf = false;
  let asked = 0;

  // The connection of a file: it answers the question and takes files, until the network is one that swallows it
  globalThis.WebSocket = class extends EventTarget {
    bufferedAmount = 0;

    constructor() {
      super();
      queueMicrotask(() => this.dispatchEvent(new Event("open")));
    }

    send(data) {
      asked += data === "[]" ? 1 : 0;

      if (!deaf && typeof data === "string") {
        queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ status: data === "[]" ? 400 : 201, headers: {}, body: { file: { id: "over ws" } } }) })));
      }
    }

    close() {}
  };
  t.after(() => {
    globalThis.WebSocket = realSocket;
  });

  const fetch = async (url) => {
    const { pathname } = new URL(url);

    return pathname.endsWith("/home")
      ? new Response("{}", { status: 404 })
      : new Response(JSON.stringify(pathname.endsWith("/guest") ? { token: "t", player: { id: "1" }, expiresAt: null } : { files: [], folders: [], next: null, file: { id: "over http" } }), { headers: { "X-Ansekai-Files": "websocket" } });
  };
  const ansekai = createClient({ url: "http://game.test", gameKey: "key", storage: memoryStorage(), fetch });

  await ansekai.auth.guest();
  await ansekai.storage.list();

  for (let turn = 0; turn < 2; turn++) {
    assert.equal((await ansekai.storage.upload(new Uint8Array(0), { name: "a" })).id, "over ws");
  }

  assert.equal(asked, 1);
  deaf = true;
  link.type = "wifi";
  link.dispatchEvent(new Event("change"));
  assert.equal((await ansekai.storage.upload(new Uint8Array(0), { name: "a" })).id, "over http");
  assert.equal(asked, 2);
});
