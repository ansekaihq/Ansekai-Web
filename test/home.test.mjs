import assert from "node:assert/strict";
import { test } from "node:test";

import { request, serverAddress } from "../dist/http.js";
import { createClient, memoryStorage } from "../dist/index.js";

const player = { id: "1", email: "hero@example.com" };

// Servers of a network in memory, each one by its address
function network(servers) {
  const calls = [];

  const fetch = async (url) => {
    const address = new URL(url);

    calls.push(`${address.origin}${address.pathname}`);

    const server = servers[address.origin];

    if (!server) {
      throw new TypeError("fetch failed");
    }

    const answer = server[address.pathname] ?? { status: 404, body: { error: "not_found" } };

    return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status ?? 200 });
  };

  return { fetch, calls };
}

const login = { body: { player, token: "t" } };
const kept = "ansekai.key.home";
const note = (origin, home) => JSON.stringify({ origin, home });

async function remembering(value) {
  const storage = memoryStorage();

  await storage.set(kept, value);

  return storage;
}

test("the client asks where its game lives and goes there", async () => {
  const { fetch, calls } = network({
    "http://main.test": { "/api/network/home": { body: { home: "https://eu.main.test/", region: "Europe" } } },
    "https://eu.main.test": { "/api/players/login": login },
  });
  const storage = memoryStorage();
  const ansekai = createClient({ url: "http://main.test", gameKey: "key", storage, fetch });

  assert.deepEqual(await ansekai.auth.login("hero@example.com", "secret pass"), player);
  assert.deepEqual(calls, ["http://main.test/api/network/home", "https://eu.main.test/api/players/login"]);
  assert.equal(await storage.get(kept), note("http://main.test", "https://eu.main.test"));
});

test("a remembered home works while the address the game was given is down", async () => {
  const { fetch, calls } = network({ "https://eu.main.test": { "/api/players/login": login } });
  const storage = await remembering(note("https://main.test", "https://eu.main.test"));
  const ansekai = createClient({ url: "https://main.test", gameKey: "key", storage, fetch });

  await ansekai.auth.login("hero@example.com", "secret pass");
  assert.deepEqual(calls, ["https://main.test/api/network/home", "https://eu.main.test/api/players/login"]);
  assert.equal(await storage.get(kept), note("https://main.test", "https://eu.main.test"));
});

test("a new start asks again and what the address the game was given says replaces the remembered home", async () => {
  const moved = network({
    "https://main.test": { "/api/network/home": { body: { home: "https://eu.main.test" } } },
    "https://eu.main.test": { "/api/players/login": login },
  });
  const storage = await remembering(note("https://main.test", "https://wrong.test"));

  await createClient({ url: "https://main.test", gameKey: "key", storage, fetch: moved.fetch }).auth.login("hero@example.com", "secret pass");
  assert.deepEqual(moved.calls, ["https://main.test/api/network/home", "https://eu.main.test/api/players/login"]);
  assert.equal(await storage.get(kept), note("https://main.test", "https://eu.main.test"));

  // A game of the main, and a server from before networks: the calls go to the address the game was given
  for (const answer of [{ body: { home: "" } }, { status: 404 }]) {
    const { fetch, calls } = network({ "https://main.test": { "/api/network/home": answer, "/api/players/login": login } });
    const wrong = await remembering(note("https://main.test", "https://wrong.test"));

    await createClient({ url: "https://main.test", gameKey: "key", storage: wrong, fetch }).auth.login("hero@example.com", "secret pass");
    assert.deepEqual(calls, ["https://main.test/api/network/home", "https://main.test/api/players/login"]);
    assert.equal(await wrong.get(kept), null);
  }
});

test("a note of another address, of an older version or of another shape isn't used", async () => {
  for (const value of [note("https://other.test", "https://eu.main.test"), note("https://main.test", "http://eu.main.test"), note("https://main.test", 5), "https://eu.main.test", "null", "[]"]) {
    const { fetch, calls } = network({ "https://eu.main.test": { "/api/players/login": login }, "http://eu.main.test": { "/api/players/login": login } });
    const storage = await remembering(value);

    await storage.set("ansekai.home.key", "https://eu.main.test");

    const ansekai = createClient({ url: "https://main.test", gameKey: "key", storage, fetch });

    await assert.rejects(ansekai.auth.login("hero@example.com", "secret pass"), { code: "network_error" });
    assert.deepEqual(calls, ["https://main.test/api/network/home", "https://main.test/api/players/login"], value);
    assert.equal(await storage.get(kept), null);
    assert.equal(await storage.get("ansekai.home.key"), null);
  }
});

test("an address counts only as http or https without a user, and as https when the game was given https", () => {
  const secure = { origin: "https://main.test" };
  const plain = { origin: "http://localhost:3000" };

  assert.equal(serverAddress(secure, "https://EU.main.test:8443//"), "https://eu.main.test:8443");
  assert.equal(serverAddress(secure, "https://main.test/game/?a=1#b"), "https://main.test/game");
  assert.equal(serverAddress(plain, "http://127.0.0.1:4000/"), "http://127.0.0.1:4000");
  assert.equal(serverAddress(plain, "https://eu.main.test"), "https://eu.main.test");

  for (const value of ["http://eu.main.test", "https://user:pass@eu.main.test", "https://user@eu.main.test", "javascript:alert(1)", "file:///etc", "ftp://eu.main.test", "eu.main.test", "", null, undefined, 5, {}, ["https://eu.main.test"]]) {
    assert.equal(serverAddress(secure, value), null, String(value));
  }
});

