import assert from "node:assert/strict";
import { test } from "node:test";

import { createClient, memoryStorage } from "../dist/index.js";

// A server from before networks has no home to tell, the client stays where it was pointed
const alone = (fetch) => (url, init) => (String(url).endsWith("/api/network/home") ? Promise.resolve(new Response("{}", { status: 404 })) : fetch(url, init));

const session = { token: "abc", player: { id: "1", email: "hero@example.com" }, expiresAt: null };
const room = { id: "r1", template: "arena", region: "eu", tickRate: 32, players: 1, maxPlayers: 8, closesIn: 60 };

function client(answers, address = "http://game.test") {
  const calls = [];

  const fetch = async (url, init) => {
    const path = new URL(url).pathname;

    calls.push({ path, host: new URL(url).host, body: init?.body ? JSON.parse(init.body) : undefined, token: init?.headers?.Authorization });

    const answer = path === "/api/players/login" ? { body: session } : typeof answers[path] === "function" ? answers[path]() : answers[path];

    return new Response(JSON.stringify(answer?.body ?? {}), { status: answer?.status ?? 200 });
  };

  return { ansekai: createClient({ url: address, gameKey: "key", storage: memoryStorage(), fetch: alone(fetch) }), calls };
}

test("rooms need a player", async () => {
  const { ansekai, calls } = client({});

  await assert.rejects(ansekai.rooms.current(), { code: "not_signed_in" });
  await assert.rejects(ansekai.rooms.join("r1"), { code: "not_signed_in" });
  assert.equal(calls.length, 0);
});

test("the current room comes from the server", async () => {
  const { ansekai, calls } = client({ "/api/rooms/current": { body: { room } } });

  await ansekai.auth.login("hero@example.com", "a good password");

  assert.deepEqual(await ansekai.rooms.current(), room);
  assert.equal(calls.at(-1).token, "Bearer abc");
});

test("a join that is refused gives its code", async () => {
  const { ansekai } = client({ "/api/rooms/join": { status: 409, body: { error: "room_full" } } });

  await ansekai.auth.login("hero@example.com", "a good password");
  await assert.rejects(ansekai.rooms.join("r1"), { code: "room_full" });
});

test("a room on an address that doesn't count isn't joined, its ticket goes nowhere", async () => {
  for (const url of ["http://room.test", "https://user@room.test", "wss://room.test"]) {
    const { ansekai, calls } = client({ "/api/rooms/join": { body: { ticket: "t", url, room: { ...room, url, connection: { mode: "udp", keyExchange: "tls", encryption: "aes_256_gcm" } }, webtransport: null } } }, "https://game.test");

    await ansekai.auth.login("hero@example.com", "a good password");
    await assert.rejects(ansekai.rooms.join("r1"), { code: "invalid_url" });
    assert.ok(calls.every((call) => call.host === "game.test"), url);
  }
});

test("a region is only measured at an address that counts", async () => {
  const { ansekai, calls } = client({
    "/api/rooms/regions": { body: { regions: [{ name: "Europe", probe: "http://eu.test" }, { name: "Asia", probe: "https://asia.test" }, { name: "Moon", probe: null }], default: "Europe" } },
    "/api/network/ping": { body: {} },
  }, "https://game.test");

  await ansekai.auth.login("hero@example.com", "a good password");
  assert.equal(await ansekai.rooms.nearestRegion(), "Asia");
  assert.deepEqual([...new Set(calls.filter((call) => call.path === "/api/network/ping").map((call) => call.host))], ["asia.test"]);
});

test("a listener that throws stops neither the others nor the wait for a room", async (t) => {
  const { ansekai } = client({ "/api/rooms/current": { body: { room } } });
  const errors = t.mock.method(console, "error", () => {});
  const heard = [];

  ansekai.auth.onChange(() => {
    throw new Error("a mistake of the game");
  });
  ansekai.auth.onChange((player) => heard.push(player?.id));

  assert.equal((await ansekai.auth.login("hero@example.com", "a good password")).id, "1");
  assert.ok(heard.includes("1"));

  const stop = ansekai.rooms.onAssigned(() => {
    throw new Error("a mistake of the game");
  });

  await new Promise((resolve) => setTimeout(resolve, 50));
  stop();
  assert.ok(errors.mock.calls.length >= 2);
  assert.ok(errors.mock.calls.every((call) => call.arguments[0].message === "a mistake of the game"));
});

test("onAssigned tells about a room once", async () => {
  let answer = { body: { room: null } };
  const { ansekai } = client({ "/api/rooms/current": () => answer });

  await ansekai.auth.login("hero@example.com", "a good password");

  const heard = [];
  const stop = ansekai.rooms.onAssigned((found) => heard.push(found.id));

  await new Promise((resolve) => setTimeout(resolve, 50));
  answer = { body: { room } };
  await new Promise((resolve) => setTimeout(resolve, 2100));
  stop();

  assert.deepEqual(heard, ["r1"]);
});

test("match waits in the closest region until a room opens", async () => {
  let state = { body: { room: null, waiting: false } };
  const { ansekai, calls } = client({
    "/api/rooms/regions": { body: { regions: [{ name: "Europe", probe: "" }], default: "Europe" } },
    "/api/rooms/match": () => {
      state = { body: { room: null, waiting: true } };
      return { body: { waiting: true, region: "Europe" } };
    },
    "/api/rooms/current": () => state,
  });

  await ansekai.auth.login("hero@example.com", "a good password");
  setTimeout(() => (state = { body: { room, waiting: false } }), 1200);

  assert.deepEqual(await ansekai.rooms.match("arena"), room);
  assert.deepEqual(calls.find((entry) => entry.path === "/api/rooms/match").body, { template: "arena", region: "Europe" });
});

test("a stopped match leaves the line", async () => {
  const { ansekai, calls } = client({
    "/api/rooms/match": { body: { waiting: true, region: "Asia" } },
    "/api/rooms/current": { body: { room: null, waiting: true } },
    "/api/rooms/cancel": { body: { waiting: false, was: true } },
  });
  const controller = new AbortController();

  await ansekai.auth.login("hero@example.com", "a good password");
  setTimeout(() => controller.abort(), 100);

  await assert.rejects(ansekai.rooms.match("arena", { region: "Asia", signal: controller.signal }), { code: "aborted" });
  assert.ok(calls.some((entry) => entry.path === "/api/rooms/cancel"));
});
