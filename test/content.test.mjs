import assert from "node:assert/strict";
import { test } from "node:test";

import { createClient, memoryStorage } from "../dist/index.js";

// A server from before networks has no home to tell, the client stays where it was pointed
const alone = (fetch) => (url, init) => (String(url).endsWith("/api/network/home") ? Promise.resolve(new Response("{}", { status: 404 })) : fetch(url, init));

const bundle = { version: 3, language: "tr", texts: { "menu.play": "Oyna", "shop.buy": "{price} altına al" }, config: { "shop.gems": 120, "event.winter": true } };

function client(answer, storage = memoryStorage()) {
  const calls = [];

  const fetch = async (url, init) => {
    calls.push({ url: new URL(url), headers: init.headers });

    return answer(calls.length, init.headers);
  };

  return { ansekai: createClient({ url: "http://game.test", gameKey: "key", storage, fetch: alone(fetch) }), calls, storage };
}

const fresh = () => new Response(JSON.stringify(bundle), { status: 200, headers: { ETag: '"abc"' } });

test("texts and config of the language", async () => {
  const { ansekai, calls } = client(fresh);

  assert.equal(await ansekai.content.load("tr-TR"), true);
  assert.equal(calls[0].url.pathname, "/api/content");
  assert.equal(calls[0].url.searchParams.get("language"), "tr-TR");
  assert.equal(calls[0].headers["X-Ansekai-Key"], "key");
  assert.equal(ansekai.content.language, "tr");
  assert.equal(ansekai.content.version, 3);
  assert.equal(ansekai.content.text("menu.play"), "Oyna");
  assert.equal(ansekai.content.text("shop.buy", { price: 50 }), "50 altına al");
  assert.equal(ansekai.content.text("menu.quit"), "menu.quit");
  assert.equal(ansekai.content.text("menu.quit", {}, "Quit"), "Quit");
  assert.equal(ansekai.content.has("menu.play"), true);
  assert.equal(ansekai.content.config("shop.gems", 100), 120);
  assert.equal(ansekai.content.config("event.winter", false), true);
  assert.equal(ansekai.content.config("shop.gems", "a text"), "a text");
  assert.equal(ansekai.content.config("missing", 7), 7);
});

test("the next start sends the etag and keeps the version on 304", async () => {
  const storage = memoryStorage();

  await client(fresh, storage).ansekai.content.load("tr");

  const { ansekai, calls } = client(() => new Response(null, { status: 304 }), storage);

  assert.equal(await ansekai.content.load("tr"), true);
  assert.equal(calls[0].headers["If-None-Match"], '"abc"');
  assert.equal(ansekai.content.text("menu.play"), "Oyna");
});

test("offline the kept version stays, with nothing kept the game shows its own texts", async () => {
  const storage = memoryStorage();

  await client(fresh, storage).ansekai.content.load("tr");

  const offline = () => Promise.reject(new TypeError("fetch failed"));

  const kept = client(offline, storage).ansekai;
  assert.equal(await kept.content.load("tr"), true);
  assert.equal(kept.content.text("menu.play"), "Oyna");

  const empty = client(offline).ansekai;
  assert.equal(await empty.content.load("tr"), false);
  assert.equal(empty.content.text("menu.play", {}, "Play"), "Play");
});

test("nothing published is no error and forgets an old version", async () => {
  const storage = memoryStorage();

  await client(fresh, storage).ansekai.content.load("tr");

  const { ansekai } = client(() => new Response(JSON.stringify({ error: "no_content" }), { status: 404 }), storage);

  assert.equal(await ansekai.content.load("tr"), false);
  assert.equal(await storage.get("ansekai.content.key.tr"), null);
});

test("a wrong key fails", async () => {
  const { ansekai } = client(() => new Response(JSON.stringify({ error: "invalid_key" }), { status: 401 }));

  await assert.rejects(ansekai.content.load("tr"), { code: "invalid_key" });
});

test("a game on another server is asked there", async () => {
  const { ansekai, calls } = client((count) =>
    count === 1 ? new Response(JSON.stringify({ error: "wrong_home", home: "http://home.test" }), { status: 421 }) : fresh(),
  );

  assert.equal(await ansekai.content.load("tr"), true);
  assert.equal(calls[1].url.host, "home.test");
});