test("a home over plain http doesn't count for a game that was given https", async () => {
  const { fetch, calls } = network({
    "https://main.test": {
      "/api/network/home": { body: { home: "http://eu.main.test" } },
      "/api/players/login": { status: 421, body: { error: "wrong_home", home: "http://eu.main.test" } },
      "/api/content": { status: 421, body: { error: "wrong_home", home: "http://eu.main.test" } },
    },
    "http://eu.main.test": { "/api/players/login": login },
  });
  const storage = memoryStorage();
  const ansekai = createClient({ url: "https://main.test", gameKey: "key", storage, fetch });

  await assert.rejects(ansekai.auth.login("hero@example.com", "secret pass"), { code: "wrong_home", status: 421 });
  await assert.rejects(ansekai.content.load("en"), { code: "wrong_home" });
  assert.ok(calls.every((call) => call.startsWith("https://main.test/")), calls.join(" "));
  assert.equal(await storage.get(kept), null);
});

test("the server of a room names no home", async () => {
  const { fetch, calls } = network({
    "https://room.test": { "/api/rooms/link": { status: 421, body: { error: "wrong_home", home: "https://wrong.test" } } },
    "https://wrong.test": { "/api/rooms/link": login },
  });
  const storage = memoryStorage();
  const target = { url: "https://room.test", origin: "https://main.test", gameKey: "key", timeoutMs: 1000, fetch, storage, fixed: true, located: Promise.resolve() };

  await assert.rejects(request(target, "/api/rooms/link", { method: "POST", body: {} }), { code: "wrong_home" });
  assert.deepEqual(calls, ["https://room.test/api/rooms/link"]);
  assert.equal(target.url, "https://room.test");
  assert.equal(await storage.get(kept), null);
});

test("a server that says the game is elsewhere sends the call there once", async () => {
  const { fetch, calls } = network({
    "http://main.test": {
      "/api/network/home": { status: 404 },
      "/api/players/login": { status: 421, body: { error: "wrong_home", home: "https://eu.main.test" } },
    },
    "https://eu.main.test": { "/api/players/login": login },
  });
  const ansekai = createClient({ url: "http://main.test", gameKey: "key", storage: memoryStorage(), fetch });

  await ansekai.auth.login("hero@example.com", "secret pass");
  assert.deepEqual(calls, ["http://main.test/api/network/home", "http://main.test/api/players/login", "https://eu.main.test/api/players/login"]);
});

test("a home that stops answering is asked about again, a read goes to the new one at once and a write the next time", async () => {
  const servers = {
    "http://main.test": { "/api/network/home": { body: { home: "https://gone.main.test" } } },
    "https://gone.main.test": { "/api/players/login": login },
    "https://tr.main.test": { "/api/players/login": login, "/api/players/me": { body: { player: login.body.player } } },
  };
  const { fetch, calls } = network(servers);

  for (const method of ["login", "me"]) {
    const storage = memoryStorage();
    const ansekai = createClient({ url: "http://main.test", gameKey: "key", storage, fetch });
    const call = () => (method === "me" ? ansekai.auth.me() : ansekai.auth.login("hero@example.com", "secret pass"));

    servers["https://gone.main.test"] = { "/api/players/login": login };
    servers["http://main.test"]["/api/network/home"] = { body: { home: "https://gone.main.test" } };
    await ansekai.auth.login("hero@example.com", "secret pass");
    delete servers["https://gone.main.test"];
    servers["http://main.test"]["/api/network/home"] = { body: { home: "https://tr.main.test" } };
    calls.length = 0;

    // A browser doesn't say whether the write reached the server that went away
    if (method === "login") {
      await assert.rejects(call(), { code: "network_error", unsure: true });
      assert.deepEqual(calls, ["https://gone.main.test/api/players/login", "http://main.test/api/network/home"]);
    }

    await call();
    assert.deepEqual(calls, [`https://gone.main.test/api/players/${method}`, "http://main.test/api/network/home", `https://tr.main.test/api/players/${method}`]);
    assert.equal(await storage.get(kept), note("http://main.test", "https://tr.main.test"));
  }
});

test("a home that misses one call is kept while the address the game was given is down", async () => {
  const home = { "/api/players/login": login };
  const servers = { "https://eu.main.test": home };
  const { fetch, calls } = network(servers);
  const storage = await remembering(note("https://main.test", "https://eu.main.test"));
  const ansekai = createClient({ url: "https://main.test", gameKey: "key", storage, fetch });

  delete servers["https://eu.main.test"];
  await assert.rejects(ansekai.auth.login("hero@example.com", "secret pass"), { code: "network_error" });
  assert.deepEqual(calls, ["https://main.test/api/network/home", "https://eu.main.test/api/players/login", "https://main.test/api/network/home"]);

  servers["https://eu.main.test"] = home;
  calls.length = 0;
  await ansekai.auth.login("hero@example.com", "secret pass");
  assert.deepEqual(calls, ["https://eu.main.test/api/players/login"]);
  assert.equal(await storage.get(kept), note("https://main.test", "https://eu.main.test"));
});

test("a game of the main stays on the address it was given", async () => {
  const { fetch, calls } = network({
    "http://main.test": { "/api/network/home": { body: { home: "", region: "Default" } }, "/api/players/login": login },
  });
  const ansekai = createClient({ url: "http://main.test", gameKey: "key", storage: memoryStorage(), fetch });

  await ansekai.auth.login("hero@example.com", "secret pass");
  assert.deepEqual(calls, ["http://main.test/api/network/home", "http://main.test/api/players/login"]);
});
