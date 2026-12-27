# web-tests: module index

## What this module is

`web-tests` is two things that live in the Ansekai-Web repo (the Web SDK, npm name `@ansekai/web`):

1. The **example sites** in `examples/`: `basic-site` ("Ember Mine"), `fps` ("Ridgeline Arena", a Three.js shooter) and `open-world` ("Driftwood Isles", a small shared island). They are small real programs that show how a browser game uses the SDK.
2. The **tests** in `test/`: files that check the SDK without a real server. They give `createClient` a fake `fetch` (or a fake WebSocket) that returns canned answers.

Words you need. **Ansekai** is the game backend: one **main** server plus other servers called **nodes**. Each game lives on one of them, its **home**. **Tsunagi** is the io_uring network engine under Ansekai. **Kura** is its object store (files). **Kumi** is the visual scripting tool that writes Luau code from a graph. A **module** is one service of the backend (auth, data, cache, storage, realtime, rooms, plugins, content). A **plugin** is Luau code that runs on the server in a sandbox; the browser calls its functions by name (`rpc`). A **room** is a live match run by the server from a **room template** (Luau code). A **loop** is a timed server job (`ansekai.every`). **Player Data** is key/value storage per player. The **Realtime Database** is a tree of shared paths clients can subscribe to. The **Panel** is the admin web app. A **game key** is the public key that tells the SDK which game it talks to. A **road** is the way a module's calls travel: `http`, `websocket`, `webtransport`, or in Node `tcp`/`udp`.

## Where it sits in the system

```
you (npm test / npm run example|isles|fps)
   |
   +-- test/*.test.mjs  --imports-->  dist/*.js  (built from src/*.ts by tsc)
   |        fake fetch / FakeSocket answers instead of a server
   |
   +-- examples/*/serve.mjs  serves examples/ and dist/  -->  browser
            app.js imports /dist/index.js -> real Ansekai server (url + game key)
```

Who calls it: a developer (by hand) and CI (`npm test`, `prepublishOnly`). It calls: the built SDK in `dist/` (it never imports `src/`). The examples call a real Ansekai server; the tests do not (except `test/live.test.mjs`, which needs env variables, and `test/move.mjs`, a by-hand script).

## Files

Paths below are as written in the part files. The "tests" rows are in `test/`, the "examples" rows are in `examples/`.

| File | What it holds | Where |
|---|---|---|
| `Ansekai/SDKs/web/examples/basic-site/app.js` | setup form, sign in, guest, connection, road status | [part-1.md](part-1.md#ansekaisdkswebexamplesbasic-siteappjs--entry-point-setup-auth-connection) |
| `Ansekai/SDKs/web/examples/basic-site/lobby.js` | shared chat on the Realtime Database | [part-1.md](part-1.md#ansekaisdkswebexamplesbasic-sitelobbyjs--a-shared-chat-on-the-realtime-database) |
| `Ansekai/SDKs/web/examples/basic-site/mine.luau` | server rules of Ember Mine (dig, buy, boss loop) | [part-1.md](part-1.md#ansekaisdkswebexamplesbasic-sitemineluau--the-server-rules-of-ember-mine) |
| `Ansekai/SDKs/web/examples/basic-site/runner.js` | call any plugin function by hand | [part-1.md](part-1.md#ansekaisdkswebexamplesbasic-siterunnerjs--call-any-plugin-function-by-hand) |
| `Ansekai/SDKs/web/examples/basic-site/save.js` | Player Data: hero, keys, visit | [part-1.md](part-1.md#ansekaisdkswebexamplesbasic-sitesavejs--player-data) |
| `Ansekai/SDKs/web/examples/basic-site/serve.mjs` | tiny static server, port 5173 | [part-1.md](part-1.md#ansekaisdkswebexamplesbasic-siteservemjs--tiny-static-server) |
| `Ansekai/SDKs/web/examples/basic-site/storage.js` | Storage module: files and portrait | [part-1.md](part-1.md#ansekaisdkswebexamplesbasic-sitestoragejs--the-storage-module-files) |
| `Ansekai/SDKs/web/examples/basic-site/ui.js` | shared DOM helpers | [part-1.md](part-1.md#ansekaisdkswebexamplesbasic-siteuijs--shared-helpers) |
| `Ansekai/SDKs/web/examples/basic-site/world.js` | Realtime Database for the whole game (events, config version) | [part-1.md](part-1.md#ansekaisdkswebexamplesbasic-siteworldjs--realtime-database-for-the-whole-game) |
| `Ansekai/SDKs/web/examples/fps/app.js` | shooter client: rooms, state, messages, frame loop | [part-1.md](part-1.md#ansekaisdkswebexamplesfpsappjs--the-shooter-everything-that-talks-to-ansekai) |
| `Ansekai/SDKs/web/examples/fps/arena.js` | shared map numbers | [part-1.md](part-1.md#ansekaisdkswebexamplesfpsarenajs--the-shared-map-numbers) |
| `Ansekai/SDKs/web/examples/fps/arena.luau` | room code made by Kumi (rules, lag compensation) | [part-1.md](part-1.md#ansekaisdkswebexamplesfpsarenaluau--the-room-code-generated-by-kumi) |
| `Ansekai/SDKs/web/examples/fps/profile.luau` | plugin made by Kumi | [part-1.md](part-1.md#ansekaisdkswebexamplesfpsprofileluau--plugin-from-kumi) |
| `Ansekai/SDKs/web/examples/fps/serve.mjs` | static server, port 5175 | [part-1.md](part-1.md#ansekaisdkswebexamplesfpsservemjs--static-server) |
| `Ansekai/SDKs/web/examples/fps/game.js` | Three.js drawing and walking (class Arena) | [part-1.md](part-1.md#ansekaisdkswebexamplesfpsgamejs--threejs-drawing-and-walking) |
| `Ansekai/SDKs/web/examples/open-world/app.js` | Driftwood Isles client logic | [part-1.md](part-1.md#ansekaisdkswebexamplesopen-worldappjs--driftwood-isles-client-logic) |
| `Ansekai/SDKs/web/examples/open-world/isles.luau` | hand-written room template | [part-1.md](part-1.md#ansekaisdkswebexamplesopen-worldislesluau--the-room-template-isles-hand-written) |
| `Ansekai/SDKs/web/examples/open-world/serve.mjs` | static server, port 5174 | [part-1.md](part-1.md#ansekaisdkswebexamplesopen-worldservemjs--static-server) |
| `examples/open-world/world.js` | three.js island, avatars, items, movement (class World) | [part-2.md](part-2.md#examplesopen-worldworldjs--threejs-drawing-of-the-isles-avatars-items-and-the-local-player-movement) |
| `test/auth.test.mjs` | auth module: login, session, errors, retry, timeout, guest, codes by mail | [part-2.md](part-2.md#testauthtestmjs--the-auth-module-login-session-storage-errors-retry-timeout-guest) |
| `test/browser.test.mjs` | how Connection picks webtransport, websocket or http | [part-2.md](part-2.md#testbrowsertestmjs--how-connection-picks-a-browser-road-webtransport--websocket--http) |
| `test/cache.test.mjs` | cache module | [part-2.md](part-2.md#testcachetestmjs--the-cache-module) |
| `test/content.test.mjs` | localization texts and remote config | [part-2.md](part-2.md#testcontenttestmjs--localization-texts-and-remote-config-content-module) |
| `test/data.test.mjs` | data and plugins modules | [part-2.md](part-2.md#testdatatestmjs--the-data-module-and-the-plugins-module) |
| `test/files.test.mjs` | storage module (files) | [part-2.md](part-2.md#testfilestestmjs--the-storage-module-files) |
| `test/home.test.mjs` | finding the game's home server | [part-2.md](part-2.md#testhometestmjs--finding-the-games-home-server) |
| `test/connection.test.mjs` | which connection a module gets after one failed | [part-2.md](part-2.md#testconnectiontestmjs--which-connection-a-module-gets-after-one-failed) |
| `test/link.test.mjs` | TCP and UDP links against a server of the test | [part-2.md](part-2.md#testlinktestmjs--tcp-and-udp-links-against-a-server-of-the-test) |
| `test/lost.test.mjs` | calls and files whose answer never comes | [part-2.md](part-2.md#testlosttestmjs--calls-and-files-whose-answer-never-comes) |
| `test/live.test.mjs` | tests on a real server (skipped unless env is set) | [part-2.md](part-2.md#testlivetestmjs--tests-against-a-real-server-skipped-unless-set) |
| `test/move.mjs` | by-hand script, not run by npm test | [part-2.md](part-2.md#testmovemjs--a-by-hand-script-not-an-automatic-test) |
| `test/network.test.mjs` | what counts no more after a change of the network | [part-2.md](part-2.md#testnetworktestmjs--another-network) |
| `test/realtime.test.mjs` | realtime module over a fake WebSocket | [part-2.md](part-2.md#testrealtimetestmjs--the-realtime-module-over-a-fake-websocket) |
| `test/rooms.test.mjs` | rooms module (matching) | [part-2.md](part-2.md#testroomstestmjs--the-rooms-module-matching) |
| `test/timeline.test.mjs` | Timeline, Room clock and the binary wire format | [part-2.md](part-2.md#testtimelinetestmjs--timeline-room-clock-and-the-binary-wire-format) |
| `test/swallowed.test.mjs` | networks that let a connection open and swallow it | [part-2.md](part-2.md#testswallowedtestmjs--networks-that-swallow-a-connection) |
| `test/websocket.test.mjs` | ping and broken messages on a WebSocket | [part-2.md](part-2.md#testwebsockettestmjs--the-websocket-of-the-runtime-against-a-raw-server) |
| `test/webtransport.test.mjs` | the pipe of a room over WebTransport | [part-2.md](part-2.md#testwebtransporttestmjs--the-pipe-of-a-room-over-a-session-in-memory) |

Other files in `examples/` (HTML, CSS, example READMEs, the Kumi graphs `arena.kumi.json` and `profile.kumi.json`) are not covered line by line (unclear: they are outside the part files). The whole story is in two files: [part-1.md](part-1.md) (examples) and [part-2.md](part-2.md) (renderer and tests). Each has sections "Settings, constants and limits", "Things that bite" and "How to change it".

## Key concepts

- **dist first.** Tests and examples import `dist/`. `npm test` runs `tsc` first, then `node --test "test/*.test.mjs"`. Without a build you test old code or get a blank page.
- **Fake fetch.** Every fake-server test builds `createClient({url, gameKey, storage: memoryStorage(), fetch})`. The SDK posts to `/api/<module>/<action>` with header `X-Ansekai-Key` (plus `Authorization: Bearer <token>`).
- **`alone(fetch)`.** The SDK first asks `GET /api/network/home` to find the game's home server. `alone` answers 404, which means "old server, stay here". Only `home.test.mjs` does not use it.
- **Skipped tests.** `live.test.mjs` skips unless `ANSEKAI_URL` and `ANSEKAI_KEY` are set. `move.mjs` is never run by `npm test`.
- **Never trust the browser.** In the examples the rules (gold, speed, reach, cooldown) live in Luau on the server.

## Reading order for a newcomer

1. This file, then [../../../test/ARCHITECTURE.md](../../../test/ARCHITECTURE.md) for the big picture.
2. [part-2.md](part-2.md), sections "What this part is" and "How it works from start to finish" (the fake-server shape).
3. One small test file, for example [cache](part-2.md#testcachetestmjs--the-cache-module), then [auth](part-2.md#testauthtestmjs--the-auth-module-login-session-storage-errors-retry-timeout-guest).
4. Then [realtime](part-2.md#testrealtimetestmjs--the-realtime-module-over-a-fake-websocket) and [timeline](part-2.md#testtimelinetestmjs--timeline-room-clock-and-the-binary-wire-format).
5. [part-1.md](part-1.md), "How it works from start to finish", then the `basic-site` files, then `fps` and `open-world`.
6. "Things that bite" in both parts before you change anything.
